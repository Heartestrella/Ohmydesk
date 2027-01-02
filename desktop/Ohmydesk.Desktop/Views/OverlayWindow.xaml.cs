using System.IO;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Text.Json;
using System.Windows;
using System.Windows.Input;
using System.Windows.Interop;
using System.Windows.Media;
using System.Windows.Threading;
using MessageBox = System.Windows.MessageBox;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.Wpf;
using Point = System.Windows.Point;
using Ohmydesk.Desktop.Hosting;
using Ohmydesk.Desktop.Native;

namespace Ohmydesk.Desktop.Views;

public partial class OverlayWindow : Window, IDesktopOverlay
{
    private readonly NativeHostService _host;
    private readonly DispatcherTimer _watchdog;
    private readonly DispatcherTimer _probe;
    private readonly List<Rect> _hitRegions = new();
    private readonly DesktopLayer _requestedLayer;
    private IntPtr _hwnd;
    private IntPtr _desktopParent;
    private IntPtr _inputGhost;
    private CoreWebView2CompositionController? _composition;
    private bool _trackingLeave;
    private DesktopHotZone? _hotZone;
    private int _lastDragX = int.MinValue;
    private int _lastDragY = int.MinValue;
    private bool _canarySeen;
    private int _canaryMisses;

    private const string CanaryScript = """
        (function () {
          function add() {
            if (!document.body || document.getElementById('__ohmydesk_canary')) return;
            var d = document.createElement('div');
            d.id = '__ohmydesk_canary';
            d.style.cssText = 'position:fixed;left:0;top:0;width:6px;height:6px;background:#ff00fe;opacity:1;pointer-events:none;z-index:2147483647';
            document.body.appendChild(d);
          }
          if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', add, { once: true });
          else add();
        })();
        """;
    private DesktopLayer _layer = DesktopLayer.Floating;
    private bool _closingForExit;
    private bool _loaded;
    private DateTime _forceVisibleUntil = DateTime.MinValue;
    private bool _webViewReady;
    private bool _pageReady;
    private string? _pendingToast;
    private bool _forceHit;
    private DateTime _forceHitAt = DateTime.MinValue;

    public OverlayWindow(NativeHostService host, DesktopLayer? layer = null)
    {
        _host = host;
        _requestedLayer = layer ?? DesktopHost.ResolveLayer();
        InitializeComponent();

        // 注入要等 WebView2 起来之后再做：WebView2 视觉托管会自己建一个输入窗口，
        // 先把窗口保持为顶层，它才会好好挂在我们下面；挂完再整体 SetParent 进桌面。
        if (_requestedLayer != DesktopLayer.Floating)
        {
            WindowStartupLocation = WindowStartupLocation.Manual;
            Left = -20000;
            Top = -20000;
            Width = 400;
            Height = 300;
        }

        SourceInitialized += OnSourceInitialized;
        Loaded += OnLoaded;
        PreviewMouseDown += (_, _) => Activate();
        SystemParameters.StaticPropertyChanged += OnSystemParametersChanged;

        // 这个 timer 在注入模式下是「看门狗」：explorer 重启、分辨率变化后重新挂载。
        _watchdog = new DispatcherTimer(DispatcherPriority.Background)
        {
            Interval = TimeSpan.FromMilliseconds(800)
        };
        _watchdog.Tick += (_, _) => OnWatchdogTick();
        _watchdog.Start();

        // 自愈探针：分层窗口会莫名丢掉 DWM 表面，页面还在渲染但屏幕上什么都没有。
        // 页面上有一个 6x6 的品红小方块（Canary），采样不到它连续两次就重建窗口。
        _probe = new DispatcherTimer(DispatcherPriority.Background)
        {
            Interval = TimeSpan.FromSeconds(7)
        };
        _probe.Tick += (_, _) => ProbeCanary();
    }

    public DesktopLayer CurrentLayer => _layer;

    /// <summary>
    /// 窗口被系统销毁（典型场景：explorer 重启带走作为子窗口的我们）时触发。
    /// 这种情况下 WPF 的 Closed 不一定会来，所以单独给 App 一个信号去重建。
    /// </summary>
    public event EventHandler? Lost;

    private bool _lostReported;

    private void OnSourceInitialized(object? sender, EventArgs e)
    {
        _hwnd = new WindowInteropHelper(this).Handle;
        DesktopLog.Write($"overlay SourceInitialized hwnd=0x{_hwnd.ToInt64():X} wanted={_requestedLayer}");
        var source = HwndSource.FromHwnd(_hwnd);
        source?.AddHook(WndProc);
        ApplyToolWindowStyle();

        if (_requestedLayer == DesktopLayer.Floating) TryInjectOrFallback();
    }

