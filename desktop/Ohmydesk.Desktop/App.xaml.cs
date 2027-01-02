using System.Diagnostics;
using System.IO;
using System.Threading;
using System.Windows;
using System.Windows.Threading;
using MessageBox = System.Windows.MessageBox;
using Ohmydesk.Desktop.Hosting;
using Ohmydesk.Desktop.Native;
using Ohmydesk.Desktop.Views;

namespace Ohmydesk.Desktop;

public partial class App : System.Windows.Application
{
    private const int DesktopIconHideMaxAttempts = 200;
    private const int DesktopIconsHiddenToastMs = 3600;
    private const string DesktopIconsHiddenToast = "已自动隐藏桌面图标，可在托盘菜单恢复";

    private Mutex? _singleInstance;
    private EventWaitHandle? _showSettingsSignal;
    private Thread? _settingsSignalThread;
    private NativeHostService? _host;
    private IDesktopOverlay? _overlay;
    private ControlPanelWindow? _controlPanel;
    private TrayIcon? _tray;
    private bool _exitRequested;
    private bool _startupBoosted;
    private bool _overlayReady;
    private DateTime _processStartedAt;
    private DispatcherTimer? _startupPriorityFallback;
    private DispatcherTimer? _desktopIconHideTimer;
    private int _desktopIconHideAttempts;
    private string? _pendingToast;
    private DesktopLayer _desiredLayer = DesktopHost.ResolveLayer();
    private readonly UpdateService _updates = new();

    public NativeHostService Host => _host ?? throw new InvalidOperationException("Native host has not started.");

