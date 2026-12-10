using System.Text.Json;
using System.Text.Json.Nodes;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Media;
using Ohmydesk.Settings.Services;

namespace Ohmydesk.Settings.Pages;

public sealed partial class WidgetsPage : Page
{
    private static readonly (string Key, string Label, string Glyph)[] Types =
    {
        ("bookmarks", "导航书签", "\uE8A4"),
        ("weather", "天气", "\uE9CA"),
        ("runtime", "性能监控", "\uE9D9"),
        ("custom", "自定义 API", "\uE943"),
        ("chart", "图表 API", "\uE9D2"),
        ("alarm", "闹钟提醒", "\uE823"),
        ("browser", "浏览器环境", "\uE774"),
        ("jsplugin", "JS 插件", "\uE943"),
    };

    private static readonly (string Key, string Label)[] Sizes =
    {
        ("small", "小 1 列"),
        ("medium", "中 1 列"),
        ("large", "大 2 列"),
        ("full", "整行"),
    };

    private ConfigDraft? _draft;
    private bool _loading;

    public WidgetsPage()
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
            RebuildPageBox();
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

    private void RebuildPageBox()
    {
        PageBox.Items.Clear();
        if (_draft is null) return;

        var activeId = _draft.ActivePageId;
        var selected = 0;
        var index = 0;
        foreach (var page in _draft.Pages.OfType<JsonObject>())
        {
            var id = ConfigDraft.Text(page["id"]);
            PageBox.Items.Add(new ComboBoxItem
            {
                Content = ConfigDraft.Text(page["name"], id),
                Tag = id
            });
            if (id == activeId) selected = index;
            index++;
        }
        PageBox.SelectedIndex = selected;
    }

    private void RebuildList()
    {
        WidgetList.Children.Clear();
        if (_draft is null) return;

        var widgets = ConfigDraft.WidgetsOf(_draft.ActivePage);
        CountText.Text = $"{widgets.Count} 个组件";
        if (widgets.Count == 0)
        {
            WidgetList.Children.Add(new TextBlock
            {
                Text = "这个页面还没有组件 点击下面的按钮添加",
                Opacity = 0.7,
                TextWrapping = TextWrapping.Wrap
            });
            return;
        }

        for (var i = 0; i < widgets.Count; i++)
        {
            if (widgets[i] is JsonObject widget)
                WidgetList.Children.Add(BuildRow(widget, i, widgets.Count));
        }
    }

    private Border BuildRow(JsonObject widget, int index, int total)
    {
        var type = ConfigDraft.Text(widget["type"], "custom");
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
            Glyph = GlyphFor(type),
            FontSize = 20,
            VerticalAlignment = VerticalAlignment.Center
        };
        grid.Children.Add(icon);

        var titleBox = new TextBox
        {
            Text = ConfigDraft.Text(widget["title"], TypeLabel(type)),
            PlaceholderText = "组件标题"
        };
        titleBox.TextChanged += (_, _) =>
        {
            if (_loading || _draft is null) return;
            widget["title"] = titleBox.Text.Trim();
        };
        Grid.SetColumn(titleBox, 1);
        grid.Children.Add(titleBox);

        var sizeBox = new ComboBox { Width = 116 };
        foreach (var item in Sizes)
            sizeBox.Items.Add(new ComboBoxItem { Content = item.Label, Tag = item.Key });
        SelectTag(sizeBox, ConfigDraft.Text(widget["size"], "medium"));
        sizeBox.SelectionChanged += (_, _) =>
        {
            if (_loading || _draft is null) return;
            widget["size"] = SelectedTag(sizeBox, "medium");
        };
        Grid.SetColumn(sizeBox, 2);
        grid.Children.Add(sizeBox);

        if (type == "jsplugin")
        {
            var options = widget["options"] as JsonObject;
            var enabled = ConfigDraft.Flag(options?["pluginEnabled"], true);
            var toggle = new ToggleSwitch
            {
                IsOn = enabled,
                OnContent = "启用",
                OffContent = "停用",
                MinWidth = 86
            };
            toggle.Toggled += (_, _) =>
            {
                if (_loading || _draft is null) return;
                var opts = widget["options"] as JsonObject ?? new JsonObject();
                widget["options"] = opts;
                opts["pluginEnabled"] = toggle.IsOn;
            };
            Grid.SetColumn(toggle, 3);
            grid.Children.Add(toggle);
        }