    private async void OnLoaded(object sender, RoutedEventArgs e)
    {
        _loaded = true;

        if (_layer == DesktopLayer.Floating)
        {
            // 悬浮兜底模式保留原来的「首启强制显示 12 秒」，方便确认页面真的起来了。
            _forceVisibleUntil = DateTime.UtcNow.AddSeconds(12);
        }

        try
        {
            var environment = await WebViewEnvironment.GetAsync();
            await View.EnsureCoreWebView2Async(environment);

            View.DefaultBackgroundColor = System.Drawing.Color.Transparent;
            var core = View.CoreWebView2;
            core.Settings.AreDefaultContextMenusEnabled = false;
            core.Settings.IsStatusBarEnabled = false;
            core.Settings.AreDevToolsEnabled = true;
            core.Settings.IsSwipeNavigationEnabled = false;
            core.WebMessageReceived += OnWebMessageReceived;

            await WebViewHostSetup.PrepareAsync(core, _host);
            await core.AddScriptToExecuteOnDocumentCreatedAsync(
                _host.BuildBootstrapScript(true, transparent: AllowsTransparency));
            await core.AddScriptToExecuteOnDocumentCreatedAsync(CanaryScript);
            View.Source = new Uri(WebViewHostSetup.DesktopUrl());
            _webViewReady = true;

            // 我们自己把鼠标事件喂给 WebView2（见 ForwardMouse），前提是能拿到它的合成控制器。
            _composition = TryGetCompositionController(View);
            DesktopLog.Write($"composition controller: {(_composition != null ? "ok" : "null")}");

            core.ProcessFailed += OnProcessFailed;

            if (_requestedLayer != DesktopLayer.Floating)
            {
                // 自愈探针只在注入模式下有意义。
                _probe.Start();
            }

            // WebView2 的窗口都建好了，这时候再整体注入桌面。
            if (_requestedLayer != DesktopLayer.Floating)
                TryInjectOrFallback();
        }
        catch (Exception ex)
        {
            MessageBox.Show($"WebView2 初始化失败：{ex.Message}\n\n请确认已安装 Microsoft Edge WebView2 Runtime。",
                "Ohmydesk Desktop", MessageBoxButton.OK, MessageBoxImage.Error);
        }
    }

    private void OnWebMessageReceived(object? sender, CoreWebView2WebMessageReceivedEventArgs e)
    {
        try
        {
            using var doc = JsonDocument.Parse(e.WebMessageAsJson);
            var root = doc.RootElement;
            if (!root.TryGetProperty("type", out var type))
                return;

            var messageType = type.GetString();
            if (messageType == "ohmydesk.ready")
            {
                System.Windows.Application.Current.Dispatcher.BeginInvoke(() =>
                {
                    if (_closingForExit) return;
                    _pageReady = true;
                    FlushPendingToast();
                });
                return;
            }

            if (messageType == "ohmydesk.first-paint")
            {
                System.Windows.Application.Current.Dispatcher.BeginInvoke(() =>
                    (System.Windows.Application.Current as Ohmydesk.Desktop.App)?.NotifyOverlayReady("wpf"));
                return;
            }

            if (messageType == "ohmydesk.capture")
            {
                var active = root.TryGetProperty("active", out var activeValue) &&
                             activeValue.ValueKind == JsonValueKind.True;
                System.Windows.Application.Current.Dispatcher.Invoke(() =>
                {
                    _forceHit = active;
                    _forceHitAt = active ? DateTime.UtcNow : DateTime.MinValue;
                    _hotZone?.SetForceHit(active);
                });
                return;
            }

            if (messageType == "ohmydesk.open-settings")
            {
                System.Windows.Application.Current.Dispatcher.BeginInvoke(() =>
                    (System.Windows.Application.Current as Ohmydesk.Desktop.App)?.ShowControlPanel());
                return;
            }

            if (messageType != "ohmydesk.hit" ||
                !root.TryGetProperty("rects", out var rects) ||
                rects.ValueKind != JsonValueKind.Array)
            {
                return;
            }

            var next = new List<Rect>();
            foreach (var item in rects.EnumerateArray())
            {
                if (!item.TryGetProperty("x", out var x) ||
                    !item.TryGetProperty("y", out var y) ||
                    !item.TryGetProperty("w", out var w) ||
                    !item.TryGetProperty("h", out var h))
                {
                    continue;
                }

                var rect = new Rect(x.GetDouble(), y.GetDouble(), w.GetDouble(), h.GetDouble());
                if (rect.Width >= 2 && rect.Height >= 2) next.Add(rect);
            }

            System.Windows.Application.Current.Dispatcher.Invoke(() =>
            {
                _hitRegions.Clear();
                _hitRegions.AddRange(next);
                SyncHotZone();
            });
        }
        catch
        {
            // 页面消息格式错误时保持上一次命中区域，避免整层突然穿透或锁死。
        }
    }

