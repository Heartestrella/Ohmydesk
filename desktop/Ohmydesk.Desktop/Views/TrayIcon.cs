using System.Drawing;
using System.Windows.Forms;
using Ohmydesk.Desktop;
using Ohmydesk.Desktop.Native;

namespace Ohmydesk.Desktop.Views;

/// <summary>
/// 托盘只做入口：桌面插件层没有标题栏，控制台窗口和退出都从这里进。
/// </summary>
public sealed class TrayIcon : IDisposable
{
    private readonly App _app;
    private readonly NotifyIcon _notifyIcon;
    private readonly ContextMenuStrip _menu;
    private readonly ToolStripMenuItem _bottomItem;
    private readonly ToolStripMenuItem _desktopItem;
    private readonly ToolStripMenuItem _floatingItem;
    private readonly ToolStripMenuItem _hideIconsItem;

    public TrayIcon(App app)
    {
        _app = app;

        _menu = new ContextMenuStrip();
        var open = new ToolStripMenuItem("打开设置");
        open.Click += (_, _) => OnUi(() => _app.ShowControlPanel());

        var toggle = new ToolStripMenuItem("显示 / 隐藏桌面插件");
        toggle.Click += (_, _) => OnUi(() => _app.ToggleDesktopOverlay());

        _hideIconsItem = new ToolStripMenuItem("隐藏桌面图标");
        _hideIconsItem.Click += (_, _) => OnUi(() => _app.ToggleDesktopIcons());

        _bottomItem = new ToolStripMenuItem("桌面底层 图标之下 卡片可点");
        _bottomItem.Click += (_, _) => OnUi(() => _app.SetDesktopLayer(DesktopLayer.DesktopBottom));

        _desktopItem = new ToolStripMenuItem("桌面层 图标之上 可点击");
        _desktopItem.Click += (_, _) => OnUi(() => _app.SetDesktopLayer(DesktopLayer.Desktop));

        _floatingItem = new ToolStripMenuItem("悬浮窗 置顶覆盖 旧的调试模式");
        _floatingItem.Click += (_, _) => OnUi(() => _app.SetDesktopLayer(DesktopLayer.Floating));

        var layerMenu = new ToolStripMenuItem("桌面层级");
        layerMenu.DropDownItems.Add(_bottomItem);
        layerMenu.DropDownItems.Add(_desktopItem);
        layerMenu.DropDownItems.Add(_floatingItem);

        var reload = new ToolStripMenuItem("重载桌面底层 画面不显示时用");
        reload.Click += (_, _) => OnUi(() => _app.ReloadOverlay("tray"));

        var openConfig = new ToolStripMenuItem("打开配置文件夹");
        openConfig.Click += (_, _) => OnUi(() => _app.OpenConfigFolder());

        var checkUpdates = new ToolStripMenuItem("检查更新");
        checkUpdates.Click += async (_, _) => await _app.CheckForUpdatesAsync(true);

        var exit = new ToolStripMenuItem("退出");
        exit.Click += (_, _) => OnUi(() => _app.ExitApplication());

        _menu.Items.Add(open);
        _menu.Items.Add(toggle);
        _menu.Items.Add(_hideIconsItem);
        _menu.Items.Add(layerMenu);
        _menu.Items.Add(reload);
        _menu.Items.Add(openConfig);
        _menu.Items.Add(checkUpdates);
        _menu.Items.Add(new ToolStripSeparator());
        _menu.Items.Add(exit);

        _menu.Opening += (_, _) => SyncLayerChecks();

        _notifyIcon = new NotifyIcon
        {
            Icon = LoadAppIcon(),
            Text = "Ohmydesk Desktop",
            Visible = true,
            ContextMenuStrip = _menu
        };
        _notifyIcon.DoubleClick += (_, _) => OnUi(() => _app.ShowControlPanel());
    }

    public void ShowUpdateAvailable(string version)
    {
        _notifyIcon.ShowBalloonTip(8000, "Ohmydesk 更新",
            $"发现新版本 {version} 右键托盘图标选择 检查更新", ToolTipIcon.Info);
    }

    private static Icon LoadAppIcon()
    {
        try
        {
            var processPath = Environment.ProcessPath;
            if (!string.IsNullOrWhiteSpace(processPath))
            {
                var icon = Icon.ExtractAssociatedIcon(processPath);
                if (icon is not null) return icon;
            }
        }
        catch
        {
            // 图标资源缺失时回退到系统图标，不能影响托盘启动。
        }

        return SystemIcons.Application;
    }

    private void SyncLayerChecks()
    {
        var current = _app.CurrentDesktopLayer;
        _bottomItem.Checked = current == DesktopLayer.DesktopBottom;
        _desktopItem.Checked = current == DesktopLayer.Desktop;
        _floatingItem.Checked = current == DesktopLayer.Floating;
        _hideIconsItem.Checked = DesktopIconVisibility.TryGetHidden(out var iconsHidden) && iconsHidden;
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
