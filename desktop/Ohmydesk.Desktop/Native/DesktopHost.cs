namespace Ohmydesk.Desktop.Native;

/// <summary>
/// 覆盖层要挂到哪一层桌面上。
/// </summary>
public enum DesktopLayer
{
    /// <summary>桌面底层：作为 WorkerW 的子窗口，排在桌面图标之下，等同系统壁纸。</summary>
    DesktopBottom = 0,

    /// <summary>桌面层：作为 Progman/WorkerW 的子窗口，排在桌面图标之上，可点击，但仍被普通窗口遮挡。</summary>
    Desktop = 1,

    /// <summary>旧行为：独立置顶透明窗口，靠前台窗口类名判断是否显示。</summary>
    Floating = 2
}

/// <summary>
/// 把 WPF 窗口「注入」进 explorer 的桌面窗口树。
///
/// 注意：这里不做 DLL 注入，只是 SetParent 到 Progman / WorkerW 上，
/// 所以 explorer 崩了不会带走本进程，只需要重新挂一次。
/// </summary>
internal static class DesktopHost
{
    private const uint WM_SPAWN_WORKERW = 0x052C;
    private const int GWL_STYLE = -16;

    private const long WS_CHILD = 0x40000000L;
    private const long WS_POPUP = unchecked((long)0x80000000);
    private const long WS_CAPTION = 0x00C00000L;
    private const long WS_THICKFRAME = 0x00040000L;
    private const long WS_SYSMENU = 0x00080000L;
    private const long WS_MINIMIZEBOX = 0x00020000L;
    private const long WS_MAXIMIZEBOX = 0x00010000L;
    private const long WS_VISIBLE = 0x10000000L;
    private const long WS_CLIPCHILDREN = 0x02000000L;

    /// <summary>
    /// 桌面可用区域（排除任务栏）。桌面底层/热区都只铺到这里，
    /// 否则窗口会伸进 Shell_TrayWnd 下面，任务栏点击和歌词卡都会被顶到。
    /// </summary>
    public static System.Drawing.Rectangle GetWorkArea()
    {
        var screen = System.Windows.Forms.Screen.PrimaryScreen;
        if (screen is null) return new System.Drawing.Rectangle(0, 0, 1920, 1080);
        return screen.WorkingArea;
    }

    /// <summary>把屏幕工作区换算成某个桌面父窗口的客户区坐标。</summary>
    public static System.Drawing.Rectangle GetWorkAreaInClient(IntPtr parent)
    {
        var area = GetWorkArea();
        if (parent == IntPtr.Zero) return area;

        var origin = new Win32.POINT();
        if (Win32.ClientToScreen(parent, ref origin))
            area.Offset(-origin.X, -origin.Y);

        if (Win32.GetClientRect(parent, out var client) &&
            client.Width > 0 && client.Height > 0)
            area.Intersect(new System.Drawing.Rectangle(0, 0, client.Width, client.Height));

        return area;
    }

    public static DesktopLayer ResolveLayer()
    {
        var raw = Environment.GetEnvironmentVariable("OHMYDESK_DESKTOP_LAYER")?.Trim().ToLowerInvariant();
        return raw switch
        {
            "floating" or "overlay" or "topmost" => DesktopLayer.Floating,
            "desktop" or "progman" or "icons" => DesktopLayer.Desktop,
            // 默认桌面底层：渲染在图标之下（图标永远压在上面，最像壁纸），
            // 交互由 DesktopHotZone 那个透明热区窗口补上。
            _ => DesktopLayer.DesktopBottom
        };
    }

    /// <summary>原生宿主窗口的落位方案（必须在建窗口之前就算好，NRB 无法事后补）。</summary>
    public enum NativeMode
    {
        Unavailable = 0,
        /// <summary>Progman 的子窗口（24H2+ 带 NRB；Desktop 层也走这个）。</summary>
        ProgmanChild = 1,
        /// <summary>经典布局：图标宿主是独立顶层 WorkerW，窗口作为顶层窗口压在它下面一层。</summary>
        BehindIcons = 2,
        /// <summary>兜底：挂到画壁纸的 WorkerW 下。</summary>
        WorkerWChild = 3,
        /// <summary>经典布局的正解：作为图标宿主 WorkerW 的子窗口，排在 DefView（图标列表）之下。</summary>
        IconHostChild = 4
    }