        var summary = new TextBlock
        {
            Text = SummaryOf(widget, type),
            Opacity = 0.7,
            FontSize = 12,
            TextTrimming = TextTrimming.CharacterEllipsis
        };
        Grid.SetRow(summary, 1);
        Grid.SetColumn(summary, 1);
        grid.Children.Add(summary);

        var actions = new StackPanel
        {
            Orientation = Orientation.Horizontal,
            Spacing = 6
        };
        Grid.SetRow(actions, 1);
        Grid.SetColumn(actions, 3);

        var up = SmallButton("上移", index > 0);
        up.Click += async (_, _) => await MoveAsync(widget, index - 1);
        actions.Children.Add(up);

        var down = SmallButton("下移", index < total - 1);
        down.Click += async (_, _) => await MoveAsync(widget, index + 1);
        actions.Children.Add(down);

        var edit = SmallButton("编辑", true);
        edit.Click += async (_, _) => await EditAsync(widget);
        actions.Children.Add(edit);

        var delete = SmallButton("删除", true);
        delete.Click += async (_, _) => await DeleteAsync(widget);
        actions.Children.Add(delete);

        grid.Children.Add(actions);
        border.Child = grid;
        return border;
    }

    private async Task MoveAsync(JsonObject widget, int target)
    {
        if (_draft is null) return;
        var widgets = ConfigDraft.WidgetsOf(_draft.ActivePage);
        target = Math.Clamp(target, 0, widgets.Count - 1);
        if (!widgets.Remove(widget)) return;
        widgets.Insert(target, widget);
        await SaveAsync("组件顺序已保存");
    }

    private async Task DeleteAsync(JsonObject widget)
    {
        if (_draft is null) return;
        var dialog = new ContentDialog
        {
            XamlRoot = XamlRoot,
            Title = "删除组件",
            Content = $"确定删除 {ConfigDraft.Text(widget["title"], "这个组件")} 吗",
            PrimaryButtonText = "删除",
            CloseButtonText = "取消",
            DefaultButton = ContentDialogButton.Close
        };
        if (await dialog.ShowAsync() != ContentDialogResult.Primary) return;

        ConfigDraft.WidgetsOf(_draft.ActivePage).Remove(widget);
        await SaveAsync("组件已删除");
    }

    private async void AddWidget_Click(object sender, RoutedEventArgs e)
    {
        if (_draft is null) return;

        var presetBox = new ComboBox { HorizontalAlignment = HorizontalAlignment.Stretch };
        foreach (var itemPreset in WidgetPresets.All)
        {
            presetBox.Items.Add(new ComboBoxItem
            {
                Content = $"{itemPreset.Name}  {itemPreset.Type}",
                Tag = itemPreset.Type
            });
        }
        presetBox.SelectedIndex = 0;

        var titleBox = new TextBox
        {
            Text = WidgetPresets.All[0].DefaultTitle,
            PlaceholderText = "组件标题"
        };
        var sizeBox = CreateSizeBox(WidgetPresets.All[0].DefaultSize);
        var hint = new TextBlock
        {
            Text = "创建后可以在编辑里继续调整选项和尺寸",
            Opacity = 0.7,
            TextWrapping = TextWrapping.Wrap,
            FontSize = 12
        };

        presetBox.SelectionChanged += (_, _) =>
        {
            if (presetBox.SelectedItem is ComboBoxItem item &&
                WidgetPresets.Find(item.Tag?.ToString() ?? "") is { } selectedPreset)
            {
                titleBox.Text = selectedPreset.DefaultTitle;
                SelectTag(sizeBox, selectedPreset.DefaultSize);
            }
        };

        var panel = new StackPanel { Spacing = 12, MinWidth = 360 };
        panel.Children.Add(Label("组件类型"));
        panel.Children.Add(presetBox);
        panel.Children.Add(Label("标题"));
        panel.Children.Add(titleBox);
        panel.Children.Add(Label("尺寸"));
        panel.Children.Add(sizeBox);
        panel.Children.Add(hint);

        var dialog = new ContentDialog
        {
            XamlRoot = XamlRoot,
            Title = "添加组件",
            Content = new ScrollViewer { Content = panel, MaxHeight = 520 },
            PrimaryButtonText = "添加",
            CloseButtonText = "取消",
            DefaultButton = ContentDialogButton.Primary
        };
        if (await dialog.ShowAsync() != ContentDialogResult.Primary) return;

        var type = SelectedTag(presetBox, "bookmarks");
        var preset = WidgetPresets.Find(type) ?? WidgetPresets.All[0];
        var widget = new JsonObject
        {
            ["id"] = ConfigDraft.NewId("widget"),
            ["type"] = preset.Type,
            ["title"] = string.IsNullOrWhiteSpace(titleBox.Text) ? preset.DefaultTitle : titleBox.Text.Trim(),
            ["size"] = SelectedTag(sizeBox, preset.DefaultSize),
            ["options"] = preset.CreateOptions()
        };
        ConfigDraft.WidgetsOf(_draft.ActivePage).Add(widget);
        await SaveAsync("组件已添加");
    }

    private async Task EditAsync(JsonObject widget)
    {
        if (_draft is null) return;

        var type = ConfigDraft.Text(widget["type"], "custom");
        var options = widget["options"] as JsonObject ?? new JsonObject();
        widget["options"] = options;

        var titleBox = new TextBox
        {
            Text = ConfigDraft.Text(widget["title"], TypeLabel(type)),
            PlaceholderText = "组件标题"
        };
        var sizeBox = CreateSizeBox(ConfigDraft.Text(widget["size"], "medium"));
        var optionsBox = new TextBox
        {
            Text = options.ToJsonString(ConfigDraft.PrettyJson),
            AcceptsReturn = true,
            TextWrapping = TextWrapping.Wrap,
            FontFamily = new FontFamily("Cascadia Mono"),
            FontSize = 12,
            MinHeight = 160,
            MaxHeight = 260,
            HorizontalAlignment = HorizontalAlignment.Stretch
        };

        var panel = new StackPanel { Spacing = 12, MinWidth = 420 };
        panel.Children.Add(Label("标题"));
        panel.Children.Add(titleBox);
        panel.Children.Add(Label("尺寸"));
        panel.Children.Add(sizeBox);

        TextBox? pluginUrlBox = null;
        TextBox? manifestUrlBox = null;
        ComboBox? runtimeBox = null;
        NumberBox? timeoutBox = null;
        NumberBox? refreshBox = null;
        if (type == "jsplugin")
        {
            pluginUrlBox = new TextBox
            {
                Text = ConfigDraft.Text(options["pluginUrl"]),
                PlaceholderText = "./plugins/example.js"
            };
            manifestUrlBox = new TextBox
            {
                Text = ConfigDraft.Text(options["manifestUrl"]),
                PlaceholderText = "./plugins/example.manifest.json"
            };
            runtimeBox = new ComboBox { HorizontalAlignment = HorizontalAlignment.Stretch };
            runtimeBox.Items.Add(new ComboBoxItem { Content = "Web Worker", Tag = "worker" });
            runtimeBox.Items.Add(new ComboBoxItem { Content = "主线程", Tag = "main" });
            SelectTag(runtimeBox, ConfigDraft.Text(options["runtime"], "worker"));
            timeoutBox = new NumberBox
            {
                Value = ConfigDraft.Number(options["timeout"], 8000),
                Minimum = 1000,
                Maximum = 60000,
                SpinButtonPlacementMode = NumberBoxSpinButtonPlacementMode.Compact
            };
            refreshBox = new NumberBox
            {
                Value = ConfigDraft.Number(options["refresh"], 60),
                Minimum = 0,
                Maximum = 86400,
                SpinButtonPlacementMode = NumberBoxSpinButtonPlacementMode.Compact
            };

            panel.Children.Add(Label("插件地址"));
            panel.Children.Add(pluginUrlBox);
            panel.Children.Add(Label("Manifest 地址"));
            panel.Children.Add(manifestUrlBox);
            panel.Children.Add(Label("运行位置"));
            panel.Children.Add(runtimeBox);
            panel.Children.Add(Label("超时 毫秒"));
            panel.Children.Add(timeoutBox);
            panel.Children.Add(Label("刷新间隔 秒"));
            panel.Children.Add(refreshBox);
        }

        panel.Children.Add(Label("选项 JSON"));
        panel.Children.Add(optionsBox);

        JsonObject? parsed = null;
        var errorText = new TextBlock
        {
            Foreground = new SolidColorBrush(Microsoft.UI.Colors.IndianRed),
            TextWrapping = TextWrapping.Wrap,
            Visibility = Visibility.Collapsed,
            FontSize = 12
        };
        panel.Children.Add(errorText);

        var dialog = new ContentDialog
        {
            XamlRoot = XamlRoot,
            Title = "编辑组件",
            Content = new ScrollViewer { Content = panel, MaxHeight = 600 },
            PrimaryButtonText = "保存",
            CloseButtonText = "取消",
            DefaultButton = ContentDialogButton.Primary
        };
        dialog.PrimaryButtonClick += (_, args) =>
        {
            try
            {
                parsed = JsonNode.Parse(optionsBox.Text) as JsonObject
                    ?? throw new InvalidOperationException("选项必须是 JSON 对象");
                if (pluginUrlBox is not null)
                {
                    parsed["pluginUrl"] = pluginUrlBox.Text.Trim();
                    parsed["manifestUrl"] = manifestUrlBox?.Text.Trim() ?? "";
                    parsed["runtime"] = SelectedTag(runtimeBox!, "worker");
                    parsed["timeout"] = (int)Math.Max(1000, timeoutBox?.Value ?? 8000);
                    parsed["refresh"] = (int)Math.Max(0, refreshBox?.Value ?? 60);
                }
            }
            catch (Exception ex)
            {
                parsed = null;
                errorText.Text = "选项 JSON 无效 " + ex.Message;
                errorText.Visibility = Visibility.Visible;
                args.Cancel = true;
            }
        };

        if (await dialog.ShowAsync() != ContentDialogResult.Primary || parsed is null) return;

        widget["title"] = string.IsNullOrWhiteSpace(titleBox.Text) ? TypeLabel(type) : titleBox.Text.Trim();
        widget["size"] = SelectedTag(sizeBox, "medium");
        widget["options"] = parsed;
        await SaveAsync("组件已保存");
    }

    private async void PageBox_SelectionChanged(object sender, SelectionChangedEventArgs e)
    {
        if (_loading || _draft is null) return;
        if (PageBox.SelectedItem is not ComboBoxItem item) return;
        _draft.SetActivePage(item.Tag?.ToString() ?? "");
        await SaveAsync("已切换当前页面");
    }

    private async void Save_Click(object sender, RoutedEventArgs e)
    {
        if (_draft is null) return;
        await SaveAsync("组件设置已保存 桌面组件已重载");
    }

    private async void Reload_Click(object sender, RoutedEventArgs e) => await ReloadAsync();

    private async Task SaveAsync(string message)
    {
        if (_draft is null) return;
        try
        {
            await App.SaveConfigAsync(_draft);
            ShowMessage(message, InfoBarSeverity.Success);
            await ReloadAsync();
        }
        catch (Exception ex)
        {
            ShowMessage("保存失败 " + ex.Message, InfoBarSeverity.Error);
        }
    }

    private static ComboBox CreateSizeBox(string selected)
    {
        var box = new ComboBox { HorizontalAlignment = HorizontalAlignment.Stretch };
        foreach (var item in Sizes)
            box.Items.Add(new ComboBoxItem { Content = item.Label, Tag = item.Key });
        SelectTag(box, selected);
        return box;
    }

    private static TextBlock Label(string text) => new()
    {
        Text = text,
        FontSize = 12,
        Opacity = 0.7
    };

    private static Button SmallButton(string text, bool enabled) => new()
    {
        Content = text,
        IsEnabled = enabled,
        Padding = new Thickness(8, 4, 8, 4),
        FontSize = 12
    };

    private static string SummaryOf(JsonObject widget, string type)
    {
        var options = widget["options"] as JsonObject;
        if (type == "jsplugin")
        {
            var url = ConfigDraft.Text(options?["pluginUrl"]);
            var version = ConfigDraft.Text(options?["pluginVersion"]);
            return string.IsNullOrWhiteSpace(version) ? url : $"{url}  v{version}";
        }

        if (options is null || options.Count == 0) return TypeLabel(type);
        var keys = string.Join(" ", options.Select(pair => pair.Key).Take(5));
        return $"{TypeLabel(type)}  {keys}";
    }

    private static string TypeLabel(string type)
        => Types.FirstOrDefault(item => string.Equals(item.Key, type, StringComparison.OrdinalIgnoreCase)).Label
           ?? type;

    private static string GlyphFor(string type)
        => Types.FirstOrDefault(item => string.Equals(item.Key, type, StringComparison.OrdinalIgnoreCase)).Glyph
           ?? "\uE8A5";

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
