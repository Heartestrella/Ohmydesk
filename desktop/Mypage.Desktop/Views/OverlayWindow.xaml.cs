using System.IO;
using System.Text.Json;
using System.Windows;
using System.Windows.Input;
using System.Windows.Interop;
using System.Windows.Threading;
using MessageBox = System.Windows.MessageBox;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.Wpf;
using Point = System.Windows.Point;
using Mypage.Desktop.Hosting;
using Mypage.Desktop.Native;

namespace Mypage.Desktop.Views;

public partial class OverlayWindow : Window
{
    private readonly NativeHostService _host;
    private readonly DispatcherTimer _watchdog;
    private readonly List<Rect> _hitRegions = new();
    private readonly DesktopLayer _requestedLayer;
    private IntPtr _hwnd;
    private IntPtr _desktopParent;
    private DesktopLayer _layer = DesktopLayer.Floating;
    private bool _closingForExit;
    private bool _loaded;
    private DateTime _forceVisibleUntil = DateTime.MinValue;
    private bool _webViewReady;
    private bool _forceHit;
    private DateTime _forceHitAt = DateTime.MinValue;

    public OverlayWindow(NativeHostService host, DesktopLayer? layer = null)
    {
        _host = host;
        _requestedLayer = layer ?? DesktopHost.ResolveLayer();
        InitializeComponent();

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

        // 先决定层级再决定尺寸：注入模式下由父窗口决定大小。
        TryInjectOrFallback();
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

            await core.AddScriptToExecuteOnDocumentCreatedAsync(_host.BuildBootstrapScript(true));
            View.Source = new Uri(_host.BaseUrl + "?desktop=1");
            _webViewReady = true;
        }
        catch (Exception ex)
        {
            MessageBox.Show($"WebView2 初始化失败：{ex.Message}\n\n请确认已安装 Microsoft Edge WebView2 Runtime。",
                "Mypage Desktop", MessageBoxButton.OK, MessageBoxImage.Error);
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
            if (messageType == "mypage.capture")
            {
                var active = root.TryGetProperty("active", out var activeValue) &&
                             activeValue.ValueKind == JsonValueKind.True;
                System.Windows.Application.Current.Dispatcher.Invoke(() =>
                {
                    _forceHit = active;
                    _forceHitAt = active ? DateTime.UtcNow : DateTime.MinValue;
                });
                return;
            }

            if (messageType != "mypage.hit" ||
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

        if (msg != Win32.WM_NCHITTEST || !_webViewReady) return IntPtr.Zero;

        // 壁纸层在图标列表下面，本来就收不到鼠标；真收到了也应该让位给桌面。
        if (_layer == DesktopLayer.Wallpaper)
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
        _watchdog.Stop();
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
            "MypageDesktop",
            "WebView2");
        Directory.CreateDirectory(dataFolder);
        return CoreWebView2Environment.CreateAsync(null, dataFolder);
    }
}
