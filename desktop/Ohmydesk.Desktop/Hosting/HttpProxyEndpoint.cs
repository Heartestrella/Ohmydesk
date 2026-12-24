using System.Diagnostics;
using System.IO;
using System.Net;
using System.Net.Http;
using System.Net.Sockets;
using System.Text;
using System.Text.Json;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Routing;

namespace Ohmydesk.Desktop.Hosting;

/// <summary>
/// 移植自 Go nativeHost 的 <c>http_proxy.go</c>：插件基座的通用 HTTP 代理。
/// 浏览器直接 fetch 会被 CORS 和 Cookie 拦住，插件把请求丢给本机进程代发，
/// 只允许 http/https、默认拒绝内网地址、不跟随重定向（避免绕过 origin 白名单）。
/// </summary>
internal static class HttpProxyEndpoint
{
    private const int MaxResponseBody = 5 << 20;
    private const int MaxRequestBody = 2 << 20;
    private const int MaxCookie = 16 << 10;
    private const int MaxHeaderValue = 8 << 10;
    private const int MaxHeaders = 32;
    private const int DefaultTimeoutSeconds = 15;
    private const int MaxTimeoutSeconds = 30;

    private const string DefaultUserAgent =
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/129.0.0.0 Safari/537.36";

    private static readonly HttpClient Client = CreateClient();
    private static readonly HttpClient DirectClient = CreateClient(false);

    private static HttpClient CreateClient(bool useProxy = true)
    {
        var handler = new HttpClientHandler
        {
            AllowAutoRedirect = false,
            UseCookies = false,
            AutomaticDecompression = DecompressionMethods.All
        };

        if (useProxy)
        {
            var proxy = ResolveProxy();
            if (proxy is not null)
            {
                handler.Proxy = new WebProxy(proxy);
                handler.UseProxy = true;
            }
        }

        return new HttpClient(handler) { Timeout = Timeout.InfiniteTimeSpan };
    }

    private static Uri? ResolveProxy()
    {
        var configured = Environment.GetEnvironmentVariable("OHMYDESK_PROXY")
            ?? Environment.GetEnvironmentVariable("HTTPS_PROXY")
            ?? Environment.GetEnvironmentVariable("HTTP_PROXY");
        if (Uri.TryCreate(configured, UriKind.Absolute, out var configuredUri))
            return configuredUri;

        // 和 UpdateService 一致：本机 mihomo/Clash 常见端口可用时就走它。
        try
        {
            using var client = new TcpClient();
            var connect = client.ConnectAsync(IPAddress.Loopback, 7890);
            if (connect.Wait(TimeSpan.FromMilliseconds(200)) && client.Connected)
                return new Uri("http://127.0.0.1:7890");
        }
        catch
        {
            // 忽略探测失败，退回系统代理/直连。
        }

        return null;
    }

