using System.IO;
using System.Text;
using Microsoft.Web.WebView2.Core;
using Ohmydesk.Desktop.Hosting;

namespace Ohmydesk.Desktop.Views;

/// <summary>
/// WebView2 的页面装载约定：静态资源走虚拟主机，业务请求走 host object，
/// 图片/媒体等二进制响应由 WebResourceRequested 在进程内转发。
/// 整个页面不监听 localhost 端口。
/// </summary>
internal static class WebViewHostSetup
{
    public const string HostName = "ohmydesk.local";
    public const string Origin = "https://" + HostName;
    public const string IndexUrl = Origin + "/index.html";

    private static readonly string[] BinaryPaths =
    {
        "/media/",
        "/media-file",
        "/icon/",
        "/wallpaper-cover",
        "/wallpaper-media",
        // /convert 必须是前缀：转换插件用 XHR + multipart 上传，无法走 host object 的文本桥。
        "/convert"
    };

    public static async Task PrepareAsync(CoreWebView2 core, NativeHostService host)
    {
        core.SetVirtualHostNameToFolderMapping(
            HostName, host.StaticRoot, CoreWebView2HostResourceAccessKind.Allow);

        core.AddHostObjectToScript("ohmydeskBridge", new NativeHostBridge(host));

        var bridgeScript = Path.Combine(host.StaticRoot, "js", "native-bridge.js");
        if (File.Exists(bridgeScript))
            await core.AddScriptToExecuteOnDocumentCreatedAsync(File.ReadAllText(bridgeScript, Encoding.UTF8));

        foreach (var path in BinaryPaths)
            core.AddWebResourceRequestedFilter(Origin + path + "*", CoreWebView2WebResourceContext.All);

        core.WebResourceRequested += async (_, args) =>
        {
            var uri = new Uri(args.Request.Uri);
            if (!string.Equals(uri.Host, HostName, StringComparison.OrdinalIgnoreCase)) return;
            if (!BinaryPaths.Any(path => uri.AbsolutePath.StartsWith(path, StringComparison.OrdinalIgnoreCase))) return;

            var deferral = args.GetDeferral();
            try
            {
                byte[]? body = null;
                if (args.Request.Content is not null)
                {
                    using var buffer = new MemoryStream();
                    using var input = args.Request.Content;
                    await input.CopyToAsync(buffer);
                    body = buffer.ToArray();
                }

                var (bytes, contentType, status) = await Task.Run(() =>
                    host.RequestBytes(args.Request.Method, uri.PathAndQuery, body, args.Request.Headers.GetHeader("Content-Type")));

                var stream = new MemoryStream(bytes, writable: false);
                args.Response = core.Environment.CreateWebResourceResponse(
                    stream, status, status is >= 200 and < 300 ? "OK" : "ERROR",
                    $"Content-Type: {contentType}\r\nCache-Control: no-store");
            }
            catch
            {
                // 读取失败时交给 WebView2 的默认 404，页面会显示正常的空资源。
            }
            finally
            {
                deferral.Complete();
            }
        };
    }

    public static string DesktopUrl() => IndexUrl + "?desktop=1";
}
