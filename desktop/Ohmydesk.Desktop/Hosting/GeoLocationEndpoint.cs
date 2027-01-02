using System.Globalization;
using System.IO;
using System.Net;
using System.Net.Http;
using System.Net.Sockets;
using System.Text.Json;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Routing;
using Ohmydesk.Desktop.Native;
using Windows.Devices.Geolocation;

namespace Ohmydesk.Desktop.Hosting;

/// <summary>
/// 天气组件使用的“当前地区”解析：优先 Windows 定位服务（桌面无 GPS 时由系统给出
/// IP 粗定位），失败后再直连 IP 定位。直连是刻意的：本机 mihomo 等代理的出口在
/// 境外，走代理查 IP 会把地区识别成代理节点所在城市。
/// </summary>
internal static class GeoLocationEndpoint
{
    private static readonly HttpClient DirectClient = CreateClient();
    private static readonly SemaphoreSlim Gate = new(1, 1);
    private static readonly TimeSpan CacheTtl = TimeSpan.FromMinutes(30);
    private static readonly TimeSpan WindowsTimeout = TimeSpan.FromSeconds(6);
    private static readonly TimeSpan HttpTimeout = TimeSpan.FromSeconds(4);

    private static GeoResult? _cached;
    private static DateTime _cachedUntilUtc;

    private sealed record GeoResult(
        bool Ok,
        string Location,
        double Latitude,
        double Longitude,
        string Source,
        double Accuracy,
        string Error);

    private static HttpClient CreateClient()
    {
        var handler = new SocketsHttpHandler
        {
            UseProxy = false,
            AllowAutoRedirect = true,
            AutomaticDecompression = DecompressionMethods.All,
            ConnectTimeout = TimeSpan.FromSeconds(2),
            ConnectCallback = ConnectIpv4FirstAsync
        };
        return new HttpClient(handler) { Timeout = Timeout.InfiniteTimeSpan };
    }

    /// <summary>
    /// 直连优先走 IPv4：当前网络到部分海外站点的 IPv6 会黑洞，等系统回退要拖很久。
    /// IPv4 全失败后再尝试 IPv6，保证只有 IPv6 的网络也能用。
    /// </summary>
    private static async ValueTask<Stream> ConnectIpv4FirstAsync(
        SocketsHttpConnectionContext context, CancellationToken ct)
    {
        var host = context.DnsEndPoint.Host;
        var port = context.DnsEndPoint.Port;
        var addresses = await Dns.GetHostAddressesAsync(host, ct);
        var ordered = addresses
            .OrderBy(a => a.AddressFamily == AddressFamily.InterNetwork ? 0 : 1)
            .ToArray();
        Exception? lastError = null;
        foreach (var address in ordered)
        {
            var socket = new Socket(address.AddressFamily, SocketType.Stream, ProtocolType.Tcp)
            {
                NoDelay = true
            };
            try
            {
                using var attempt = CancellationTokenSource.CreateLinkedTokenSource(ct);
                attempt.CancelAfter(TimeSpan.FromSeconds(2));
                await socket.ConnectAsync(new IPEndPoint(address, port), attempt.Token);
                return new NetworkStream(socket, ownsSocket: true);
            }
            catch (Exception ex)
            {
                lastError = ex;
                socket.Dispose();
                ct.ThrowIfCancellationRequested();
            }
        }
        throw lastError ?? new IOException("无法解析或连接目标服务器");
    }

    public static void Map(WebApplication app, JsonSerializerOptions json)
    {
        app.MapGet("/geo/locate", async (HttpContext context) =>
        {
            var result = await LocateAsync(context.RequestAborted);
            if (!result.Ok)
            {
                return Results.Json(new
                {
                    ok = false,
                    error = string.IsNullOrWhiteSpace(result.Error) ? "无法获取当前地区" : result.Error
                }, json, statusCode: 502);
            }

            return Results.Json(new
            {
                ok = true,
                location = result.Location,
                latitude = result.Latitude,
                longitude = result.Longitude,
                source = result.Source,
                accuracy = result.Accuracy
            }, json);
        });
    }

    private static async Task<GeoResult> LocateAsync(CancellationToken ct)
    {
        lock (Gate)
        {
            if (_cached is { Ok: true } && DateTime.UtcNow < _cachedUntilUtc) return _cached;
        }

        await Gate.WaitAsync(ct);
        try
        {
            lock (Gate)
            {
                if (_cached is { Ok: true } && DateTime.UtcNow < _cachedUntilUtc) return _cached;
            }

            var result = await ResolveAsync(ct);
            if (result.Ok)
            {
                _cached = result;
                _cachedUntilUtc = DateTime.UtcNow.Add(CacheTtl);
            }
            return result;
        }
        finally
        {
            Gate.Release();
        }
    }