    private IntPtr WndProc(IntPtr hwnd, int msg, IntPtr wParam, IntPtr lParam, ref bool handled)
    {
        if (msg == Win32.WM_DISPLAYCHANGE || (msg == Win32.WM_SETTINGCHANGE && wParam == IntPtr.Zero))
        {
            Dispatcher.BeginInvoke(new Action(RefreshPlacement));
            return IntPtr.Zero;
        }

        // 注入到桌面后，WebView2 那个顶层输入窗口被我们设成了点击穿透（否则整个桌面点不动），
        // 所以页面的鼠标事件只能由我们自己按坐标转发给它。
        if (_layer != DesktopLayer.Floating && TryForwardMouse(msg, wParam, lParam))
        {
            handled = true;
            return IntPtr.Zero;
        }

        if (msg != Win32.WM_NCHITTEST || !_webViewReady) return IntPtr.Zero;

        // 壁纸层在图标列表下面，本来就收不到鼠标；真收到了也应该让位给桌面。
        if (_layer == DesktopLayer.DesktopBottom)
        {
            handled = true;
            return new IntPtr(Win32.HTTRANSPARENT);
        }

        if (_forceHit && DateTime.UtcNow - _forceHitAt < TimeSpan.FromSeconds(12))
        {
            handled = true;
            return new IntPtr(Win32.HTCLIENT);
        }

        var value = lParam.ToInt64();
        var screenX = unchecked((short)(value & 0xFFFF));
        var screenY = unchecked((short)((value >> 16) & 0xFFFF));

        Point dip;
        try
        {
            dip = PointFromScreen(new Point(screenX, screenY));
        }
        catch
        {
            return IntPtr.Zero;
        }

        var inside = _hitRegions.Any(rect => rect.Contains(dip));
        handled = true;
        return new IntPtr(inside ? Win32.HTCLIENT : Win32.HTTRANSPARENT);
    }

    private void ApplyToolWindowStyle()
    {
        if (_hwnd == IntPtr.Zero) return;
        var exStyle = Win32.GetWindowLongPtr(_hwnd, Win32.GWL_EXSTYLE).ToInt64();
        exStyle |= Win32.WS_EX_TOOLWINDOW;
        // 不设置 WS_EX_NOACTIVATE：点击插件卡片时需要让 WebView2 获得键盘焦点。
        Win32.SetWindowLongPtr(_hwnd, Win32.GWL_EXSTYLE, new IntPtr(exStyle));
    }

    /// <summary>
    /// 按当前层级摆放窗口。悬浮模式跟随工作区，注入模式交给父窗口。
    /// </summary>
    private void RefreshPlacement()
    {
        if (_hwnd == IntPtr.Zero) return;
        if (_layer != DesktopLayer.Floating && _desktopParent != IntPtr.Zero)
        {
            DesktopHost.Fit(_hwnd, _desktopParent, _layer);
            return;
        }
        UpdateBounds();
    }

    /// <summary>
    /// 挂进桌面后要让 WPF 自己的 Left/Top/Width/Height 和实际子窗口位置一致，
    /// 否则下一次布局 WPF 会把子窗口按屏幕坐标搬回那个「屏幕外的小窗口」位置。
    /// </summary>
    private void SyncWpfBounds()
    {
        if (_desktopParent == IntPtr.Zero) return;
        if (!Win32.GetClientRect(_desktopParent, out var client)) return;

        var dpi = VisualTreeHelper.GetDpi(this);
        WindowStartupLocation = WindowStartupLocation.Manual;
        Left = 0;
        Top = 0;
        Width = Math.Max(1, client.Width / dpi.DpiScaleX);
        Height = Math.Max(1, client.Height / dpi.DpiScaleY);
    }

    private void UpdateBounds()
    {
        if (_layer != DesktopLayer.Floating) return;
        var area = SystemParameters.WorkArea;
        Left = area.Left;
        Top = area.Top;
        Width = area.Width;
        Height = area.Height;
    }

