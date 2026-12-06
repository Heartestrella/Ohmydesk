using System.Drawing;
using System.Windows.Forms;
using Mypage.Desktop;

namespace Mypage.Desktop.Views;

/// <summary>
/// 托盘只做入口：桌面插件层没有标题栏，控制台窗口和退出都从这里进。
/// </summary>
public sealed class TrayIcon : IDisposable
{
    private readonly App _app;
    private readonly NotifyIcon _notifyIcon;
    private readonly ContextMenuStrip _menu;

    public TrayIcon(App app)
    {
        _app = app;

        _menu = new ContextMenuStrip();
        var open = new ToolStripMenuItem("打开控制台");
        open.Click += (_, _) => OnUi(() => _app.ShowControlPanel());

        var toggle = new ToolStripMenuItem("显示 / 隐藏桌面插件");
        toggle.Click += (_, _) => OnUi(() => _app.ToggleDesktopOverlay());

        var exit = new ToolStripMenuItem("退出");
        exit.Click += (_, _) => OnUi(() => _app.ExitApplication());

        _menu.Items.Add(open);
        _menu.Items.Add(toggle);
        _menu.Items.Add(new ToolStripSeparator());
        _menu.Items.Add(exit);

        _notifyIcon = new NotifyIcon
        {
            Icon = SystemIcons.Application,
            Text = "Mypage Desktop",
            Visible = true,
            ContextMenuStrip = _menu
        };
        _notifyIcon.DoubleClick += (_, _) => OnUi(() => _app.ShowControlPanel());
    }

    private static void OnUi(Action action)
    {
        var dispatcher = System.Windows.Application.Current?.Dispatcher;
        if (dispatcher is null) return;
        if (dispatcher.CheckAccess()) action();
        else dispatcher.BeginInvoke(action);
    }

    public void Dispose()
    {
        _notifyIcon.Visible = false;
        _notifyIcon.Dispose();
        _menu.Dispose();
    }
}
