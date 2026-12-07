using System.Threading;
using System.Windows;
using System.Windows.Threading;
using MessageBox = System.Windows.MessageBox;
using Mypage.Desktop.Hosting;
using Mypage.Desktop.Native;
using Mypage.Desktop.Views;

namespace Mypage.Desktop;

public partial class App : System.Windows.Application
{
    private Mutex? _singleInstance;
    private NativeHostService? _host;
    private OverlayWindow? _overlay;
    private ControlPanelWindow? _controlPanel;
    private TrayIcon? _tray;
    private bool _exitRequested;
    private DesktopLayer _desiredLayer = DesktopHost.ResolveLayer();

    public NativeHostService Host => _host ?? throw new InvalidOperationException("Native host has not started.");

    protected override async void OnStartup(StartupEventArgs e)
    {
        base.OnStartup(e);

        _singleInstance = new Mutex(true, @"Local\Mypage.Desktop.SingleInstance", out var isFirst);
        if (!isFirst)
        {
            MessageBox.Show("Mypage Desktop 已经在运行。", "Mypage Desktop",
                MessageBoxButton.OK, MessageBoxImage.Information);
            Shutdown();
            return;
        }

        DispatcherUnhandledException += (_, args) =>
        {
            MessageBox.Show(args.Exception.Message, "Mypage Desktop 发生错误",
                MessageBoxButton.OK, MessageBoxImage.Error);
            args.Handled = true;
        };

        try
        {
            _host = new NativeHostService();
            await _host.StartAsync();

            _overlay = CreateOverlay();
            _overlay.Show();

            _tray = new TrayIcon(this);

            // HTTP 调试入口（/desktop/*）也走同一条切换逻辑。
            _host.RequestDesktopLayer = layer => Dispatcher.Invoke(() => SetDesktopLayer(layer));
            _host.ReadDesktopLayer = () => CurrentDesktopLayer;
            _host.RequestOverlayReload = () => Dispatcher.Invoke(() => ReloadOverlay("http"));
        }
        catch (Exception ex)
        {
            MessageBox.Show($"启动失败：{ex.Message}", "Mypage Desktop",
                MessageBoxButton.OK, MessageBoxImage.Error);
            Shutdown();
        }
    }

    public void ShowControlPanel()
    {
        if (_host is null) return;

        if (_controlPanel is null)
        {
            _controlPanel = new ControlPanelWindow(_host);
            _controlPanel.Closed += (_, _) => _controlPanel = null;
        }

        if (!_controlPanel.IsVisible) _controlPanel.Show();
        if (_controlPanel.WindowState == WindowState.Minimized)
            _controlPanel.WindowState = WindowState.Normal;

        _controlPanel.Activate();
    }

    public void ToggleDesktopOverlay()
    {
        _overlay?.ToggleForcedVisibility();
    }

    public DesktopLayer CurrentDesktopLayer => _overlay?.CurrentLayer ?? _desiredLayer;

    /// <summary>
    /// 换层不能复用同一个 hwnd：分层窗口脱挂再挂回来就不出画面了，只能整窗重建。
    /// </summary>
    public void SetDesktopLayer(DesktopLayer layer)
    {
        _desiredLayer = layer;

        if (_overlay is null) return;
        if (_overlay.CurrentLayer == layer) return;

        DesktopLog.Write($"switch layer -> {layer} (rebuild overlay)");

        var old = _overlay;
        _overlay = null;
        var next = CreateOverlay();
        _overlay = next;
        next.Show();
        old.CloseForExit();
    }

    /// <summary>
    /// 强制重建覆盖层。分层窗口偶尔会丢失 DWM 表面（画面还在渲染、屏幕却什么都不显示），
    /// 唯一可靠的恢复方式就是整窗重建——自愈探针和 /desktop/reload 都走这里。
    /// </summary>
    public void ReloadOverlay(string reason)
    {
        if (_overlay is null || _exitRequested) return;

        DesktopLog.Write($"reload overlay ({reason})");

        var old = _overlay;
        _overlay = null;
        var next = CreateOverlay();
        _overlay = next;
        next.Show();
        old.CloseForExit();
    }

    /// <summary>
    /// 注入模式下窗口是 explorer 桌面的子窗口，explorer 重启会把窗口一起销毁。
    /// 这里等 shell 回来再重建，避免没有 Progman 时每 0.8 秒重建一次的抖动。
    /// </summary>
    private OverlayWindow CreateOverlay()
    {
        var overlay = new OverlayWindow(_host!, _desiredLayer);
        overlay.Lost += (_, _) =>
        {
            if (_exitRequested || !ReferenceEquals(_overlay, overlay)) return;
            _overlay = null;
            QueueOverlayRebuild(0);
        };
        overlay.Closed += (_, _) =>
        {
            if (_exitRequested) return;
            if (!ReferenceEquals(_overlay, overlay)) return;

            _overlay = null;
            QueueOverlayRebuild(0);
        };
        return overlay;
    }

    private void QueueOverlayRebuild(int attempt)
    {
        var delay = attempt == 0 ? TimeSpan.FromMilliseconds(300) : TimeSpan.FromSeconds(2);
        var timer = new DispatcherTimer(DispatcherPriority.Background) { Interval = delay };
        timer.Tick += (_, _) =>
        {
            timer.Stop();

            if (_exitRequested || _host is null || _overlay is not null) return;

            if (!DesktopHost.IsShellAvailable())
            {
                DesktopLog.Write($"shell not ready, retry #{attempt + 1}");
                QueueOverlayRebuild(Math.Min(attempt + 1, 30));
                return;
            }

            DesktopLog.Write("rebuilding overlay after shell restart");
            _overlay = CreateOverlay();
            _overlay.Show();
        };
        timer.Start();
    }

    public void ExitApplication()
    {
        _exitRequested = true;
        _tray?.Dispose();
        _tray = null;

        _controlPanel?.Close();
        _controlPanel = null;

        _overlay?.CloseForExit();
        _overlay = null;

        _host?.Dispose();
        _host = null;

        Shutdown();
    }

    protected override void OnExit(ExitEventArgs e)
    {
        _tray?.Dispose();
        _host?.Dispose();
        _singleInstance?.Dispose();
        base.OnExit(e);
    }
}
