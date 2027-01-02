using System.Runtime.InteropServices;

namespace Ohmydesk.Desktop.Native;

/// <summary>
/// 读桌面图标（SysListView32）每一项的屏幕矩形，用于命中测试时"让路给图标"。
///
/// 启动阶段 explorer 可能还在忙，如果 WM_NCHITTEST 里同步逐个图标
/// SendMessageTimeout(200ms)，251 个图标会把热区 UI 线程卡住近 50 秒，
/// 表现就是进桌面后鼠标/图标都没反应。这里改为后台线程低频刷新不可变快照，
/// 命中测试只读快照；快照未就绪时返回 false，由热区把桌面完全让给系统。
///
/// LVM_GETITEMRECT 要求 RECT 在 explorer 进程里，所以这里走
/// VirtualAllocEx + WriteProcessMemory + SendMessageTimeout + ReadProcessMemory
/// 的经典组合，只读、不注入、不改 explorer 状态。
/// </summary>
internal static class DesktopIcons
{
    private const int LVM_FIRST = 0x1000;
    private const int LVM_GETITEMCOUNT = LVM_FIRST + 4;
    private const int LVM_GETITEMRECT = LVM_FIRST + 14;
    private const int LVIR_BOUNDS = 0;
    private const uint SMTO_ABORTIFHUNG = 0x0002;
    private const uint QueryTimeoutMs = 150;
    private const int RefreshIntervalMs = 1500;
    private const int RetryIntervalMs = 500;

    private static System.Drawing.Rectangle[]? _snapshot;
    private static long _nextRefreshAt;
    private static int _refreshing;
    private static long _lastFailureLogAt;

    /// <summary>
    /// 返回 false 表示图标几何尚未就绪或本次读不到（explorer 忙/重启中），
    /// 调用方应把非组件区域交给系统处理，不能退回"整块桌面都拦下来"。
    /// 返回 true 时 insideIcon 才有效；空快照代表用户关闭了桌面图标，属于已知的空白桌面。
    /// </summary>
    public static bool TryHit(int screenX, int screenY, out bool insideIcon)
    {
        insideIcon = false;
        ScheduleRefreshIfDue(force: false);

        var rects = Volatile.Read(ref _snapshot);
        if (rects is null) return false;

        foreach (var rect in rects)
        {
            if (rect.Contains(screenX, screenY))
            {
                insideIcon = true;
                break;
            }
        }

        return true;
    }

    /// <summary>
    /// 宿主隐藏 / 恢复桌面图标后同步快照：隐藏时立刻换成空快照，命中测试不再把
    /// 整块桌面当成图标区；恢复后清空快照，让下一轮重读图标矩形。
    /// </summary>
    public static void OnVisibilityChanged(bool hidden)
    {
        Volatile.Write(ref _snapshot, hidden ? Array.Empty<System.Drawing.Rectangle>() : null);
        Volatile.Write(ref _nextRefreshAt, 0);
    }

    /// <summary>调试用：当前识别到的图标矩形（屏幕坐标）。</summary>
    public static object DebugSnapshot()
    {
        ScheduleRefreshIfDue(force: true);
        var listView = DesktopHost.FindDesktopListView();
        var rects = Volatile.Read(ref _snapshot) ?? Array.Empty<System.Drawing.Rectangle>();
        return new
        {
            listView = $"0x{listView.ToInt64():X}",
            ready = Volatile.Read(ref _snapshot) is not null,
            refreshing = Volatile.Read(ref _refreshing) != 0,
            count = rects.Length,
            rects = rects.Select(r => new { left = r.Left, top = r.Top, width = r.Width, height = r.Height })
        };
    }

    private static void ScheduleRefreshIfDue(bool force)
    {
        if (!force && Environment.TickCount64 < Volatile.Read(ref _nextRefreshAt)) return;
        if (Interlocked.CompareExchange(ref _refreshing, 1, 0) != 0) return;
        ThreadPool.UnsafeQueueUserWorkItem(static _ => Refresh(), null);
    }

    private static void Refresh()
    {
        var started = Environment.TickCount64;
        try
        {
            var rects = Read();
            var elapsed = Environment.TickCount64 - started;

            if (rects is not null)
            {
                var first = Volatile.Read(ref _snapshot) is null;
                Volatile.Write(ref _snapshot, rects);
                if (first || elapsed >= 250)
                    DesktopLog.Write($"desktop icons ready items={rects.Length} elapsed={elapsed}ms");
            }
            else
            {
                var now = Environment.TickCount64;
                if (now - Interlocked.Read(ref _lastFailureLogAt) >= 5000)
                {
                    Interlocked.Exchange(ref _lastFailureLogAt, now);
                    DesktopLog.Write($"desktop icons refresh skipped (explorer busy) after {elapsed}ms");
                }
            }
        }
        catch (Exception ex)
        {
            DesktopLog.Write($"desktop icons refresh failed: {ex.GetType().Name} {ex.Message}");
        }
        finally
        {
            var wait = Volatile.Read(ref _snapshot) is null ? RetryIntervalMs : RefreshIntervalMs;
            Volatile.Write(ref _nextRefreshAt, Environment.TickCount64 + wait);
            Volatile.Write(ref _refreshing, 0);
        }
    }

