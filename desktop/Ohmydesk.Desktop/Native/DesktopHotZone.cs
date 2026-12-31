using System.Runtime.InteropServices;
using System.Text;
using System.Windows;

namespace Ohmydesk.Desktop.Native;

/// <summary>
/// 一张完全透明的"点击热区"窗口，挂在 Progman 上面、桌面图标之上。
///
/// 桌面层渲染在图标下面，代价是鼠标事件全被 DefView 吃掉。这个窗口负责：
///  * 组件区域：把鼠标转发给 WebView2；
///  * 空白区域：右键弹页面菜单，左键/拖选原样转发给桌面 DefView；
///  * 桌面图标：继续 HTTRANSPARENT，让系统处理选中、重命名和图标菜单；
///  * Shift+右键空白：转发给 DefView，保留 Windows 原生桌面菜单。
/// </summary>
internal sealed class DesktopHotZone : IDisposable
{
    private const string ClassName = "Ohmydesk.Desktop.HotZone";
    private const int WS_EX_LAYERED = 0x00080000;
    private const int WS_EX_TOOLWINDOW = 0x00000080;
    private const int WS_EX_NOACTIVATE = 0x08000000;
    private const int CS_DBLCLKS = 0x0008;

    private static readonly Win32.WndProc StaticProc = WndProcEntry;
    private static readonly Dictionary<IntPtr, DesktopHotZone> Instances = new();
    private static readonly IntPtr ArrowCursor = Win32.LoadCursorW(IntPtr.Zero, new IntPtr(Win32.IDC_ARROW));
    private static readonly IntPtr WaitCursor = Win32.LoadCursorW(IntPtr.Zero, new IntPtr(Win32.IDC_WAIT));
    private static readonly IntPtr AppStartingCursor = Win32.LoadCursorW(IntPtr.Zero, new IntPtr(Win32.IDC_APPSTARTING));
    private static bool _classRegistered;

    private readonly Func<int, IntPtr, IntPtr, bool> _forward;
    private readonly Action<int, int>? _openMenu;
    private readonly Action<IReadOnlyList<string>, double, double>? _filesDropped;
    private readonly Action<double, double>? _filesDragOver;
    private readonly Action? _filesDragLeave;

    private IntPtr _hwnd;
    private HotZoneDropTarget? _dropTarget;
    private bool _fileDragActive;
    private List<Rect> _regions = new();
    private double _scaleX = 1;
    private double _scaleY = 1;
    private bool _forceHit;
    private bool _trackingLeave;
    private bool _blankGesture;
    private bool _menuOpened;
    private bool _forwardDesktop;
    private bool _cursorOverRegions;

    public DesktopHotZone(
        Func<int, IntPtr, IntPtr, bool> forward,
        Action<int, int>? openMenu = null,
        Action<IReadOnlyList<string>, double, double>? filesDropped = null,
        Action<double, double>? filesDragOver = null,
        Action? filesDragLeave = null)
    {
        _forward = forward;
        _openMenu = openMenu;
        _filesDropped = filesDropped;
        _filesDragOver = filesDragOver;
        _filesDragLeave = filesDragLeave;
    }

    public IntPtr Handle => _hwnd;

