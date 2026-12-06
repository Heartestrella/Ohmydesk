using System.Threading;
using System.Windows;
using MessageBox = System.Windows.MessageBox;
using Mypage.Desktop.Hosting;
using Mypage.Desktop.Views;

namespace Mypage.Desktop;

public partial class App : System.Windows.Application
{
    private Mutex? _singleInstance;
    private NativeHostService? _host;
    private OverlayWindow? _overlay;
    private ControlPanelWindow? _controlPanel;
    private TrayIcon? _tray;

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

            _overlay = new OverlayWindow(_host);
            _overlay.Show();

            _tray = new TrayIcon(this);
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

    public void ExitApplication()
    {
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
