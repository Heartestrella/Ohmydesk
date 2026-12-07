using System.IO;
using System.Runtime.InteropServices;
using System.Text.Json;
using System.Windows.Threading;
using Microsoft.Web.WebView2.Core;
using Mypage.Desktop.Hosting;
using Mypage.Desktop.Native;

namespace Mypage.Desktop.Views;

/// <summary>
/// 原生桌面宿主：窗口用 CreateWindowEx 直接建，父窗口 / WS_EX_NOREDIRECTIONBITMAP 都在
/// 创建期决定（NRB 只能在创建期给，WPF/WinForms 的 Form 都没法补）。
/// 渲染不走 WPF WebView2 控件，而是 CoreWebView2Controller 直接挂在自建 HWND 上，
/// 和 Wallpaper Engine 的 CEF 宿主是同一层做法。
/// </summary>
internal sealed class NativeDesktopShell : IDesktopOverlay
{
    private const string ClassName = "MypageDesktop.Surface";

    private const int WS_POPUP = unchecked((int)0x80000000);
    private const int WS_CHILD = 0x40000000;
    private const int WS_VISIBLE = 0x10000000;
    private const int WS_CLIPSIBLINGS = 0x04000000;
    private const int WS_CLIPCHILDREN = 0x02000000;
    private const int WS_EX_LAYERED = 0x00080000;
    private const int WS_EX_NOREDIRECTIONBITMAP = 0x00200000;
    private const int WS_EX_NOACTIVATE = 0x08000000;
    private const int WS_EX_TOOLWINDOW = 0x00000080;

    private static readonly Win32.WndProc StaticProc = WndProcEntry;
    private static readonly Dictionary<IntPtr, NativeDesktopShell> Instances = new();
    private static bool _classRegistered;

    private readonly NativeHostService _host;
    private readonly DesktopLayer _layer;
    private readonly DispatcherTimer _watchdog;
    private readonly List<System.Windows.Rect> _hitRegions = new();

    private IntPtr _hwnd;
    private IntPtr _parent;
    private DesktopHost.NativeMode _mode;
    private bool _noRedirectionBitmap;
    private CoreWebView2Controller? _controller;
    private CoreWebView2? _core;
    private DesktopHotZone? _hotZone;
    private bool _closing;
    private bool _webViewReady;

    public event EventHandler? Lost;
    public event EventHandler? Closed;

    public DesktopLayer CurrentLayer { get; }

    public NativeDesktopShell(NativeHostService host, DesktopLayer layer)
    {
        _host = host;
        _layer = layer;
        CurrentLayer = layer;

        _watchdog = new DispatcherTimer(DispatcherPriority.Background) { Interval = TimeSpan.FromSeconds(1) };
        _watchdog.Tick += (_, _) => OnWatchdogTick();
        _watchdog.Start();
    }

    public void Show()
    {
        if (_hwnd == IntPtr.Zero) CreateHostWindow();
        if (_hwnd == IntPtr.Zero) return;

        Win32.SetWindowPos(_hwnd, IntPtr.Zero, 0, 0, 0, 0,
            Win32.SWP_NOMOVE | Win32.SWP_NOSIZE | Win32.SWP_NOACTIVATE |
            Win32.SWP_SHOWWINDOW | Win32.SWP_NOOWNERZORDER);

        _ = InitializeWebViewAsync();
    }

    public void ToggleForcedVisibility()
    {
        if (_hwnd == IntPtr.Zero) return;
        if (Win32.IsWindowVisible(_hwnd)) NativeMethods.ShowWindow(_hwnd, 0);
        else NativeMethods.ShowWindow(_hwnd, 5);
    }

    public void CloseForExit()
    {
        _closing = true;
        _watchdog.Stop();
        _hotZone?.Dispose();
        _hotZone = null;

        try { _controller?.Close(); } catch { }
        _controller = null;
        _core = null;

        if (_hwnd != IntPtr.Zero)
        {
            Instances.Remove(_hwnd);
            if (Win32.IsWindow(_hwnd)) Win32.DestroyWindow(_hwnd);
            _hwnd = IntPtr.Zero;
        }

        Closed?.Invoke(this, EventArgs.Empty);
    }

