using System.Runtime.InteropServices;
using System.Windows;

namespace Mypage.Desktop.Native;

/// <summary>
/// 一张完全透明的"点击热区"窗口，挂在 Progman 上面、桌面图标之上。
///
/// 壁纸层渲染在图标下面，好处是图标永远压在最上面、看起来完全像壁纸；
/// 代价是鼠标事件全被图标列表吃掉了，卡片点不到。
/// 这个窗口只做一件事：只在卡片矩形里返回 HTCLIENT，其余一律 HTTRANSPARENT，
/// 于是空白处仍然是桌面的、卡片上的点击被我们拿到，再转发给 WebView2。
/// </summary>
internal sealed class DesktopHotZone : IDisposable
{
    private const string ClassName = "MypageDesktop.HotZone";
    private const int WS_EX_LAYERED = 0x00080000;
    private const int WS_EX_TOOLWINDOW = 0x00000080;
    private const int WS_EX_NOACTIVATE = 0x08000000;

    private static readonly Win32.WndProc StaticProc = WndProcEntry;
    private static readonly Dictionary<IntPtr, DesktopHotZone> Instances = new();
    private static bool _classRegistered;

    private readonly Func<int, IntPtr, IntPtr, bool> _forward;

    private IntPtr _hwnd;
    private List<Rect> _regions = new();
    private double _scaleX = 1;
    private double _scaleY = 1;
    private bool _forceHit;
    private bool _trackingLeave;

    public DesktopHotZone(Func<int, IntPtr, IntPtr, bool> forward)
    {
        _forward = forward;
    }

    public IntPtr Handle => _hwnd;

    /// <summary>
    /// 把窗口挂到「图标之上、普通窗口之下」的那一层。窗口被 explorer 带走后会重新创建。
    ///
    /// 两种拓扑：
    ///  * 经典（Win10/Server 2022）：SHELLDLL_DefView 挂在顶层 WorkerW 里，热区挂到那个 WorkerW 下；
    ///  * 25H2（26200）及以后：DefView 直接是 Progman 的子窗口，没有图标 WorkerW，
    ///    热区只能挂到 Progman 下、并置顶（DefView 之上）。因为热区是 alpha=1 的透明层，
    ///    视觉上无感；非卡片区域一律 HTTRANSPARENT，点击会继续落到下面的 DefView / 图标上。
    /// </summary>
    public bool EnsureCreated()
    {
        var host = DesktopHost.FindIconHost();
        if (host == IntPtr.Zero) host = DesktopHost.FindProgman();
        if (host == IntPtr.Zero) return false;

        if (!Win32.GetClientRect(host, out var client)) return false;

        if (_hwnd != IntPtr.Zero && Win32.IsWindow(_hwnd))
        {
            if (Win32.GetParent(_hwnd) != host)
            {
                Win32.SetParent(_hwnd, host);
            }
            Win32.SetWindowPos(_hwnd, Win32.HWND_TOP, 0, 0, client.Width, client.Height,
                Win32.SWP_NOACTIVATE | Win32.SWP_SHOWWINDOW);
            return true;
        }

        RegisterClassOnce();

        _hwnd = Win32.CreateWindowExW(
            WS_EX_LAYERED | WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE,
            ClassName,
            "MypageHotZone",
            Win32.WS_CHILD | Win32.WS_VISIBLE | Win32.WS_CLIPSIBLINGS,
            0, 0, client.Width, client.Height,
            host,
            IntPtr.Zero,
            IntPtr.Zero,
            IntPtr.Zero);

        if (_hwnd == IntPtr.Zero) return false;

        // alpha=1：肉眼看不见，但仍然参与命中测试。
        Win32.SetLayeredWindowAttributes(_hwnd, 0, 1, Win32.LWA_ALPHA);
        Win32.SetWindowPos(_hwnd, Win32.HWND_TOP, 0, 0, client.Width, client.Height,
            Win32.SWP_NOACTIVATE | Win32.SWP_SHOWWINDOW);

        Instances[_hwnd] = this;
        DesktopLog.Write($"hot zone created 0x{_hwnd.ToInt64():X} parent=0x{host.ToInt64():X}({Win32.GetClassName(host)}) {client.Width}x{client.Height}");
        return true;
    }

