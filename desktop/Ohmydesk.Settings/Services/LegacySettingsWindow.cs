using System.Runtime.InteropServices;
using System.Text.Json;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using Microsoft.Web.WebView2.Core;
using WinRT;

namespace Ohmydesk.Settings.Services;

[ComImport]
[Guid("912b34a7-d10b-49c4-af18-7cb7e604e01a")]
[InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
internal interface ICoreWebView2Interop
{
    void AddHostObjectToScript([In] string name, [In] ref object obj);
}

/// <summary>
/// 旧版 WebView 设置的独立窗口。初始化流程与旧 AdvancedPage 保持一致，
/// 通过 mypageBridge 把请求转给桌面宿主。
/// </summary>
public sealed class LegacySettingsWindow : Window
{
    private static readonly List<LegacySettingsWindow> OpenWindows = new();

    private readonly WebView2 _view = new();
    private readonly TextBlock _status = new() { FontSize = 12, Opacity = 0.7, Margin = new Thickness(12, 6, 12, 6) };
    private bool _initialized;

    public static void Open()
    {
        var window = new LegacySettingsWindow();
        OpenWindows.Add(window);
        window.Closed += (_, _) => OpenWindows.Remove(window);
        window.Activate();
    }

    private LegacySettingsWindow()
    {
        Title = "Ohmydesk · 旧版设置";
        var grid = new Grid();
        grid.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });
        grid.RowDefinitions.Add(new RowDefinition { Height = new GridLength(1, GridUnitType.Star) });
        _status.Text = "正在加载旧版设置…";
        grid.Children.Add(_status);
        Grid.SetRow(_view, 1);
        grid.Children.Add(_view);
        Content = grid;
        AppWindow.Resize(new Windows.Graphics.SizeInt32(980, 760));
        _ = InitializeAsync();
    }

    private async Task InitializeAsync()
    {
        if (_initialized) return;
        _initialized = true;
        var stage = "准备";
        try
        {
            var staticRoot = Path.Combine(AppContext.BaseDirectory, "static");
            if (!File.Exists(Path.Combine(staticRoot, "index.html")))
                throw new DirectoryNotFoundException("找不到 static/index.html " + staticRoot);

            var userDataFolder = Path.Combine(
                Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                "MypageDesktop", "WebView2.Settings");
            Directory.CreateDirectory(userDataFolder);
            Environment.SetEnvironmentVariable("WEBVIEW2_USER_DATA_FOLDER", userDataFolder);

            stage = "初始化 WebView2";
            await _view.EnsureCoreWebView2Async();
            var core = _view.CoreWebView2;
            core.Settings.AreDefaultContextMenusEnabled = false;
            core.Settings.AreDevToolsEnabled = true;
            core.Settings.IsStatusBarEnabled = false;
            core.SetVirtualHostNameToFolderMapping(
                "mypage.local", staticRoot, CoreWebView2HostResourceAccessKind.Allow);

            // WinUI 3 的 WinRT 投影在 AddHostObjectToScript 上会返回 0x8007139F，
            // 走原生 ICoreWebView2Interop 才能把 .NET 对象注册成 IDispatch。
            stage = "注册设置桥";
            var bridge = new SettingsWebBridge(App.Host);
            object bridgeObject = bridge;
            core.As<ICoreWebView2Interop>().AddHostObjectToScript("mypageBridge", ref bridgeObject);

            stage = "注入启动脚本";
            var version = await App.GetVersionAsync();
            var bootstrap = JsonSerializer.Serialize(new
            {
                embedded = true,
                native = true,
                standalone = true,
                desktopOverlay = false,
                settingsWindow = true,
                hitTest = false,
                transparent = false,
                version
            });
            await core.AddScriptToExecuteOnDocumentCreatedAsync($"window.__MYPAGE_NATIVE__ = {bootstrap};");

            var bridgePath = Path.Combine(staticRoot, "js", "native-bridge.js");
            if (File.Exists(bridgePath))
                await core.AddScriptToExecuteOnDocumentCreatedAsync(await File.ReadAllTextAsync(bridgePath));
            await core.AddScriptToExecuteOnDocumentCreatedAsync(BuildEmbedScript());

            core.NewWindowRequested += (sender, args) =>
            {
                args.Handled = true;
                if (Uri.TryCreate(args.Uri, UriKind.Absolute, out var uri) &&
                    (uri.Scheme == Uri.UriSchemeHttp || uri.Scheme == Uri.UriSchemeHttps))
                {
                    _ = Windows.System.Launcher.LaunchUriAsync(uri);
                }
            };
            core.NavigationCompleted += (_, args) =>
                _status.Text = args.IsSuccess ? "旧版设置已加载" : "加载失败 " + args.WebErrorStatus;
            core.ProcessFailed += (_, args) => _status.Text = "设置页进程异常 " + args.ProcessFailedKind;

            core.Navigate("https://mypage.local/index.html#edit");
        }
        catch (Exception ex)
        {
            _initialized = false;
            _status.Text = "旧版设置加载失败 " + ex.Message;
            try
            {
                var logDir = Path.Combine(
                    Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "MypageDesktop");
                Directory.CreateDirectory(logDir);
                await File.AppendAllTextAsync(
                    Path.Combine(logDir, "settings-webview.log"),
                    $"[{DateTime.Now:O}] stage={stage} {ex}\r\n");
            }
            catch
            {
                // 日志失败不要覆盖原始错误。
            }
        }
    }

    private static string BuildEmbedScript()
    {
        const string css = """
            html,body{background:#101214!important;overflow:hidden!important}
            .app,#pageBg,#pageBgVideo,#pageBgScene{display:none!important}
            .editor.settings-window,.editor.settings-window.open{position:fixed!important;top:0!important;right:0!important;bottom:0!important;left:0!important;width:100%!important;height:100%!important;max-height:none!important;border:0!important;border-radius:0!important;box-shadow:none!important;transform:none!important;opacity:1!important;visibility:visible!important;backdrop-filter:none!important;-webkit-backdrop-filter:none!important}
            .settings-window .editor-head{display:none!important}
            .settings-window .editor-foot{display:none!important}
            .settings-window .editor-body{padding:18px!important;height:calc(100vh - 42px)!important;max-height:none!important}
            .settings-window .tabs{height:42px!important}
            """;
        var cssJson = JsonSerializer.Serialize(css);
        return $$"""
            (() => {
              const css = {{cssJson}};
              const apply = () => {
                if (document.getElementById('ohm-settings-embed-style')) return;
                const style = document.createElement('style');
                style.id = 'ohm-settings-embed-style';
                style.textContent = css;
                (document.head || document.documentElement).appendChild(style);
              };
              if (document.head) apply();
              else document.addEventListener('DOMContentLoaded', apply, { once: true });
            })();
            """;
    }
}