    private void CreateHostWindow()
    {
        if (!DesktopHost.IsShellAvailable()) return;

        var placement = DesktopHost.ResolveNativePlacement(_layer);
        if (placement.Mode == DesktopHost.NativeMode.Unavailable) return;

        _mode = placement.Mode;
        _parent = placement.Parent;
        _noRedirectionBitmap = placement.NoRedirectionBitmap;

        RegisterClassOnce();

        var (style, exStyle, parent) = placement.Mode switch
        {
            // 对齐 Wallpaper Engine 的宿主窗口：NOACTIVATE|NOREDIRECTIONBITMAP|LAYERED。
            // NRB 提供独立交换链，LAYERED 让 DWM 按 alpha 合成 WebView 的透明像素。
            DesktopHost.NativeMode.ProgmanChild => (
                WS_CHILD | WS_VISIBLE | WS_CLIPSIBLINGS | WS_CLIPCHILDREN,
                WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW |
                (_noRedirectionBitmap ? WS_EX_NOREDIRECTIONBITMAP | WS_EX_LAYERED : 0),
                _parent),
            DesktopHost.NativeMode.IconHostChild => (
                WS_CHILD | WS_VISIBLE | WS_CLIPSIBLINGS | WS_CLIPCHILDREN,
                WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW,
                _parent),
            DesktopHost.NativeMode.BehindIcons => (
                WS_POPUP | WS_VISIBLE,
                WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW,
                IntPtr.Zero),
            _ => (
                WS_CHILD | WS_VISIBLE | WS_CLIPSIBLINGS | WS_CLIPCHILDREN,
                WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW,
                _parent)
        };

        var bounds = GetVirtualBounds();
        var isTopLevel = placement.Mode == DesktopHost.NativeMode.BehindIcons;

        _hwnd = Win32.CreateWindowExW(exStyle, ClassName, "MypageDesktopSurface", style,
            isTopLevel ? bounds.X : 0, isTopLevel ? bounds.Y : 0,
            bounds.Width, bounds.Height, parent, IntPtr.Zero, IntPtr.Zero, IntPtr.Zero);

        if (_hwnd == IntPtr.Zero)
        {
            DesktopLog.Write($"native shell: CreateWindowEx failed err={Marshal.GetLastWin32Error()}");
            return;
        }

        Instances[_hwnd] = this;
        DesktopLog.Write($"native shell created 0x{_hwnd.ToInt64():X} mode={_mode} parent=0x{parent.ToInt64():X} nrb={_noRedirectionBitmap} ({placement.Reason})");

        DesktopHost.PlaceNative(_hwnd, _mode, _parent, _layer, initial: true);
    }