    protected override async void OnStartup(StartupEventArgs e)
    {
        base.OnStartup(e);

        var background = e.Args.Any(arg =>
            string.Equals(arg, "--background", StringComparison.OrdinalIgnoreCase));

        _singleInstance = new Mutex(true, @"Local\Ohmydesk.Desktop.SingleInstance", out var isFirst);
        // 第二个实例不再弹"已经在运行"：它只负责叫醒第一个实例打开设置窗口，
        // 这样开始菜单/桌面快捷方式双击宿主 exe 也能直接进设置。
        _showSettingsSignal = new EventWaitHandle(
            false, EventResetMode.AutoReset, @"Local\Ohmydesk.Desktop.ShowSettings", out _);

        if (!isFirst)
        {
            try { _showSettingsSignal.Set(); } catch { /* 对方正在退出 */ }
            Shutdown();
            return;
        }

        StartStartupBoost();
        StartSettingsSignalPump();

        DispatcherUnhandledException += (_, args) =>
        {
            MessageBox.Show(args.Exception.Message, "Ohmydesk Desktop 发生错误",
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
            StartDesktopIconAutoHide();
            _ = CheckForUpdatesOnStartupAsync();

            // 用户直接双击宿主时打开内置设置窗口；--background
            // 只用于开机启动，不弹窗。
            if (!background)
                _ = Dispatcher.BeginInvoke(new Action(ShowControlPanel));

            // 桌面层调试入口（/desktop/*）也走同一条切换逻辑。
            _host.RequestDesktopLayer = layer => Dispatcher.Invoke(() => SetDesktopLayer(layer));
            _host.ReadDesktopLayer = () => CurrentDesktopLayer;
            // 设置窗口是通过 host object 同步调用进来的，此时正在 UI 线程上；
            // 直接 Invoke 会在同一条调用栈里重建覆盖层（新 WebView2 + 窗口），
            // 和还在等待返回的桥调用互相卡死。排到消息队列里等这次请求返回后再重建。
            _host.RequestOverlayReload = () => Dispatcher.BeginInvoke(new Action(() => ReloadOverlay("http")));
            _host.RequestOverlayToggle = () => Dispatcher.Invoke(ToggleDesktopOverlay);
            _host.RequestExit = () => Dispatcher.Invoke(ExitApplication);
        }
        catch (Exception ex)
        {
            MessageBox.Show($"启动失败 {ex.Message}", "Ohmydesk Desktop",
                MessageBoxButton.OK, MessageBoxImage.Error);
            Shutdown();
        }
    }

    /// <summary>
    /// 启动阶段临时把进程提到 High（最高的非 RealTime 档位），首屏渲染完成后恢复 Normal。
    /// 安装器注册的计划任务也会以 High 启动；这里再兜底一次，兼容启动文件夹回退和直接运行。
    /// </summary>
    private void StartStartupBoost()
    {
        _processStartedAt = GetProcessStartTime();
        try
        {
            using var process = Process.GetCurrentProcess();
            var original = process.PriorityClass;
            if (original != ProcessPriorityClass.High && original != ProcessPriorityClass.RealTime)
                process.PriorityClass = ProcessPriorityClass.High;
            _startupBoosted = true;
            DesktopLog.Write($"startup priority boost -> High (from {original})");
        }
        catch (Exception ex)
        {
            DesktopLog.Write($"startup priority boost failed: {ex.GetType().Name} {ex.Message}");
        }

        // 提前启动 WebView2 环境初始化，与宿主测试服务器初始化并行。
        _ = PrewarmWebViewAsync();

        _startupPriorityFallback = new DispatcherTimer(DispatcherPriority.Background)
        {
            Interval = TimeSpan.FromSeconds(15)
        };
        _startupPriorityFallback.Tick += (_, _) => FinishStartup("timeout");
        _startupPriorityFallback.Start();
    }

    private static async Task PrewarmWebViewAsync()
    {
        try
        {
            await WebViewEnvironment.GetAsync().ConfigureAwait(false);
        }
        catch (Exception ex)
        {
            DesktopLog.Write($"webview prewarm failed: {ex.GetType().Name} {ex.Message}");
        }
    }

    public void NotifyOverlayReady(string source)
    {
        if (!Dispatcher.CheckAccess())
        {
            _ = Dispatcher.BeginInvoke(new Action(() => NotifyOverlayReady(source)));
            return;
        }
        FinishStartup(source);
        FlushPendingToast();
    }

    /// <summary>
    /// 启动时默认隐藏 Windows 桌面图标，并在右上角悬浮消息里告诉用户。
    /// 登录初期 explorer 可能还没把桌面视图建好，所以用定时器重试直到成功或超时。
    /// </summary>
    private void StartDesktopIconAutoHide()
    {
        _desktopIconHideAttempts = 0;
        _desktopIconHideTimer = new DispatcherTimer(DispatcherPriority.Background)
        {
            Interval = TimeSpan.FromMilliseconds(300)
        };
        _desktopIconHideTimer.Tick += (_, _) => TryAutoHideDesktopIcons();
        _desktopIconHideTimer.Start();
        TryAutoHideDesktopIcons();
    }

    private void TryAutoHideDesktopIcons()
    {
        _desktopIconHideAttempts++;
        var result = DesktopIconVisibility.HideForStartup(_desktopIconHideAttempts);

        if (result is DesktopIconVisibility.HideResult.ShellNotReady or DesktopIconVisibility.HideResult.Failed)
        {
            if (_desktopIconHideAttempts < DesktopIconHideMaxAttempts) return;
            StopDesktopIconHideTimer();
            DesktopLog.Write($"startup desktop icons hide gave up after {_desktopIconHideAttempts} attempts ({result})");
            return;
        }

        StopDesktopIconHideTimer();
        DesktopLog.Write($"startup desktop icons {(result == DesktopIconVisibility.HideResult.Hidden ? "hidden" : "already hidden")} attempts={_desktopIconHideAttempts}");
        ShowToast(DesktopIconsHiddenToast, "ok", DesktopIconsHiddenToastMs);
    }

    private void StopDesktopIconHideTimer()
    {
        _desktopIconHideTimer?.Stop();
        _desktopIconHideTimer = null;
    }

    public void ToggleDesktopIcons()
    {
        var hidden = DesktopIconVisibility.Toggle();
        if (hidden is null)
        {
            DesktopLog.Write("toggle desktop icons skipped: desktop icon list unavailable or unchanged");
            return;
        }

        var message = hidden.Value ? "已隐藏桌面图标" : "已显示桌面图标";
        DesktopLog.Write($"desktop icons toggled -> {(hidden.Value ? "hidden" : "visible")}");
        ShowToast(message, "ok", 2200);
    }

    private void ShowToast(string message, string level, int duration)
    {
        if (_overlay is not null)
        {
            _overlay.ShowToast(message, level, duration);
            return;
        }
        _pendingToast = message;
    }

    private void FlushPendingToast()
    {
        var message = _pendingToast;
        if (message is null || _overlay is null) return;
        _pendingToast = null;
        _overlay.ShowToast(message, "ok", DesktopIconsHiddenToastMs);
    }

    private void FinishStartup(string source)
    {
        if (_overlayReady) return;
        _overlayReady = true;

        _startupPriorityFallback?.Stop();
        _startupPriorityFallback = null;

        var elapsedMs = Math.Max(0, (DateTime.Now - _processStartedAt).TotalMilliseconds);
        if (_startupBoosted)
        {
            _startupBoosted = false;
            try
            {
                using var process = Process.GetCurrentProcess();
                process.PriorityClass = ProcessPriorityClass.Normal;
                DesktopLog.Write($"startup complete source={source} elapsedMs={elapsedMs:F0} priority=Normal");
                return;
            }
            catch (Exception ex)
            {
                DesktopLog.Write($"startup priority restore failed: {ex.GetType().Name} {ex.Message}");
            }
        }
        DesktopLog.Write($"startup complete source={source} elapsedMs={elapsedMs:F0}");
    }

    private static DateTime GetProcessStartTime()
    {
        try
        {
            using var process = Process.GetCurrentProcess();
            return process.StartTime;
        }
        catch
        {
            return DateTime.Now;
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
        _controlPanel.Topmost = true;
        _controlPanel.Topmost = false;
    }

    /// <summary>
    /// 第二个实例按下 exe 时只会 Set 这个事件；这里在后台等信号，
    /// 回到 UI 线程打开设置窗口。用 500ms 轮询是为了退出时能干净收线程。
    /// </summary>
    private void StartSettingsSignalPump()
    {
        var signal = _showSettingsSignal;
        if (signal is null) return;

        _settingsSignalThread = new Thread(() =>
        {
            while (!_exitRequested)
            {
                bool hit;
                try { hit = signal.WaitOne(TimeSpan.FromMilliseconds(500)); }
                catch (ObjectDisposedException) { return; }
                catch { return; }

                if (!hit) continue;
                if (_exitRequested) return;
                Dispatcher.BeginInvoke(new Action(ShowControlPanel));
            }
        })
        {
            IsBackground = true,
            Name = "settings-signal"
        };
        _settingsSignalThread.Start();
    }

    public void ToggleDesktopOverlay()
    {
        _overlay?.ToggleForcedVisibility();
    }

    public void OpenConfigFolder()
    {
        if (_host is null || string.IsNullOrWhiteSpace(_host.ConfigRoot)) return;
        Directory.CreateDirectory(_host.ConfigRoot);
        System.Diagnostics.Process.Start(new System.Diagnostics.ProcessStartInfo
        {
            FileName = "explorer.exe",
            Arguments = $"\"{_host.ConfigRoot}\"",
            UseShellExecute = true
        });
    }

    public async Task CheckForUpdatesAsync(bool interactive)
    {
        try
        {
            var update = await _updates.CheckAsync();
            if (update is null)
            {
                if (interactive)
                    MessageBox.Show($"当前已是最新版本 ({UpdateService.CurrentVersionText})", "Ohmydesk",
                        MessageBoxButton.OK, MessageBoxImage.Information);
                return;
            }

            var answer = MessageBox.Show(
                $"发现新版本 {update.Tag} 当前 {UpdateService.CurrentVersionText}\n\n是否现在下载并安装",
                "Ohmydesk 更新", MessageBoxButton.YesNo, MessageBoxImage.Question);
            if (answer != MessageBoxResult.Yes) return;

            var path = await _updates.DownloadAsync(update);
            UpdateService.LaunchInstaller(path);
            ExitApplication();
        }
        catch (Exception ex)
        {
            if (interactive)
                MessageBox.Show($"检查更新失败 {ex.Message}", "Ohmydesk 更新",
                    MessageBoxButton.OK, MessageBoxImage.Warning);
            else
                DesktopLog.Write($"检查更新失败: {ex.GetType().Name} {ex.Message}");
        }
    }

    private async Task CheckForUpdatesOnStartupAsync()
    {
        try
        {
            await Task.Delay(TimeSpan.FromSeconds(10));
            var update = await _updates.CheckAsync();
            if (update is not null) _tray?.ShowUpdateAvailable(update.Tag);
        }
        catch (Exception ex)
        {
            DesktopLog.Write($"启动检查更新失败: {ex.GetType().Name} {ex.Message}");
        }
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
    ///
    /// 壳的选择：
    ///   build >= 22000（Win11 24H2/25H2 的新 Progman 拓扑）→ 原生宿主（创建期带 NRB，WPF 补不上）
    ///   其余 → WPF 覆盖层（一直在用、已验证）
    /// 可用 OHMYDESK_DESKTOP_SHELL=wpf|native 强制指定，方便出问题时回退。
    /// </summary>
    private IDesktopOverlay CreateOverlay()
    {
        var shell = Environment.GetEnvironmentVariable("OHMYDESK_DESKTOP_SHELL")?.Trim().ToLowerInvariant();
        var build = Environment.OSVersion.Version.Build;

        // 默认走原生宿主：自建 HWND + CoreWebView2Controller。
        // Floating 层（独立悬浮窗）和显式 OHMYDESK_DESKTOP_SHELL=wpf 时回退到 WPF 覆盖层。
        var useNative = _desiredLayer != DesktopLayer.Floating && shell != "wpf";

        DesktopLog.Write($"create overlay: shell={(useNative ? "native" : "wpf")} build={build} forced={shell ?? "-"} layer={_desiredLayer}");

        if (useNative)
        {
            var native = new NativeDesktopShell(_host!, _desiredLayer);
            native.Lost += (_, _) =>
            {
                if (_exitRequested || !ReferenceEquals(_overlay, native)) return;
                _overlay = null;
                QueueOverlayRebuild(0);
            };
            native.Closed += (_, _) =>
            {
                if (_exitRequested) return;
                if (!ReferenceEquals(_overlay, native)) return;

                _overlay = null;
                QueueOverlayRebuild(0);
            };
            return native;
        }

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
        StopDesktopIconHideTimer();
        _tray?.Dispose();
        _tray = null;

        _controlPanel?.Close();
        _controlPanel = null;

        _overlay?.CloseForExit();
        _overlay = null;

        _host?.Dispose();
        _host = null;

        try { _showSettingsSignal?.Dispose(); } catch { }
        _showSettingsSignal = null;

        Shutdown();
    }

    protected override void OnExit(ExitEventArgs e)
    {
        _startupPriorityFallback?.Stop();
        _startupPriorityFallback = null;
        StopDesktopIconHideTimer();
        _tray?.Dispose();
        _host?.Dispose();
        try { _showSettingsSignal?.Dispose(); } catch { }
        _showSettingsSignal = null;
        _singleInstance?.Dispose();
        base.OnExit(e);
    }
}