    public readonly record struct NativePlacement(NativeMode Mode, IntPtr Parent, bool NoRedirectionBitmap, string Reason);

    /// <summary>
    /// 跨版本挑宿主：
    ///  Win11 24H2/25H2：SHELLDLL_DefView 直接挂在 Progman 下，Progman 本体参与合成，
    ///                    壁纸要画成 Progman 的子窗口，且**创建时**带 WS_EX_NOREDIRECTIONBITMAP，
    ///                    再用 SetWindowPos 插到 DefView 后面（= 图标下方）。
    ///  Win10/Server/早期 Win11：图标宿主是顶层 WorkerW（1920x1080），
    ///                    建一个顶层窗口放在它下面一层即可，父窗口给 0。
    ///  其它：退回挂壁纸 WorkerW。
    /// </summary>
    public static NativePlacement ResolveNativePlacement(DesktopLayer layer)
    {
        var progman = Win32.FindWindow("Progman", null);
        if (progman == IntPtr.Zero)
            return new NativePlacement(NativeMode.Unavailable, IntPtr.Zero, false, "no-progman");

        var build = Environment.OSVersion.Version.Build;
        var defViewUnderProgman = Win32.FindWindowEx(progman, IntPtr.Zero, "SHELLDLL_DefView", null) != IntPtr.Zero;
        var iconHost = FindIconHost();
        var iconHostIsTopLevel = iconHost != IntPtr.Zero && Win32.GetParent(iconHost) == IntPtr.Zero;

        // 现场排查用的强制开关（OHMYDESK_DESKTOP_MODE=progman|progman-nrb|iconhost|behind|workerw），
        // 正式使用不设置就走下面的自动判定。
        var forced = Environment.GetEnvironmentVariable("OHMYDESK_DESKTOP_MODE")?.Trim().ToLowerInvariant();
        switch (forced)
        {
            case "progman":
                return new NativePlacement(NativeMode.ProgmanChild, progman, false, "forced progman");
            case "progman-nrb":
                return new NativePlacement(NativeMode.ProgmanChild, progman, true, "forced progman-nrb");
            case "iconhost":
                return new NativePlacement(NativeMode.IconHostChild, iconHost, false, "forced iconhost");
            case "behind":
                return new NativePlacement(NativeMode.BehindIcons, iconHost, false, "forced behind");
        }

        if (layer == DesktopLayer.Desktop)
        {
            var parent = defViewUnderProgman ? progman : FindDesktopContainer(progman);
            return new NativePlacement(NativeMode.ProgmanChild, parent, build >= 22000,
                $"desktop build={build} defview-under-progman={defViewUnderProgman}");
        }

        if (build >= 22000 && defViewUnderProgman)
        {
            // 24H2+ 新拓扑：没有全屏 WorkerW，壁纸与图标都住在 Progman 里。
            return new NativePlacement(NativeMode.ProgmanChild, progman, true, $"progman-nrb build={build}");
        }

        if (iconHostIsTopLevel)
        {
            // 经典拓扑：图标在一个独立顶层 WorkerW 里。IconHostChild 在 Server 2022
            // 上整层不合成（WebView2 的 DComp 表面画不进桌面带），但挂到
            // **壁纸 WorkerW** 下可以正常合成：壁纸 WorkerW 在图标 WorkerW 之下，
            // 所以画面在壁纸之上、图标之下，正好是想要的那一层。
            var desktopWorkerHost = FindDesktopViewHost(progman);
            if (desktopWorkerHost != IntPtr.Zero && desktopWorkerHost != iconHost)
            {
                return new NativePlacement(NativeMode.WorkerWChild, desktopWorkerHost, false,
                    $"workerw-child build={build} iconHost=0x{iconHost.ToInt64():X} host=0x{desktopWorkerHost.ToInt64():X}");
            }
            // 极端兜底：找不到独立壁纸 WorkerW 时，只能压在图标宿主下面一层。
            return new NativePlacement(NativeMode.BehindIcons, iconHost, false,
                $"behind-icons build={build} iconHost=0x{iconHost.ToInt64():X}");
        }

        var desktopViewHost = FindDesktopViewHost(progman);
        if (desktopViewHost != IntPtr.Zero)
        {
            // 分层窗口（WS_EX_LAYERED）不绘制子窗口：挂上去只会得到一块永远不显示的区域。
            // 这种版本退回 Progman 直接做父窗口。
            var ex = Win32.GetWindowLongPtr(desktopViewHost, Win32.GWL_EXSTYLE).ToInt64();
            if ((ex & Win32.WS_EX_LAYERED) != 0 || desktopViewHost == progman)
            {
                return new NativePlacement(NativeMode.ProgmanChild, progman, build >= 22000,
                    $"layered-desktop-host fallback build={build}");
            }
        }

        return new NativePlacement(NativeMode.WorkerWChild, desktopViewHost != IntPtr.Zero ? desktopViewHost : progman, false,
            $"workerw-child build={build} defview-under-progman={defViewUnderProgman}");
    }

