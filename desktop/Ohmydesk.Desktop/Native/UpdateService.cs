using System.Diagnostics;
using System.IO;
using System.Net;
using System.Net.Http;
using System.Net.Sockets;
using System.Reflection;
using System.Security.Cryptography;
using System.Text.Json;
using System.Text.Json.Nodes;

namespace Ohmydesk.Desktop.Native;

/// <summary>
/// 从 GitHub Releases 检查/下载 MSI 更新。安装包使用 per-user MSI，
/// 因此更新时不需要管理员权限；启动 msiexec 后由主程序主动退出。
/// </summary>
public sealed class UpdateService
{
    public const string Repository = "Heartestrella/Ohmydesk";
    private static readonly HttpClient Http = CreateHttpClient();

    public static Version CurrentVersion { get; } = ReadCurrentVersion();
    public static string CurrentVersionText => CurrentVersion.ToString(3);

    public async Task<UpdateInfo?> CheckAsync(CancellationToken cancellationToken = default)
    {
        using var request = new HttpRequestMessage(HttpMethod.Get,
            $"https://api.github.com/repos/{Repository}/releases/latest");
        request.Headers.UserAgent.ParseAdd("Ohmydesk-Desktop-Updater");
        request.Headers.Accept.ParseAdd("application/vnd.github+json");

        using var response = await Http.SendAsync(request, HttpCompletionOption.ResponseHeadersRead, cancellationToken);
        if (!response.IsSuccessStatusCode)
        {
            // GitHub API 对匿名请求有 60 次/小时的限制；失败时退回 releases/latest
            // 的重定向结果，仍然可以拿到版本号和固定命名的 MSI。
            return await CheckViaLatestRedirectAsync(cancellationToken);
        }

        await using var stream = await response.Content.ReadAsStreamAsync(cancellationToken);
        var release = await JsonNode.ParseAsync(stream, cancellationToken: cancellationToken) as JsonObject;
        if (release is null) return null;

        var tag = GetString(release["tag_name"]);
        var version = ParseVersion(tag);
        if (version is null || version <= CurrentVersion) return null;

        var assets = release["assets"] as JsonArray;
        if (assets is null) return null;

        JsonObject? installer = null;
        foreach (var asset in assets.OfType<JsonObject>())
        {
            var name = GetString(asset["name"]);
            if (name.EndsWith(".msi", StringComparison.OrdinalIgnoreCase))
            {
                installer = asset;
                break;
            }
        }

        if (installer is null) return null;

        var assetName = GetString(installer["name"]);
        var downloadUrl = GetString(installer["browser_download_url"]);
        if (downloadUrl.Length == 0) return null;

        var checksumUrl = "";
        foreach (var asset in assets.OfType<JsonObject>())
        {
            if (!string.Equals(GetString(asset["name"]), "SHA256SUMS.txt", StringComparison.OrdinalIgnoreCase))
                continue;
            checksumUrl = GetString(asset["browser_download_url"]);
            break;
        }

        return new UpdateInfo(version, tag, assetName, downloadUrl, checksumUrl);
    }

    private async Task<UpdateInfo?> CheckViaLatestRedirectAsync(CancellationToken cancellationToken)
    {
        using var request = new HttpRequestMessage(HttpMethod.Get,
            $"https://github.com/{Repository}/releases/latest");
        request.Headers.UserAgent.ParseAdd("Ohmydesk-Desktop-Updater");
        using var response = await Http.SendAsync(request, HttpCompletionOption.ResponseHeadersRead, cancellationToken);
        if (!response.IsSuccessStatusCode) return null;

        var finalUrl = response.RequestMessage?.RequestUri?.ToString() ?? "";
        const string marker = "/releases/tag/";
        var index = finalUrl.IndexOf(marker, StringComparison.OrdinalIgnoreCase);
        if (index < 0) return null;

        var tag = Uri.UnescapeDataString(finalUrl[(index + marker.Length)..].Trim('/'));
        var version = ParseVersion(tag);
        if (version is null || version <= CurrentVersion) return null;

        var versionText = $"{version.Major}.{version.Minor}.{version.Build}";
        var assetName = $"Ohmydesk-{versionText}-x64.msi";
        var downloadUrl = $"https://github.com/{Repository}/releases/download/{Uri.EscapeDataString(tag)}/{Uri.EscapeDataString(assetName)}";
        var checksumUrl = $"https://github.com/{Repository}/releases/download/{Uri.EscapeDataString(tag)}/SHA256SUMS.txt";
        return new UpdateInfo(version, tag, assetName, downloadUrl, checksumUrl);
    }

