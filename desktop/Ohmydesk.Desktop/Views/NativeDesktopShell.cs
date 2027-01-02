using System.IO;
using System.Runtime.InteropServices;
using System.Text.Json;
using System.Windows.Threading;
using Microsoft.Web.WebView2.Core;
using Ohmydesk.Desktop.Hosting;
using Ohmydesk.Desktop.Native;

namespace Ohmydesk.Desktop.Views;

/// <summary>
/// 原生桌面宿主：窗口用 CreateWindowEx 直接建，父窗口 / WS_EX_NOREDIRECTIONBITMAP 都在
/// 创建期决定（NRB 只能在创建期给，WPF/WinForms 的 Form 都没法补）。
/// 渲染不走 WPF WebView2 控件，而是 CoreWebView2Controller 直接挂在自建 HWND 上。
/// </summary>
internal sealed class NativeDesktopShell : IDesktopOverlay
{
    private const string ClassName = "OhmydeskDesktop.Surface";
    private const int PauseFallbackMs = 2000;
    private const int PauseLocationDebounceMs = 90;
    private const int CursorResetIntervalMs = 50;
    private const int CursorResetDurationMs = 1500;
    private const int CursorForceArrowMs = 150;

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
    private readonly Dispatcher _dispatcher;
    private readonly DateTime _createdAt = DateTime.UtcNow;
    private readonly List<System.Windows.Rect> _hitRegions = new();
    private readonly List<IntPtr> _winEventHooks = new();
    private DispatcherTimer? _pauseDebounce;
    private Win32.WinEventDelegate? _winEventProc;
    private PauseReason _pauseReason = PauseReason.None;
    private bool _pauseEvalQueued;

    private IntPtr _hwnd;
    private IntPtr _parent;
    private DesktopHost.NativeMode _mode;
    private bool _noRedirectionBitmap;
    private CoreWebView2Controller? _controller;
    private CoreWebView2? _core;
    private DesktopHotZone? _hotZone;
    private int _lastDragX = int.MinValue;
    private int _lastDragY = int.MinValue;
    private KeyboardForwarder? _keyboard;
    private DispatcherTimer? _keyboardGuard;
    private DispatcherTimer? _pauseWatch;
    private DispatcherTimer? _cursorResetTimer;
    private long _cursorResetUntilTicks;
    private long _cursorForceUntilTicks;
    private bool _closing;
    private bool _webViewReady;
    private bool _pageReady;
    private string? _pendingToast;
    private bool _paused;
    private bool _manualHidden;

    public event EventHandler? Lost;
    public event EventHandler? Closed;

    public DesktopLayer CurrentLayer { get; }

    public NativeDesktopShell(NativeHostService host, DesktopLayer layer)
    {
        _host = host;
        _layer = layer;
        CurrentLayer = layer;
        _dispatcher = Dispatcher.CurrentDispatcher;

        _watchdog = new DispatcherTimer(DispatcherPriority.Background) { Interval = TimeSpan.FromMilliseconds(120) };
        _watchdog.Tick += (_, _) => OnWatchdogTick();
        _watchdog.Start();

        _keyboardGuard = new DispatcherTimer(DispatcherPriority.Background) { Interval = TimeSpan.FromMilliseconds(150) };
        _keyboardGuard.Tick += (_, _) => OnKeyboardGuardTick();

        _pauseDebounce = new DispatcherTimer(DispatcherPriority.Input) { Interval = TimeSpan.FromMilliseconds(PauseLocationDebounceMs) };
        _pauseDebounce.Tick += (_, _) =>
        {
            _pauseDebounce?.Stop();
            EvaluatePause();
        };
    }

    public void Show()
    {
        if (_hwnd == IntPtr.Zero) CreateHostWindow();
        if (_hwnd == IntPtr.Zero) return;
        _watchdog.Interval = TimeSpan.FromSeconds(1);

        _manualHidden = false;
        Win32.SetWindowPos(_hwnd, IntPtr.Zero, 0, 0, 0, 0,
            Win32.SWP_NOMOVE | Win32.SWP_NOSIZE | Win32.SWP_NOACTIVATE |
            Win32.SWP_SHOWWINDOW | Win32.SWP_NOOWNERZORDER);

        _ = InitializeWebViewAsync();
        EvaluatePause();
    }