    private async Task InitializeWebViewAsync()
    {
        if (_webViewReady || _hwnd == IntPtr.Zero) return;
        _webViewReady = true;

        try
        {
            var environment = await WebViewEnvironment.GetAsync();
            _controller = await environment.CreateCoreWebView2ControllerAsync(_hwnd);

            _controller.DefaultBackgroundColor = System.Drawing.Color.Transparent;
            _controller.Bounds = new System.Drawing.Rectangle(0, 0, GetWidth(), GetHeight());

            _core = _controller.CoreWebView2;
            _core.Settings.AreDefaultContextMenusEnabled = false;
            _core.Settings.IsStatusBarEnabled = false;
            _core.Settings.AreDevToolsEnabled = true;
            _core.Settings.IsSwipeNavigationEnabled = false;

            _core.WebMessageReceived += OnWebMessageReceived;
            _core.ProcessFailed += (_, args) =>
            {
                DesktopLog.Write($"native shell webview failed: {args.ProcessFailedKind} {args.Reason}");
                if (args.ProcessFailedKind is CoreWebView2ProcessFailedKind.BrowserProcessExited)
                {
                    // 浏览器进程挂了：整窗重建（控制器已失效，留着只会白屏）。
                    Lost?.Invoke(this, EventArgs.Empty);
                    System.Windows.Application.Current?.Dispatcher.BeginInvoke(CloseForExit);
                }
            };

            // 默认加载完整 UI（侧边栏 / 标题栏 / 时间 / 组件网格），和 Wallpaper Engine
            // 播这个项目时的画面一致；desktop-overlay.css 会把 rail/titlebar 全隐藏，
            // 只有明确要"纯组件网格"时才加 desktop=1。
            var widgetsOnly = string.Equals(
                Environment.GetEnvironmentVariable("MYPAGE_DESKTOP_WIDGETS")?.Trim(), "1", StringComparison.Ordinal);

            await _core.AddScriptToExecuteOnDocumentCreatedAsync(_host.BuildBootstrapScript(widgetsOnly));
            if (widgetsOnly) await _core.AddScriptToExecuteOnDocumentCreatedAsync(BuildBackdropScript());
            _core.NavigationCompleted += async (_, args) =>
            {
                if (!args.IsSuccess) return;
                await InjectWallpaperBridgeAsync();
            };
            _core.Navigate(_host.BaseUrl + (widgetsOnly ? "?desktop=1" : ""));
            _controller.IsVisible = true;

            DesktopLog.Write($"native shell webview ready 0x{_hwnd.ToInt64():X} widgetsOnly={widgetsOnly} navigated={_host.BaseUrl}");
        }
        catch (Exception ex)
        {
            DesktopLog.Write($"native shell webview init failed: {ex.GetType().Name} {ex.Message}");
        }
    }

    /// <summary>不透明的桌面窗口需要自己铺系统壁纸，否则透明区域露出的是黑底。</summary>
    private string BuildBackdropScript()
    {
        string? wallpaper = null;
        try
        {
            using var key = Microsoft.Win32.Registry.CurrentUser.OpenSubKey(@"Control Panel\Desktop");
            var path = key?.GetValue("Wallpaper") as string;
            if (!string.IsNullOrWhiteSpace(path) && File.Exists(path)) wallpaper = path;
        }
        catch
        {
            // 读不到就退回渐变色。
        }

        var url = wallpaper is null
            ? ""
            : $"{_host.BaseUrl}media-file?token={Uri.EscapeDataString(_host.Token)}&path={Uri.EscapeDataString(wallpaper)}";

        var css = url.Length > 0
            ? $"html,body{{background:transparent url('{url}') center center / cover no-repeat fixed !important;}}"
            : "html,body{background:radial-gradient(circle at 30% 20%, #14264a 0%, #081326 70%) !important;}";

        return $$"""
            (function () {
              var css = {{JsonSerializer.Serialize(css)}};
              function apply() {
                if (!document.head) return;
                if (document.getElementById('__mypage_backdrop')) return;
                var style = document.createElement('style');
                style.id = '__mypage_backdrop';
                style.textContent = css;
                document.head.appendChild(style);
              }
              if (document.head) apply();
              else document.addEventListener('DOMContentLoaded', apply);
            })();
            """;
    }

    private async Task InjectWallpaperBridgeAsync()
    {
        try
        {
            await _core!.ExecuteScriptAsync(BuildWallpaperBridgeScript());
        }
        catch (Exception ex)
        {
            DesktopLog.Write($"we bridge inject failed: {ex.GetType().Name} {ex.Message}");
        }
    }

