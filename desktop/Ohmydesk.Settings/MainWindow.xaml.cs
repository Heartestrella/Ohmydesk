using Microsoft.UI.Xaml.Media;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Media.Animation;
using Microsoft.UI.Windowing;
using Ohmydesk.Settings.Pages;
using Ohmydesk.Settings.Services;
using Windows.Graphics;

namespace Ohmydesk.Settings;

public sealed partial class MainWindow : Window
{
    public MainWindow()
    {
        InitializeComponent();
        ExtendsContentIntoTitleBar = true;
        SetTitleBar(AppTitleBar);

        try
        {
            SystemBackdrop = new MicaBackdrop();
        }
        catch
        {
            // 老系统或远程桌面没有 Mica 时保持普通窗口背景。
        }

        var width = 1120;
        var height = 780;
        try
        {
            var area = DisplayArea.GetFromWindowId(AppWindow.Id, DisplayAreaFallback.Primary);
            width = Math.Min(width, Math.Max(900, area.WorkArea.Width - 80));
            height = Math.Min(height, Math.Max(640, area.WorkArea.Height - 80));
            AppWindow.Resize(new SizeInt32(width, height));
            AppWindow.Move(new PointInt32(
                area.WorkArea.X + (area.WorkArea.Width - width) / 2,
                area.WorkArea.Y + (area.WorkArea.Height - height) / 2));
        }
        catch
        {
            // 某些远程桌面没有可用显示器信息时保持系统默认位置。
            AppWindow.Resize(new SizeInt32(width, height));
        }

        Activated += OnActivated;
    }

    private async void OnActivated(object sender, WindowActivatedEventArgs args)
    {
        if (args.WindowActivationState == WindowActivationState.Deactivated) return;
        Activated -= OnActivated;

        await HostProcess.EnsureRunningAsync();
        LoadingPanel.Visibility = Visibility.Collapsed;

        Nav.SelectedItem = HomeItem;
        ContentFrame.Navigate(typeof(HomePage), null, new EntranceNavigationTransitionInfo());
    }

    private void Nav_SelectionChanged(NavigationView sender, NavigationViewSelectionChangedEventArgs args)
    {
        if (args.SelectedItem is not NavigationViewItem item) return;
        var tag = item.Tag?.ToString() ?? "home";
        var pageType = tag switch
        {
            "pages" => typeof(PagesPage),
            "widgets" => typeof(WidgetsPage),
            "plugins" => typeof(PluginsPage),
            "appearance" => typeof(AppearancePage),
            "lyrics" => typeof(LyricsPage),
            "search" => typeof(SearchPage),
            "data" => typeof(DataPage),
            "debug" => typeof(AdvancedPage),
            "about" => typeof(AboutPage),
            _ => typeof(HomePage)
        };

        if (ContentFrame.CurrentSourcePageType == pageType) return;
        ContentFrame.Navigate(pageType, null, new EntranceNavigationTransitionInfo());
    }
}