    /// <summary>
    /// 后台读取。返回 null 表示结果不可靠（explorer 忙或窗口被重建），保留旧快照；
    /// 空数组表示确认当前没有可见桌面图标。
    /// </summary>
    private static System.Drawing.Rectangle[]? Read()
    {
        var listView = DesktopHost.FindDesktopListView();
        if (listView == IntPtr.Zero) return null;

        // 图标列表被隐藏时（用户"显示桌面图标"关掉），桌面上没有任何图标可点，
        // 这块区域应当整体交还给热区/壁纸。
        if (!Win32.IsWindowVisible(listView)) return Array.Empty<System.Drawing.Rectangle>();

        var sent = Win32.SendMessageTimeoutW(listView, LVM_GETITEMCOUNT,
            IntPtr.Zero, IntPtr.Zero, SMTO_ABORTIFHUNG, QueryTimeoutMs, out var countResult);
        if (sent == IntPtr.Zero) return null;

        var count = countResult.ToInt32();
        if (count == 0) return Array.Empty<System.Drawing.Rectangle>();
        if (count < 0 || count > 4096) return null;

        Win32.GetWindowThreadProcessId(listView, out var pid);
        if (pid == 0) return null;

        var process = Win32.OpenProcess(
            Win32.PROCESS_VM_OPERATION | Win32.PROCESS_VM_READ | Win32.PROCESS_VM_WRITE, false, pid);
        if (process == IntPtr.Zero) return null;

        var size = Marshal.SizeOf<Win32.RECT>();
        var remote = Win32.VirtualAllocEx(process, IntPtr.Zero, (UIntPtr)size,
            Win32.MEM_COMMIT | Win32.MEM_RESERVE, Win32.PAGE_READWRITE);

        try
        {
            if (remote == IntPtr.Zero) return null;

            var origin = new Win32.POINT();
            if (!Win32.ClientToScreen(listView, ref origin)) return null;

            var buffer = new byte[size];
            var local = GCHandle.Alloc(buffer, GCHandleType.Pinned);
            try
            {
                var localPtr = local.AddrOfPinnedObject();
                var result = new System.Drawing.Rectangle[count];
                var found = 0;

                for (var i = 0; i < count; i++)
                {
                    // RECT.left 传 LVIR_BOUNDS，系统据此返回整项（图标+文字）的矩形。
                    Marshal.WriteInt32(localPtr, 0, LVIR_BOUNDS);
                    Marshal.WriteInt32(localPtr, 4, 0);
                    Marshal.WriteInt32(localPtr, 8, 0);
                    Marshal.WriteInt32(localPtr, 12, 0);

                    if (!Win32.WriteProcessMemory(process, remote, buffer, (UIntPtr)size, out _))
                        return null;

                    sent = Win32.SendMessageTimeoutW(listView, LVM_GETITEMRECT,
                        new IntPtr(i), remote, SMTO_ABORTIFHUNG, QueryTimeoutMs, out var itemResult);
                    // 只要有一条消息超时，就说明 explorer 正在忙/卡；立刻放弃本轮，
                    // 避免再对剩下几百个图标逐个等超时（这曾造成启动后桌面假死近一分钟）。
                    if (sent == IntPtr.Zero) return null;
                    if (itemResult == IntPtr.Zero) continue;
                    if (!Win32.ReadProcessMemory(process, remote, buffer, (UIntPtr)size, out _)) return null;

                    var rect = Marshal.PtrToStructure<Win32.RECT>(localPtr);
                    if (rect.Width <= 0 || rect.Height <= 0) continue;

                    result[found++] = new System.Drawing.Rectangle(
                        origin.X + rect.Left,
                        origin.Y + rect.Top,
                        rect.Width,
                        rect.Height);
                }

                if (found != result.Length) Array.Resize(ref result, found);
                return result;
            }
            finally
            {
                local.Free();
            }
        }
        finally
        {
            if (remote != IntPtr.Zero)
                Win32.VirtualFreeEx(process, remote, UIntPtr.Zero, Win32.MEM_RELEASE);
            Win32.CloseHandle(process);
        }
    }
}