    public static void Map(WebApplication app, JsonSerializerOptions json)
    {
        app.MapPost("/http", async (HttpContext context) =>
        {
            HttpProxyRequest? input;
            try
            {
                input = await JsonSerializer.DeserializeAsync<HttpProxyRequest>(
                    context.Request.Body, json, context.RequestAborted);
            }
            catch
            {
                return Results.Json(new { ok = false, error = "invalid JSON" }, json, statusCode: 400);
            }

            if (input is null || string.IsNullOrWhiteSpace(input.Url))
                return Results.Json(new { ok = false, error = "invalid URL" }, json, statusCode: 400);

            if (!TryValidateTarget(input.Url, input.AllowLocalNetwork, out var target, out var urlError))
                return Results.Json(new { ok = false, error = urlError }, json, statusCode: 400);

            var method = string.IsNullOrWhiteSpace(input.Method) ? "GET" : input.Method.Trim().ToUpperInvariant();
            if (method is not ("GET" or "POST"))
                return Results.Json(new { ok = false, error = "GET or POST only" }, json, statusCode: 400);

            if (!string.IsNullOrEmpty(input.Cookie) &&
                (input.Cookie.Length > MaxCookie || input.Cookie.Contains('\r') || input.Cookie.Contains('\n')))
                return Results.Json(new { ok = false, error = "invalid cookie" }, json, statusCode: 400);

            if (!string.IsNullOrEmpty(input.Body) && input.Body.Length > MaxRequestBody)
                return Results.Json(new { ok = false, error = "request body too large" }, json, statusCode: 413);

            var timeout = input.Timeout is > 0 ? Math.Min(input.Timeout, MaxTimeoutSeconds) : DefaultTimeoutSeconds;

            using var request = new HttpRequestMessage(
                method == "POST" ? HttpMethod.Post : HttpMethod.Get, target);

            if (method == "POST" && !string.IsNullOrEmpty(input.Body))
                request.Content = new StringContent(input.Body, Encoding.UTF8, "application/json");

            if (!TryCopyHeaders(request, input.Headers, out var headerError))
                return Results.Json(new { ok = false, error = headerError }, json, statusCode: 400);

            if (!string.IsNullOrEmpty(input.Cookie))
                request.Headers.TryAddWithoutValidation("Cookie", input.Cookie);

            if (!request.Headers.Contains("User-Agent"))
                request.Headers.TryAddWithoutValidation("User-Agent", DefaultUserAgent);
            if (!request.Headers.Contains("Accept"))
                request.Headers.TryAddWithoutValidation("Accept", "application/json, text/plain, */*");
            if (method == "POST" && request.Content is not null &&
                request.Content.Headers.ContentType is null)
                request.Content.Headers.ContentType = new System.Net.Http.Headers.MediaTypeHeaderValue("application/json");

            using var cts = CancellationTokenSource.CreateLinkedTokenSource(context.RequestAborted);
            cts.CancelAfter(TimeSpan.FromSeconds(timeout));
            var client = target.IsLoopback ? DirectClient : Client;

            HttpResponseMessage response;
            try
            {
                response = await client.SendAsync(request, HttpCompletionOption.ResponseHeadersRead, cts.Token);
            }
            catch (OperationCanceledException) when (!context.RequestAborted.IsCancellationRequested)
            {
                return Results.Json(new { ok = false, error = "proxy request failed" }, json, statusCode: 502);
            }
            catch (Exception)
            {
                return Results.Json(new { ok = false, error = "proxy request failed" }, json, statusCode: 502);
            }

            using (response)
            {
                string body;
                try
                {
                    await using var stream = await response.Content.ReadAsStreamAsync(cts.Token);
                    using var buffer = new MemoryStream();
                    var chunk = new byte[64 * 1024];
                    int read;
                    while ((read = await stream.ReadAsync(chunk, cts.Token)) > 0)
                    {
                        buffer.Write(chunk, 0, read);
                        if (buffer.Length > MaxResponseBody)
                            return Results.Json(new { ok = false, error = "upstream response too large" }, json, statusCode: 502);
                    }
                    body = Encoding.UTF8.GetString(buffer.ToArray());
                }
                catch (Exception)
                {
                    return Results.Json(new { ok = false, error = "proxy read failed" }, json, statusCode: 502);
                }

                var forwarded = new Dictionary<string, string>();
                foreach (var key in new[] { "Content-Type", "Location", "Retry-After" })
                {
                    if (response.Headers.TryGetValues(key, out var values) ||
                        response.Content.Headers.TryGetValues(key, out values))
                    {
                        var value = values.FirstOrDefault();
                        if (!string.IsNullOrEmpty(value)) forwarded[key] = value;
                    }
                }

                return Results.Json(new
                {
                    ok = true,
                    status = (int)response.StatusCode,
                    body,
                    contentType = response.Content.Headers.ContentType?.ToString() ?? "",
                    headers = forwarded,
                    url = target.ToString()
                }, json);
            }
        });
    }

    private static bool TryValidateTarget(string raw, bool allowLocal, out Uri target, out string error)
    {
        target = null!;
        error = "";

        if (!Uri.TryCreate(raw.Trim(), UriKind.Absolute, out var parsed) || string.IsNullOrEmpty(parsed.Host))
        {
            error = "invalid URL";
            return false;
        }

        if (parsed.Scheme is not ("http" or "https"))
        {
            error = "only http/https URLs are allowed";
            return false;
        }

        if (!string.IsNullOrEmpty(parsed.UserInfo))
        {
            error = "URL must not include credentials";
            return false;
        }

        if (!allowLocal && IsLocalHost(parsed.Host))
        {
            error = "local network URL requires manifest.allowLocalNetwork";
            return false;
        }

        target = parsed;
        return true;
    }