    private void OnSystemParametersChanged(object? sender, System.ComponentModel.PropertyChangedEventArgs e)
    {
        if (e.PropertyName is nameof(SystemParameters.WorkArea) or nameof(SystemParameters.PrimaryScreenWidth))
            Dispatcher.BeginInvoke(new Action(RefreshPlacement));
    }

    private void OnWatchdogTick()
    {
        if (_hwnd == IntPtr.Zero) return;

        // 父窗口（explorer 桌面）被销毁时，作为子窗口的我们已经被系统一起干掉了。
        // 这里主动关掉自己，让 App 重建一个新窗口，而不是在死句柄上继续注入。
        if (!Win32.IsWindow(_hwnd))
        {
            if (_lostReported) return;
            _lostReported = true;
            _watchdog.Stop();
            DesktopLog.Write($"overlay hwnd 0x{_hwnd.ToInt64():X} destroyed (explorer restart?), asking for rebuild");
            Lost?.Invoke(this, EventArgs.Empty);
            return;
        }

        if (_layer == DesktopLayer.Floating)
        {
            UpdateDesktopVisibility();
            return;
        }

        if (!DesktopHost.IsAttached(_hwnd, _desktopParent))
        {
            // explorer 重启后父窗口换了，重新挂一次；还挂不上就只能退回悬浮层。
            DesktopLog.Write($"lost desktop parent {_desktopParent}, re-attaching as {_layer}");
            _desktopParent = IntPtr.Zero;
            TryInjectOrFallback(_layer);
            return;
        }

        DesktopHost.Fit(_hwnd, _desktopParent, _layer);

        // 壁纸层、桌面层都不允许 WebView2 那个顶层输入窗口抢鼠标：
        // 穿透之后桌面图标照常可点，卡片点击由 TryForwardMouse 转发进页面。
        EnsureClickThrough();
        EnsureHotZone();
    }

    private void EnsureClickThrough()
    {
        if (_hwnd == IntPtr.Zero) return;

        // 拿不到合成控制器就没法自己转发鼠标，这时候宁可让 WebView2 native 收输入，
        // 也不要把它的输入窗口设成穿透，否则卡片就彻底点不动了。
        if (_composition == null) return;

        if (_inputGhost != IntPtr.Zero && Win32.IsWindow(_inputGhost))
        {
            if (DesktopHost.MakeClickThrough(_inputGhost)) return;
        }

        _inputGhost = DesktopHost.FindWebViewInputWindow(_hwnd);
        if (_inputGhost == IntPtr.Zero) return;

        var ok = DesktopHost.MakeClickThrough(_inputGhost);
        DesktopLog.Write($"webview input window 0x{_inputGhost.ToInt64():X} click-through={ok}");
    }

    private static CoreWebView2MouseEventVirtualKeys ToKeys(IntPtr wParam)
    {
        var flags = wParam.ToInt32();
        var keys = CoreWebView2MouseEventVirtualKeys.None;
        if ((flags & 0x0001) != 0) keys |= CoreWebView2MouseEventVirtualKeys.LeftButton;
        if ((flags & 0x0002) != 0) keys |= CoreWebView2MouseEventVirtualKeys.RightButton;
        if ((flags & 0x0004) != 0) keys |= CoreWebView2MouseEventVirtualKeys.Shift;
        if ((flags & 0x0008) != 0) keys |= CoreWebView2MouseEventVirtualKeys.Control;
        if ((flags & 0x0010) != 0) keys |= CoreWebView2MouseEventVirtualKeys.MiddleButton;
        if ((flags & 0x0020) != 0) keys |= CoreWebView2MouseEventVirtualKeys.XButton1;
        if ((flags & 0x0040) != 0) keys |= CoreWebView2MouseEventVirtualKeys.XButton2;
        return keys;
    }

    private void SyncHotZone()
    {
        if (_hotZone == null) return;

        var dpi = VisualTreeHelper.GetDpi(this);
        _hotZone.UpdateRegions(_hitRegions, dpi.DpiScaleX, dpi.DpiScaleY);
    }

