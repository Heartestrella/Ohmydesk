using System.Text.Json;
using System.Text.Json.Nodes;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Media;
using Ohmydesk.Settings.Services;

namespace Ohmydesk.Settings.Pages;

public sealed partial class PluginsPage : Page
{
    private ConfigDraft? _draft;
    private JsonArray _catalog = new();
    private string _catalogError = "";
    private string _targetPageId = "";
    private bool _loading;

    public PluginsPage()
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
            RebuildInstalled();
            await LoadCatalogAsync();
            RebuildCatalog();
        }
        catch (Exception ex)
        {
            ShowMessage("读取插件失败 " + ex.Message, InfoBarSeverity.Error);
        }
        finally
        {
            _loading = false;
        }
    }

    private void RebuildPageBox()
    {
        TargetPageBox.Items.Clear();
        if (_draft is null) return;

        var activeId = _draft.ActivePageId;
        if (string.IsNullOrWhiteSpace(_targetPageId)) _targetPageId = activeId;

        var selected = 0;
        var index = 0;
        var found = false;
        foreach (var page in _draft.Pages.OfType<JsonObject>())
        {
            var id = ConfigDraft.Text(page["id"]);
            TargetPageBox.Items.Add(new ComboBoxItem
            {
                Content = ConfigDraft.Text(page["name"], id),
                Tag = id
            });
            if (string.Equals(id, _targetPageId, StringComparison.Ordinal))
            {
                selected = index;
                found = true;
            }
            index++;
        }

        if (!found) _targetPageId = activeId;
        TargetPageBox.SelectedIndex = selected;
    }

    private JsonObject TargetPage()
    {
        if (_draft is null) return new JsonObject();
        var pages = _draft.Pages.OfType<JsonObject>().ToList();
        return pages.FirstOrDefault(page =>
                   string.Equals(ConfigDraft.Text(page["id"]), _targetPageId, StringComparison.Ordinal))
               ?? _draft.ActivePage;
    }

    private void TargetPageBox_SelectionChanged(object sender, SelectionChangedEventArgs e)
    {
        if (_loading) return;
        if (TargetPageBox.SelectedItem is ComboBoxItem item)
            _targetPageId = item.Tag?.ToString() ?? "";
    }

    private async Task LoadCatalogAsync()
    {
        _catalog = new JsonArray();
        _catalogError = "";
        try
        {
            var response = await App.Host.GetJsonAsync("/plugins/catalog");
            if (ConfigDraft.Flag(response["ok"], false) && response["plugins"] is JsonArray plugins)
                _catalog = (JsonArray)plugins.DeepClone();
            else
                _catalogError = ConfigDraft.Text(response["error"], "插件目录为空");
        }
        catch (Exception ex)
        {
            _catalogError = ex.Message;
        }
    }

    private void RebuildInstalled()
    {
        InstalledList.Children.Clear();
        if (_draft is null) return;

        var rows = new List<(JsonObject Page, JsonObject Widget)>();
        foreach (var page in _draft.Pages.OfType<JsonObject>())
        {
            foreach (var widget in ConfigDraft.WidgetsOf(page).OfType<JsonObject>())
            {
                if (ConfigDraft.Text(widget["type"]) == "jsplugin")
                    rows.Add((page, widget));
            }
        }

        if (rows.Count == 0)
        {
            InstalledList.Children.Add(Muted("还没有安装插件 从下面的目录选择一个"));
            return;
        }

        foreach (var (page, widget) in rows)
            InstalledList.Children.Add(BuildInstalledCard(page, widget));
    }

    private Border BuildInstalledCard(JsonObject page, JsonObject widget)
    {
        var options = widget["options"] as JsonObject ?? new JsonObject();
        widget["options"] = options;

        var border = new Border
        {
            Style = (Style)Resources["CardStyle"],
            Padding = new Thickness(12)
        };

        var grid = new Grid { ColumnSpacing = 10, RowSpacing = 6 };
        grid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
        grid.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        grid.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        grid.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        grid.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });
        grid.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });

        var title = new TextBlock
        {
            Text = UiText.Clean(ConfigDraft.Text(widget["title"], "JS 插件")),
            FontWeight = Microsoft.UI.Text.FontWeights.SemiBold,
            TextTrimming = TextTrimming.CharacterEllipsis
        };
        grid.Children.Add(title);

        var meta = new TextBlock
        {
            Text = $"{UiText.Clean(ConfigDraft.Text(page["name"], "页面"))}  {ConfigDraft.Text(options["pluginVersion"], "未标版本")}  {ConfigDraft.Text(options["pluginUrl"])}",
            Opacity = 0.7,
            FontSize = 12,
            TextTrimming = TextTrimming.CharacterEllipsis
        };
        Grid.SetRow(meta, 1);
        grid.Children.Add(meta);

        var enabled = ConfigDraft.Flag(options["pluginEnabled"], true);
        var toggle = new ToggleSwitch
        {
            IsOn = enabled,
            OnContent = "启用",
            OffContent = "停用",
            MinWidth = 84,
            VerticalAlignment = VerticalAlignment.Center
        };
        toggle.Toggled += async (_, _) =>
        {
            if (_loading || _draft is null) return;
            options["pluginEnabled"] = toggle.IsOn;
            await SaveAsync(toggle.IsOn ? "插件已启用" : "插件已停用");
        };
        Grid.SetColumn(toggle, 1);
        grid.Children.Add(toggle);

        var edit = new Button
        {
            Content = "编辑",
            Padding = new Thickness(8, 4, 8, 4),
            FontSize = 12,
            VerticalAlignment = VerticalAlignment.Center
        };
        edit.Click += async (_, _) => await EditPluginAsync(page, widget);
        Grid.SetColumn(edit, 2);
        grid.Children.Add(edit);

        var delete = new Button
        {
            Content = "删除",
            Padding = new Thickness(8, 4, 8, 4),
            FontSize = 12,
            VerticalAlignment = VerticalAlignment.Center
        };
        delete.Click += async (_, _) => await DeletePluginAsync(page, widget);
        Grid.SetColumn(delete, 3);
        grid.Children.Add(delete);

        border.Child = grid;
        return border;
    }

    private void RebuildCatalog()
    {
        CatalogList.Children.Clear();
        if (!string.IsNullOrWhiteSpace(_catalogError))
        {
            CatalogList.Children.Add(Muted("插件目录读取失败 " + _catalogError));
            return;
        }
        if (_catalog.Count == 0)
        {
            CatalogList.Children.Add(Muted("插件目录为空"));
            return;
        }

        var query = SearchBox.Text.Trim();
        var installed = InstalledPluginIds();
        var count = 0;

        foreach (var node in _catalog.OfType<JsonObject>())
        {
            var id = ConfigDraft.Text(node["id"]);
            if (id.Length == 0) continue;

            var name = UiText.Clean(ConfigDraft.Text(node["name"], id));
            var description = UiText.Clean(ConfigDraft.Text(node["description"]));
            var tags = node["tags"] is JsonArray tagArray
                ? string.Join(" ", tagArray.Select(tag => ConfigDraft.Text(tag)))
                : "";
            if (query.Length > 0 &&
                !name.Contains(query, StringComparison.OrdinalIgnoreCase) &&
                !description.Contains(query, StringComparison.OrdinalIgnoreCase) &&
                !tags.Contains(query, StringComparison.OrdinalIgnoreCase))
            {
                continue;
            }

            count++;
            CatalogList.Children.Add(BuildCatalogCard(node, installed.Contains(id)));
        }

        if (count == 0)
            CatalogList.Children.Add(Muted("没有匹配的插件"));
    }

    private Border BuildCatalogCard(JsonObject entry, bool isInstalled)
    {
        var id = ConfigDraft.Text(entry["id"]);
        var name = UiText.Clean(ConfigDraft.Text(entry["name"], id));
        var description = UiText.Clean(ConfigDraft.Text(entry["description"]));
        var version = ConfigDraft.Text(entry["version"]);
        var source = ConfigDraft.Text(entry["source"], "bundled");
        var installable = ConfigDraft.Flag(entry["installable"], false);
        var note = UiText.Clean(ConfigDraft.Text(entry["note"]));

        var border = new Border
        {
            Style = (Style)Resources["CardStyle"],
            Padding = new Thickness(12)
        };

        var grid = new Grid { ColumnSpacing = 12, RowSpacing = 6 };
        grid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
        grid.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        grid.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });
        grid.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });

        var title = new TextBlock
        {
            Text = $"{name}  {version}",
            FontWeight = Microsoft.UI.Text.FontWeights.SemiBold,
            TextTrimming = TextTrimming.CharacterEllipsis
        };
        grid.Children.Add(title);

        var desc = new TextBlock
        {
            Text = string.IsNullOrWhiteSpace(description) ? $"{source} 插件" : description,
            Opacity = 0.7,
            FontSize = 12,
            TextWrapping = TextWrapping.Wrap
        };
        Grid.SetRow(desc, 1);
        grid.Children.Add(desc);

        var button = new Button
        {
            Content = isInstalled ? "已安装" : "安装",
            IsEnabled = installable && !isInstalled,
            Padding = new Thickness(10, 5, 10, 5),
            FontSize = 12,
            VerticalAlignment = VerticalAlignment.Center
        };
        button.Click += async (_, _) => await InstallAsync(entry);
        Grid.SetColumn(button, 1);
        Grid.SetRowSpan(button, 2);
        grid.Children.Add(button);

        if (!installable && !string.IsNullOrWhiteSpace(note))
        {
            var noteText = new TextBlock
            {
                Text = note,
                Opacity = 0.7,
                FontSize = 11,
                TextWrapping = TextWrapping.Wrap
            };
            Grid.SetRow(noteText, 2);
            grid.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });
            grid.Children.Add(noteText);
        }

        border.Child = grid;
        return border;
    }

    private async Task InstallAsync(JsonObject entry)
    {
        if (_draft is null) return;
        var id = ConfigDraft.Text(entry["id"]);
        if (string.IsNullOrWhiteSpace(id)) return;

        var pluginUrl = ConfigDraft.Text(entry["entry"]);
        var manifestUrl = ConfigDraft.Text(entry["manifestUrl"]);
        if (string.IsNullOrWhiteSpace(manifestUrl) && pluginUrl.EndsWith(".js", StringComparison.OrdinalIgnoreCase))
            manifestUrl = pluginUrl[..^3] + ".manifest.json";

        var options = entry["options"] is JsonObject source
            ? (JsonObject)source.DeepClone()
            : new JsonObject();
        options["pluginId"] = id;
        options["pluginUrl"] = pluginUrl;
        options["manifestUrl"] = manifestUrl;
        options["pluginVersion"] = ConfigDraft.Text(entry["version"], "1.0.0");
        options["pluginEnabled"] = true;
        options["pluginSource"] = ConfigDraft.Text(entry["source"], "bundled");
        options["pluginDescription"] = ConfigDraft.Text(entry["description"]);
        options["runtime"] ??= "worker";
        options["timeout"] ??= 8000;
        options["refresh"] ??= 60;

        var widget = new JsonObject
        {
            ["id"] = ConfigDraft.NewId("plugin"),
            ["type"] = "jsplugin",
            ["title"] = UiText.Clean(ConfigDraft.Text(entry["name"], id)),
            ["size"] = ConfigDraft.Text(entry["size"], "medium"),
            ["options"] = options
        };
        ConfigDraft.WidgetsOf(TargetPage()).Add(widget);
        await SaveAsync($"已安装插件 {UiText.Clean(ConfigDraft.Text(entry["name"], id))}");
    }

    private async Task EditPluginAsync(JsonObject page, JsonObject widget)
    {
        if (_draft is null) return;
        var options = widget["options"] as JsonObject ?? new JsonObject();
        widget["options"] = options;

        var titleBox = new TextBox { Text = ConfigDraft.Text(widget["title"], "JS 插件") };
        var urlBox = new TextBox { Text = ConfigDraft.Text(options["pluginUrl"]) };
        var manifestBox = new TextBox { Text = ConfigDraft.Text(options["manifestUrl"]) };
        var runtimeBox = new ComboBox { HorizontalAlignment = HorizontalAlignment.Stretch };
        runtimeBox.Items.Add(new ComboBoxItem { Content = "Web Worker", Tag = "worker" });
        runtimeBox.Items.Add(new ComboBoxItem { Content = "主线程", Tag = "main" });
        SelectTag(runtimeBox, ConfigDraft.Text(options["runtime"], "worker"));
        var timeoutBox = new NumberBox
        {
            Value = ConfigDraft.Number(options["timeout"], 8000),
            Minimum = 1000,
            Maximum = 60000,
            SpinButtonPlacementMode = NumberBoxSpinButtonPlacementMode.Compact
        };
        var refreshBox = new NumberBox
        {
            Value = ConfigDraft.Number(options["refresh"], 60),
            Minimum = 0,
            Maximum = 86400,
            SpinButtonPlacementMode = NumberBoxSpinButtonPlacementMode.Compact
        };
        var optionsBox = new TextBox
        {
            Text = options.ToJsonString(ConfigDraft.PrettyJson),
            AcceptsReturn = true,
            TextWrapping = TextWrapping.Wrap,
            FontFamily = new FontFamily("Cascadia Mono"),
            FontSize = 12,
            MinHeight = 150,
            MaxHeight = 240
        };

        var panel = new StackPanel { Spacing = 10, MinWidth = 420 };
        panel.Children.Add(Label("标题"));
        panel.Children.Add(titleBox);
        panel.Children.Add(Label("插件地址"));
        panel.Children.Add(urlBox);
        panel.Children.Add(Label("Manifest 地址"));
        panel.Children.Add(manifestBox);
        panel.Children.Add(Label("运行位置"));
        panel.Children.Add(runtimeBox);
        panel.Children.Add(Label("超时 毫秒"));
        panel.Children.Add(timeoutBox);
        panel.Children.Add(Label("刷新间隔 秒"));
        panel.Children.Add(refreshBox);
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
            Title = "编辑插件",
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
                parsed["pluginUrl"] = urlBox.Text.Trim();
                parsed["manifestUrl"] = manifestBox.Text.Trim();
                parsed["runtime"] = SelectedTag(runtimeBox, "worker");
                parsed["timeout"] = (int)Math.Max(1000, timeoutBox.Value);
                parsed["refresh"] = (int)Math.Max(0, refreshBox.Value);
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

        widget["title"] = string.IsNullOrWhiteSpace(titleBox.Text) ? "JS 插件" : titleBox.Text.Trim();
        widget["options"] = parsed;
        await SaveAsync("插件已保存");
    }

    private async Task DeletePluginAsync(JsonObject page, JsonObject widget)
    {
        var dialog = new ContentDialog
        {
            XamlRoot = XamlRoot,
            Title = "删除插件",
            Content = $"确定删除 {ConfigDraft.Text(widget["title"], "这个插件")} 吗",
            PrimaryButtonText = "删除",
            CloseButtonText = "取消",
            DefaultButton = ContentDialogButton.Close
        };
        if (await dialog.ShowAsync() != ContentDialogResult.Primary) return;

        ConfigDraft.WidgetsOf(page).Remove(widget);
        await SaveAsync("插件已删除");
    }

    private async void AddCustom_Click(object sender, RoutedEventArgs e)
    {
        if (_draft is null) return;
        var url = CustomUrlBox.Text.Trim();
        if (url.Length == 0)
        {
            ShowMessage("请填写插件地址", InfoBarSeverity.Warning);
            return;
        }

        JsonObject options;
        try
        {
            options = JsonNode.Parse(CustomOptionsBox.Text) as JsonObject
                ?? throw new InvalidOperationException("选项必须是 JSON 对象");
        }
        catch (Exception ex)
        {
            ShowMessage("选项 JSON 无效 " + ex.Message, InfoBarSeverity.Error);
            return;
        }

        var manifest = CustomManifestBox.Text.Trim();
        if (manifest.Length == 0 && url.EndsWith(".js", StringComparison.OrdinalIgnoreCase))
            manifest = url[..^3] + ".manifest.json";

        options["pluginUrl"] = url;
        options["manifestUrl"] = manifest;
        options["runtime"] = SelectedTag(CustomRuntimeBox, "worker");
        options["timeout"] = (int)Math.Max(1000, CustomTimeoutBox.Value);
        options["refresh"] = (int)Math.Max(0, CustomRefreshBox.Value);
        options["pluginEnabled"] = true;

        var widget = new JsonObject
        {
            ["id"] = ConfigDraft.NewId("plugin"),
            ["type"] = "jsplugin",
            ["title"] = string.IsNullOrWhiteSpace(CustomNameBox.Text) ? "自定义插件" : UiText.Clean(CustomNameBox.Text.Trim()),
            ["size"] = SelectedTag(CustomSizeBox, "medium"),
            ["options"] = options
        };
        ConfigDraft.WidgetsOf(TargetPage()).Add(widget);
        await SaveAsync("自定义插件已添加");
    }

    private async void Reload_Click(object sender, RoutedEventArgs e) => await ReloadAsync();

    private void SearchBox_TextChanged(object sender, TextChangedEventArgs e)
    {
        if (!_loading) RebuildCatalog();
    }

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

    private HashSet<string> InstalledPluginIds()
    {
        var ids = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        if (_draft is null) return ids;
        foreach (var page in _draft.Pages.OfType<JsonObject>())
        {
            foreach (var widget in ConfigDraft.WidgetsOf(page).OfType<JsonObject>())
            {
                if (ConfigDraft.Text(widget["type"]) != "jsplugin") continue;
                var options = widget["options"] as JsonObject;
                var id = ConfigDraft.Text(options?["pluginId"]);
                if (id.Length > 0) ids.Add(id);
            }
        }
        return ids;
    }

    private static TextBlock Muted(string text) => new()
    {
        Text = text,
        Opacity = 0.7,
        TextWrapping = TextWrapping.Wrap
    };

    private static TextBlock Label(string text) => new()
    {
        Text = text,
        FontSize = 12,
        Opacity = 0.7
    };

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