    /// <summary>
    /// 和 Wallpaper Engine 播这个项目时完全同一条路径：先挂 wallpaper.css 把页面切成
    /// 壁纸版（隐藏标题栏/状态栏，保留侧栏和组件网格），再跑 wallpaper-bridge.js
    /// 接管媒体条、大歌词和快捷方式；属性里给的是本机内嵌服务，桥接层直接读 SMTC，
    /// 这样没有 WE 也能出同一套歌词界面。
    /// </summary>
    private string BuildWallpaperBridgeScript()
    {
        var baseUrl = _host.BaseUrl.TrimEnd('/');
        var token = _host.Token;
        return $$"""
            (function () {
              var base = {{JsonSerializer.Serialize(baseUrl)}};
              var token = {{JsonSerializer.Serialize(token)}};

              if (!document.getElementById('we-wallpaper-css')) {
                var link = document.createElement('link');
                link.id = 'we-wallpaper-css';
                link.rel = 'stylesheet';
                link.href = base + '/we/wallpaper.css';
                document.head.appendChild(link);
              }

              function boot() {
                if (!window.wallpaperPropertyListener) return false;
                window.wallpaperPropertyListener.applyUserProperties({
                  shortcutsurl: { value: base },
                  shortcutstoken: { value: token },
                  showclock: { value: true },
                  showwidgets: { value: true },
                  showstatus: { value: true },
                  nowplaying: { value: true },
                  lyricsindependent: { value: true },
                  lyricsambient: { value: true },
                  lyricsambientseconds: { value: 10 },
                  shortcuts: { value: true }
                });
                return true;
              }

              if (window.__mypageWeBooted) { boot(); return; }
              if (boot()) { window.__mypageWeBooted = true; return; }

              var script = document.createElement('script');
              script.src = base + '/we/wallpaper-bridge.js';
              script.onload = function () { window.__mypageWeBooted = true; boot(); };
              script.onerror = function () { console.warn('[mypage] we bridge load failed'); };
              document.head.appendChild(script);
            })();
            """;
    }

    private void OnWebMessageReceived(object? sender, CoreWebView2WebMessageReceivedEventArgs e)
    {
        try
        {
            using var doc = JsonDocument.Parse(e.WebMessageAsJson);
            var root = doc.RootElement;
            if (!root.TryGetProperty("type", out var typeElement)) return;

            var kind = typeElement.GetString();
            if (kind == "mypage.capture")
            {
                var active = root.TryGetProperty("active", out var v) && v.ValueKind == JsonValueKind.True;
                _ = System.Windows.Application.Current.Dispatcher.BeginInvoke(() =>
                {
                    EnsureHotZone();
                    _hotZone?.SetForceHit(active);
                });
                return;
            }

            if (kind != "mypage.hit" || !root.TryGetProperty("rects", out var rects) ||
                rects.ValueKind != JsonValueKind.Array) return;

            var next = new List<System.Windows.Rect>();
            foreach (var item in rects.EnumerateArray())
            {
                if (!item.TryGetProperty("x", out var x) || !item.TryGetProperty("y", out var y) ||
                    !item.TryGetProperty("w", out var w) || !item.TryGetProperty("h", out var h)) continue;
                var rect = new System.Windows.Rect(x.GetDouble(), y.GetDouble(), w.GetDouble(), h.GetDouble());
                if (rect.Width >= 2 && rect.Height >= 2) next.Add(rect);
            }

            _ = System.Windows.Application.Current.Dispatcher.BeginInvoke(() =>
            {
                var changed = next.Count != _hitRegions.Count;
                _hitRegions.Clear();
                _hitRegions.AddRange(next);
                EnsureHotZone();
                if (changed) DesktopLog.Write($"native hit regions={_hitRegions.Count}");
            });
        }
        catch
        {
            // 页面消息格式异常时保留上一轮命中区域。
        }
    }

    private void EnsureHotZone()
    {
        _hotZone ??= new DesktopHotZone(ForwardMouseToWebView);
        if (!_hotZone.EnsureCreated()) return;

        var dpi = GetDpiScale();
        _hotZone.UpdateRegions(_hitRegions, dpi, dpi);
    }

    private double GetDpiScale()
    {
        try
        {
            return NativeMethods.GetDpiForWindow(_hwnd) / 96.0;
        }
        catch
        {
            return 1.0;
        }
    }

    private static System.Drawing.Rectangle GetVirtualBounds()
    {
        var screen = System.Windows.Forms.SystemInformation.VirtualScreen;
        return screen.Width > 0 && screen.Height > 0
            ? screen
            : new System.Drawing.Rectangle(0, 0, 1920, 1080);
    }

    private int GetWidth() => GetVirtualBounds().Width;

    private int GetHeight() => GetVirtualBounds().Height;