    /// <summary>
    /// 把原生窗口按模式摆到正确位置（尺寸 + z 序）。
    /// 注意：SWP_FRAMECHANGED 会触发 WM_NCCALCSIZE，把 WebView2 的合成表面重置掉——
    /// 只在第一次放置时带，之后只在尺寸或 z 序真的变了才动，否则每秒一次的"重排"
    /// 迟早会把画面刷成白屏。
    /// </summary>
    public static void PlaceNative(IntPtr hwnd, NativeMode mode, IntPtr parent, DesktopLayer layer, bool initial = false)
    {
        if (hwnd == IntPtr.Zero || !Win32.IsWindow(hwnd)) return;

        var work = mode == NativeMode.BehindIcons ? GetWorkArea() : GetWorkAreaInClient(parent);
        var width = Math.Max(1, work.Width);
        var height = Math.Max(1, work.Height);
        var x = work.X;
        var y = work.Y;

        IntPtr insertAfter;
        if (mode == NativeMode.BehindIcons)
        {
            var iconHost = FindIconHost();
            if (iconHost == IntPtr.Zero) return;
            insertAfter = iconHost;
        }
        else if (mode == NativeMode.ProgmanChild && layer == DesktopLayer.DesktopBottom)
        {
            var defView = Win32.FindWindowEx(parent, IntPtr.Zero, "SHELLDLL_DefView", null);
            insertAfter = defView != IntPtr.Zero ? defView : Win32.HWND_TOP;
        }
        else if (mode == NativeMode.IconHostChild)
        {
            var defView = Win32.FindWindowEx(parent, IntPtr.Zero, "SHELLDLL_DefView", null);
            insertAfter = defView != IntPtr.Zero ? defView : Win32.HWND_TOP;
        }
        else if (layer == DesktopLayer.DesktopBottom)
        {
            insertAfter = Win32.HWND_BOTTOM;
        }
        else
        {
            insertAfter = Win32.HWND_TOP;
        }

        if (!initial &&
            Win32.GetWindowRect(hwnd, out var current) &&
            current.Width == width && current.Height == height &&
            Win32.GetWindow(hwnd, Win32.GW_HWNDPREV) == insertAfter)
        {
            return;
        }

        var flags = Win32.SWP_NOACTIVATE | Win32.SWP_SHOWWINDOW | Win32.SWP_NOOWNERZORDER;
        if (initial) flags |= Win32.SWP_FRAMECHANGED;

        Win32.SetWindowPos(hwnd, insertAfter, x, y, width, height, flags);
    }

    public static IntPtr GetParentSafe(IntPtr hwnd) => hwnd == IntPtr.Zero ? IntPtr.Zero : Win32.GetParent(hwnd);