    private static async Task<GeoResult> ResolveAsync(CancellationToken ct)
    {
        var windowsError = "";
        try
        {
            var fromWindows = await LocateViaWindowsAsync(ct);
            if (fromWindows is not null) return fromWindows;
        }
        catch (OperationCanceledException) when (ct.IsCancellationRequested)
        {
            throw;
        }
        catch (Exception ex)
        {
            windowsError = $"{ex.GetType().Name}: {ex.Message}";
            DesktopLog.Write($"geo windows failed: {windowsError}");
        }

        var fromIp = await LocateViaIpAsync(ct);
        if (fromIp is not null) return fromIp;

        var error = "系统定位与 IP 定位均不可用";
        if (!string.IsNullOrWhiteSpace(windowsError)) error += $"（{windowsError}）";
        return new GeoResult(false, "", 0, 0, "", 0, error);
    }

    private static async Task<GeoResult?> LocateViaWindowsAsync(CancellationToken ct)
    {
        var access = await Geolocator.RequestAccessAsync()
            .AsTask()
            .WaitAsync(TimeSpan.FromSeconds(3), ct);
        if (access != GeolocationAccessStatus.Allowed)
        {
            DesktopLog.Write($"geo windows access={access}");
            return null;
        }

        var locator = new Geolocator { DesiredAccuracy = PositionAccuracy.Default };
        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(ct);
        timeout.CancelAfter(WindowsTimeout);
        var position = await locator.GetGeopositionAsync().AsTask(timeout.Token);
        var coordinate = position.Coordinate;
        var latitude = coordinate.Point.Position.Latitude;
        var longitude = coordinate.Point.Position.Longitude;
        if (!IsValidCoordinate(latitude, longitude)) return null;

        var source = $"windows:{coordinate.PositionSource}";
        var place = await ReverseGeocodeAsync(latitude, longitude, ct);
        var location = NormalizePlace(place) ?? "当前位置";
        DesktopLog.Write(
            $"geo locate ok source={source} city={location} lat={latitude:F3} lon={longitude:F3} acc={coordinate.Accuracy:F0}");
        return new GeoResult(true, location, latitude, longitude, source, coordinate.Accuracy, "");
    }

    private static async Task<GeoResult?> LocateViaIpAsync(CancellationToken ct)
    {
        // 1) ipwho.is：免密钥、支持中文地名。
        try
        {
            using var doc = await GetJsonAsync("https://ipwho.is/?lang=zh-CN", ct);
            if (doc is not null)
            {
                var root = doc.RootElement;
                var failed = root.TryGetProperty("success", out var success) &&
                             success.ValueKind == JsonValueKind.False;
                var latitude = failed ? double.NaN : ReadDouble(root, "latitude");
                var longitude = failed ? double.NaN : ReadDouble(root, "longitude");
                if (IsValidCoordinate(latitude, longitude))
                {
                    var city = ReadString(root, "city") ?? ReadString(root, "region");
                    var location = NormalizePlace(city) ?? "当前位置";
                    DesktopLog.Write(
                        $"geo locate ok source=ipwho city={location} lat={latitude:F3} lon={longitude:F3}");
                    return new GeoResult(true, location, latitude, longitude, "ipwho.is", 0, "");
                }
            }
        }
        catch (OperationCanceledException) when (ct.IsCancellationRequested)
        {
            throw;
        }
        catch (Exception ex)
        {
            DesktopLog.Write($"geo ipwho failed: {ex.GetType().Name}: {ex.Message}");
        }

        // 2) ipinfo.io：loc 字段是 "纬度,经度"。
        try
        {
            using var doc = await GetJsonAsync("https://ipinfo.io/json", ct);
            if (doc is not null)
            {
                var root = doc.RootElement;
                var loc = ReadString(root, "loc") ?? "";
                var parts = loc.Split(',');
                if (parts.Length == 2 &&
                    double.TryParse(parts[0].Trim(), NumberStyles.Float, CultureInfo.InvariantCulture, out var lat) &&
                    double.TryParse(parts[1].Trim(), NumberStyles.Float, CultureInfo.InvariantCulture, out var lon) &&
                    IsValidCoordinate(lat, lon))
                {
                    var city = ReadString(root, "city") ?? ReadString(root, "region");
                    var location = NormalizePlace(city) ?? "当前位置";
                    DesktopLog.Write(
                        $"geo locate ok source=ipinfo city={location} lat={lat:F3} lon={lon:F3}");
                    return new GeoResult(true, location, lat, lon, "ipinfo.io", 0, "");
                }
            }
        }
        catch (OperationCanceledException) when (ct.IsCancellationRequested)
        {
            throw;
        }
        catch (Exception ex)
        {
            DesktopLog.Write($"geo ipinfo failed: {ex.GetType().Name}: {ex.Message}");
        }

        return null;
    }

