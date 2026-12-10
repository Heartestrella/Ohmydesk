using System.Runtime.InteropServices;
using System.Text.Json;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using Microsoft.Web.WebView2.Core;
using Ohmydesk.Settings.Services;
using WinRT;

namespace Ohmydesk.Settings.Pages;

[ComImport]
[Guid("912b34a7-d10b-49c4-af18-7cb7e604e01a")]
[InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
internal interface ICoreWebView2Interop
{
    void AddHostObjectToScript([In] string name, [In] ref object obj);
}

public sealed partial class AdvancedPage : Page
{
    private bool _initialized;

    public AdvancedPage()
    {
        InitializeComponent();
    }

    private async void LoadWebView_Click(object sender, RoutedEventArgs e)
    {
        View.Visibility = Visibility.Visible;
        PlaceholderText.Visibility = Visibility.Collapsed;
        LoadingRing.Visibility = Visibility.Visible;
        LoadingRing.IsActive = true;
        StatusText.Text = "正在加载旧版 WebView 设置";
        await InitializeAsync();
    }

    private async void ReloadOverlay_Click(object sender, RoutedEventArgs e)
    {
        try
        {
            await App.Host.PostJsonAsync("/desktop/reload");
            StatusText.Text = "已请求重载桌面";
        }
        catch (Exception ex)
        {
            StatusText.Text = "重载失败 " + ex.Message;
        }
    }

    private async void ToggleOverlay_Click(object sender, RoutedEventArgs e)
    {
        try
        {
            await App.Host.PostJsonAsync("/desktop/toggle");
            StatusText.Text = "已切换桌面显示状态";
        }
        catch (Exception ex)
        {
            StatusText.Text = "切换失败 " + ex.Message;
        }
    }

    private async void ToggleLayer_Click(object sender, RoutedEventArgs e)
    {
        try
        {
            var status = await App.Host.GetJsonAsync("/desktop/status");
            var current = ConfigDraft.Text(status["layer"], "floating");
            var next = current switch
            {
                "wallpaper" => "desktop",
                "desktop" => "floating",
                _ => "wallpaper"
            };
            await App.Host.PostJsonAsync("/desktop/layer", $"{{\"layer\":\"{next}\"}}");
            StatusText.Text = "桌面层级已切换为 " + next;
        }
        catch (Exception ex)
        {
            StatusText.Text = "切换层级失败 " + ex.Message;
        }
    }

    private async void ExitHost_Click(object sender, RoutedEventArgs e)
    {
        var dialog = new ContentDialog
        {
            XamlRoot = XamlRoot,
            Title = "退出桌面宿主",
            Content = "退出后桌面组件会消失 直到下次启动 确定继续吗",
            PrimaryButtonText = "退出",
            CloseButtonText = "取消",
            DefaultButton = ContentDialogButton.Close
        };
        if (await dialog.ShowAsync() != ContentDialogResult.Primary) return;

        try
        {
            await App.Host.PostJsonAsync("/app/exit");
            StatusText.Text = "已请求退出桌面宿主";
        }
        catch (Exception ex)
        {
            StatusText.Text = "退出失败 " + ex.Message;
        }
    }

    private async Task InitializeAsync()
    {
        if (_initialized)
        {
            LoadingRing.IsActive = false;
            LoadingRing.Visibility = Visibility.Collapsed;
            return;
        }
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
            StatusText.Text = "正在初始化 WebView2 运行时";
            await View.EnsureCoreWebView2Async();

            var core = View.CoreWebView2;
            core.Settings.AreDefaultContextMenusEnabled = false;
            core.Settings.AreDevToolsEnabled = true;
            core.Settings.IsStatusBarEnabled = false;
            core.SetVirtualHostNameToFolderMapping(
                "mypage.local", staticRoot, CoreWebView2HostResourceAccessKind.Allow);

            // WinUI 3 的 WinRT 投影在 AddHostObjectToScript 上会返回 0x8007139F，
            // 走原生 ICoreWebView2Interop 才能把 .NET 对象注册成 IDispatch。
            stage = "注册设置桥";
            StatusText.Text = "正在注册设置桥";
            var bridge = new SettingsWebBridge(App.Host);
            object bridgeObject = bridge;
            core.As<ICoreWebView2Interop>().AddHostObjectToScript("mypageBridge", ref bridgeObject);

            stage = "注入启动脚本";
            StatusText.Text = "正在注入启动脚本";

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
            await core.AddScriptToExecuteOnDocumentCreatedAsync(
                $"window.__MYPAGE_NATIVE__ = {bootstrap};");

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
            {
                LoadingRing.IsActive = false;
                LoadingRing.Visibility = Visibility.Collapsed;
                if (!args.IsSuccess)
                {
                    ErrorText.Text = "设置页加载失败 " + args.WebErrorStatus;
                    ErrorText.Visibility = Visibility.Visible;
                }
                else
                {
                    StatusText.Text = "旧版 WebView 设置已加载";
                }
            };

            core.ProcessFailed += (_, args) =>
            {
                ErrorText.Text = "设置页进程异常 " + args.ProcessFailedKind;
                ErrorText.Visibility = Visibility.Visible;
            };

            core.Navigate("https://mypage.local/index.html#edit");
        }
        catch (Exception ex)
        {
            LoadingRing.IsActive = false;
            LoadingRing.Visibility = Visibility.Collapsed;
            try
            {
                var logDir = Path.Combine(
                    Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                    "MypageDesktop");
                Directory.CreateDirectory(logDir);
                await File.AppendAllTextAsync(
                    Path.Combine(logDir, "settings-webview.log"),
                    $"[{DateTime.Now:O}] stage={stage} {ex}\r\n");
            }
            catch
            {
                // 日志失败不要覆盖原始错误。
            }

            StatusText.Text = "旧版 WebView 设置加载失败 可以重试";
            ErrorText.Text = "旧版 WebView 设置加载失败 可以重试";
            ErrorText.Visibility = Visibility.Visible;
            _initialized = false;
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

              const map = {
                '。': ' ', '，': ' ', '、': ' ', '；': ' ', '：': ' ',
                '！': '!', '？': '?', '（': '(', '）': ')', '【': '[', '】': ']',
                '《': '"', '》': '"', '“': '"', '”': '"', '‘': "'", '’': "'",
                '…': '...', '—': '-', '～': '~', '·': ' '
              };
              const pattern = new RegExp('[' + Object.keys(map).join('') + ']', 'g');
              const skip = 'script,style,textarea,input,code,pre,.mono,.code-editor';
              const clean = (text) => {
                if (!text || !pattern.test(text)) return text;
                pattern.lastIndex = 0;
                return text.replace(pattern, (ch) => map[ch]).replace(/[ \t]{2,}/g, ' ');
              };
              const cleanNode = (node) => {
                if (node.nodeType === Node.TEXT_NODE) {
                  const parent = node.parentElement;
                  if (!parent || parent.closest(skip)) return;
                  const next = clean(node.nodeValue);
                  if (next !== node.nodeValue) node.nodeValue = next;
                  return;
                }
                if (node.nodeType !== Node.ELEMENT_NODE) return;
                const el = node;
                if (el.closest(skip)) return;
                for (const name of ['title', 'placeholder', 'aria-label']) {
                  const value = el.getAttribute(name);
                  if (value) {
                    const next = clean(value);
                    if (next !== value) el.setAttribute(name, next);
                  }
                }
                const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
                while (walker.nextNode()) cleanNode(walker.currentNode);
              };
              const boot = () => {
                cleanNode(document.body);
                new MutationObserver((records) => {
                  for (const record of records) {
                    if (record.type === 'characterData') cleanNode(record.target);
                    else if (record.type === 'attributes') cleanNode(record.target);
                    else for (const node of record.addedNodes) cleanNode(node);
                  }
                }).observe(document.body, {
                  childList: true, subtree: true, characterData: true,
                  attributes: true, attributeFilter: ['title', 'placeholder', 'aria-label']
                });
              };
              if (document.body) boot();
              else document.addEventListener('DOMContentLoaded', boot, { once: true });
            })();
            """;
    }
}
