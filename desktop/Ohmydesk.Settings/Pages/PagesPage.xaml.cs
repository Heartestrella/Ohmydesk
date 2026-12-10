using System.Text.Json.Nodes;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Media;
using Ohmydesk.Settings.Services;

namespace Ohmydesk.Settings.Pages;

public sealed partial class PagesPage : Page
{
    private static readonly (string Key, string Label, string Glyph)[] Icons =
    {
        ("grid", "网格", "\uE80F"),
        ("bookmark", "书签", "\uE8A4"),
        ("search", "搜索", "\uE721"),
        ("star", "收藏", "\uE734"),
        ("calendar", "日历", "\uE787"),
        ("rss", "订阅", "\uE8D6"),
        ("globe", "地球", "\uE774"),
        ("code", "代码", "\uE943"),
    };

    private ConfigDraft? _draft;
    private bool _loading;

    public PagesPage()
    {
        InitializeComponent();
        Loaded += async (_, _) => await ReloadAsync();
    }

    private async Task ReloadAsync()
    {
        try
        {
            _loading = true;
            _draft = App.Config ?? await App.LoadConfigAsync();
            RailSwitch.IsOn = ConfigDraft.Flag(_draft.GetObject("ui")["sidebarCollapsed"]);
            RebuildList();
        }
        catch (Exception ex)
        {
            ShowMessage("读取配置失败 " + ex.Message, InfoBarSeverity.Error);
        }
        finally
        {
            _loading = false;
        }
    }

    private void RebuildList()
    {
        PageList.Children.Clear();
        if (_draft is null) return;

        var activeId = _draft.ActivePageId;
        var pages = _draft.Pages.OfType<JsonObject>().ToList();
        for (var index = 0; index < pages.Count; index++)
            PageList.Children.Add(BuildRow(pages[index], index, pages.Count, activeId));
    }