    /// <summary>
    /// 无条件重排（尺寸 + z 序）。看门狗每轮调用：explorer 刷新、Win+D、换分辨率都会把 z 序打乱，
    /// 只补尺寸不补 z 序的话窗口可能被壁纸 WorkerW 盖住。
    /// </summary>
    public static void Reassert(IntPtr hwnd, IntPtr parent, DesktopLayer layer)
    {
        if (hwnd == IntPtr.Zero || parent == IntPtr.Zero) return;
        if (!Win32.IsWindow(hwnd) || !Win32.IsWindow(parent)) return;

        var work = GetWorkAreaInClient(parent);
        var width = Math.Max(1, work.Width);
        var height = Math.Max(1, work.Height);

        IntPtr insertAfter;
        if (layer == DesktopLayer.DesktopBottom)
        {
            // Progman 布局下必须压在 SHELLDLL_DefView 正下方：放 HWND_BOTTOM 会沉到壁纸 WorkerW 底下。
            var defView = Win32.FindWindowEx(parent, IntPtr.Zero, "SHELLDLL_DefView", null);
            insertAfter = defView != IntPtr.Zero ? defView : Win32.HWND_BOTTOM;
            if (defView == IntPtr.Zero) insertAfter = Win32.HWND_TOP;
        }
        else
        {
            insertAfter = Win32.HWND_TOP;
        }

        // 不带 SWP_FRAMECHANGED：它会让 WebView2 重建合成表面，每秒一次必然白屏。
        Win32.SetWindowPos(hwnd, insertAfter, work.X, work.Y, width, height,
            Win32.SWP_NOACTIVATE | Win32.SWP_SHOWWINDOW | Win32.SWP_NOOWNERZORDER);
    }

    public static bool TryAttach(IntPtr hwnd, DesktopLayer layer, out IntPtr parent)
    {
        parent = IntPtr.Zero;
        if (hwnd == IntPtr.Zero || layer == DesktopLayer.Floating) return false;

        var progman = Win32.FindWindow("Progman", null);
        if (progman == IntPtr.Zero) return false;

        var container = FindDesktopContainer(progman);
        if (container == IntPtr.Zero) return false;

        if (layer == DesktopLayer.Desktop)
        {
            parent = container;
        }
        else
        {
            var desktopViewHost = FindDesktopViewHost(progman);
            parent = desktopViewHost != IntPtr.Zero ? desktopViewHost : container;
        }

        // WPF 建出来的是 WS_POPUP 顶层窗口，必须先改成 WS_CHILD，否则 SetParent 之后
        // 它仍然按屏幕坐标绘制、也不会跟着父窗口裁剪。
        var style = Win32.GetWindowLongPtr(hwnd, GWL_STYLE).ToInt64();
        style &= ~(WS_POPUP | WS_CAPTION | WS_THICKFRAME | WS_SYSMENU | WS_MINIMIZEBOX | WS_MAXIMIZEBOX);
        style |= WS_CHILD | WS_VISIBLE | WS_CLIPCHILDREN;
        Win32.SetWindowLongPtr(hwnd, GWL_STYLE, new IntPtr(style));

        // SetParent 返回旧父窗口，顶层时也是 0，所以用 GetParent 复核结果。
        Win32.SetParent(hwnd, parent);
        if (Win32.GetParent(hwnd) != parent)
        {
            Detach(hwnd);
            parent = IntPtr.Zero;
            return false;
        }

        Fit(hwnd, parent, layer);
        return true;
    }

    /// <summary>explorer 的桌面窗口在不在。资源管理器重启期间会短暂为 false。</summary>
    public static bool IsShellAvailable() => Win32.FindWindow("Progman", null) != IntPtr.Zero;

    /// <summary>桌面根窗口 Progman。25H2 起 DefView 直接挂在它下面，热区也挂这里。</summary>
    public static IntPtr FindProgman() => Win32.FindWindow("Progman", null);

    /// <summary>当前桌面图标层（SHELLDLL_DefView）；空白区域左键要转发给它。</summary>
    public static IntPtr FindDefView()
    {
        var progman = FindProgman();
        var direct = Win32.FindWindowEx(progman, IntPtr.Zero, "SHELLDLL_DefView", null);
        if (direct != IntPtr.Zero) return direct;

        var iconHost = FindIconHost();
        return iconHost == IntPtr.Zero
            ? IntPtr.Zero
            : Win32.FindWindowEx(iconHost, IntPtr.Zero, "SHELLDLL_DefView", null);
    }

    /// <summary>
    /// 装桌面图标的那个 WorkerW（SHELLDLL_DefView 的父窗口）。
    /// 想压在图标上面、又不想浮在普通窗口之上，就得把热区挂到它下面。
    /// </summary>
    public static IntPtr FindIconHost()
    {
        var result = IntPtr.Zero;
        Win32.EnumWindows((hwnd, _) =>
        {
            if (!string.Equals(Win32.GetClassName(hwnd), "WorkerW", StringComparison.Ordinal))
                return true;
            if (Win32.FindWindowEx(hwnd, IntPtr.Zero, "SHELLDLL_DefView", null) == IntPtr.Zero)
                return true;

            result = hwnd;
            return false;
        }, IntPtr.Zero);

        return result;
    }