    public bool EnsureCreated()
    {
        var host = DesktopHost.FindIconHost();
        if (host == IntPtr.Zero) host = DesktopHost.FindProgman();
        if (host == IntPtr.Zero) return false;

        // 热区只铺桌面工作区，不伸进任务栏；否则任务栏点击会被热区接走。
        var work = DesktopHost.GetWorkAreaInClient(host);

        if (_hwnd != IntPtr.Zero && Win32.IsWindow(_hwnd))
        {
            if (Win32.GetParent(_hwnd) != host) Win32.SetParent(_hwnd, host);
            Win32.SetWindowPos(_hwnd, Win32.HWND_TOP, work.X, work.Y, work.Width, work.Height,
                Win32.SWP_NOACTIVATE | Win32.SWP_SHOWWINDOW);
            return true;
        }

        RegisterClassOnce();

        _hwnd = Win32.CreateWindowExW(
            WS_EX_LAYERED | WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE,
            ClassName,
            "OhmydeskHotZone",
            Win32.WS_CHILD | Win32.WS_VISIBLE | Win32.WS_CLIPSIBLINGS,
            work.X, work.Y, work.Width, work.Height,
            host,
            IntPtr.Zero,
            IntPtr.Zero,
            IntPtr.Zero);

        if (_hwnd == IntPtr.Zero) return false;

        // alpha=1：肉眼看不见，但仍然参与命中测试。
        Win32.SetLayeredWindowAttributes(_hwnd, 0, 1, Win32.LWA_ALPHA);
        Win32.SetWindowPos(_hwnd, Win32.HWND_TOP, work.X, work.Y, work.Width, work.Height,
            Win32.SWP_NOACTIVATE | Win32.SWP_SHOWWINDOW);

        Instances[_hwnd] = this;
        // 让热区接受资源管理器拖入的文件/文件夹：优先注册 OLE 拖放目标，
        // 这样拖动过程中（DragEnter/DragOver/DragLeave）就能通知页面高亮目标卡片；
        // 注册失败时退回 WM_DROPFILES（只有松手时才收到）。
        if (!RegisterDropTarget())
        {
            Win32.DragAcceptFiles(_hwnd, true);
            DesktopLog.Write("hot zone OLE drop unavailable, fallback to WM_DROPFILES");
        }
        DesktopLog.Write($"hot zone created 0x{_hwnd.ToInt64():X} parent=0x{host.ToInt64():X}({Win32.GetClassName(host)}) {work.Width}x{work.Height} at {work.X},{work.Y}");
        return true;
    }

