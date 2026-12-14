using System.Runtime.InteropServices;
using System.Text.Json.Nodes;
using Microsoft.UI.Xaml;
using Ohmydesk.Settings.Services;

namespace Ohmydesk.Settings;

public partial class App : Application
{
    // 单实例：桌面图标连点时，只允许一个设置窗口存在；
    // 后启动的进程负责把已有窗口唤到前台，然后自己退出。
    private const string InstanceMutexName = @"Local\Ohmydesk.Settings.Instance";
    private const string ActivateEventName = @"Local\Ohmydesk.Settings.Activate";

    private static Mutex? _instanceMutex;
    private static EventWaitHandle? _activateEvent;

    public static HostClient Host { get; } = new();
    public static ConfigDraft? Config { get; private set; }
    public static string ConfigRoot { get; private set; } = "";

    public static MainWindow? MainWindow { get; private set; }

    public App()
    {
        InitializeComponent();
    }

    protected override void OnLaunched(LaunchActivatedEventArgs args)
    {
        if (!ClaimSingleInstance())
        {
            _instanceMutex?.Dispose();
            Environment.Exit(0);
            return;
        }

        MainWindow = new MainWindow();
        MainWindow.Activate();
        SaveWindowState(MainWindow);
        ListenForActivation();
    }

    private static string WindowStatePath =>
        Path.Combine(Path.GetTempPath(), "ohmydesk-settings-window.txt");

    /// <summary>把主窗口句柄写到临时文件，后启动的进程据此直接把窗口拉到前台。</summary>
    private static void SaveWindowState(MainWindow window)
    {
        try
        {
            var hwnd = WinRT.Interop.WindowNative.GetWindowHandle(window);
            if (hwnd == IntPtr.Zero) return;
            File.WriteAllText(WindowStatePath, hwnd.ToInt64().ToString());
        }
        catch { /* 忽略 */ }
    }

    private static void TryActivateFromStateFile()
    {
        try
        {
            if (!File.Exists(WindowStatePath)) return;
            if (!long.TryParse(File.ReadAllText(WindowStatePath).Trim(), out var raw) || raw == 0) return;

            var hwnd = new IntPtr(raw);
            if (!IsWindow(hwnd)) return;
            if (IsIconic(hwnd)) ShowWindow(hwnd, SwRestore);
            BringWindowToTop(hwnd);
            SetForegroundWindow(hwnd);
        }
        catch { /* 忽略 */ }
    }

    /// <summary>抢到互斥体就是首个实例；否则给已有的那个发一次唤醒信号。</summary>
    private static bool ClaimSingleInstance()
    {
        bool created;
        try
        {
            _instanceMutex = new Mutex(true, InstanceMutexName, out created);
        }
        catch
        {
            // 互斥体不可用时宁可多开，也不要打不开设置。
            return true;
        }

        if (created)
        {
            _activateEvent = new EventWaitHandle(false, EventResetMode.AutoReset, ActivateEventName);
            return true;
        }

        try
        {
            // 把“可以抢前台”的权限移交给已有实例，否则它的 SetForegroundWindow 会被系统拒绝。
            AllowSetForegroundWindow(AsfwAny);
        }
        catch { /* 忽略 */ }

        // 自己先抢一次：本进程是被用户点击拉起的，通常持有前台权限。
        TryActivateFromStateFile();

        try
        {
            using var existing = EventWaitHandle.OpenExisting(ActivateEventName);
            existing.Set();
        }
        catch
        {
            // 首个实例还在启动中或事件尚未建立，直接退出即可。
        }

        return false;
    }

    private static void ListenForActivation()
    {
        var signal = _activateEvent;
        if (signal is null) return;

        var thread = new Thread(() =>
        {
            while (true)
            {
                signal.WaitOne();

                // 首个实例可能还在建窗口，等它一会儿再说。
                for (var i = 0; i < 40; i++)
                {
                    var window = MainWindow;
                    if (window is not null)
                    {
                        var target = window;
                        target.DispatcherQueue.TryEnqueue(() => BringToFront(target));
                        break;
                    }
                    Thread.Sleep(150);
                }
            }
        })
        {
            IsBackground = true,
            Name = "SettingsActivation"
        };
        thread.Start();
    }

    private const int SwRestore = 9;
    private const uint SwpNoSize = 0x0001;
    private const uint SwpNoMove = 0x0002;
    private const uint SwpShowWindow = 0x0040;
    private const uint SwpNoActivate = 0x0010;
    private const int AsfwAny = -1;

    [DllImport("user32.dll")]
    private static extern bool AllowSetForegroundWindow(int dwProcessId);

    [DllImport("user32.dll")]
    private static extern bool IsIconic(IntPtr hWnd);