    /// <summary>
    /// 壁纸层渲染在图标下面，鼠标命中的是桌面图标列表，页面收不到任何输入。
    /// 这里额外挂一个透明的热区窗口在图标之上，只把卡片矩形内的点击转进页面。
    /// </summary>
    private void OnFilesDragOver(double x, double y)
{
    if (_closingForExit) return;
    var core = View.CoreWebView2;
    if (core == null) return;
    // DragOver 频率很高，光标在同一个 DIP 像素内移动时不重复发消息。
    var ix = (int)Math.Round(x);
    var iy = (int)Math.Round(y);
    if (ix == _lastDragX && iy == _lastDragY) return;
    _lastDragX = ix;
    _lastDragY = iy;
    try
    {
        var payload = System.Text.Json.JsonSerializer.Serialize(new
        {
            type = "ohmydesk.files-drag",
            x = Math.Round(x, 1),
            y = Math.Round(y, 1)
        });
        core.PostWebMessageAsJson(payload);
    }
    catch (Exception ex)
    {
        DesktopLog.Write($"files drag message failed: {ex.GetType().Name} {ex.Message}");
    }
}

private void OnFilesDragLeave()
{
    _lastDragX = int.MinValue;
    _lastDragY = int.MinValue;
    if (_closingForExit) return;
    try
    {
        View.CoreWebView2?.PostWebMessageAsJson("{\"type\":\"ohmydesk.files-drag-leave\"}");
    }
    catch (Exception ex)
    {
        DesktopLog.Write($"files drag leave message failed: {ex.GetType().Name} {ex.Message}");
    }
}

private void OnFilesDropped(IReadOnlyList<string> paths, double x, double y)
{
    _lastDragX = int.MinValue;
    _lastDragY = int.MinValue;
    if (_closingForExit) return;
    _ = Task.Run(() =>
    {
        try
        {
            var items = _host.AddDroppedShortcuts(paths);
            var payload = DesktopDropMessage.Build(x, y, items, items.Count == 0 ? "没有可添加的文件或文件夹" : "");
            void Send()
            {
                if (_closingForExit) return;
                try
                {
                    View.CoreWebView2?.PostWebMessageAsJson(payload);
                }
                catch (Exception ex)
                {
                    DesktopLog.Write($"drop message failed: {ex.GetType().Name} {ex.Message}");
                }
            }

            if (Dispatcher.HasShutdownStarted || Dispatcher.HasShutdownFinished) return;
            if (Dispatcher.CheckAccess()) Send();
            else Dispatcher.BeginInvoke(Send);
        }
        catch (Exception ex)
        {
            DesktopLog.Write($"files dropped failed: {ex.GetType().Name} {ex.Message}");
        }
    });
}

private void EnsureHotZone()
    {
        if (_composition == null || _layer != DesktopLayer.DesktopBottom) return;

        _hotZone ??= new DesktopHotZone(
            (msg, wParam, lParam) => TryForwardMouse(msg, wParam, lParam, _hotZone?.Handle ?? IntPtr.Zero),
            null,
            OnFilesDropped,
            OnFilesDragOver,
            OnFilesDragLeave);
        if (_hotZone.EnsureCreated()) SyncHotZone();
    }

    /// <summary>
    /// 采样左上角的品红小方块，判断"页面还在渲染、但屏幕上看不到"的假死状态。
    /// 只在桌面真的露在最前面时采样，避免被别的窗口遮挡造成误判。
    /// </summary>
    private void ProbeCanary()
    {
        if (_hwnd == IntPtr.Zero || !_webViewReady) return;
        if (_layer == DesktopLayer.Floating) return;
        if (!IsDesktopSurfaceExposed()) return;

        var alive = false;
        try
        {
            using var bitmap = new System.Drawing.Bitmap(1, 1);
            using (var graphics = System.Drawing.Graphics.FromImage(bitmap))
            {
                graphics.CopyFromScreen(3, 3, 0, 0, new System.Drawing.Size(1, 1));
            }

            var color = bitmap.GetPixel(0, 0);
            alive = color.R > 200 && color.G < 90 && color.B > 200;
        }
        catch
        {
            return;
        }

        if (alive)
        {
            if (!_canarySeen) DesktopLog.Write("canary visible");
            _canarySeen = true;
            _canaryMisses = 0;
            return;
        }

        if (!_canarySeen) return;

        _canaryMisses++;
        DesktopLog.Write($"canary missing #{_canaryMisses}");

        if (_canaryMisses < 2 || _lostReported) return;

        _lostReported = true;
        DesktopLog.Write("overlay surface lost (canary missing), asking for rebuild");
        Lost?.Invoke(this, EventArgs.Empty);
    }

    private bool IsDesktopSurfaceExposed()
    {
        var foreground = Win32.GetForegroundWindow();
        if (foreground == IntPtr.Zero) return true;

        var className = Win32.GetClassName(foreground);
        return className is "Progman" or "WorkerW" or "SHELLDLL_DefView" or "Shell_TrayWnd" or "OhmydeskDesktop.HotZone";
    }