    private bool ForwardMouseToWebView(int msg, IntPtr wParam, IntPtr lParam)
    {
        if (_hwnd == IntPtr.Zero) return false;

        var target = FindChromeChild(_hwnd);
        if (target == IntPtr.Zero) return false;

        var value = lParam.ToInt64();
        var point = new Win32.POINT
        {
            X = unchecked((short)(value & 0xFFFF)),
            Y = unchecked((short)((value >> 16) & 0xFFFF))
        };
        if (msg != Win32.WM_MOUSEWHEEL && msg != Win32.WM_MOUSEHWHEEL)
            Win32.ScreenToClient(_hwnd, ref point);

        var packed = new IntPtr((point.Y << 16) | (point.X & 0xFFFF));
        return Win32.PostMessageW(target, (uint)msg, wParam, packed);
    }

    private static IntPtr FindChromeChild(IntPtr parent)
    {
        var child = Win32.FindWindowEx(parent, IntPtr.Zero, null, null);
        while (child != IntPtr.Zero)
        {
            if (Win32.GetClassName(child).StartsWith("Chrome_WidgetWin", StringComparison.Ordinal))
                return child;

            var nested = FindChromeChild(child);
            if (nested != IntPtr.Zero) return nested;

            child = Win32.FindWindowEx(parent, child, null, null);
        }

        return IntPtr.Zero;
    }

    private void OnWatchdogTick()
    {
        if (_closing) return;

        if (_hwnd == IntPtr.Zero)
        {
            if (DesktopHost.IsShellAvailable()) Show();
            return;
        }

        if (!Win32.IsWindow(_hwnd))
        {
            DesktopLog.Write("native shell window gone, rebuilding");
            _hwnd = IntPtr.Zero;
            _controller = null;
            _core = null;
            _webViewReady = false;
            Show();
            return;
        }

        DesktopHost.PlaceNative(_hwnd, _mode, _parent, _layer);

        if (_controller is not null)
        {
            var width = GetWidth();
            var height = GetHeight();
            if (_controller.Bounds.Width != width || _controller.Bounds.Height != height)
                _controller.Bounds = new System.Drawing.Rectangle(0, 0, width, height);
        }
    }

    private static void RegisterClassOnce()
    {
        if (_classRegistered) return;

        var wc = new Win32.WNDCLASSEX
        {
            cbSize = Marshal.SizeOf<Win32.WNDCLASSEX>(),
            lpfnWndProc = Marshal.GetFunctionPointerForDelegate(StaticProc),
            hInstance = Marshal.GetHINSTANCE(typeof(NativeDesktopShell).Module),
            lpszClassName = ClassName,
            hbrBackground = IntPtr.Zero
        };

        Win32.RegisterClassExW(ref wc);
        _classRegistered = true;
    }

    private static IntPtr WndProcEntry(IntPtr hwnd, int msg, IntPtr wParam, IntPtr lParam)
    {
        if (Instances.TryGetValue(hwnd, out var self))
            return self.OnMessage(msg, wParam, lParam);

        return Win32.DefWindowProcW(hwnd, msg, wParam, lParam);
    }

    private IntPtr OnMessage(int msg, IntPtr wParam, IntPtr lParam)
    {
        switch (msg)
        {
            case 0x0014: // WM_ERASEBKGND：不要擦，避免闪黑
                return new IntPtr(1);
            case 0x0084: // WM_NCHITTEST：整层只做显示，点击交给热区/桌面
                return new IntPtr(Win32.HTTRANSPARENT);
            default:
                return Win32.DefWindowProcW(_hwnd, msg, wParam, lParam);
        }
    }
}

internal interface IDesktopOverlay
{
    void Show();
    void ToggleForcedVisibility();
    void CloseForExit();
    DesktopLayer CurrentLayer { get; }
    event EventHandler? Lost;
    event EventHandler? Closed;
}

internal static class NativeMethods
{
    [DllImport("user32.dll")]
    public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);

    [DllImport("user32.dll")]
    public static extern uint GetDpiForWindow(IntPtr hWnd);
}