    /// <summary>
    /// WebView2 视觉托管会额外建一个**顶层**输入窗口（Chrome_WidgetWin_1，铺满整个控件），
    /// 它排在所有窗口之上、替页面收鼠标。窗口被塞进桌面以后，这个顶层窗口会把整个桌面的
    /// 点击全部吃掉（图标点不动、右键菜单弹不出来），所以必须找到它并设成点击穿透。
    /// </summary>
    public static IntPtr FindWebViewInputWindow(IntPtr overlayHwnd)
    {
        if (!Win32.GetWindowRect(overlayHwnd, out var target)) return IntPtr.Zero;

        var found = IntPtr.Zero;
        Win32.EnumWindows((hwnd, _) =>
        {
            if (!string.Equals(Win32.GetClassName(hwnd), "Chrome_WidgetWin_1", StringComparison.Ordinal))
                return true;
            if (!Win32.IsWindowVisible(hwnd)) return true;
            if (Win32.GetParent(hwnd) != IntPtr.Zero) return true;
            if (!Win32.GetWindowRect(hwnd, out var rect)) return true;
            if (rect.Left != target.Left || rect.Top != target.Top ||
                rect.Width != target.Width || rect.Height != target.Height)
                return true;

            found = hwnd;
            return false;
        }, IntPtr.Zero);

        return found;
    }

    /// <summary>给窗口加 WS_EX_TRANSPARENT：鼠标事件直接穿过去，交给下面的桌面图标层。</summary>
    public static bool MakeClickThrough(IntPtr hwnd)
    {
        if (hwnd == IntPtr.Zero || !Win32.IsWindow(hwnd)) return false;

        var ex = Win32.GetWindowLongPtr(hwnd, Win32.GWL_EXSTYLE).ToInt64();
        if ((ex & Win32.WS_EX_TRANSPARENT) != 0) return true;

        Win32.SetWindowLongPtr(hwnd, Win32.GWL_EXSTYLE, new IntPtr(ex | Win32.WS_EX_TRANSPARENT));
        return (Win32.GetWindowLongPtr(hwnd, Win32.GWL_EXSTYLE).ToInt64() & Win32.WS_EX_TRANSPARENT) != 0;
    }

    public static bool IsAttached(IntPtr hwnd, IntPtr parent)
    {
        if (hwnd == IntPtr.Zero || parent == IntPtr.Zero) return false;
        if (!Win32.IsWindow(hwnd) || !Win32.IsWindow(parent)) return false;
        return Win32.GetParent(hwnd) == parent;
    }

    public static void Detach(IntPtr hwnd)
    {
        if (hwnd == IntPtr.Zero || !Win32.IsWindow(hwnd)) return;

        Win32.SetParent(hwnd, IntPtr.Zero);

        var style = Win32.GetWindowLongPtr(hwnd, GWL_STYLE).ToInt64();
        style &= ~(WS_CHILD | WS_CLIPCHILDREN);
        style |= WS_POPUP | WS_VISIBLE;
        Win32.SetWindowLongPtr(hwnd, GWL_STYLE, new IntPtr(style));

        Win32.SetWindowPos(hwnd, Win32.HWND_TOP, 0, 0, 0, 0,
            Win32.SWP_NOMOVE | Win32.SWP_NOSIZE | Win32.SWP_NOACTIVATE | Win32.SWP_FRAMECHANGED);
    }

    /// <summary>
    /// 让覆盖层始终铺满父窗口；父窗口尺寸没变就不发 SetWindowPos，避免每帧 WM_SIZE。
    /// </summary>
    public static void Fit(IntPtr hwnd, IntPtr parent, DesktopLayer layer)
    {
        if (hwnd == IntPtr.Zero || parent == IntPtr.Zero) return;

        var work = GetWorkAreaInClient(parent);
        var width = Math.Max(1, work.Width);
        var height = Math.Max(1, work.Height);

        Win32.GetWindowRect(hwnd, out var current);
        if (current.Width == width && current.Height == height) return;

        // 壁纸层压在图标列表下面，桌面层压在图标列表上面（否则收不到鼠标）。
        var insertAfter = layer == DesktopLayer.DesktopBottom ? Win32.HWND_BOTTOM : Win32.HWND_TOP;
        Win32.SetWindowPos(hwnd, insertAfter, work.X, work.Y, width, height,
            Win32.SWP_NOACTIVATE | Win32.SWP_FRAMECHANGED | Win32.SWP_SHOWWINDOW | Win32.SWP_NOOWNERZORDER);
    }