    private bool TryForwardMouse(int msg, IntPtr wParam, IntPtr lParam, IntPtr source = default)
    {
        var cc = _composition;
        if (cc == null) return false;

        var trackHwnd = source == IntPtr.Zero ? _hwnd : source;

        switch (msg)
        {
            case Win32.WM_MOUSEMOVE:
                if (!_trackingLeave)
                {
                    var track = new Win32.TRACKMOUSEEVENT
                    {
                        cbSize = Marshal.SizeOf<Win32.TRACKMOUSEEVENT>(),
                        dwFlags = Win32.TME_LEAVE,
                        hwndTrack = trackHwnd
                    };
                    _trackingLeave = Win32.TrackMouseEvent(ref track);
                }
                return ForwardMouse(CoreWebView2MouseEventKind.Move, lParam, wParam);

            case Win32.WM_MOUSELEAVE:
                _trackingLeave = false;
                return ForwardMouse(CoreWebView2MouseEventKind.Leave, IntPtr.Zero, IntPtr.Zero);

            case Win32.WM_LBUTTONDOWN:
                try { cc.MoveFocus(CoreWebView2MoveFocusReason.Programmatic); } catch { }
                return ForwardMouse(CoreWebView2MouseEventKind.LeftButtonDown, lParam, wParam);
            case Win32.WM_LBUTTONUP:
                return ForwardMouse(CoreWebView2MouseEventKind.LeftButtonUp, lParam, wParam);
            case Win32.WM_LBUTTONDBLCLK:
                return ForwardMouse(CoreWebView2MouseEventKind.LeftButtonDoubleClick, lParam, wParam);
            case Win32.WM_RBUTTONDOWN:
                return ForwardMouse(CoreWebView2MouseEventKind.RightButtonDown, lParam, wParam);
            case Win32.WM_RBUTTONUP:
                return ForwardMouse(CoreWebView2MouseEventKind.RightButtonUp, lParam, wParam);
            case Win32.WM_RBUTTONDBLCLK:
                return ForwardMouse(CoreWebView2MouseEventKind.RightButtonDoubleClick, lParam, wParam);
            case Win32.WM_MBUTTONDOWN:
                return ForwardMouse(CoreWebView2MouseEventKind.MiddleButtonDown, lParam, wParam);
            case Win32.WM_MBUTTONUP:
                return ForwardMouse(CoreWebView2MouseEventKind.MiddleButtonUp, lParam, wParam);
            case Win32.WM_MOUSEWHEEL:
            case Win32.WM_MOUSEHWHEEL:
                return ForwardWheel(msg, wParam, lParam);
            case Win32.WM_XBUTTONDOWN:
            case Win32.WM_XBUTTONUP:
            {
                var button = (uint)((wParam.ToInt64() >> 16) & 0xFFFF);
                var kind = msg == Win32.WM_XBUTTONDOWN
                    ? CoreWebView2MouseEventKind.XButtonDown
                    : CoreWebView2MouseEventKind.XButtonUp;
                return ForwardMouse(kind, lParam, wParam, button);
            }
            default:
                return false;
        }
    }

    private bool ForwardMouse(CoreWebView2MouseEventKind kind, IntPtr lParam, IntPtr wParam, uint mouseData = 0)
    {
        if (_composition == null) return false;

        var value = lParam.ToInt64();
        var clientX = unchecked((short)(value & 0xFFFF));
        var clientY = unchecked((short)((value >> 16) & 0xFFFF));
        var dpi = VisualTreeHelper.GetDpi(this);

        var dip = new System.Drawing.Point(
            (int)Math.Round(clientX / dpi.DpiScaleX),
            (int)Math.Round(clientY / dpi.DpiScaleY));
        try
        {
            _composition.SendMouseInput(kind, ToKeys(wParam), mouseData, dip);
        }
        catch (Exception ex)
        {
            DesktopLog.Write($"SendMouseInput({kind}) 失败: {ex.GetType().Name} {ex.Message}");
            return false;
        }
        return true;
    }

    private bool ForwardWheel(int msg, IntPtr wParam, IntPtr lParam)
    {
        if (_composition == null) return false;

        var value = lParam.ToInt64();
        var screenX = unchecked((short)(value & 0xFFFF));
        var screenY = unchecked((short)((value >> 16) & 0xFFFF));

        System.Drawing.Point dip;
        try
        {
            var raw = PointFromScreen(new Point(screenX, screenY));
            dip = new System.Drawing.Point((int)Math.Round(raw.X), (int)Math.Round(raw.Y));
        }
        catch
        {
            return false;
        }

        var delta = unchecked((uint)((wParam.ToInt64() >> 16) & 0xFFFF));
        var kind = msg == Win32.WM_MOUSEHWHEEL
            ? CoreWebView2MouseEventKind.HorizontalWheel
            : CoreWebView2MouseEventKind.Wheel;

        try
        {
            _composition.SendMouseInput(kind, ToKeys(wParam), delta, dip);
        }
        catch (Exception ex)
        {
            DesktopLog.Write($"SendMouseInput(wheel) 失败: {ex.GetType().Name} {ex.Message}");
            return false;
        }
        return true;
    }

