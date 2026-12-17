using System.Text.Json;
using System.Windows;
using Microsoft.Web.WebView2.Core;
using MessageBox = System.Windows.MessageBox;
using Ohmydesk.Desktop.Hosting;
using Ohmydesk.Desktop.Native;

namespace Ohmydesk.Desktop.Views;

/// <summary>
/// 内置设置窗口：不另起进程，直接在宿主里再开一个 WebView2，
/// 加载 static/index.html#edit，通过 ohmydeskBridge 读写配置。
///
/// 页面本身是壁纸覆盖层用的同一份前端，这里只把它裁成"只有设置面板"的样子：
/// 隐藏壁纸和工具栏，保留顶栏、分类页签、滚动区和保存按钮。
/// </summary>
public partial class ControlPanelWindow : Window
{
    private readonly NativeHostService _host;

    public ControlPanelWindow(NativeHostService host)
    {
        _host = host;
        InitializeComponent();
        Loaded += OnLoaded;
    }

    private async void OnLoaded(object sender, RoutedEventArgs e)
    {
        try
        {
            var environment = await WebViewEnvironment.GetAsync();
            await View.EnsureCoreWebView2Async(environment);

            var core = View.CoreWebView2;
            core.Settings.AreDefaultContextMenusEnabled = false;
            core.Settings.IsStatusBarEnabled = false;
            core.Settings.IsSwipeNavigationEnabled = false;
            // 只有显式开了调试端口才允许 F12，避免正式版设置窗被打开 DevTools。
            core.Settings.AreDevToolsEnabled =
                !string.IsNullOrWhiteSpace(Environment.GetEnvironmentVariable("OHMYDESK_WEBVIEW_DEBUG_PORT"));

            await WebViewHostSetup.PrepareAsync(core, _host);
            await core.AddScriptToExecuteOnDocumentCreatedAsync(
                _host.BuildBootstrapScript(false, transparent: false, settingsWindow: true));
            await core.AddScriptToExecuteOnDocumentCreatedAsync(EmbedStyleScript);

            core.NewWindowRequested += (_, args) =>
            {
                args.Handled = true;
                try { ShellLauncher.OpenUrl(args.Uri); }
                catch { /* 非 http(s) 或系统拒绝时忽略 */ }
            };

            core.ProcessFailed += (_, args) =>
            {
                DesktopLog.Write($"settings webview process failed: {args.ProcessFailedKind} {args.Reason}");
                if (args.ProcessFailedKind is CoreWebView2ProcessFailedKind.RenderProcessExited
                    or CoreWebView2ProcessFailedKind.RenderProcessUnresponsive)
                {
                    Dispatcher.BeginInvoke(new Action(() =>
                    {
                        try { View.CoreWebView2?.Reload(); } catch { /* 正在关闭 */ }
                    }));
                }
            };

            core.NavigationCompleted += (_, args) =>
            {
                if (!args.IsSuccess)
                    DesktopLog.Write($"settings navigation failed: {args.WebErrorStatus}");
            };

            View.Source = new Uri(WebViewHostSetup.IndexUrl + "#edit");
            DesktopLog.Write("settings window opened (built-in webview)");
        }
        catch (Exception ex)
        {
            MessageBox.Show($"设置窗口初始化失败：{ex.Message}\n\n请确认已安装 Microsoft Edge WebView2 Runtime。",
                "Ohmydesk", MessageBoxButton.OK, MessageBoxImage.Error);
        }
    }

    protected override void OnClosed(EventArgs e)
    {
        try { View.Dispose(); } catch { }
        base.OnClosed(e);
    }

    /// <summary>
    /// 把设置面板铺满窗口。页面原本是壁纸上的浮层（右上角 440px 卡片），
    /// 这里只保留面板本身；关闭按钮也藏掉，避免点了之后变成一个空白页。
    ///
    /// 页面 JS 装配出 .settings-shell（WinUI3 式顶栏 + 分类导航 + 设置行）后，
    /// 布局交给 settings-window.css；这里的 :not(.settings-shell) 规则只是
    /// 装配完成前那一瞬间的兜底。颜色全部走页面自己的主题变量。
    /// </summary>
    private static string EmbedStyleScript
    {
        get
        {
            const string css = """
                html,body{overflow:hidden!important;background:var(--color-bg,#101214)!important}
                .app,#pageBg,#pageBgVideo,#pageBgScene{display:none!important}
                .editor.settings-window,.editor.settings-window.open{position:fixed!important;inset:0!important;width:100%!important;height:100%!important;max-height:none!important;margin:0!important;border:0!important;border-radius:0!important;box-shadow:none!important;transform:none!important;opacity:1!important;visibility:visible!important;background:var(--color-popover,#16181c)!important;animation:none!important;display:flex!important;flex-direction:column!important;backdrop-filter:none!important;-webkit-backdrop-filter:none!important}
                .settings-window #editorClose,.settings-window .editor-scroll-tools{display:none!important}
                .settings-window:not(.settings-shell) .editor-head{flex:0 0 auto!important;padding:14px 18px 10px!important;border-bottom:0!important}
                .settings-window:not(.settings-shell) .tabs{flex:0 0 auto!important;padding:0 12px!important}
                .settings-window:not(.settings-shell) .editor-body{flex:1 1 auto!important;height:auto!important;max-height:none!important;overflow:auto!important;padding:16px 18px 24px!important}
                .settings-window:not(.settings-shell) .editor-foot{flex:0 0 auto!important;padding:12px 18px!important;border-top:1px solid var(--color-border,#2a2d33)!important}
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
}