    private bool RegisterDropTarget()
    {
        // 重复创建窗口时先撤销旧的注册；OleInitialize 在同一线程重复调用是幂等的（按引用计数）。
        if (_dropTarget is not null)
        {
            Win32.RevokeDragDrop(_hwnd);
            _dropTarget = null;
        }
        var hr = Win32.OleInitialize(IntPtr.Zero);
        if (hr < 0)
        {
            DesktopLog.Write($"hot zone OleInitialize failed hr=0x{hr:X8}");
            return false;
        }
        try
        {
            var target = new HotZoneDropTarget(this);
            hr = Win32.RegisterDragDrop(_hwnd, target);
            if (hr != 0)
            {
                DesktopLog.Write($"hot zone RegisterDragDrop failed hr=0x{hr:X8} win32={Marshal.GetLastWin32Error()}");
                return false;
            }
            _dropTarget = target;
            return true;
        }
        catch (Exception ex)
        {
            DesktopLog.Write($"hot zone RegisterDragDrop threw {ex.GetType().Name} {ex.Message}");
            return false;
        }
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
            if (_dropTarget is not null)
            {
                Win32.RevokeDragDrop(_hwnd);
                _dropTarget = null;
            }
            if (_fileDragActive)
            {
                _fileDragActive = false;
                _filesDragLeave?.Invoke();
            }
            if (Win32.IsWindow(_hwnd)) Win32.DestroyWindow(_hwnd);
            _hwnd = IntPtr.Zero;
        }
    }

    /// <summary>OLE DragEnter：带着文件进入热区。只有 CF_HDROP 拖入才接受。</summary>
    internal int DragEnterFiles(IReadOnlyList<string> paths, int screenX, int screenY, int effect)
    {
        if (paths.Count == 0 || _filesDropped is null) return Win32.DROPEFFECT_NONE;
        _fileDragActive = true;
        NotifyDragOver(screenX, screenY);
        return PickDropEffect(effect);
    }

    /// <summary>OLE DragOver：拖动过程中持续通知页面当前光标位置（DIP），用来切换高亮卡片。</summary>
    internal int DragOverFiles(int screenX, int screenY, int effect)
    {
        if (!_fileDragActive) return Win32.DROPEFFECT_NONE;
        NotifyDragOver(screenX, screenY);
        return PickDropEffect(effect);
    }

    /// <summary>OLE DragLeave：拖出热区或按 Esc 取消，通知页面撤掉高亮。</summary>
    internal void DragLeaveFiles()
    {
        if (!_fileDragActive) return;
        _fileDragActive = false;
        _filesDragLeave?.Invoke();
    }

    /// <summary>OLE Drop：松手。路径交给宿主登记并通知页面添加；返回的 effect 绝不带 MOVE。</summary>
    internal int DropFiles(IReadOnlyList<string> paths, int screenX, int screenY, int effect)
    {
        var wasActive = _fileDragActive;
        _fileDragActive = false;
        var accepted = paths.Count > 0 && _filesDropped is not null;
        if (accepted && TryScreenToDip(screenX, screenY, out var dipX, out var dipY))
        {
            _filesDropped!(paths, dipX, dipY);
        }
        else if (wasActive)
        {
            _filesDragLeave?.Invoke();
        }
        return accepted ? PickDropEffect(effect) : Win32.DROPEFFECT_NONE;
    }

    private void NotifyDragOver(int screenX, int screenY)
    {
        if (_filesDragOver is null) return;
        if (!TryScreenToDip(screenX, screenY, out var dipX, out var dipY)) return;
        _filesDragOver(dipX, dipY);
    }

    private bool TryScreenToDip(int screenX, int screenY, out double dipX, out double dipY)
    {
        dipX = 0;
        dipY = 0;
        if (_hwnd == IntPtr.Zero) return false;
        var point = new Win32.POINT { X = screenX, Y = screenY };
        if (!Win32.ScreenToClient(_hwnd, ref point)) return false;
        dipX = point.X / _scaleX;
        dipY = point.Y / _scaleY;
        return true;
    }

    /// <summary>
    /// 只接受复制（或链接），绝不回 MOVE：否则资源管理器会把源文件移动到
    /// 热区登记的快捷方式目录里，原位置的文件就没了。
    /// </summary>
    private static int PickDropEffect(int allowed)
    {
        if ((allowed & Win32.DROPEFFECT_COPY) != 0) return Win32.DROPEFFECT_COPY;
        if ((allowed & Win32.DROPEFFECT_LINK) != 0) return Win32.DROPEFFECT_LINK;
        return Win32.DROPEFFECT_NONE;
    }

    private static void RegisterClassOnce()
    {
        if (_classRegistered) return;

        var wc = new Win32.WNDCLASSEX
        {
            cbSize = Marshal.SizeOf<Win32.WNDCLASSEX>(),
            style = CS_DBLCLKS,
            lpfnWndProc = Marshal.GetFunctionPointerForDelegate(StaticProc),
            hInstance = Marshal.GetHINSTANCE(typeof(DesktopHotZone).Module),
            hCursor = ArrowCursor,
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

                // 页面已经上报的浮层优先于桌面图标：右键菜单可能压在图标上，
                // 此时必须由菜单接住点击，否则 WM_NCHITTEST 会先返回穿透。
                if (IsInsideScreen(lParam)) return new IntPtr(Win32.HTCLIENT);

                // 图标区域始终让给系统：选中、双击、图标右键菜单都由 DefView 处理。
                // 启动早期图标快照还没准备好时也整块让给桌面，避免热区拦住图标操作。
                var iconReady = DesktopIcons.TryHit(screenX, screenY, out var onIcon);
                if (!iconReady || onIcon)
                    return new IntPtr(Win32.HTTRANSPARENT);

                // 其余区域都先接到热区里：右键才能弹页面菜单，空白左键再转给 DefView。
                return new IntPtr(Win32.HTCLIENT);
            }

            case Win32.WM_SETCURSOR:
                return HandleSetCursor(wParam);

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

                if (_blankGesture && (Win32.GetKeyState(Win32.VK_LBUTTON) & 0x8000) != 0)
                {
                    // 左键在空白处拖选：DefView 需要连续的鼠标消息才能画出选择框。
                    ForwardDesktop(msg, wParam, lParam);
                    return IntPtr.Zero;
                }

                if (IsInside(lParam)) ForwardToWebView(msg, wParam, lParam);
                return IntPtr.Zero;

            case Win32.WM_MOUSELEAVE:
                _trackingLeave = false;
                _cursorOverRegions = false;
                ForwardToWebView(msg, wParam, lParam);
                return IntPtr.Zero;

            case Win32.WM_LBUTTONDOWN:
                if (IsInside(lParam))
                {
                    _blankGesture = false;
                    ForwardToWebView(msg, wParam, lParam);
                }
                else
                {
                    _blankGesture = true;
                    _forwardDesktop = true;
                    ForwardDesktop(msg, wParam, lParam);
                }
                return IntPtr.Zero;

            case Win32.WM_LBUTTONUP:
                if (_blankGesture)
                {
                    _forwardDesktop = true;
                    _blankGesture = false;
                    ForwardDesktop(msg, wParam, lParam);
                }
                else
                {
                    ForwardToWebView(msg, wParam, lParam);
                }
                return IntPtr.Zero;

            case Win32.WM_LBUTTONDBLCLK:
                if (IsInside(lParam)) ForwardToWebView(msg, wParam, lParam);
                else
                {
                    _forwardDesktop = true;
                    ForwardDesktop(msg, wParam, lParam);
                }
                return IntPtr.Zero;

            case Win32.WM_RBUTTONDOWN:
                return HandleRightDown(msg, wParam, lParam);

            case Win32.WM_RBUTTONUP:
                if (_menuOpened)
                {
                    _menuOpened = false;
                    _blankGesture = false;
                    _forwardDesktop = false;
                    return IntPtr.Zero;
                }

                if (_blankGesture)
                {
                    _blankGesture = false;
                    if (_forwardDesktop)
                    {
                        _forwardDesktop = false;
                        ForwardDesktop(msg, wParam, lParam);
                    }
                    return IntPtr.Zero;
                }

                ForwardToWebView(msg, wParam, lParam);
                return IntPtr.Zero;

            case Win32.WM_RBUTTONDBLCLK:
                return HandleRightDown(msg, wParam, lParam);

            case Win32.WM_MBUTTONDOWN:
            case Win32.WM_MBUTTONUP:
            case Win32.WM_XBUTTONDOWN:
            case Win32.WM_XBUTTONUP:
                if (IsInside(lParam)) ForwardToWebView(msg, wParam, lParam);
                else ForwardDesktop(msg, wParam, lParam);
                return IntPtr.Zero;

            case Win32.WM_DROPFILES:
                HandleDropFiles(wParam);
                return IntPtr.Zero;

            case Win32.WM_MOUSEWHEEL:
            case Win32.WM_MOUSEHWHEEL:
                if (IsInsideScreen(lParam)) ForwardToWebView(msg, wParam, lParam);
                return IntPtr.Zero;

            default:
                return Win32.DefWindowProcW(_hwnd, msg, wParam, lParam);
        }
    }

    private void HandleDropFiles(IntPtr hDrop)
    {
        try
        {
            var paths = new List<string>();
            var count = Win32.DragQueryFileW(hDrop, 0xFFFFFFFF, null, 0);
            // 用当前光标位置换算客户区坐标，避免 DragQueryPoint 在不同 Windows
            // 版本上的坐标系差异（屏幕/客户端）导致拖入位置命中错卡片。
            var point = new Win32.POINT();
            if (!Win32.GetCursorPos(out point) || !Win32.ScreenToClient(_hwnd, ref point))
                Win32.DragQueryPoint(hDrop, out point);
            for (uint i = 0; i < count; i++)
            {
                var length = Win32.DragQueryFileW(hDrop, i, null, 0);
                if (length == 0) continue;
                var buffer = new StringBuilder((int)length + 2);
                if (Win32.DragQueryFileW(hDrop, i, buffer, (uint)buffer.Capacity) > 0)
                    paths.Add(buffer.ToString());
            }

            if (paths.Count == 0 || _filesDropped is null) return;
            _filesDropped(paths, point.X / _scaleX, point.Y / _scaleY);
        }
        catch (Exception ex)
        {
            DesktopLog.Write($"hot zone drop failed: {ex.GetType().Name} {ex.Message}");
        }
        finally
        {
            Win32.DragFinish(hDrop);
        }
    }

    private IntPtr HandleRightDown(int msg, IntPtr wParam, IntPtr lParam)
    {
        // 原生宿主没有 WPF 焦点，Keyboard.Modifiers 在这里经常永远是 None；
        // 必须读 Win32 键盘状态，Shift+右键才能稳定走系统桌面菜单。
        if ((Win32.GetKeyState(0x10) & 0x8000) != 0)
        {
            // Shift+右键：把这一组右键消息交给 DefView，弹 Windows 原生桌面菜单。
            _blankGesture = true;
            _forwardDesktop = true;
            _menuOpened = false;
            ForwardDesktop(msg, wParam, lParam);
            return IntPtr.Zero;
        }

        if (IsInside(lParam))
        {
            _blankGesture = false;
            _forwardDesktop = false;
            ForwardToWebView(msg, wParam, lParam);
            return IntPtr.Zero;
        }

        // 空白处右键：热区已经拿到鼠标，直接让页面在对应位置弹菜单。
        _blankGesture = true;
        _forwardDesktop = false;
        _menuOpened = true;
        var point = PointFromLParam(lParam);
        _openMenu?.Invoke((int)(point.X / _scaleX), (int)(point.Y / _scaleY));
        return IntPtr.Zero;
    }

    /// <summary>
    /// 把空白区域的鼠标消息按 DefView 的客户区坐标转发给桌面。
    /// 热区本身不处理选择、拖框、图标双击或系统菜单，这些仍然是 explorer 的行为。
    /// </summary>
    private void ForwardDesktop(int msg, IntPtr wParam, IntPtr lParam)
    {
        var target = DesktopHost.FindDefView();
        if (target == IntPtr.Zero) return;

        var point = PointFromLParam(lParam);
        if (!Win32.ClientToScreen(_hwnd, ref point)) return;
        if (!Win32.ScreenToClient(target, ref point)) return;
        var packed = ((point.Y & 0xFFFF) << 16) | (point.X & 0xFFFF);
        // explorer 在开机阶段可能短暂无响应，同步 SendMessage 会把热区/主线程一起拖住；
        // 健康时和 SendMessage 没有区别，忙时最多等 100ms 就丢弃这次转发。
        _ = Win32.SendMessageTimeoutW(target, (uint)msg, wParam, new IntPtr(packed),
            0x0002 /* SMTO_ABORTIFHUNG */, 100, out _);
    }

    private bool IsInside(IntPtr lParam)
    {
        var point = PointFromLParam(lParam);
        return IsInsideDip(point.X, point.Y);
    }

    private bool IsInsideScreen(IntPtr lParam)
    {
        var point = PointFromLParam(lParam);
        if (!Win32.ScreenToClient(_hwnd, ref point)) return false;
        return IsInsideDip(point.X, point.Y);
    }

    /// <summary>给键盘守卫用：屏幕坐标是否落在已上报的交互区域内。</summary>
    public bool ContainsScreenPoint(int screenX, int screenY)
    {
        var point = new Win32.POINT { X = screenX, Y = screenY };
        if (!Win32.ScreenToClient(_hwnd, ref point)) return false;
        return IsInsideDip(point.X, point.Y);
    }

    /// <summary>
    /// 热区自己不处理系统光标时，Win+D 切回桌面留下的等待（转圈）光标会被热区
    /// 一直保留，直到指针碰到页面里由 WebView2 通过 CDP 更新过光标的组件。
    /// 显隐热区或恢复桌面后主动把工作区内的光标重置为箭头，再由页面 hover 更新。
    /// </summary>
    public void RefreshCursor(bool force = false)
    {
        if (_hwnd == IntPtr.Zero || !Win32.IsWindow(_hwnd)) return;
        if (_forceHit) return;
        if (!Win32.GetCursorPos(out var point)) return;
        if (!Win32.ScreenToClient(_hwnd, ref point)) return;
        if (!Win32.GetClientRect(_hwnd, out var rect)) return;
        if (point.X < 0 || point.Y < 0 || point.X >= rect.Width || point.Y >= rect.Height) return;

        // Win+D 刚结束的一小段时间强制恢复箭头；之后只清理 Win+D/Explorer
        // 留下的等待（转圈）光标，WebView2 hover 出来的 hand / text 保持不动。
        var current = Win32.GetCursor();
        if (!force && current != WaitCursor && current != AppStartingCursor && current != IntPtr.Zero) return;
        _cursorOverRegions = false;
        Win32.SetCursor(ArrowCursor);
    }

    private static bool IsBusyCursor()
    {
        var current = Win32.GetCursor();
        return current == WaitCursor || current == AppStartingCursor;
    }

    private IntPtr HandleSetCursor(IntPtr wParam)
    {
        var hitTest = (int)(wParam.ToInt64() & 0xFFFF);
        // 拖拽/缩放组件时页面进入捕获模式（_forceHit），此时光标形态由页面的
        // grabbing / resize 样式经 WebView2 控制，热区不要把它重置成箭头。
        if (_forceHit && hitTest == Win32.HTCLIENT)
        {
            _cursorOverRegions = true;
            return new IntPtr(1);
        }

        var overRegions = hitTest == Win32.HTCLIENT && CursorOverRegions();
        if (!overRegions || IsBusyCursor())
        {
            _cursorOverRegions = false;
            Win32.SetCursor(ArrowCursor);
            return new IntPtr(1);
        }

        // 组件区域内 hand / text / 箭头由 WebView2 收到转发的鼠标移动后设置。
        // 从外部进入页面区域时先恢复箭头，避免把等待光标带进组件区域。
        if (!_cursorOverRegions)
        {
            _cursorOverRegions = true;
            Win32.SetCursor(ArrowCursor);
        }
        return new IntPtr(1);
    }

    private bool CursorOverRegions()
    {
        if (!Win32.GetCursorPos(out var point)) return false;
        return ContainsScreenPoint(point.X, point.Y);
    }

    private bool IsInsideDip(int clientX, int clientY)
    {
        var dipX = clientX / _scaleX;
        var dipY = clientY / _scaleY;
        return _regions.Any(rect => rect.Contains(dipX, dipY));
    }

    /// <summary>
    /// 热区的鼠标消息是客户区坐标；滚轮消息的 lParam 是屏幕坐标。
    /// 统一转成 WebView2 需要的热区客户区坐标后再交给 shell。
    /// </summary>
    private bool ForwardToWebView(int msg, IntPtr wParam, IntPtr lParam)
    {
        if (msg is not (Win32.WM_MOUSEWHEEL or Win32.WM_MOUSEHWHEEL))
            return _forward(msg, wParam, lParam);

        var point = PointFromLParam(lParam);
        if (!Win32.ScreenToClient(_hwnd, ref point)) return false;
        var packed = ((point.Y & 0xFFFF) << 16) | (point.X & 0xFFFF);
        return _forward(msg, wParam, new IntPtr(packed));
    }

    private static Win32.POINT PointFromLParam(IntPtr lParam)
    {
        var value = lParam.ToInt64();
        return new Win32.POINT
        {
            X = unchecked((short)(value & 0xFFFF)),
            Y = unchecked((short)((value >> 16) & 0xFFFF))
        };
    }
}
