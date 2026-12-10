using System.IO;
using System.IO.Pipes;
using System.Security.Principal;
using System.Text;
using System.Text.Json;
using Mypage.Desktop.Native;

namespace Mypage.Desktop.Hosting;

/// <summary>
/// 设置进程与桌面宿主之间的本机命名管道。设置进程不直接操作窗口，
/// 所有配置读写和桌面控制都回到正在运行的 NativeHostService。
/// 管道只允许当前用户连接，不监听端口。
/// </summary>
public sealed class SettingsIpcServer : IDisposable
{
    private const int MaxMessageBytes = 32 * 1024 * 1024;
    private static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web);
    private readonly NativeHostService _host;
    private readonly CancellationTokenSource _cts = new();
    private Task? _loop;

    public SettingsIpcServer(NativeHostService host)
    {
        _host = host;
    }

    public static string PipeName
    {
        get
        {
            var sid = WindowsIdentity.GetCurrent().User?.Value;
            if (string.IsNullOrWhiteSpace(sid)) sid = Environment.UserName;
            return "Ohmydesk.Settings." + sid;
        }
    }

    public void Start()
    {
        _loop ??= Task.Run(() => AcceptLoopAsync(_cts.Token));
    }

    private async Task AcceptLoopAsync(CancellationToken cancellationToken)
    {
        while (!cancellationToken.IsCancellationRequested)
        {
            NamedPipeServerStream? pipe = null;
            try
            {
                pipe = new NamedPipeServerStream(
                    PipeName,
                    PipeDirection.InOut,
                    8,
                    PipeTransmissionMode.Byte,
                    PipeOptions.Asynchronous | PipeOptions.CurrentUserOnly);

                await pipe.WaitForConnectionAsync(cancellationToken);
                _ = HandleAsync(pipe, cancellationToken);
                pipe = null;
            }
            catch (OperationCanceledException)
            {
                pipe?.Dispose();
                break;
            }
            catch (Exception ex)
            {
                pipe?.Dispose();
                DesktopLog.Write($"设置管道监听失败: {ex.GetType().Name} {ex.Message}");
                try { await Task.Delay(500, cancellationToken); }
                catch (OperationCanceledException) { break; }
            }
        }
    }

    private async Task HandleAsync(NamedPipeServerStream pipe, CancellationToken cancellationToken)
    {
        using (pipe)
        {
            try
            {
                var request = await ReadMessageAsync<PipeRequest>(pipe, cancellationToken);
                var response = _host.Request(
                    string.IsNullOrWhiteSpace(request.Method) ? "GET" : request.Method,
                    string.IsNullOrWhiteSpace(request.Path) ? "/health" : request.Path,
                    request.Body,
                    request.Headers);

                await WriteMessageAsync(pipe, response, cancellationToken);
            }
            catch (Exception ex)
            {
                var error = JsonSerializer.Serialize(new
                {
                    status = 500,
                    body = JsonSerializer.Serialize(new { error = ex.Message }, Json),
                    contentType = "application/json"
                }, Json);

                try { await WriteMessageAsync(pipe, error, cancellationToken); }
                catch { /* 客户端已经断开 */ }
            }
        }
    }

    private static async Task<T> ReadMessageAsync<T>(Stream stream, CancellationToken cancellationToken)
    {
        var header = new byte[4];
        await ReadExactAsync(stream, header, cancellationToken);
        var length = BitConverter.ToInt32(header, 0);
        if (length <= 0 || length > MaxMessageBytes)
            throw new InvalidDataException("invalid IPC message length");

        var payload = new byte[length];
        await ReadExactAsync(stream, payload, cancellationToken);
        return JsonSerializer.Deserialize<T>(payload, Json)
               ?? throw new InvalidDataException("empty IPC message");
    }

    private static async Task WriteMessageAsync(Stream stream, string message, CancellationToken cancellationToken)
    {
        var payload = Encoding.UTF8.GetBytes(message ?? "");
        if (payload.Length > MaxMessageBytes) throw new InvalidDataException("IPC message too large");

        var header = BitConverter.GetBytes(payload.Length);
        await stream.WriteAsync(header, cancellationToken);
        await stream.WriteAsync(payload, cancellationToken);
        await stream.FlushAsync(cancellationToken);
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

    public void Dispose()
    {
        try { _cts.Cancel(); } catch { }
        try { _loop?.Wait(TimeSpan.FromSeconds(1)); } catch { }
        _cts.Dispose();
    }

    private sealed class PipeRequest
    {
        public string? Method { get; set; }
        public string? Path { get; set; }
        public string? Body { get; set; }
        public string? Headers { get; set; }
    }
}
