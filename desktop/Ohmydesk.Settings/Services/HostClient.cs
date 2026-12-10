using System.Diagnostics;
using System.IO.Pipes;
using System.Security.Principal;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.Json.Serialization.Metadata;

namespace Ohmydesk.Settings.Services;

public sealed record HostResponse(int Status, string Body, string ContentType);

/// <summary>
/// 桌面宿主命名管道客户端。设置程序不直接改窗口，只把请求交给正在运行的
/// Mypage.Desktop 进程，由它读写配置并控制桌面层。
/// </summary>
public sealed class HostClient
{
    private const int MaxMessageBytes = 32 * 1024 * 1024;
    private static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web)
    {
        PropertyNameCaseInsensitive = true,
        TypeInfoResolver = new DefaultJsonTypeInfoResolver()
    };

    public static string PipeName
    {
        get
        {
            var sid = WindowsIdentity.GetCurrent().User?.Value;
            if (string.IsNullOrWhiteSpace(sid)) sid = Environment.UserName;
            return "Ohmydesk.Settings." + sid;
        }
    }

    public HostResponse Request(string method, string path, string? body = null, string? headers = null)
        => RequestAsync(method, path, body, headers).GetAwaiter().GetResult();

    public async Task<HostResponse> RequestAsync(
        string method,
        string path,
        string? body = null,
        string? headers = null,
        CancellationToken cancellationToken = default)
    {
        using var pipe = new NamedPipeClientStream(
            ".",
            PipeName,
            PipeDirection.InOut,
            PipeOptions.Asynchronous | PipeOptions.CurrentUserOnly);

        await pipe.ConnectAsync(2500, cancellationToken);
        var request = JsonSerializer.Serialize(new { method, path, body, headers }, Json);
        await WriteMessageAsync(pipe, request, cancellationToken);
        var response = await ReadMessageAsync(pipe, cancellationToken);
        return JsonSerializer.Deserialize<HostResponse>(response, Json)
               ?? throw new InvalidOperationException("桌面宿主返回了空响应");
    }

    public async Task<JsonObject> GetJsonAsync(string path, CancellationToken cancellationToken = default)
    {
        var response = await RequestAsync("GET", path, cancellationToken: cancellationToken);
        return ParseBody(response);
    }

    public async Task<JsonObject> PostJsonAsync(string path, string? body = null, CancellationToken cancellationToken = default)
    {
        var response = await RequestAsync("POST", path, body, cancellationToken: cancellationToken);
        return ParseBody(response);
    }

    public async Task<bool> TryPingAsync(CancellationToken cancellationToken = default)
    {
        try
        {
            var health = await GetJsonAsync("/health", cancellationToken);
            return health["ok"]?.GetValue<bool>() == true;
        }
        catch
        {
            return false;
        }
    }

    private static JsonObject ParseBody(HostResponse response)
    {
        if (response.Status is < 200 or >= 300)
            throw new InvalidOperationException($"桌面宿主返回 {response.Status} {response.Body}");

        return JsonNode.Parse(response.Body) as JsonObject
               ?? throw new InvalidOperationException("桌面宿主返回的不是 JSON 对象");
    }

    private static async Task WriteMessageAsync(Stream stream, string message, CancellationToken cancellationToken)
    {
        var payload = Encoding.UTF8.GetBytes(message);
        if (payload.Length > MaxMessageBytes) throw new InvalidDataException("IPC message too large");

        var header = BitConverter.GetBytes(payload.Length);
        await stream.WriteAsync(header, cancellationToken);
        await stream.WriteAsync(payload, cancellationToken);
        await stream.FlushAsync(cancellationToken);
    }

    private static async Task<string> ReadMessageAsync(Stream stream, CancellationToken cancellationToken)
    {
        var header = new byte[4];
        await ReadExactAsync(stream, header, cancellationToken);
        var length = BitConverter.ToInt32(header, 0);
        if (length <= 0 || length > MaxMessageBytes)
            throw new InvalidDataException("invalid IPC message length");

        var payload = new byte[length];
        await ReadExactAsync(stream, payload, cancellationToken);
        return Encoding.UTF8.GetString(payload);
    }

    private static async Task ReadExactAsync(Stream stream, byte[] buffer, CancellationToken cancellationToken)
    {
        var offset = 0;
        while (offset < buffer.Length)
        {
            var read = await stream.ReadAsync(buffer.AsMemory(offset), cancellationToken);
            if (read == 0) throw new EndOfStreamException("IPC connection closed");
            offset += read;
        }
    }
}

/// <summary>
/// 暴露给设置页 WebView2 的桥。参数和返回值与旧 WPF 控制台的
/// mypageBridge 保持完全一致，页面脚本不需要分支。
/// </summary>
[System.Runtime.InteropServices.ComVisible(true)]
[System.Runtime.InteropServices.ClassInterface(System.Runtime.InteropServices.ClassInterfaceType.AutoDual)]
public sealed class SettingsWebBridge
{
    private static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web);
    private readonly HostClient _client;

    public SettingsWebBridge(HostClient client)
    {
        _client = client;
    }

    public string Request(string method, string path, string? body, string? headersJson)
    {
        try
        {
            var response = _client.Request(method, path, body, headersJson);
            return JsonSerializer.Serialize(new
            {
                status = response.Status,
                body = response.Body,
                contentType = response.ContentType
            }, Json);
        }
        catch (Exception ex)
        {
            return JsonSerializer.Serialize(new
            {
                status = 502,
                body = JsonSerializer.Serialize(new { error = ex.Message }, Json),
                contentType = "application/json"
            }, Json);
        }
    }
}

public static class HostProcess
{
    public static async Task<bool> EnsureRunningAsync(CancellationToken cancellationToken = default)
    {
        var client = new HostClient();
        if (await client.TryPingAsync(cancellationToken)) return true;

        var exe = Path.Combine(AppContext.BaseDirectory, "Mypage.Desktop.exe");
        if (!File.Exists(exe))
            exe = Path.GetFullPath(Path.Combine(AppContext.BaseDirectory, "..", "Mypage.Desktop.exe"));
        if (!File.Exists(exe)) return false;

        var hostDirectory = Path.GetDirectoryName(exe) ?? AppContext.BaseDirectory;
        var running = Process.GetProcessesByName("Mypage.Desktop").Length > 0;
        if (!running)
        {
            try
            {
                Process.Start(new ProcessStartInfo
                {
                    FileName = exe,
                    Arguments = "--background",
                    WorkingDirectory = hostDirectory,
                    UseShellExecute = true
                });
            }
            catch
            {
                return false;
            }
        }

        for (var i = 0; i < 60; i++)
        {
            if (cancellationToken.IsCancellationRequested) return false;
            await Task.Delay(250, cancellationToken);
            if (await client.TryPingAsync(cancellationToken)) return true;
        }

        return false;
    }
}
