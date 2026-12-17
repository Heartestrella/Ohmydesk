using System.Runtime.InteropServices;

namespace Ohmydesk.Desktop.Hosting;

/// <summary>
/// 暴露给 WebView2 的宿主对象。页面不再通过 localhost HTTP 调主进程：
/// fetch 被 native-bridge.js 改写后，GET/POST 直接进入这里，再由 TestServer
/// 在同一个进程内完成路由。方法保持同步返回，避免 COM 对 Task 的封送差异。
/// </summary>
[ComVisible(true)]
[ClassInterface(ClassInterfaceType.AutoDual)]
public sealed class NativeHostBridge
{
    private readonly NativeHostService _host;

    public NativeHostBridge(NativeHostService host)
    {
        _host = host;
    }

    public string Request(string method, string path, string? body, string? headersJson)
        => _host.Request(method, path, body, headersJson);

    public string Version() => NativeHostService.Version;
}
