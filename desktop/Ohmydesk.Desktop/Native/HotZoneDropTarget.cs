using System.Runtime.InteropServices;
using System.Runtime.InteropServices.ComTypes;
using System.Text;
using IDataObject = System.Runtime.InteropServices.ComTypes.IDataObject;

namespace Ohmydesk.Desktop.Native;

/// <summary>OLE 拖放目标接口（oleidl.h 的 IDropTarget）。</summary>
[ComImport]
[Guid("00000122-0000-0000-C000-000000000046")]
[InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface IDropTarget
{
    [PreserveSig]
    int DragEnter(
        [MarshalAs(UnmanagedType.Interface)] IDataObject pDataObj,
        int grfKeyState,
        POINTL pt,
        ref int pdwEffect);

    [PreserveSig]
    int DragOver(int grfKeyState, POINTL pt, ref int pdwEffect);

    [PreserveSig]
    int DragLeave();

    [PreserveSig]
    int Drop(
        [MarshalAs(UnmanagedType.Interface)] IDataObject pDataObj,
        int grfKeyState,
        POINTL pt,
        ref int pdwEffect);
}

[StructLayout(LayoutKind.Sequential)]
public struct POINTL
{
    public int X;
    public int Y;
}

/// <summary>
/// 热区的 OLE 拖放目标：资源管理器拖文件/快捷方式过来时，拖动过程中的
/// DragEnter / DragOver / DragLeave 用来实时通知页面高亮放置目标（WM_DROPFILES
/// 只有松手那一下，没有悬停反馈）；Drop 时从 CF_HDROP 读路径，交给热区登记并通知页面添加。
/// </summary>
[ComVisible(true)]
[ClassInterface(ClassInterfaceType.None)]
public sealed class HotZoneDropTarget : IDropTarget
{
    private const short CF_HDROP = 15;

    private readonly DesktopHotZone _zone;

    internal HotZoneDropTarget(DesktopHotZone zone)
    {
        _zone = zone;
    }

    public int DragEnter(IDataObject dataObject, int keyState, POINTL pt, ref int effect)
    {
        try
        {
            effect = _zone.DragEnterFiles(ReadPaths(dataObject), pt.X, pt.Y, effect);
        }
        catch (Exception ex)
        {
            DesktopLog.Write($"hot zone drag enter failed: {ex.GetType().Name} {ex.Message}");
            effect = Win32.DROPEFFECT_NONE;
        }
        return 0;
    }

    public int DragOver(int keyState, POINTL pt, ref int effect)
    {
        try
        {
            effect = _zone.DragOverFiles(pt.X, pt.Y, effect);
        }
        catch (Exception ex)
        {
            DesktopLog.Write($"hot zone drag over failed: {ex.GetType().Name} {ex.Message}");
            effect = Win32.DROPEFFECT_NONE;
        }
        return 0;
    }

    public int DragLeave()
    {
        try
        {
            _zone.DragLeaveFiles();
        }
        catch (Exception ex)
        {
            DesktopLog.Write($"hot zone drag leave failed: {ex.GetType().Name} {ex.Message}");
        }
        return 0;
    }

    public int Drop(IDataObject dataObject, int keyState, POINTL pt, ref int effect)
    {
        try
        {
            effect = _zone.DropFiles(ReadPaths(dataObject), pt.X, pt.Y, effect);
        }
        catch (Exception ex)
        {
            DesktopLog.Write($"hot zone drop failed: {ex.GetType().Name} {ex.Message}");
            effect = Win32.DROPEFFECT_NONE;
        }
        return 0;
    }

    private static List<string> ReadPaths(IDataObject? dataObject)
    {
        var paths = new List<string>();
        if (dataObject is null) return paths;

        var format = new FORMATETC
        {
            cfFormat = CF_HDROP,
            dwAspect = DVASPECT.DVASPECT_CONTENT,
            lindex = -1,
            tymed = TYMED.TYMED_HGLOBAL
        };
        try
        {
            dataObject.GetData(ref format, out STGMEDIUM medium);
            try
            {
                if (medium.unionmember != IntPtr.Zero)
                    paths.AddRange(ReadHdrop(medium.unionmember));
            }
            finally
            {
                Win32.ReleaseStgMedium(ref medium);
            }
        }
        catch (Exception ex) when (ex is COMException or InvalidCastException or NotSupportedException)
        {
            // 拖的不是文件（纯文本、图片等）：没有 CF_HDROP，按不支持处理。
        }
        return paths;
    }

    private static List<string> ReadHdrop(IntPtr hDrop)
    {
        var paths = new List<string>();
        var count = Win32.DragQueryFileW(hDrop, 0xFFFFFFFF, null, 0);
        for (uint i = 0; i < count; i++)
        {
            var length = Win32.DragQueryFileW(hDrop, i, null, 0);
            if (length == 0) continue;
            var buffer = new StringBuilder((int)length + 2);
            if (Win32.DragQueryFileW(hDrop, i, buffer, (uint)buffer.Capacity) > 0)
                paths.Add(buffer.ToString());
        }
        return paths;
    }
}