    private static IntPtr FindDesktopContainer(IntPtr progman)
    {
        if (Win32.FindWindowEx(progman, IntPtr.Zero, "SHELLDLL_DefView", null) != IntPtr.Zero)
            return progman;

        IntPtr container = IntPtr.Zero;
        Win32.EnumWindows((hwnd, _) =>
        {
            if (Win32.FindWindowEx(hwnd, IntPtr.Zero, "SHELLDLL_DefView", null) != IntPtr.Zero)
            {
                container = hwnd;
                return false;
            }
            return true;
        }, IntPtr.Zero);

        return container != IntPtr.Zero ? container : progman;
    }

    /// <summary>桌面图标列表（SysListView32），用来取每项矩形，命中测试时给图标让路。</summary>
    public static IntPtr FindDesktopListView()
    {
        var progman = Win32.FindWindow("Progman", null);
        if (progman == IntPtr.Zero) return IntPtr.Zero;

        var container = FindDesktopContainer(progman);
        if (container == IntPtr.Zero) return IntPtr.Zero;

        var defView = Win32.FindWindowEx(container, IntPtr.Zero, "SHELLDLL_DefView", null);
        if (defView == IntPtr.Zero) return IntPtr.Zero;

        return Win32.FindWindowEx(defView, IntPtr.Zero, "SysListView32", null);
    }

    /// <summary>
    /// 经典 WorkerW 套路：先让 Progman 派生 WorkerW（0x052C），
    /// 再取「排在挂 SHELLDLL_DefView 的窗口之后」的那个 WorkerW —— 它才是真正画壁纸的一层。
    /// </summary>
    private static IntPtr FindDesktopViewHost(IntPtr progman)
    {
        SpawnWorkerW(progman);

        IntPtr container = IntPtr.Zero;
        IntPtr worker = IntPtr.Zero;

        Win32.EnumWindows((hwnd, _) =>
        {
            if (Win32.FindWindowEx(hwnd, IntPtr.Zero, "SHELLDLL_DefView", null) == IntPtr.Zero)
                return true;

            container = hwnd;

            // 紧接着的兄弟 WorkerW 才是壁纸层；Progman 布局下它可能是任意顶层 WorkerW。
            var next = Win32.FindWindowEx(IntPtr.Zero, hwnd, "WorkerW", null);
            if (next != IntPtr.Zero)
            {
                worker = next;
                return false;
            }
            return true;
        }, IntPtr.Zero);

        if (worker != IntPtr.Zero) return worker;

        // 兜底：任意一个不挂 SHELLDLL_DefView 的 WorkerW。
        Win32.EnumWindows((hwnd, _) =>
        {
            if (!string.Equals(Win32.GetClassName(hwnd), "WorkerW", StringComparison.Ordinal)) return true;
            if (Win32.FindWindowEx(hwnd, IntPtr.Zero, "SHELLDLL_DefView", null) != IntPtr.Zero) return true;
            worker = hwnd;
            return false;
        }, IntPtr.Zero);

        return worker != IntPtr.Zero ? worker : container;
    }

    private static void SpawnWorkerW(IntPtr progman)
    {
        if (progman == IntPtr.Zero) return;

        // 两种参数都用上：0xD/0 是 Win10 的写法，0xD/1 在部分版本上才会派生。
        Win32.SendMessageTimeoutW(progman, WM_SPAWN_WORKERW, new IntPtr(0xD), IntPtr.Zero,
            Win32.SMTO_NORMAL, 1000, out _);
        Win32.SendMessageTimeoutW(progman, WM_SPAWN_WORKERW, new IntPtr(0xD), new IntPtr(0x1),
            Win32.SMTO_NORMAL, 1000, out _);
    }
}