    /// <summary>
    /// 让页面弹一条右上角悬浮消息（复用页面的 toast）。页面还没就绪时先存下，
    /// 等 ohmydesk.ready 再补发，避免启动竞态把消息丢掉。
    /// </summary>
    public void ShowToast(string message, string level, int duration)
    {
        if (_closing || string.IsNullOrWhiteSpace(message)) return;
        var payload = JsonSerializer.Serialize(new
        {
            type = "ohmydesk.toast",
            message,
            level = string.IsNullOrEmpty(level) ? "ok" : level,
            duration
        });

        if (_core is null || !_pageReady)
        {
            _pendingToast = payload;
            return;
        }
        PostToast(payload);
    }

    private void PostToast(string payload)
    {
        try
        {
            _core?.PostWebMessageAsJson(payload);
        }
        catch (Exception ex)
        {
            DesktopLog.Write($"native toast failed: {ex.GetType().Name} {ex.Message}");
        }
    }

    private void FlushPendingToast()
    {
        var payload = _pendingToast;
        if (payload is null || _core is null) return;
        _pendingToast = null;
        PostToast(payload);
    }

    public void ToggleForcedVisibility()
    {
        if (_hwnd == IntPtr.Zero) return;
        if (Win32.IsWindowVisible(_hwnd))
        {
            _manualHidden = true;
            NativeMethods.ShowWindow(_hwnd, 0);
        }
        else
        {
            _manualHidden = false;
            NativeMethods.ShowWindow(_hwnd, 5);
            EvaluatePause();
        }
    }

