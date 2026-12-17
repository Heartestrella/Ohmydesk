using System.Runtime.InteropServices;

namespace Ohmydesk.Desktop.Native;

/// <summary>
/// 直接读 CF_UNICODETEXT，避免 ASP.NET 请求线程不是 STA 时使用 WPF Clipboard 失败。
/// </summary>
public static class ClipboardReader
{
    private const int MaxChars = 256 * 1024;

    public static string ReadText()
    {
        if (!Win32.OpenClipboard(IntPtr.Zero)) return "";

        try
        {
            var handle = Win32.GetClipboardData(Win32.CF_UNICODETEXT);
            if (handle == IntPtr.Zero) return "";

            var pointer = Win32.GlobalLock(handle);
            if (pointer == IntPtr.Zero) return "";

            try
            {
                var text = Marshal.PtrToStringUni(pointer) ?? "";
                return text.Length > MaxChars ? text[..MaxChars] : text;
            }
            finally
            {
                Win32.GlobalUnlock(handle);
            }
        }
        finally
        {
            Win32.CloseClipboard();
        }
    }
}