    private static bool IsLocalHost(string host)
    {
        var name = host.Trim().ToLowerInvariant().Trim('[', ']').TrimEnd('.');

        if (name is "localhost" || name.EndsWith(".localhost") || name.EndsWith(".local"))
            return true;

        if (IPAddress.TryParse(name, out var ip))
            return IsLocalIp(ip);

        try
        {
            var lookup = Dns.GetHostAddressesAsync(name);
            if (!lookup.Wait(TimeSpan.FromSeconds(2))) return false;
            return lookup.Result.Any(IsLocalIp);
        }
        catch
        {
            return false;
        }
    }

    private static bool IsLocalIp(IPAddress ip)
    {
        if (ip.IsIPv4MappedToIPv6) ip = ip.MapToIPv4();
        if (IPAddress.IsLoopback(ip)) return true;
        if (ip.IsIPv6LinkLocal || ip.IsIPv6SiteLocal) return true;

        if (ip.AddressFamily == System.Net.Sockets.AddressFamily.InterNetwork)
        {
            var b = ip.GetAddressBytes();
            return b[0] == 0 ||
                   b[0] == 10 ||
                   b[0] == 127 ||
                   (b[0] == 100 && b[1] >= 64 && b[1] <= 127) ||
                   (b[0] == 172 && b[1] >= 16 && b[1] <= 31) ||
                   (b[0] == 192 && b[1] == 168) ||
                   (b[0] == 169 && b[1] == 254) ||
                   (b[0] == 192 && b[1] == 0 && b[2] == 0) ||
                   (b[0] == 198 && (b[1] == 18 || b[1] == 19)) ||
                   b[0] >= 224;
        }

        if (ip.AddressFamily == System.Net.Sockets.AddressFamily.InterNetworkV6)
        {
            if (ip.Equals(IPAddress.IPv6Any)) return true;
            var b = ip.GetAddressBytes();
            // IPv6 ULA fc00::/7、组播 ff00::/8，以及 NAT64 / IPv4-compatible 中内嵌的私网 IPv4。
            if ((b[0] & 0xFE) == 0xFC) return true;
            if (b[0] == 0xFF) return true;
            var isZeroPrefix = true;
            for (var i = 0; i < 12; i++)
            {
                if (b[i] != 0) { isZeroPrefix = false; break; }
            }
            if (isZeroPrefix || (b[0] == 0x00 && b[1] == 0x64 && b[2] == 0xFF && b[3] == 0x9B &&
                                  b[4] == 0 && b[5] == 0 && b[6] == 0 && b[7] == 0 &&
                                  b[8] == 0 && b[9] == 0 && b[10] == 0 && b[11] == 0))
            {
                var embedded = new IPAddress(new[] { b[12], b[13], b[14], b[15] });
                return IsLocalIp(embedded);
            }
        }

        return false;
    }

    private static bool TryCopyHeaders(HttpRequestMessage request, Dictionary<string, string?>? headers, out string error)
    {
        error = "";
        if (headers is null) return true;

        if (headers.Count > MaxHeaders)
        {
            error = "too many headers";
            return false;
        }

        foreach (var (key, value) in headers)
        {
            if (!IsValidHeaderName(key))
            {
                error = $"invalid header name: {key}";
                return false;
            }

            if (value is null || value.Length > MaxHeaderValue || value.Contains('\r') || value.Contains('\n'))
            {
                error = $"invalid header value: {key}";
                return false;
            }

            switch (key.ToLowerInvariant())
            {
                case "host":
                case "cookie":
                case "content-length":
                case "connection":
                case "proxy-connection":
                case "transfer-encoding":
                case "upgrade":
                case "te":
                case "trailer":
                    continue;
            }

            request.Headers.TryAddWithoutValidation(key, value);
        }

        return true;
    }

    private static bool IsValidHeaderName(string name)
    {
        if (string.IsNullOrEmpty(name) || name.Length > 128) return false;

        foreach (var ch in name)
        {
            if (ch is >= 'a' and <= 'z' or >= 'A' and <= 'Z' or >= '0' and <= '9') continue;
            if ("!#$%&'*+-.^_`|~".IndexOf(ch) >= 0) continue;
            return false;
        }

        return true;
    }

    private sealed class HttpProxyRequest
    {
        public string Url { get; set; } = "";
        public string? Method { get; set; }
        public Dictionary<string, string?>? Headers { get; set; }
        public string? Body { get; set; }
        public string? Cookie { get; set; }
        public int Timeout { get; set; }
        public bool AllowLocalNetwork { get; set; }
    }
}