    private static CoreWebView2CompositionController? TryGetCompositionController(FrameworkElement view)
    {
        object probe = view;
        var baseField = view.GetType().GetField("m_webview2Base",
            BindingFlags.Instance | BindingFlags.NonPublic);
        if (baseField?.GetValue(view) is { } inner) probe = inner;

        for (var type = probe.GetType(); type != null; type = type.BaseType)
        {
            var property = type.GetProperty("CoreWebView2Controller",
                BindingFlags.Instance | BindingFlags.Public | BindingFlags.NonPublic);
            if (property == null) continue;

            object? value;
            try { value = property.GetValue(probe); }
            catch (Exception ex)
            {
                DesktopLog.Write($"取 controller 抛异常: {ex.GetType().Name} {ex.Message}");
                continue;
            }

            DesktopLog.Write($"controller probe: {type.Name}.{property.Name} -> {value?.GetType().FullName ?? "null"}");
            if (value is CoreWebView2CompositionController controller) return controller;
        }

        return null;
    }

    private void OnProcessFailed(object? sender, CoreWebView2ProcessFailedEventArgs e)
    {
        DesktopLog.Write($"webview process failed: {e.ProcessFailedKind} {e.Reason}");

        if (e.ProcessFailedKind is CoreWebView2ProcessFailedKind.RenderProcessExited
            or CoreWebView2ProcessFailedKind.RenderProcessUnresponsive)
        {
            // 渲染进程挂了只会白屏/透明，窗口还在。重载一次页面比整窗重建快得多。
            Dispatcher.BeginInvoke(new Action(() =>
            {
                try { View.CoreWebView2?.Reload(); }
                catch (Exception ex) { DesktopLog.Write($"reload 失败: {ex.Message}"); }
            }));
            return;
        }

        // 浏览器进程没了就没法救，交给 App 重建整个覆盖层。
        Dispatcher.BeginInvoke(new Action(() => Lost?.Invoke(this, EventArgs.Empty)));
    }

    private void TryInjectOrFallback(DesktopLayer? forced = null)
    {
        var layer = forced ?? _requestedLayer;
        if (_hwnd == IntPtr.Zero) return;

        if (layer != DesktopLayer.Floating && DesktopHost.TryAttach(_hwnd, layer, out var parent))
        {
            _layer = layer;
            _desktopParent = parent;
            Topmost = false;
            _forceVisibleUntil = DateTime.MinValue;
            SyncWpfBounds();
            EnsureClickThrough();
            EnsureHotZone();
            DesktopLog.Write($"attached as {layer} -> parent=0x{parent.ToInt64():X} ({Win32.GetClassName(parent)})");
            return;
        }

        if (layer != DesktopLayer.Floating)
            DesktopLog.Write($"attach as {layer} failed, falling back to floating");

        EnterFloatingMode();
    }

    private void EnterFloatingMode()
    {
        if (_hwnd != IntPtr.Zero && _desktopParent != IntPtr.Zero)
            DesktopHost.Detach(_hwnd);

        _layer = DesktopLayer.Floating;
        _desktopParent = IntPtr.Zero;

        Topmost = true;
        UpdateBounds();
        if (_loaded && !IsVisible) Show();
        _forceVisibleUntil = DateTime.UtcNow.AddSeconds(12);
    }

    /// <summary>
    /// 注意：不支持在同一个 hwnd 上换层。实测把分层窗口 SetParent(NULL) 再挂回去，
    /// WPF/WebView2 就不再出画面，所以换层由 App 重建整个 OverlayWindow 完成。
    /// </summary>
    private void UpdateDesktopVisibility()
    {
        if (_hwnd == IntPtr.Zero) return;
        var forced = DateTime.UtcNow < _forceVisibleUntil;
        var desktop = IsDesktopForeground();
        var shouldShow = forced || desktop;
        if (shouldShow && !IsVisible) Show();
        if (!shouldShow && IsVisible) Hide();
    }

    private bool IsDesktopForeground()
    {
        var foreground = Win32.GetForegroundWindow();
        if (foreground == IntPtr.Zero || foreground == _hwnd) return true;
        var className = Win32.GetClassName(foreground);
        return className is "Progman" or "WorkerW" or "SHELLDLL_DefView" or "Shell_TrayWnd";
    }