    public async Task<string> DownloadAsync(
        UpdateInfo update,
        IProgress<double>? progress = null,
        CancellationToken cancellationToken = default)
    {
        var dir = Path.Combine(Path.GetTempPath(), "Ohmydesk", "update");
        Directory.CreateDirectory(dir);
        var name = Path.GetFileName(update.AssetName);
        if (name.Length == 0 || !name.EndsWith(".msi", StringComparison.OrdinalIgnoreCase))
            throw new InvalidOperationException("更新包不是 MSI");

        var target = Path.Combine(dir, name);
        using var request = new HttpRequestMessage(HttpMethod.Get, update.DownloadUrl);
        request.Headers.UserAgent.ParseAdd("Ohmydesk-Desktop-Updater");
        using var response = await Http.SendAsync(request, HttpCompletionOption.ResponseHeadersRead, cancellationToken);
        response.EnsureSuccessStatusCode();

        var total = response.Content.Headers.ContentLength ?? -1;
        await using var input = await response.Content.ReadAsStreamAsync(cancellationToken);
        await using var output = File.Create(target);
        var buffer = new byte[81920];
        long readTotal = 0;
        int read;
        while ((read = await input.ReadAsync(buffer, cancellationToken)) > 0)
        {
            await output.WriteAsync(buffer.AsMemory(0, read), cancellationToken);
            readTotal += read;
            if (total > 0) progress?.Report((double)readTotal / total);
        }

        if (readTotal == 0) throw new IOException("更新包为空");
        await VerifyChecksumAsync(target, name, update.ChecksumUrl, cancellationToken);
        return target;
    }

    public static void LaunchInstaller(string msiPath)
    {
        if (!File.Exists(msiPath)) throw new FileNotFoundException("找不到更新包", msiPath);

        // 先让主程序退出并释放 exe/dll，再由 msiexec 覆盖安装，避免文件占用导致升级失败。
        var arguments = $"/c ping 127.0.0.1 -n 4 >nul & msiexec.exe /i \"{msiPath}\" /passive /norestart";
        Process.Start(new ProcessStartInfo("cmd.exe", arguments)
        {
            CreateNoWindow = true,
            UseShellExecute = false,
            WindowStyle = ProcessWindowStyle.Hidden
        });
    }

    private static async Task VerifyChecksumAsync(
        string filePath, string fileName, string checksumUrl, CancellationToken cancellationToken)
    {
        if (checksumUrl.Length == 0) return;

        try
        {
            using var request = new HttpRequestMessage(HttpMethod.Get, checksumUrl);
            request.Headers.UserAgent.ParseAdd("Ohmydesk-Desktop-Updater");
            using var response = await Http.SendAsync(request, cancellationToken);
            if (!response.IsSuccessStatusCode) return;
            var text = await response.Content.ReadAsStringAsync(cancellationToken);
            var match = text
                .Split('\n', StringSplitOptions.RemoveEmptyEntries)
                .Select(line => line.Trim())
                .FirstOrDefault(line => line.EndsWith(fileName, StringComparison.OrdinalIgnoreCase));
            var expected = match?.Split(' ', StringSplitOptions.RemoveEmptyEntries).FirstOrDefault();
            if (string.IsNullOrWhiteSpace(expected)) return;

            await using var stream = File.OpenRead(filePath);
            var actual = Convert.ToHexString(await SHA256.HashDataAsync(stream, cancellationToken)).ToLowerInvariant();
            if (!string.Equals(actual, expected.Trim().ToLowerInvariant(), StringComparison.Ordinal))
                throw new InvalidDataException("更新包 SHA256 校验失败");
        }
        catch (InvalidDataException)
        {
            throw;
        }
        catch
        {
            // 校验文件下载失败不应阻止更新；真正的 MSI 校验由 Windows Installer 完成。
        }
    }

    private static HttpClient CreateHttpClient()
    {
        var handler = new SocketsHttpHandler
        {
            AutomaticDecompression = DecompressionMethods.All,
            ConnectTimeout = TimeSpan.FromSeconds(20),
            UseProxy = true
        };

        var proxy = ResolveProxy();
        if (proxy is not null)
        {
            handler.Proxy = new WebProxy(proxy);
            handler.UseProxy = true;
        }

        return new HttpClient(handler) { Timeout = TimeSpan.FromMinutes(5) };
    }

    private static Uri? ResolveProxy()
    {
        var configured = Environment.GetEnvironmentVariable("OHMYDESK_PROXY")
            ?? Environment.GetEnvironmentVariable("HTTPS_PROXY")
            ?? Environment.GetEnvironmentVariable("HTTP_PROXY");
        if (Uri.TryCreate(configured, UriKind.Absolute, out var configuredUri))
            return configuredUri;

        // 本机常见的 mihomo/Clash 端口；不可用时保持系统代理。
        try
        {
            using var client = new TcpClient();
            var connect = client.ConnectAsync(IPAddress.Loopback, 7890);
            if (connect.Wait(TimeSpan.FromMilliseconds(200)) && client.Connected)
                return new Uri("http://127.0.0.1:7890");
        }
        catch
        {
            // 忽略探测失败
        }

        return null;
    }

    private static Version ReadCurrentVersion()
    {
        var version = Assembly.GetExecutingAssembly().GetName().Version;
        return version is null ? new Version(0, 7, 10) : new Version(version.Major, version.Minor, Math.Max(0, version.Build));
    }

    private static Version? ParseVersion(string tag)
    {
        var text = (tag ?? "").Trim().TrimStart('v', 'V');
        var dash = text.IndexOf('-');
        if (dash >= 0) text = text[..dash];
        return Version.TryParse(text, out var version)
            ? new Version(version.Major, version.Minor, Math.Max(0, version.Build))
            : null;
    }

    private static string GetString(JsonNode? node)
    {
        try { return node?.GetValue<string>()?.Trim() ?? ""; }
        catch { return ""; }
    }
}

public sealed record UpdateInfo(
    Version Version,
    string Tag,
    string AssetName,
    string DownloadUrl,
    string ChecksumUrl);
