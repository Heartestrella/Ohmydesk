using System.Runtime.InteropServices;

namespace Ohmydesk.Desktop.Native;

/// <summary>
/// 读桌面图标（SysListView32）每一项的屏幕矩形，用于命中测试时"让路给图标"。
///
/// LVM_GETITEMRECT 要求 RECT 在 explorer 进程里，所以这里走
/// VirtualAllocEx + WriteProcessMemory + SendMessage + ReadProcessMemory 的经典组合，
/// 只读、不注入、不改 explorer 状态。
/// </summary>
internal static class DesktopIcons
{
    private const int LVM_FIRST = 0x1000;
    private const int LVM_GETITEMCOUNT = LVM_FIRST + 4;
    private const int LVM_GETITEMRECT = LVM_FIRST + 14;
    private const int LVIR_BOUNDS = 0;
    private const uint SMTO_ABORTIFHUNG = 0x0002;

    private static readonly object Gate = new();
    private static List<System.Drawing.Rectangle> _rects = new();
    private static DateTime _stamp = DateTime.MinValue;

    public static bool TryHit(int screenX, int screenY, out bool insideIcon)
    {
        insideIcon = false;
        var rects = Current();
        if (rects.Count == 0) return false;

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

    /// <summary>调试用：当前识别到的图标矩形（屏幕坐标）。</summary>
    public static object DebugSnapshot()
    {
        var listView = DesktopHost.FindDesktopListView();
        var rects = Current();
        return new
        {
            listView = $"0x{listView.ToInt64():X}",
            count = rects.Count,
            rects = rects.Select(r => new { left = r.Left, top = r.Top, width = r.Width, height = r.Height })
        };
    }

    private static List<System.Drawing.Rectangle> Current()
    {
        lock (Gate)
        {
            if (DateTime.UtcNow - _stamp < TimeSpan.FromSeconds(1)) return _rects;
            _rects = Read();
            _stamp = DateTime.UtcNow;
            return _rects;
        }
    }

    private static List<System.Drawing.Rectangle> Read()
    {
        var result = new List<System.Drawing.Rectangle>();
        var listView = DesktopHost.FindDesktopListView();
        if (listView == IntPtr.Zero) return result;

        // 图标列表被隐藏时（用户"显示桌面图标"关掉），桌面上没有任何图标可点，
        // 这块区域应当整体让给壁纸，否则点击仍然会被当成"点在图标上"而穿过去。
        if (!Win32.IsWindowVisible(listView)) return result;

        var count = Win32.SendMessageW(listView, LVM_GETITEMCOUNT, IntPtr.Zero, IntPtr.Zero).ToInt32();
        if (count <= 0 || count > 4096) return result;

        Win32.GetWindowThreadProcessId(listView, out var pid);
        if (pid == 0) return result;

        var process = Win32.OpenProcess(
            Win32.PROCESS_VM_OPERATION | Win32.PROCESS_VM_READ | Win32.PROCESS_VM_WRITE, false, pid);
        if (process == IntPtr.Zero) return result;

        var size = Marshal.SizeOf<Win32.RECT>();
        var remote = Win32.VirtualAllocEx(process, IntPtr.Zero, (UIntPtr)size,
            Win32.MEM_COMMIT | Win32.MEM_RESERVE, Win32.PAGE_READWRITE);

        try
        {
            if (remote == IntPtr.Zero) return result;

            var buffer = new byte[size];
            var local = GCHandle.Alloc(buffer, GCHandleType.Pinned);
            try
            {
                var localPtr = local.AddrOfPinnedObject();

                for (var i = 0; i < count; i++)
                {
                    // RECT.left 传 LVIR_BOUNDS，系统据此返回整项（图标+文字）的矩形。
                    Marshal.WriteInt32(localPtr, 0, LVIR_BOUNDS);
                    Marshal.WriteInt32(localPtr, 4, 0);
                    Marshal.WriteInt32(localPtr, 8, 0);
                    Marshal.WriteInt32(localPtr, 12, 0);

                    if (!Win32.WriteProcessMemory(process, remote, buffer, (UIntPtr)size, out _))
                        continue;

                    var ok = Win32.SendMessageTimeoutW(listView, LVM_GETITEMRECT,
                        new IntPtr(i), remote, SMTO_ABORTIFHUNG, 200, out _);

                    if (ok == IntPtr.Zero) continue;
                    if (!Win32.ReadProcessMemory(process, remote, buffer, (UIntPtr)size, out _)) continue;

                    var rect = Marshal.PtrToStructure<Win32.RECT>(localPtr);
                    if (rect.Width <= 0 || rect.Height <= 0) continue;

                    // LVM_GETITEMRECT 返回的是客户区坐标，转成屏幕坐标。
                    var origin = new Win32.POINT();
                    if (!Win32.ClientToScreen(listView, ref origin)) continue;

                    result.Add(new System.Drawing.Rectangle(
                        origin.X + rect.Left,
                        origin.Y + rect.Top,
                        rect.Width,
                        rect.Height));
                }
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

        return result;
    }
}
