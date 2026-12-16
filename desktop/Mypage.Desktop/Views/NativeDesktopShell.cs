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
    private DispatcherTimer? _pauseWatch;
    private bool _closing;
    private bool _webViewReady;
    private bool _paused;
    private bool _pauseTransition;
    private bool _manualHidden;
    // 弹出层（Ctrl+K 搜索下拉等）打开期间，Wallpaper 层的 ProgmanChild 需要临时
    // 排到桌面图标（SHELLDLL_DefView）之上，否则 HTML 里的 z-index 再高也会被
    // 系统把图标画在上层；关闭后回到 DefView 下方。
    private bool _aboveIcons;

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

        _manualHidden = false;
        Win32.SetWindowPos(_hwnd, IntPtr.Zero, 0, 0, 0, 0,
            Win32.SWP_NOMOVE | Win32.SWP_NOSIZE | Win32.SWP_NOACTIVATE |
            Win32.SWP_SHOWWINDOW | Win32.SWP_NOOWNERZORDER);

        _ = InitializeWebViewAsync();
        _ = EvaluatePauseAsync();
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
            _ = EvaluatePauseAsync();
        }
    }

    public void CloseForExit()
    {
        _closing = true;
        _watchdog.Stop();
        _pauseWatch?.Stop();
        _pauseWatch = null;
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
        _aboveIcons = false;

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

        var isTopLevel = placement.Mode == DesktopHost.NativeMode.BehindIcons;
        var bounds = isTopLevel
            ? DesktopHost.GetWorkArea()
            : DesktopHost.GetWorkAreaInClient(_parent);

        _hwnd = Win32.CreateWindowExW(exStyle, ClassName, "MypageDesktopSurface", style,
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
        _pauseWatch ??= new DispatcherTimer(DispatcherPriority.Background)
        {
            Interval = TimeSpan.FromMilliseconds(700)
        };
        _pauseWatch.Tick -= OnPauseWatchTick;
        _pauseWatch.Tick += OnPauseWatchTick;
        _pauseWatch.Start();
        _ = EvaluatePauseAsync();
    }

    private async void OnPauseWatchTick(object? sender, EventArgs e)
        => await EvaluatePauseAsync();

    private async Task EvaluatePauseAsync()
    {
        if (_closing || _manualHidden || _core is null || _controller is null) return;

        var reason = PauseDetector.Evaluate(_hwnd, _host.AutoPause);
        if (reason == PauseReason.None)
        {
            if (_paused) await ResumeAsync();
            return;
        }

        if (!_paused) await PauseAsync(reason);
    }

    private async Task PauseAsync(PauseReason reason)
    {
        if (_paused || _pauseTransition || _closing || _controller is null || _core is null) return;
        _pauseTransition = true;
        _paused = true;
        try
        {
            DesktopLog.Write($"desktop pause -> {reason}");

            // TrySuspendAsync 要求控制器不可见，否则会抛 ERROR_INVALID_STATE。
            // IsVisible=false 本身就会让 WebView 透明并停止渲染；挂起再冻结脚本/动画。
            _controller.IsVisible = false;
            var hotZone = _hotZone?.Handle ?? IntPtr.Zero;
            if (hotZone != IntPtr.Zero) NativeMethods.ShowWindow(hotZone, 0);
            var suspended = await _core.TrySuspendAsync();
            DesktopLog.Write($"desktop pause applied -> {reason} suspended={suspended}");
        }
        catch (Exception ex)
        {
            DesktopLog.Write($"desktop pause failed -> {reason}: {ex.GetType().Name} {ex.Message}");
        }
        finally
        {
            _pauseTransition = false;
        }
    }

    private Task ResumeAsync()
    {
        if (!_paused || _pauseTransition || _closing || _controller is null || _core is null)
            return Task.CompletedTask;

        _pauseTransition = true;
        _paused = false;
        try
        {
            _core.Resume();
            _controller.IsVisible = true;
            var hotZone = _hotZone?.Handle ?? IntPtr.Zero;
            if (hotZone != IntPtr.Zero) NativeMethods.ShowWindow(hotZone, 5);
            DesktopLog.Write("desktop resume");
        }
        catch (Exception ex)
        {
            DesktopLog.Write($"desktop resume failed: {ex.GetType().Name} {ex.Message}");
        }
        finally
        {
            _pauseTransition = false;
        }

        return Task.CompletedTask;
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

            if (kind == "mypage.open-settings")
            {
                _ = System.Windows.Application.Current.Dispatcher.BeginInvoke(() =>
                    (System.Windows.Application.Current as Mypage.Desktop.App)?.ShowControlPanel());
                return;
            }

            if (kind == "mypage.above-icons")
            {
                var active = root.TryGetProperty("active", out var av) && av.ValueKind == JsonValueKind.True;
                _ = System.Windows.Application.Current.Dispatcher.BeginInvoke(() => SetAboveIcons(active));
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
            $"window.__mypageContextMenuAt && window.__mypageContextMenuAt({clientX},{clientY})");
    }

    private void EnsureHotZone()
    {
        _hotZone ??= new DesktopHotZone(ForwardMouseToWebView, OpenPageContextMenuAt);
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

    /// <summary>
    /// 只有“挂在 Progman 下、位于 DefView 后面”的 Wallpaper 层窗口才会被桌面图标盖住。
    /// Desktop 层本来就在图标之上，其他拓扑（WorkerW / iconhost）没有同级 DefView 可越过。
    /// </summary>
    private bool CanFloatAboveIcons =>
        _mode == DesktopHost.NativeMode.ProgmanChild && _layer == DesktopLayer.Wallpaper;

    /// <summary>
    /// 页面弹出层开关时调用：打开时把整层窗口临时排到 DefView 之上（紧贴热区窗口下方，
    /// 热区仍在最上面负责收发鼠标），关闭时放回 DefView 之后。只改同一父窗口内的 z 序，
    /// 不 SetParent、不重建窗口，WebView 画面不中断。
    /// </summary>
    private void SetAboveIcons(bool active)
    {
        active = active && CanFloatAboveIcons;
        if (_aboveIcons == active) return;
        _aboveIcons = active;

        if (_hwnd == IntPtr.Zero || !Win32.IsWindow(_hwnd)) return;

        if (active)
        {
            ElevateAboveIcons();
        }
        else
        {
            DesktopHost.PlaceNative(_hwnd, _mode, _parent, _layer);
        }
        DesktopLog.Write($"native layer above-icons={(active ? "on" : "off")}");
    }

    private void ElevateAboveIcons()
    {
        if (!CanFloatAboveIcons || _hwnd == IntPtr.Zero || !Win32.IsWindow(_hwnd)) return;

        // 紧贴热区窗口下方：既压过 DefView，又不会盖住热区。
        var anchor = _hotZone is not null && _hotZone.Handle != IntPtr.Zero ? _hotZone.Handle : Win32.HWND_TOP;
        if (Win32.GetWindow(_hwnd, Win32.GW_HWNDPREV) == anchor) return;

        Win32.SetWindowPos(_hwnd, anchor, 0, 0, 0, 0,
            Win32.SWP_NOMOVE | Win32.SWP_NOSIZE | Win32.SWP_NOACTIVATE |
            Win32.SWP_NOOWNERZORDER | Win32.SWP_SHOWWINDOW);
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
            _aboveIcons = false;
            Show();
            return;
        }

        if (_aboveIcons) ElevateAboveIcons();
        else DesktopHost.PlaceNative(_hwnd, _mode, _parent, _layer);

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