    /// <summary>
    /// 让页面弹一条右上角悬浮消息（复用页面的 toast）。页面还没就绪时先存下，
    /// 等 ohmydesk.ready 再补发，避免启动竞态把消息丢掉。
    /// </summary>
    public void ShowToast(string message, string level, int duration)
    {
        if (_closingForExit || string.IsNullOrWhiteSpace(message)) return;
        var payload = JsonSerializer.Serialize(new
        {
            type = "ohmydesk.toast",
            message,
            level = string.IsNullOrEmpty(level) ? "ok" : level,
            duration
        });

        if (View.CoreWebView2 is null || !_pageReady)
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
            View.CoreWebView2?.PostWebMessageAsJson(payload);
        }
        catch (Exception ex)
        {
            DesktopLog.Write($"overlay toast failed: {ex.GetType().Name} {ex.Message}");
        }
    }

    private void FlushPendingToast()
    {
        var payload = _pendingToast;
        if (payload is null || View.CoreWebView2 is null) return;
        _pendingToast = null;
        PostToast(payload);
    }

    public void ToggleForcedVisibility()
    {
        if (_hwnd == IntPtr.Zero) return;

        if (_layer != DesktopLayer.Floating)
        {
            // 注入模式下窗口本来就跟桌面同生共死，这里只是临时隐藏/显示，方便看对比。
            if (IsVisible) Hide();
            else Show();
            return;
        }

        if (DateTime.UtcNow < _forceVisibleUntil)
        {
            _forceVisibleUntil = DateTime.MinValue;
            UpdateDesktopVisibility();
            return;
        }

        _forceVisibleUntil = DateTime.UtcNow.AddSeconds(12);
        Show();
        Activate();
    }

    public void CloseForExit()
    {
        _closingForExit = true;
        _pageReady = false;
        _pendingToast = null;
        _watchdog.Stop();
        try
        {
            _hotZone?.Dispose();
            _hotZone = null;
        }
        catch
        {
            // 退出阶段忽略。
        }
        try
        {
            if (_hwnd != IntPtr.Zero) DesktopHost.Detach(_hwnd);
        }
        catch
        {
            // 退出阶段忽略。
        }
        Close();
    }

    protected override void OnClosing(System.ComponentModel.CancelEventArgs e)
    {
        if (!_closingForExit)
        {
            e.Cancel = true;
            Hide();
            return;
        }
        base.OnClosing(e);
    }

    protected override void OnClosed(EventArgs e)
    {
        _watchdog.Stop();
        _probe.Stop();
        SystemParameters.StaticPropertyChanged -= OnSystemParametersChanged;
        try { View.Dispose(); } catch { }
        base.OnClosed(e);
    }
}

internal static class WebViewEnvironment
{
    private static Task<CoreWebView2Environment>? _task;

    public static Task<CoreWebView2Environment> GetAsync()
    {
        return _task ??= CreateAsync();
    }

    private static Task<CoreWebView2Environment> CreateAsync()
    {
        var dataFolder = Path.Combine(
            Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
            "OhmydeskDesktop",
            "WebView2");
        Directory.CreateDirectory(dataFolder);

        // 调试开关：OHMYDESK_WEBVIEW_DEBUG_PORT=9222 时开 CDP，
        // 这样可以直接用 http://127.0.0.1:9222/json 看页面 DOM/console。
        // 关键：覆盖层永远是"被桌面图标列表盖住"的窗口，Chromium 的原生遮挡检测
        // 会把它判定为 occluded 然后停掉合成，于是画面冻结在最初那一帧（只剩 canary）：
        // 现象就是"进程活着、窗口在、屏幕空白"。必须把这几项后台/遮挡优化全关掉。
        var args = "--disable-features=CalculateNativeWinOcclusion " +
                   "--disable-backgrounding-occluded-windows " +
                   "--disable-renderer-backgrounding " +
                   "--disable-background-timer-throttling";

        var options = new CoreWebView2EnvironmentOptions(args);
        var port = Environment.GetEnvironmentVariable("OHMYDESK_WEBVIEW_DEBUG_PORT");
        if (!string.IsNullOrWhiteSpace(port))
        {
            options.AdditionalBrowserArguments =
                options.AdditionalBrowserArguments + $" --remote-debugging-port={port.Trim()} --remote-allow-origins=*";
        }

        return CoreWebView2Environment.CreateAsync(null, dataFolder, options);
    }
}