    public void CloseForExit()
    {
        _closing = true;
        _watchdog.Stop();
        _pauseWatch?.Stop();
        _pauseWatch = null;
        _cursorResetTimer?.Stop();
        _cursorResetTimer = null;
        _pauseDebounce?.Stop();
        _pauseDebounce = null;
        UninstallPauseHooks();
        _keyboardGuard?.Stop();
        _keyboard?.Dispose();
        _keyboard = null;
        _hotZone?.Dispose();
        _hotZone = null;

        try { _controller?.Close(); } catch { }
        _controller = null;
        _core = null;
        _pageReady = false;
        _pendingToast = null;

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
            // 宿主窗口：NOACTIVATE|NOREDIRECTIONBITMAP|LAYERED。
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

        var isTopLevel = placement.Mode == DesktopHost.NativeMode.BehindIcons;
        var bounds = isTopLevel
            ? DesktopHost.GetWorkArea()
            : DesktopHost.GetWorkAreaInClient(_parent);

        _hwnd = Win32.CreateWindowExW(exStyle, ClassName, "OhmydeskDesktopSurface", style,
            bounds.X, bounds.Y,
            bounds.Width, bounds.Height, parent, IntPtr.Zero, IntPtr.Zero, IntPtr.Zero);

        if (_hwnd == IntPtr.Zero)
        {
            DesktopLog.Write($"native shell: CreateWindowEx failed err={Marshal.GetLastWin32Error()}");
            return;
        }

        Instances[_hwnd] = this;
        DesktopLog.Write($"native shell created 0x{_hwnd.ToInt64():X} mode={_mode} parent=0x{parent.ToInt64():X} nrb={_noRedirectionBitmap} bounds={bounds.X},{bounds.Y} {bounds.Width}x{bounds.Height} ({placement.Reason})");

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
            DesktopLog.Write("native shell environment ready");
            _controller = await environment.CreateCoreWebView2ControllerAsync(_hwnd);
            DesktopLog.Write("native shell controller ready");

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

            await WebViewHostSetup.PrepareAsync(_core, _host);
            DesktopLog.Write("native shell webview host prepared");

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

            // 默认加载完整 UI（侧边栏 / 标题栏 / 时间 / 组件网格）；desktop-overlay.css 会把 rail/titlebar 全隐藏，
            // 只有明确要"纯组件网格"时才加 desktop=1。
            var widgetsOnly = string.Equals(
                Environment.GetEnvironmentVariable("OHMYDESK_DESKTOP_WIDGETS")?.Trim(), "1", StringComparison.Ordinal);

            // 桌面底层（ProgmanChild / WorkerWChild）都在图标层之下，点击会先被
            // DefView 接走；页面必须持续上报交互区域，由热区窗口转发。
            // WorkerWChild 是 Server 2022 等经典拓扑下唯一能正常合成的底层。
            var hitTest = _layer == DesktopLayer.DesktopBottom &&
                (_mode == DesktopHost.NativeMode.ProgmanChild ||
                 _mode == DesktopHost.NativeMode.WorkerWChild);
            // 真注入（Progman 子窗口）时背景交给真正的 Windows 壁纸，
            // 页面只画 UI；hitTest 正好等价于这个模式。
            await _core.AddScriptToExecuteOnDocumentCreatedAsync(
                _host.BuildBootstrapScript(desktopOverlay: true, hitTest, transparent: true));
            _core.Navigate(WebViewHostSetup.IndexUrl + (widgetsOnly ? "?desktop=1" : ""));
            _controller.IsVisible = true;
            StartPauseWatch();

            DesktopLog.Write($"native shell webview ready 0x{_hwnd.ToInt64():X} widgetsOnly={widgetsOnly} navigated={WebViewHostSetup.IndexUrl}");
        }
        catch (Exception ex)
        {
            DesktopLog.Write($"native shell webview init failed: {ex.GetType().Name} {ex.Message}");
        }
    }

    private void StartPauseWatch()
    {
        // 前台/最小化/位置变化由 WinEvent 钩子即时触发；定时器只作为低频兜底，
        // 覆盖钩子漏报或设置项在运行中变更的情况。
        _pauseWatch ??= new DispatcherTimer(DispatcherPriority.Background)
        {
            Interval = TimeSpan.FromMilliseconds(PauseFallbackMs)
        };
        _pauseWatch.Tick -= OnPauseWatchTick;
        _pauseWatch.Tick += OnPauseWatchTick;
        _pauseWatch.Start();
        InstallPauseHooks();
        EvaluatePause();
    }

    private void OnPauseWatchTick(object? sender, EventArgs e)
        => EvaluatePause();

    private void InstallPauseHooks()
    {
        if (_winEventHooks.Count > 0) return;
        _winEventProc ??= OnWinEvent;

        void Hook(uint eventMin, uint eventMax)
        {
            var hook = Win32.SetWinEventHook(
                eventMin, eventMax, IntPtr.Zero, _winEventProc, 0, 0,
                Win32.WINEVENT_OUTOFCONTEXT | Win32.WINEVENT_SKIPOWNPROCESS);
            if (hook != IntPtr.Zero) _winEventHooks.Add(hook);
        }

        Hook(Win32.EVENT_SYSTEM_FOREGROUND, Win32.EVENT_SYSTEM_FOREGROUND);
        Hook(Win32.EVENT_SYSTEM_MINIMIZESTART, Win32.EVENT_SYSTEM_MINIMIZEEND);
        Hook(Win32.EVENT_SYSTEM_MOVESIZEEND, Win32.EVENT_SYSTEM_MOVESIZEEND);
        Hook(Win32.EVENT_OBJECT_LOCATIONCHANGE, Win32.EVENT_OBJECT_LOCATIONCHANGE);
        Hook(Win32.EVENT_OBJECT_CLOAKED, Win32.EVENT_OBJECT_UNCLOAKED);
        if (_winEventHooks.Count == 0)
            DesktopLog.Write("pause hooks unavailable, using fallback timer");
    }

    private void UninstallPauseHooks()
    {
        foreach (var hook in _winEventHooks)
        {
            try { Win32.UnhookWinEvent(hook); } catch { }
        }
        _winEventHooks.Clear();
        _winEventProc = null;
    }

    private void OnWinEvent(
        IntPtr hook, uint eventType, IntPtr hwnd, int idObject, int idChild,
        uint dwEventThread, uint dwmsEventTime)
    {
        if (_closing || _manualHidden || _core is null || _controller is null) return;
        if (!_dispatcher.CheckAccess())
        {
            _dispatcher.BeginInvoke(DispatcherPriority.Input, new Action(() =>
                OnWinEvent(hook, eventType, hwnd, idObject, idChild, dwEventThread, dwmsEventTime)));
            return;
        }

        if (eventType == Win32.EVENT_SYSTEM_FOREGROUND)
        {
            RequestImmediatePauseEvaluation();
            // Win+D 回到桌面时前台切到 Progman/WorkerW；立即安排一段短时间的
            // 光标巡检，盖住 Explorer 在 Win+D 动画结束后才把系统光标设成等待
            // （转圈）的时序，避免用户不移动鼠标就一直停在转圈状态。
            if (IsDesktopShellWindow(hwnd) || IsDesktopForeground())
                ScheduleCursorRefresh();
            return;
        }

        if (eventType == Win32.EVENT_SYSTEM_MINIMIZESTART ||
            eventType == Win32.EVENT_SYSTEM_MINIMIZEEND ||
            eventType == Win32.EVENT_SYSTEM_MOVESIZEEND)
        {
            RequestImmediatePauseEvaluation();
            return;
        }

        if (eventType == Win32.EVENT_OBJECT_LOCATIONCHANGE ||
            eventType == Win32.EVENT_OBJECT_CLOAKED ||
            eventType == Win32.EVENT_OBJECT_UNCLOAKED)
        {
            // 只关心顶层窗口自身的位置/尺寸/显隐变化；拖动窗口期间事件密集，合并后再判断。
            if (idObject != 0 || idChild != 0 || hwnd == IntPtr.Zero) return;
            if (Win32.GetParent(hwnd) != IntPtr.Zero) return;
            if (_pauseDebounce is null)
            {
                RequestImmediatePauseEvaluation();
                return;
            }
            _pauseDebounce.Stop();
            _pauseDebounce.Start();
        }
    }

    private void RequestImmediatePauseEvaluation()
    {
        if (_closing || _pauseEvalQueued) return;
        _pauseEvalQueued = true;
        _dispatcher.BeginInvoke(DispatcherPriority.Input, new Action(() =>
        {
            _pauseEvalQueued = false;
            EvaluatePause();
        }));
    }

    private void EvaluatePause()
    {
        if (_closing || _manualHidden || _core is null || _controller is null) return;

        var reason = PauseDetector.Evaluate(_hwnd, _host.AutoPause);
        if (reason == PauseReason.None)
        {
            if (_paused) Resume();
            return;
        }

        if (!_paused) Pause(reason);
    }

    private void Pause(PauseReason reason)
    {
        if (_paused || _closing || _controller is null || _core is null) return;
        _paused = true;
        _pauseReason = reason;
        _cursorResetTimer?.Stop();
        try
        {
            DesktopLog.Write($"desktop pause -> {reason}");

            // 不隐藏 WebView2 控制器、不调用 TrySuspendAsync：两者都会销毁/挂起
            // 渲染表面，Win+D 返回桌面时出现 WebView 消失再重现的空白闪烁和恢复延迟。
            // 改为保持控制器可见，通过页面消息暂停动画、歌词刷新与组件/插件轮询。
            SendPauseState(true, reason);
            // 热区也保持可见：它挂在 Progman/WorkerW 下，普通应用窗口天然盖在它上面，
            // 不会抢其他程序的点击；保留热区可消除 Win+D 瞬间“桌面已经显示但热区还
            // 没恢复，第一下点击落空”的卡顿窗口。
            DesktopLog.Write($"desktop pause applied -> {reason} pagePaused=True suspended=False");
        }
        catch (Exception ex)
        {
            DesktopLog.Write($"desktop pause failed -> {reason}: {ex.GetType().Name} {ex.Message}");
        }
    }

    private void Resume()
    {
        if (!_paused || _closing || _controller is null || _core is null) return;
        _paused = false;
        _pauseReason = PauseReason.None;
        try
        {
            SendPauseState(false, PauseReason.None);
            var hotZone = _hotZone?.Handle ?? IntPtr.Zero;
            if (hotZone != IntPtr.Zero) NativeMethods.ShowWindow(hotZone, 5);
            // Win+D 的等待（转圈）光标可能在恢复事件之后才被 Explorer 设上，
            // 持续巡检一小段时间而不是只在 Resume 里设一次箭头。
            ScheduleCursorRefresh();
            DesktopLog.Write("desktop resume");
        }
        catch (Exception ex)
        {
            DesktopLog.Write($"desktop resume failed: {ex.GetType().Name} {ex.Message}");
        }
    }

    private static bool IsDesktopShellWindow(IntPtr hwnd)
    {
        if (hwnd == IntPtr.Zero) return false;
        var cls = Win32.GetClassName(hwnd);
        return string.Equals(cls, "Progman", StringComparison.OrdinalIgnoreCase) ||
               string.Equals(cls, "WorkerW", StringComparison.OrdinalIgnoreCase);
    }

    private static bool IsDesktopForeground() => IsDesktopShellWindow(Win32.GetForegroundWindow());

    private void ScheduleCursorRefresh()
    {
        if (_closing) return;
        var now = Environment.TickCount64;
        _cursorResetUntilTicks = now + CursorResetDurationMs;
        _cursorForceUntilTicks = now + CursorForceArrowMs;
        if (_cursorResetTimer is null)
        {
            _cursorResetTimer = new DispatcherTimer(DispatcherPriority.Input)
            {
                Interval = TimeSpan.FromMilliseconds(CursorResetIntervalMs)
            };
            _cursorResetTimer.Tick += (_, _) => OnCursorResetTick();
        }
        _hotZone?.RefreshCursor(true);
        if (!_cursorResetTimer.IsEnabled) _cursorResetTimer.Start();
    }

    private void OnCursorResetTick()
    {
        if (_closing || Environment.TickCount64 >= _cursorResetUntilTicks || !IsDesktopForeground())
        {
            _cursorResetTimer?.Stop();
            return;
        }
        _hotZone?.RefreshCursor(Environment.TickCount64 < _cursorForceUntilTicks);
    }

    private void SendPauseState(bool paused, PauseReason reason)
    {
        var core = _core;
        if (core is null) return;
        var payload = JsonSerializer.Serialize(new
        {
            type = "ohmydesk.pause",
            paused,
            reason = reason.ToString()
        });
        try
        {
            core.PostWebMessageAsJson(payload);
        }
        catch (Exception ex)
        {
            DesktopLog.Write($"pause message failed: {ex.GetType().Name} {ex.Message}");
        }
    }

    private void OnWebMessageReceived(object? sender, CoreWebView2WebMessageReceivedEventArgs e)
    {
        try
        {
            using var doc = JsonDocument.Parse(e.WebMessageAsJson);
            var root = doc.RootElement;
            if (!root.TryGetProperty("type", out var typeElement)) return;

            var kind = typeElement.GetString();
            if (kind == "ohmydesk.ready")
            {
                _ = System.Windows.Application.Current.Dispatcher.BeginInvoke(() =>
                {
                    if (_closing) return;
                    _pageReady = true;
                    FlushPendingToast();
                    SendPauseState(_paused, _paused ? _pauseReason : PauseReason.None);
                });
                return;
            }

            if (kind == "ohmydesk.first-paint")
            {
                _ = System.Windows.Application.Current.Dispatcher.BeginInvoke(() =>
                    (System.Windows.Application.Current as Ohmydesk.Desktop.App)?.NotifyOverlayReady("native"));
                return;
            }

            if (kind == "ohmydesk.capture")
            {
                var active = root.TryGetProperty("active", out var v) && v.ValueKind == JsonValueKind.True;
                _ = System.Windows.Application.Current.Dispatcher.BeginInvoke(() =>
                {
                    EnsureHotZone();
                    _hotZone?.SetForceHit(active);
                });
                return;
            }

            if (kind == "ohmydesk.keyboard")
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

            if (kind == "ohmydesk.open-settings")
            {
                _ = System.Windows.Application.Current.Dispatcher.BeginInvoke(() =>
                    (System.Windows.Application.Current as Ohmydesk.Desktop.App)?.ShowControlPanel());
                return;
            }

            if (kind != "ohmydesk.hit" || !root.TryGetProperty("rects", out var rects) ||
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
            var task = _core?.ExecuteScriptAsync("window.__ohmydeskKeyboardReset && window.__ohmydeskKeyboardReset();");
            task?.ContinueWith(t => DesktopLog.Write(
                    $"native keyboard reset failed: {t.Exception?.GetBaseException().Message}"),
                TaskContinuationOptions.OnlyOnFaulted);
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
        // 热区窗口的原点不一定在屏幕 (0,0)（任务栏左/上时 work area 有偏移），
        // 统一让热区做屏幕坐标到客户区的转换。
        if (_hotZone is not null && _hotZone.Handle != IntPtr.Zero &&
            _hotZone.ContainsScreenPoint(screenX, screenY))
            return true;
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

    /// <summary>空白区域右键：热区已经算出 WebView 客户区坐标，交给页面弹统一菜单。</summary>
    private void OpenPageContextMenuAt(int clientX, int clientY)
    {
        if (_core is null) return;
        _ = _core.ExecuteScriptAsync(
            $"window.__ohmydeskContextMenuAt && window.__ohmydeskContextMenuAt({clientX},{clientY})");
    }

    /// <summary>资源管理器拖着文件/快捷方式经过热区：把光标位置（DIP）发给页面高亮落点卡片。</summary>
    private void OnFilesDragOver(double x, double y)
    {
        if (_closing || _core is null) return;
        // DragOver 频率很高，光标在同一个 DIP 像素内移动时不重复发消息。
        var ix = (int)Math.Round(x);
        var iy = (int)Math.Round(y);
        if (ix == _lastDragX && iy == _lastDragY) return;
        _lastDragX = ix;
        _lastDragY = iy;
        try
        {
            var payload = JsonSerializer.Serialize(new
            {
                type = "ohmydesk.files-drag",
                x = Math.Round(x, 1),
                y = Math.Round(y, 1)
            });
            _core.PostWebMessageAsJson(payload);
        }
        catch (Exception ex)
        {
            DesktopLog.Write($"files drag message failed: {ex.GetType().Name} {ex.Message}");
        }
    }

    /// <summary>拖出热区或按 Esc 取消：通知页面撤掉高亮。</summary>
    private void OnFilesDragLeave()
    {
        _lastDragX = int.MinValue;
        _lastDragY = int.MinValue;
        if (_closing || _core is null) return;
        try
        {
            _core.PostWebMessageAsJson("{\"type\":\"ohmydesk.files-drag-leave\"}");
        }
        catch (Exception ex)
        {
            DesktopLog.Write($"files drag leave message failed: {ex.GetType().Name} {ex.Message}");
        }
    }

    /// <summary>资源管理器拖入文件/文件夹到桌面：登记成快捷项并通知页面更新目标卡片。</summary>
    private void OnFilesDropped(IReadOnlyList<string> paths, double x, double y)
    {
        _lastDragX = int.MinValue;
        _lastDragY = int.MinValue;
        if (_closing) return;
        // WM_DROPFILES 在 UI 线程到达；登记/取图标放到后台，避免一次拖入很多文件时卡住桌面层。
        _ = Task.Run(() =>
        {
            try
            {
                var items = _host.AddDroppedShortcuts(paths);
                var payload = DesktopDropMessage.Build(x, y, items, items.Count == 0 ? "没有可添加的文件或文件夹" : "");
                void Send()
                {
                    if (_closing) return;
                    try
                    {
                        _core?.PostWebMessageAsJson(payload);
                    }
                    catch (Exception ex)
                    {
                        DesktopLog.Write($"drop message failed: {ex.GetType().Name} {ex.Message}");
                    }
                }

                if (_dispatcher.HasShutdownStarted || _dispatcher.HasShutdownFinished) return;
                if (_dispatcher.CheckAccess()) Send();
                else _dispatcher.BeginInvoke(Send);
            }
            catch (Exception ex)
            {
                DesktopLog.Write($"files dropped failed: {ex.GetType().Name} {ex.Message}");
            }
        });
    }

    private void EnsureHotZone()
    {
        _hotZone ??= new DesktopHotZone(ForwardMouseToWebView, OpenPageContextMenuAt, OnFilesDropped, OnFilesDragOver, OnFilesDragLeave);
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

    private static System.Drawing.Rectangle GetVirtualBounds() => DesktopHost.GetWorkArea();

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
        var clientX = unchecked((short)(value & 0xFFFF));
        var clientY = unchecked((short)((value >> 16) & 0xFFFF));

        var scale = GetDpiScale();
        if (scale <= 0) scale = 1;
        var x = Math.Round(clientX / scale, 1);
        var y = Math.Round(clientY / scale, 1);

        var w = wParam.ToInt64();
        var buttons = 0;
        if ((w & 0x0001) != 0) buttons |= 1;  // MK_LBUTTON
        if ((w & 0x0002) != 0) buttons |= 2;  // MK_RBUTTON
        if ((w & 0x0010) != 0) buttons |= 4;  // MK_MBUTTON

        var modifiers = CurrentModifiers();

        string type;
        var button = "none";
        var clickCount = 0;
        var deltaY = 0.0;
        var deltaX = 0.0;

        switch (msg)
        {
            case Win32.WM_MOUSEMOVE:
                type = "mouseMoved";
                break;

            case Win32.WM_LBUTTONDOWN:
                type = "mousePressed";
                button = "left";
                buttons |= 1;
                clickCount = NextClickCount(clientX, clientY);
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
                if (msg == Win32.WM_MOUSEWHEEL)
                {
                    deltaY = -(delta / 120.0) * 100;
                }
                else
                {
                    // 横向滚轮：CDP 的 deltaX 正方向与系统滚轮相反。
                    deltaX = -(delta / 120.0) * 100;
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
            $"\"deltaX\":{deltaX.ToString(System.Globalization.CultureInfo.InvariantCulture)}}}";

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

    private static int CurrentModifiers()
    {
        var modifiers = 0;
        if ((Win32.GetKeyState(0x12) & 0x8000) != 0) modifiers |= 1;       // Alt
        if ((Win32.GetKeyState(0x11) & 0x8000) != 0) modifiers |= 2;       // Ctrl
        if (((Win32.GetKeyState(0x5B) | Win32.GetKeyState(0x5C)) & 0x8000) != 0) modifiers |= 4;
        if ((Win32.GetKeyState(0x10) & 0x8000) != 0) modifiers |= 8;       // Shift
        return modifiers;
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
            if (DesktopHost.IsShellAvailable())
            {
                Show();
            }
            else if (_watchdog.Interval < TimeSpan.FromMilliseconds(500) &&
                     DateTime.UtcNow - _createdAt > TimeSpan.FromSeconds(5))
            {
                _watchdog.Interval = TimeSpan.FromMilliseconds(500);
            }
            return;
        }

        if (!Win32.IsWindow(_hwnd))
        {
            DesktopLog.Write("native shell window gone, rebuilding");
            _hwnd = IntPtr.Zero;
            _controller = null;
            _core = null;
            _webViewReady = false;
            _pageReady = false;
            _pendingToast = null;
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
    void ShowToast(string message, string level, int duration);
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
