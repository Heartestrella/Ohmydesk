using System.Threading;

namespace Ohmydesk.Desktop.Native;

/// <summary>
/// WebView2 页面没有直接写系统剪贴板的权限；复制类按钮统一走这里。
/// WPF Clipboard 要求 STA，所以用一次性 STA 线程，避免污染请求线程。
/// </summary>
public static class ClipboardWriter
{
    public static void SetText(string text)
    {
        Exception? error = null;
        var thread = new Thread(() =>
        {
            try
            {
                System.Windows.Clipboard.SetText(text ?? string.Empty);
            }
            catch (Exception ex)
            {
                error = ex;
            }
        });
        thread.SetApartmentState(ApartmentState.STA);
        thread.IsBackground = true;
        thread.Start();
        thread.Join(TimeSpan.FromSeconds(2));
        if (error is not null) throw new InvalidOperationException("剪贴板不可用", error);
    }
}
