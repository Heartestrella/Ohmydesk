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
    private const int LWA_ALPHA = 0x00000002;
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
    private KeyboardForwarder? _keyboard;
    private DispatcherTimer? _keyboardGuard;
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

        _keyboardGuard = new DispatcherTimer(DispatcherPriority.Background) { Interval = TimeSpan.FromMilliseconds(150) };
        _keyboardGuard.Tick += (_, _) => OnKeyboardGuardTick();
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
        _keyboardGuard?.Stop();
        _keyboard?.Dispose();
        _keyboard = null;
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
            // WorkerWChild 也走 NRB+LAYERED：否则 WebView 的半透明像素会被
            // 窗口的白底按 straight-alpha 合成，45% 深色玻璃会变成浅灰。
            DesktopHost.NativeMode.WorkerWChild => (
                WS_CHILD | WS_VISIBLE | WS_CLIPSIBLINGS | WS_CLIPCHILDREN,
                WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW | WS_EX_NOREDIRECTIONBITMAP | WS_EX_LAYERED,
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

        // WorkerWChild 的 WS_EX_LAYERED 窗口如果没显式设置 layered 属性，DWM 会按
        // “白底 + straight alpha”合成 WebView 的半透明像素：45% 深色玻璃会被洗成浅灰、
        // 白字发灰。alpha=255 表示整窗不额外衰减，逐像素 alpha 交给 WebView 的交换链。
        // 必须放在 PlaceNative 之后：SetParent/SetWindowPos 会重置 layered 状态。
        if (_mode == DesktopHost.NativeMode.WorkerWChild && (exStyle & WS_EX_LAYERED) != 0)
        {
            if (!Win32.SetLayeredWindowAttributes(_hwnd, 0, 255, LWA_ALPHA))
                DesktopLog.Write($"native shell: SetLayeredWindowAttributes failed err={Marshal.GetLastWin32Error()}");
        }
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
            // 关闭默认菜单时，input/button/侧栏这些区域右键会“什么都不弹”。
            // 打开默认菜单后，输入框/链接直接走系统原版菜单；页面自己的
            // contextmenu 处理只接管非编辑区域，并允许 Shift+右键强制原版菜单。
            _core.Settings.AreDefaultContextMenusEnabled = true;
            _core.Settings.IsStatusBarEnabled = false;
            _core.Settings.AreDevToolsEnabled = true;
            _core.Settings.IsSwipeNavigationEnabled = false;

            _keyboard ??= new KeyboardForwarder();
            _keyboard.Key -= ForwardKeyToWebView;
            _keyboard.Key += ForwardKeyToWebView;
            _keyboard.Deactivated -= OnKeyboardDeactivated;
            _keyboard.Deactivated += OnKeyboardDeactivated;
            _keyboard.MouseDown -= OnGlobalMouseDown;
            _keyboard.MouseDown += OnGlobalMouseDown;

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

            // 壁纸层（ProgmanChild / WorkerWChild）都在图标层之下，点击会先被
            // DefView 接走；页面必须持续上报交互区域，由热区窗口转发。
            // WorkerWChild 是 Server 2022 等经典拓扑下唯一能正常合成的壁纸层。
            var hitTest = _layer == DesktopLayer.Wallpaper &&
                (_mode == DesktopHost.NativeMode.ProgmanChild ||
                 _mode == DesktopHost.NativeMode.WorkerWChild);
            // 真注入（Progman 子窗口）时背景交给 Wallpaper Engine 的壁纸层，
            // 页面只画 UI；hitTest 正好等价于这个模式。
            await _core.AddScriptToExecuteOnDocumentCreatedAsync(
                _host.BuildBootstrapScript(widgetsOnly, hitTest, weBackdrop: hitTest));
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
              // 可读性补丁必须排在 wallpaper.css 后面：WE 那份 .rail{display:flex!important}
              // 和半透明卡片会把深色主题的文字压没，后加载才能覆盖。
              if (!document.getElementById('mypage-readable-css')) {
                var readable = document.createElement('link');
                readable.id = 'mypage-readable-css';
                readable.rel = 'stylesheet';
                readable.href = base + '/css/wallpaper-readable.css?v=0.7.3';
                document.head.appendChild(readable);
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

              // 等首轮插件跑完再挂桥：桥一加载 applyProperties 会立刻 scheduleShortcuts(0)，
              // 正好撞上首屏的 shortcuts 请求，fetch 被 AbortController 打断，卡片上会留下
              // “companion 未连接：signal is aborted without reason”。
              // 现在扫描只扫桌面第一层 + 图标并行 GDI+，冷启动 ~1.2s，而且宿主启动时已在
              // 后台预热缓存；2.5s 接桥足够，不会再把大歌词等 WE 桥功能拖到 6s 后才出现。
              function loadBridge() {
                if (window.__mypageWeBooted) return;
                var script = document.createElement('script');
                script.src = base + '/we/wallpaper-bridge.js';
                script.onload = function () { window.__mypageWeBooted = true; boot(); };
                script.onerror = function () { console.warn('[mypage] we bridge load failed'); };
                document.head.appendChild(script);
              }

              setTimeout(loadBridge, 2500);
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

            if (kind == "mypage.keyboard")
            {
                var active = root.TryGetProperty("active", out var kv) && kv.ValueKind == JsonValueKind.True;
                _ = System.Windows.Application.Current.Dispatcher.BeginInvoke(() =>
                {
                    _keyboard?.SetActive(active);
                    if (active) _keyboardGuard?.Start(); else _keyboardGuard?.Stop();
                    DesktopLog.Write($"native keyboard {(active ? "armed" : "released")}");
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

    private void ForwardKeyToWebView(KeyStroke stroke)
    {
        var core = _core;
        if (core is null) return;

        var payload = JsonSerializer.Serialize(new
        {
            type = stroke.Type,
            key = stroke.Key,
            code = stroke.Code,
            windowsVirtualKeyCode = (int)stroke.VirtualKey,
            nativeVirtualKeyCode = (int)stroke.VirtualKey,
            modifiers = stroke.Modifiers,
            text = stroke.Text,
            unmodifiedText = stroke.Text,
            autoRepeat = stroke.AutoRepeat,
            location = stroke.Code.StartsWith("Numpad", StringComparison.Ordinal) ? 3 : 0,
            isKeypad = stroke.Code.StartsWith("Numpad", StringComparison.Ordinal)
        });

        try
        {
            _ = core.CallDevToolsProtocolMethodAsync("Input.dispatchKeyEvent", payload)
                .ContinueWith(t => DesktopLog.Write($"cdp key failed: {t.Exception?.GetBaseException().Message}"),
                    TaskContinuationOptions.OnlyOnFaulted);
        }
        catch (Exception ex)
        {
            DesktopLog.Write($"cdp key exception: {ex.GetType().Name} {ex.Message}");
        }
    }

    private void OnKeyboardDeactivated()
    {
        try
        {
            _ = _core?.ExecuteScriptAsync("window.__mypageKeyboardReset && window.__mypageKeyboardReset();");
        }
        catch
        {
            // 页面正在重建时忽略。
        }
    }

    /// <summary>
    /// 键盘钩子处于接管状态时每 150ms 检查一次：切到别的程序，或者鼠标按下
    /// 的位置不在任何上报的 UI 命中区里（点到桌面空白/图标），立刻释放，
    /// 防止页面虽然还留着 DOM 焦点、全局按键却被一直吞掉。
    /// </summary>
    private void OnKeyboardGuardTick()
    {
        if (_keyboard is null || !_keyboard.IsActive)
        {
            _keyboardGuard?.Stop();
            return;
        }

        if (!_keyboard.IsForegroundActive)
        {
            _keyboard.Release();
            _keyboardGuard?.Stop();
            return;
        }

        var down = (NativeMethods.GetAsyncKeyState(0x01) & 0x8000) != 0 ||
                   (NativeMethods.GetAsyncKeyState(0x02) & 0x8000) != 0;
        if (!down) return;
        if (CursorInsideRegions()) return;

        _keyboard.Release();
        _keyboardGuard?.Stop();
    }

    private void OnGlobalMouseDown(int screenX, int screenY)
    {
        if (_keyboard is null || !_keyboard.IsActive) return;
        if (CursorInsideRegions(screenX, screenY)) return;
        _keyboard.Release();
        _keyboardGuard?.Stop();
    }

    private bool CursorInsideRegions()
    {
        if (!NativeMethods.GetCursorPos(out var point)) return true;
        return CursorInsideRegions(point.X, point.Y);
    }

    private bool CursorInsideRegions(int screenX, int screenY)
    {
        if (_hitRegions.Count == 0) return false;

        var scale = GetDpiScale();
        if (scale <= 0) scale = 1;
        var x = screenX / scale;
        var y = screenY / scale;
        foreach (var rect in _hitRegions)
        {
            if (x >= rect.X - 4 && x <= rect.X + rect.Width + 4 &&
                y >= rect.Y - 4 && y <= rect.Y + rect.Height + 4)
                return true;
        }
        return false;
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

    private long _lastClickTicks;
    private int _lastClickX = -10000;
    private int _lastClickY = -10000;
    private int _clickCount;

    /// <summary>
    /// 把热区窗口收到的真实鼠标消息翻译成 CDP Input.dispatchMouseEvent 交给 WebView。
    ///
    /// 直接 PostMessage 给 WebView2 的 Chrome_WidgetWin 子窗口，Chromium 大多会丢弃
    /// （它只认自己消息循环里带着正确 capture 状态的输入），实测点击、拖拽、右键全无反应；
    /// 走 CDP 就是浏览器自己注入输入的那条通道，hover / 按下 / 拖动 / 右键菜单都和真鼠标一致。
    /// </summary>
    private bool ForwardMouseToWebView(int msg, IntPtr wParam, IntPtr lParam)
    {
        if (_core is null || _hwnd == IntPtr.Zero) return false;

        var value = lParam.ToInt64();
        var screenX = unchecked((short)(value & 0xFFFF));
        var screenY = unchecked((short)((value >> 16) & 0xFFFF));

        var scale = GetDpiScale();
        if (scale <= 0) scale = 1;
        var x = Math.Round(screenX / scale, 1);
        var y = Math.Round(screenY / scale, 1);

        var w = wParam.ToInt64();
        var buttons = 0;
        if ((w & 0x0001) != 0) buttons |= 1;  // MK_LBUTTON
        if ((w & 0x0002) != 0) buttons |= 2;  // MK_RBUTTON
        if ((w & 0x0010) != 0) buttons |= 4;  // MK_MBUTTON

        var modifiers = 0;
        var keys = System.Windows.Input.Keyboard.Modifiers;
        if ((keys & System.Windows.Input.ModifierKeys.Alt) != 0) modifiers |= 1;
        if ((keys & System.Windows.Input.ModifierKeys.Control) != 0) modifiers |= 2;
        if ((keys & System.Windows.Input.ModifierKeys.Windows) != 0) modifiers |= 4;
        if ((keys & System.Windows.Input.ModifierKeys.Shift) != 0) modifiers |= 8;

        string type;
        var button = "none";
        var clickCount = 0;
        var deltaY = 0.0;

        switch (msg)
        {
            case Win32.WM_MOUSEMOVE:
                type = "mouseMoved";
                break;

            case Win32.WM_LBUTTONDOWN:
                type = "mousePressed";
                button = "left";
                buttons |= 1;
                clickCount = NextClickCount(screenX, screenY);
                break;

            case Win32.WM_LBUTTONUP:
                type = "mouseReleased";
                button = "left";
                buttons &= ~1;
                clickCount = _clickCount;
                break;

            case Win32.WM_LBUTTONDBLCLK:
                type = "mousePressed";
                button = "left";
                buttons |= 1;
                clickCount = 2;
                break;

            case Win32.WM_RBUTTONDOWN:
                type = "mousePressed";
                button = "right";
                buttons |= 2;
                clickCount = 1;
                break;

            case Win32.WM_RBUTTONUP:
                type = "mouseReleased";
                button = "right";
                buttons &= ~2;
                clickCount = 1;
                break;

            case Win32.WM_MBUTTONDOWN:
                type = "mousePressed";
                button = "middle";
                buttons |= 4;
                clickCount = 1;
                break;

            case Win32.WM_MBUTTONUP:
                type = "mouseReleased";
                button = "middle";
                buttons &= ~4;
                clickCount = 1;
                break;

            case Win32.WM_MOUSEWHEEL:
            case Win32.WM_MOUSEHWHEEL:
                type = "mouseWheel";
                var delta = unchecked((short)((wParam.ToInt64() >> 16) & 0xFFFF));
                deltaY = msg == Win32.WM_MOUSEWHEEL ? -(delta / 120.0) * 100 : 0;
                if (msg == Win32.WM_MOUSEHWHEEL)
                {
                    // 横向滚轮：CDP 用 deltaX，这里借用 deltaY 字段传负值。
                    deltaY = 0;
                }
                break;

            default:
                return false;
        }

        var payload =
            $"{{\"type\":\"{type}\",\"x\":{x.ToString(System.Globalization.CultureInfo.InvariantCulture)}," +
            $"\"y\":{y.ToString(System.Globalization.CultureInfo.InvariantCulture)}," +
            $"\"button\":\"{button}\",\"buttons\":{buttons},\"clickCount\":{clickCount}," +
            $"\"modifiers\":{modifiers},\"deltaY\":{deltaY.ToString(System.Globalization.CultureInfo.InvariantCulture)}," +
            $"\"deltaX\":0}}";

        try
        {
            _ = _core.CallDevToolsProtocolMethodAsync("Input.dispatchMouseEvent", payload)
                .ContinueWith(t => DesktopLog.Write($"cdp input failed: {t.Exception?.GetBaseException().Message}"),
                    TaskContinuationOptions.OnlyOnFaulted);
            return true;
        }
        catch (Exception ex)
        {
            DesktopLog.Write($"cdp input exception: {ex.GetType().Name} {ex.Message}");
            return false;
        }
    }

    private int NextClickCount(int x, int y)
    {
        var now = Environment.TickCount64;
        var near = Math.Abs(x - _lastClickX) <= 4 && Math.Abs(y - _lastClickY) <= 4;
        _clickCount = now - _lastClickTicks <= 500 && near ? _clickCount + 1 : 1;
        _lastClickTicks = now;
        _lastClickX = x;
        _lastClickY = y;
        return _clickCount;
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

    [DllImport("user32.dll")]
    public static extern short GetAsyncKeyState(int nVirtKey);

    [DllImport("user32.dll")]
    public static extern bool GetCursorPos(out POINT point);

    [StructLayout(LayoutKind.Sequential)]
    public struct POINT
    {
        public int X;
        public int Y;
    }
}