    private Border BuildRow(JsonObject page, int index, int total, string activeId)
    {
        var id = ConfigDraft.Text(page["id"]);
        var isActive = string.Equals(id, activeId, StringComparison.Ordinal);

        var border = new Border
        {
            Style = (Style)Resources["CardStyle"],
            Padding = new Thickness(12)
        };

        var grid = new Grid { ColumnSpacing = 10, RowSpacing = 8 };
        grid.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        grid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
        grid.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        grid.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        grid.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });
        grid.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });

        var icon = new FontIcon
        {
            Glyph = GlyphFor(ConfigDraft.Text(page["icon"], "grid")),
            FontSize = 20,
            VerticalAlignment = VerticalAlignment.Center
        };
        grid.Children.Add(icon);

        var nameBox = new TextBox
        {
            Text = ConfigDraft.Text(page["name"], $"页面 {index + 1}"),
            PlaceholderText = "页面名称"
        };
        nameBox.TextChanged += (_, _) =>
        {
            if (_loading || _draft is null) return;
            page["name"] = nameBox.Text.Trim();
        };
        Grid.SetColumn(nameBox, 1);
        grid.Children.Add(nameBox);

        var iconBox = new ComboBox { Width = 128 };
        foreach (var item in Icons)
            iconBox.Items.Add(new ComboBoxItem { Content = item.Label, Tag = item.Key });
        SelectTag(iconBox, ConfigDraft.Text(page["icon"], "grid"));
        iconBox.SelectionChanged += (_, _) =>
        {
            if (_loading || _draft is null) return;
            page["icon"] = SelectedTag(iconBox, "grid");
        };
        Grid.SetColumn(iconBox, 2);
        grid.Children.Add(iconBox);

        var badge = new TextBlock
        {
            Text = isActive ? "当前页面" : "",
            Opacity = 0.9,
            VerticalAlignment = VerticalAlignment.Center,
            FontSize = 12
        };
        Grid.SetColumn(badge, 3);
        grid.Children.Add(badge);

        var actions = new StackPanel
        {
            Orientation = Orientation.Horizontal,
            Spacing = 6
        };
        Grid.SetRow(actions, 1);
        Grid.SetColumn(actions, 1);
        Grid.SetColumnSpan(actions, 3);

        var activeButton = new Button
        {
            Content = "设为当前",
            IsEnabled = !isActive,
            Padding = new Thickness(8, 4, 8, 4),
            FontSize = 12
        };
        activeButton.Click += async (_, _) =>
        {
            if (_draft is null) return;
            _draft.SetActivePage(id);
            await SaveAsync("已切换当前页面");
        };
        actions.Children.Add(activeButton);

        var up = new Button
        {
            Content = "上移",
            IsEnabled = index > 0,
            Padding = new Thickness(8, 4, 8, 4),
            FontSize = 12
        };
        up.Click += async (_, _) => await MoveAsync(page, index - 1);
        actions.Children.Add(up);

        var down = new Button
        {
            Content = "下移",
            IsEnabled = index < total - 1,
            Padding = new Thickness(8, 4, 8, 4),
            FontSize = 12
        };
        down.Click += async (_, _) => await MoveAsync(page, index + 1);
        actions.Children.Add(down);

        var delete = new Button
        {
            Content = "删除",
            Padding = new Thickness(8, 4, 8, 4),
            FontSize = 12
        };
        delete.Click += async (_, _) => await DeleteAsync(page);
        actions.Children.Add(delete);

        grid.Children.Add(actions);
        border.Child = grid;
        return border;
    }

    private async Task MoveAsync(JsonObject page, int target)
    {
        if (_draft is null) return;
        var pages = _draft.Pages;
        target = Math.Clamp(target, 0, pages.Count - 1);
        if (!pages.Remove(page)) return;
        pages.Insert(target, page);
        await SaveAsync("页面顺序已保存");
    }

    private async Task DeleteAsync(JsonObject page)
    {
        if (_draft is null) return;
        if (_draft.Pages.Count <= 1)
        {
            ShowMessage("至少保留一个页面", InfoBarSeverity.Warning);
            return;
        }

        var dialog = new ContentDialog
        {
            XamlRoot = XamlRoot,
            Title = "删除页面",
            Content = $"确定删除 {ConfigDraft.Text(page["name"], "这个页面")} 吗 页面里的组件也会一起删除",
            PrimaryButtonText = "删除",
            CloseButtonText = "取消",
            DefaultButton = ContentDialogButton.Close
        };
        if (await dialog.ShowAsync() != ContentDialogResult.Primary) return;

        var wasActive = ConfigDraft.Text(page["id"]) == _draft.ActivePageId;
        _draft.Pages.Remove(page);
        if (wasActive)
            _draft.SetActivePage(ConfigDraft.Text((_draft.Pages[0] as JsonObject)?["id"]));
        await SaveAsync("页面已删除");
    }

    private async void AddPage_Click(object sender, RoutedEventArgs e)
    {
        if (_draft is null) return;

        var pages = _draft.Pages;
        var index = pages.Count + 1;
        string id;
        do { id = $"page-{index++}"; }
        while (pages.OfType<JsonObject>().Any(p => ConfigDraft.Text(p["id"]) == id));

        var page = new JsonObject
        {
            ["id"] = id,
            ["name"] = "新页面",
            ["icon"] = "grid",
            ["widgets"] = new JsonArray()
        };
        pages.Add(page);
        _draft.SetActivePage(id);
        await SaveAsync("页面已创建");
    }

    private async void Save_Click(object sender, RoutedEventArgs e)
    {
        if (_draft is null) return;
        _draft.GetObject("ui")["sidebarCollapsed"] = RailSwitch.IsOn;
        await SaveAsync("页面设置已保存 桌面组件已重载");
    }

    private async void Reload_Click(object sender, RoutedEventArgs e) => await ReloadAsync();

    private async Task SaveAsync(string message)
    {
        if (_draft is null) return;
        try
        {
            _draft.GetObject("ui")["sidebarCollapsed"] = RailSwitch.IsOn;
            await App.SaveConfigAsync(_draft);
            ShowMessage(message, InfoBarSeverity.Success);
            await ReloadAsync();
        }
        catch (Exception ex)
        {
            ShowMessage("保存失败 " + ex.Message, InfoBarSeverity.Error);
        }
    }

    private static string GlyphFor(string icon)
        => Icons.FirstOrDefault(item => string.Equals(item.Key, icon, StringComparison.OrdinalIgnoreCase)).Glyph
           ?? "\uE80F";

    private static string SelectedTag(ComboBox box, string fallback)
        => box.SelectedItem is ComboBoxItem item ? item.Tag?.ToString() ?? fallback : fallback;

    private static void SelectTag(ComboBox box, string tag)
    {
        for (var i = 0; i < box.Items.Count; i++)
        {
            if (box.Items[i] is ComboBoxItem item &&
                string.Equals(item.Tag?.ToString(), tag, StringComparison.OrdinalIgnoreCase))
            {
                box.SelectedIndex = i;
                return;
            }
        }
        box.SelectedIndex = 0;
    }

    private void ShowMessage(string text, InfoBarSeverity severity)
    {
        MessageBar.Title = UiText.Clean(text);
        MessageBar.Severity = severity;
        MessageBar.IsOpen = true;
    }
}