    public void UpdateRegions(IEnumerable<Rect> regionsDip, double scaleX, double scaleY)
    {
        _regions = regionsDip.ToList();
        _scaleX = scaleX <= 0 ? 1 : scaleX;
        _scaleY = scaleY <= 0 ? 1 : scaleY;
    }

    public void SetForceHit(bool force) => _forceHit = force;

    public void Dispose()
    {
        if (_hwnd != IntPtr.Zero)
        {
            Instances.Remove(_hwnd);
            if (Win32.IsWindow(_hwnd)) Win32.DestroyWindow(_hwnd);
            _hwnd = IntPtr.Zero;
        }
    }

    private static void RegisterClassOnce()
    {
        if (_classRegistered) return;

        var wc = new Win32.WNDCLASSEX
        {
            cbSize = Marshal.SizeOf<Win32.WNDCLASSEX>(),
            lpfnWndProc = Marshal.GetFunctionPointerForDelegate(StaticProc),
            hInstance = Marshal.GetHINSTANCE(typeof(DesktopHotZone).Module),
            lpszClassName = ClassName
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
            case Win32.WM_NCHITTEST:
            {
                var value = lParam.ToInt64();
                var screenX = unchecked((short)(value & 0xFFFF));
                var screenY = unchecked((short)((value >> 16) & 0xFFFF));

                if (_forceHit) return new IntPtr(Win32.HTCLIENT);

                // 卡片区域可能盖住桌面图标：落在图标上的点击必须留给桌面，
                // 否则用户会觉得"图标点不动"。
                if (DesktopIcons.TryHit(screenX, screenY, out var onIcon) && onIcon)
                    return new IntPtr(Win32.HTTRANSPARENT);

                var dipX = screenX / _scaleX;
                var dipY = screenY / _scaleY;
                var inside = _regions.Any(rect => rect.Contains(dipX, dipY));
                return new IntPtr(inside ? Win32.HTCLIENT : Win32.HTTRANSPARENT);
            }

            case Win32.WM_MOUSEMOVE:
                if (!_trackingLeave)
                {
                    var track = new Win32.TRACKMOUSEEVENT
                    {
                        cbSize = Marshal.SizeOf<Win32.TRACKMOUSEEVENT>(),
                        dwFlags = Win32.TME_LEAVE,
                        hwndTrack = _hwnd
                    };
                    _trackingLeave = Win32.TrackMouseEvent(ref track);
                }
                _forward(msg, wParam, lParam);
                return IntPtr.Zero;

            case Win32.WM_MOUSELEAVE:
                _trackingLeave = false;
                _forward(msg, wParam, lParam);
                return IntPtr.Zero;

            case Win32.WM_LBUTTONDOWN:
                DesktopLog.Write($"hot zone down @{unchecked((short)(lParam.ToInt64() & 0xFFFF))},{unchecked((short)((lParam.ToInt64() >> 16) & 0xFFFF))} regions={_regions.Count} force={_forceHit}");
                _forward(msg, wParam, lParam);
                return IntPtr.Zero;

            case Win32.WM_LBUTTONUP:
            case Win32.WM_LBUTTONDBLCLK:
            case Win32.WM_RBUTTONDOWN:
            case Win32.WM_RBUTTONUP:
            case Win32.WM_RBUTTONDBLCLK:
            case Win32.WM_MBUTTONDOWN:
            case Win32.WM_MBUTTONUP:
            case Win32.WM_MOUSEWHEEL:
            case Win32.WM_MOUSEHWHEEL:
            case Win32.WM_XBUTTONDOWN:
            case Win32.WM_XBUTTONUP:
                _forward(msg, wParam, lParam);
                return IntPtr.Zero;

            default:
                return Win32.DefWindowProcW(_hwnd, msg, wParam, lParam);
        }
    }
}