    private static async Task<string?> ReverseGeocodeAsync(double latitude, double longitude, CancellationToken ct)
    {
        try
        {
            var url = "https://nominatim.openstreetmap.org/reverse?format=jsonv2"
                + "&zoom=10&accept-language=zh-CN"
                + $"&lat={latitude.ToString("F5", CultureInfo.InvariantCulture)}"
                + $"&lon={longitude.ToString("F5", CultureInfo.InvariantCulture)}";
            using var request = new HttpRequestMessage(HttpMethod.Get, url);
            request.Headers.TryAddWithoutValidation("User-Agent", "Ohmydesk/1.0 (Windows desktop weather)");
            request.Headers.TryAddWithoutValidation("Accept-Language", "zh-CN,zh;q=0.9");
            using var response = await SendAsync(request, ct);
            if (!response.IsSuccessStatusCode) return null;
            var text = await response.Content.ReadAsStringAsync(ct);
            using var doc = JsonDocument.Parse(text);
            if (!doc.RootElement.TryGetProperty("address", out var address) ||
                address.ValueKind != JsonValueKind.Object)
            {
                return null;
            }

            foreach (var key in new[] { "city", "county", "municipality", "district", "town", "state" })
            {
                var value = ReadString(address, key);
                if (!string.IsNullOrWhiteSpace(value)) return value;
            }
        }
        catch (OperationCanceledException) when (ct.IsCancellationRequested)
        {
            throw;
        }
        catch (Exception ex)
        {
            DesktopLog.Write($"geo reverse failed: {ex.GetType().Name}: {ex.Message}");
        }
        return null;
    }

    private static async Task<JsonDocument?> GetJsonAsync(string url, CancellationToken ct)
    {
        using var request = new HttpRequestMessage(HttpMethod.Get, url);
        request.Headers.TryAddWithoutValidation("User-Agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Ohmydesk/1.0");
        request.Headers.TryAddWithoutValidation("Accept", "application/json, text/plain, */*");
        using var response = await SendAsync(request, ct);
        if (!response.IsSuccessStatusCode)
        {
            DesktopLog.Write($"geo http {(int)response.StatusCode} {new Uri(url).Host}");
            return null;
        }
        var text = await response.Content.ReadAsStringAsync(ct);
        try { return JsonDocument.Parse(text); }
        catch (JsonException)
        {
            DesktopLog.Write($"geo invalid json {new Uri(url).Host}");
            return null;
        }
    }

    private static async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken ct)
    {
        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(ct);
        timeout.CancelAfter(HttpTimeout);
        return await DirectClient.SendAsync(request, HttpCompletionOption.ResponseHeadersRead, timeout.Token);
    }

    private static bool IsValidCoordinate(double latitude, double longitude)
        => double.IsFinite(latitude) && double.IsFinite(longitude)
           && latitude is >= -90 and <= 90
           && longitude is >= -180 and <= 180
           && !(Math.Abs(latitude) < 0.0001 && Math.Abs(longitude) < 0.0001);

    private static string? ReadString(JsonElement root, string name)
    {
        if (root.ValueKind != JsonValueKind.Object || !root.TryGetProperty(name, out var value)) return null;
        return value.ValueKind == JsonValueKind.String ? value.GetString() : null;
    }

    private static double ReadDouble(JsonElement root, string name)
    {
        if (root.ValueKind != JsonValueKind.Object || !root.TryGetProperty(name, out var value)) return double.NaN;
        if (value.ValueKind == JsonValueKind.Number && value.TryGetDouble(out var number)) return number;
        if (value.ValueKind == JsonValueKind.String &&
            double.TryParse(value.GetString(), NumberStyles.Float, CultureInfo.InvariantCulture, out var parsed))
        {
            return parsed;
        }
        return double.NaN;
    }

    /// <summary>把“武夷山市 / 福建省”收敛成卡片上更短的“武夷山 / 福建”。</summary>
    private static string? NormalizePlace(string? raw)
    {
        if (string.IsNullOrWhiteSpace(raw)) return null;
        var text = raw.Trim();
        foreach (var suffix in new[] { "特别行政区", "自治区", "自治州", "省", "市" })
        {
            if (text.Length > suffix.Length + 1 && text.EndsWith(suffix, StringComparison.Ordinal))
            {
                text = text[..^suffix.Length];
                break;
            }
        }
        return string.IsNullOrWhiteSpace(text) ? null : text;
    }
}