    [DllImport("user32.dll")]
    private static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);

    [DllImport("user32.dll")]
    private static extern bool SetForegroundWindow(IntPtr hWnd);

    [DllImport("user32.dll")]
    private static extern bool BringWindowToTop(IntPtr hWnd);

    [DllImport("user32.dll")]
    private static extern void SwitchToThisWindow(IntPtr hWnd, bool altTab);

    [DllImport("user32.dll")]
    private static extern bool IsWindowVisible(IntPtr hWnd);

    [DllImport("user32.dll")]
    private static extern bool IsWindowEnabled(IntPtr hWnd);

    [DllImport("user32.dll")]
    private static extern int GetWindowTextLength(IntPtr hWnd);

    [DllImport("user32.dll")]
    private static extern IntPtr GetForegroundWindow();

    [DllImport("user32.dll")]
    private static extern int GetWindowThreadProcessId(IntPtr hWnd, out int pid);

    [DllImport("kernel32.dll")]
    private static extern int GetCurrentThreadId();

    [DllImport("user32.dll")]
    private static extern bool AttachThreadInput(int attach, int attachTo, bool on);

    [DllImport("user32.dll")]
    private static extern bool SetWindowPos(IntPtr hWnd, IntPtr hWndInsertAfter,
        int x, int y, int cx, int cy, uint flags);

    [DllImport("user32.dll")]
    private static extern bool IsWindow(IntPtr hWnd);

    [StructLayout(LayoutKind.Sequential)]
    private struct FlashInfo
    {
        public uint Size;
        public IntPtr Window;
        public uint Flags;
        public uint Count;
        public uint Timeout;
    }

    private const uint FlashAll = 0x00000003;
    private const uint FlashTimerNoForeground = 0x0000000C;

    [DllImport("user32.dll")]
    private static extern bool FlashWindowEx(ref FlashInfo info);

    /// <summary>把已有窗口从最小化恢复并顶到最前。</summary>
    public static void BringToFront(MainWindow window)
    {
        try
        {
            var hwnd = WinRT.Interop.WindowNative.GetWindowHandle(window);
            if (hwnd == IntPtr.Zero) return;

            if (IsIconic(hwnd)) ShowWindow(hwnd, SwRestore);
            window.Activate();

            // 跨进程抢前台会被系统拦下，先把自己挂到当前前台线程上再抢。
            var foreground = GetForegroundWindow();
            var foregroundThread = foreground == IntPtr.Zero
                ? 0
                : GetWindowThreadProcessId(foreground, out _);
            var currentThread = GetCurrentThreadId();

            var attached = foregroundThread != 0 &&
                           foregroundThread != currentThread &&
                           AttachThreadInput(currentThread, foregroundThread, true);
            try
            {
                BringWindowToTop(hwnd);
                if (!SetForegroundWindow(hwnd))
                {
                    // SetForegroundWindow 被前台锁拒绝时的老牌兜底。
                    SwitchToThisWindow(hwnd, true);
                }
            }
            finally
            {
                if (attached) AttachThreadInput(currentThread, foregroundThread, false);
            }

            // 系统偶尔仍拒绝抢前台，置顶→取消置顶→压到普通层最上面，
            // 这样即使抢不到焦点，窗口也一定浮到最前可见（不抢焦点）。
            var flags = SwpNoMove | SwpNoSize | SwpShowWindow | SwpNoActivate;
            SetWindowPos(hwnd, new IntPtr(-1), 0, 0, 0, 0, flags);
            SetWindowPos(hwnd, new IntPtr(-2), 0, 0, 0, 0, flags);
            SetWindowPos(hwnd, IntPtr.Zero, 0, 0, 0, 0, flags);

            // 前台锁被别的窗口占着时至少闪一下任务栏，让用户知道窗口在哪。
            if (GetForegroundWindow() != hwnd)
            {
                var flash = new FlashInfo
                {
                    Size = (uint)Marshal.SizeOf(typeof(FlashInfo)),
                    Window = hwnd,
                    Flags = FlashAll | FlashTimerNoForeground,
                    Count = 3
                };
                FlashWindowEx(ref flash);
            }
        }
        catch
        {
            // 窗口已销毁等情况直接忽略。
        }
    }

    public static async Task<ConfigDraft> LoadConfigAsync()
    {
        var envelope = await Host.GetJsonAsync("/config");
        Config = ConfigDraft.FromEnvelope(envelope);
        ConfigRoot = Config.RootPath;
        return Config;
    }

    public static async Task<bool> SaveConfigAsync(ConfigDraft draft)
    {
        var result = await Host.PostJsonAsync("/config", draft.ToJson());
        if (result["ok"]?.GetValue<bool>() != true)
            throw new InvalidOperationException(result["error"]?.GetValue<string>() ?? "配置保存失败");

        Config = draft;
        if (!string.IsNullOrWhiteSpace(draft.RootPath)) ConfigRoot = draft.RootPath;

        // 覆盖层关闭时不再回写旧配置，这里可以让它重新读盘。
        try
        {
            var reload = await Host.PostJsonAsync("/desktop/reload");
            return reload["ok"]?.GetValue<bool>() == true;
        }
        catch
        {
            return false;
        }
    }

    public static async Task<string> GetVersionAsync()
    {
        try
        {
            var health = await Host.GetJsonAsync("/health");
            return health["version"]?.GetValue<string>() ?? "0.8.0";
        }
        catch
        {
            return "0.8.0";
        }
    }

    public static JsonObject? TryParse(string json)
    {
        try { return JsonNode.Parse(json) as JsonObject; }
        catch { return null; }
    }
}
