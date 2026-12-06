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
    private readonly DispatcherTimer _visibilityTimer;
    private readonly List<Rect> _hitRegions = new();
    private IntPtr _hwnd;
    private bool _closingForExit;
    private DateTime _forceVisibleUntil = DateTime.MinValue;
    private bool _webViewReady;
    private bool _forceHit;
    private DateTime _forceHitAt = DateTime.MinValue;

    public OverlayWindow(NativeHostService host)
    {
        _host = host;
        InitializeComponent();

        SourceInitialized += OnSourceInitialized;
        Loaded += OnLoaded;
        PreviewMouseDown += (_, _) => Activate();
        SystemParameters.StaticPropertyChanged += OnSystemParametersChanged;

        _visibilityTimer = new DispatcherTimer(DispatcherPriority.Background)
        {
            Interval = TimeSpan.FromMilliseconds(600)
        };
        _visibilityTimer.Tick += (_, _) => UpdateDesktopVisibility();
        _visibilityTimer.Start();

        // 首次启动先强制显示 12 秒，方便在终端/IDE 前台时也能看到覆盖层并验证。
        _forceVisibleUntil = DateTime.UtcNow.AddSeconds(12);
    }

    private void OnSourceInitialized(object? sender, EventArgs e)
    {
        _hwnd = new WindowInteropHelper(this).Handle;
        var source = HwndSource.FromHwnd(_hwnd);
        source?.AddHook(WndProc);
        ApplyToolWindowStyle();
        UpdateBounds();
    }

    private async void OnLoaded(object sender, RoutedEventArgs e)
    {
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
        if (msg != Win32.WM_NCHITTEST || !_webViewReady) return IntPtr.Zero;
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
        Win32.SetWindowPos(_hwnd, Win32.HWND_TOPMOST, 0, 0, 0, 0,
            Win32.SWP_NOMOVE | Win32.SWP_NOSIZE | Win32.SWP_NOACTIVATE | Win32.SWP_SHOWWINDOW);
    }

    private void UpdateBounds()
    {
        var area = SystemParameters.WorkArea;
        Left = area.Left;
        Top = area.Top;
        Width = area.Width;
        Height = area.Height;
    }

    private void OnSystemParametersChanged(object? sender, System.ComponentModel.PropertyChangedEventArgs e)
    {
        if (e.PropertyName is nameof(SystemParameters.WorkArea) or nameof(SystemParameters.PrimaryScreenWidth))
            Dispatcher.BeginInvoke(UpdateBounds);
    }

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
        _visibilityTimer.Stop();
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
        _visibilityTimer.Stop();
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
