using System.Text.Json;
using System.Text.Json.Nodes;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Media;
using Ohmydesk.Settings.Services;

namespace Ohmydesk.Settings.Ui;

/// <summary>插件管理：已安装列表 + 可搜索的插件目录 + 自定义插件对话框。</summary>
internal static class PluginsSection
{
    public static StackPanel Build(MainWindow w)
    {
        var panel = new StackPanel();
        var targetPageId = w.Draft!.ActivePageId;
        var catalog = new JsonArray();
        var catalogError = "";

        JsonObject TargetPage()
        {
            var pages = w.Draft!.Pages.OfType<JsonObject>().ToList();
            return pages.FirstOrDefault(p => ConfigDraft.Text(p["id"]) == targetPageId) ?? w.Draft!.ActivePage;
        }

        panel.Children.Add(Rows.Header("插件"));
        var pageOptions = w.Draft!.Pages.OfType<JsonObject>()
            .Select(p => (ConfigDraft.Text(p["id"]), ConfigDraft.Text(p["name"], ConfigDraft.Text(p["id"]))))
            .ToArray();
        var pageBox = Rows.Combo(pageOptions, targetPageId, id => targetPageId = id, 160);
        panel.Children.Add(Rows.Row("安装到页面", "新插件添加到的目标页面", pageBox, "\uE8A5"));

        panel.Children.Add(Rows.Header("已安装"));
        var installedList = new StackPanel();
        panel.Children.Add(installedList);

        panel.Children.Add(Rows.Header("插件目录"));
        var filter = new TextBox
        {
            PlaceholderText = "筛选目录…",
            FontSize = 12,
            Padding = new Thickness(8, 5, 8, 5),
            MinHeight = 0,
            Width = 260,
            HorizontalAlignment = HorizontalAlignment.Left,
            Margin = new Thickness(2, 0, 0, 6)
        };
        panel.Children.Add(filter);
        var catalogList = new StackPanel();
        panel.Children.Add(catalogList);

        var custom = Rows.ActionButton("添加自定义插件…", async () =>
        {
            if (await CustomDialogAsync(w, TargetPage())) RebuildInstalled();
        });
        custom.Margin = new Thickness(2, 10, 0, 0);
        custom.HorizontalAlignment = HorizontalAlignment.Left;
        panel.Children.Add(custom);
        panel.Children.Add(Rows.Muted("修改后点右上角 保存并应用 生效"));

        void RebuildInstalled()
        {
            installedList.Children.Clear();
            var rows = new List<(JsonObject Page, JsonObject Widget)>();
            foreach (var page in w.Draft!.Pages.OfType<JsonObject>())
            {
                foreach (var widget in ConfigDraft.WidgetsOf(page).OfType<JsonObject>())
                {
                    if (ConfigDraft.Text(widget["type"]) == "jsplugin")
                        rows.Add((page, widget));
                }
            }
            if (rows.Count == 0)
            {
                installedList.Children.Add(Rows.Muted("还没有安装插件 从下方目录安装"));
                return;
            }
            foreach (var (page, widget) in rows)
                installedList.Children.Add(InstalledRow(w, page, widget, RebuildInstalled, RebuildCatalog));
        }

        void RebuildCatalog()
        {
            catalogList.Children.Clear();
            if (catalogError.Length > 0)
            {
                catalogList.Children.Add(Rows.Muted("插件目录读取失败 " + catalogError));
                return;
            }
            if (catalog.Count == 0)
            {
                catalogList.Children.Add(Rows.Muted("插件目录为空"));
                return;
            }

            var query = filter.Text.Trim();
            var installed = InstalledIds(w);
            var shown = 0;
            foreach (var node in catalog.OfType<JsonObject>())
            {
                var id = ConfigDraft.Text(node["id"]);
                if (id.Length == 0) continue;
                var name = UiText.Clean(ConfigDraft.Text(node["name"], id));
                var desc = UiText.Clean(ConfigDraft.Text(node["description"]));
                var tags = node["tags"] is JsonArray tagArray
                    ? string.Join(" ", tagArray.Select(t => ConfigDraft.Text(t))) : "";
                if (query.Length > 0 &&
                    !name.Contains(query, StringComparison.OrdinalIgnoreCase) &&
                    !desc.Contains(query, StringComparison.OrdinalIgnoreCase) &&
                    !tags.Contains(query, StringComparison.OrdinalIgnoreCase))
                    continue;
                shown++;
                catalogList.Children.Add(CatalogRow(w, node, installed.Contains(id), TargetPage, () =>
                {
                    RebuildInstalled();
                    RebuildCatalog();
                }));
            }
            if (shown == 0) catalogList.Children.Add(Rows.Muted("没有匹配的插件"));
        }

        filter.TextChanged += (_, _) => RebuildCatalog();
        RebuildInstalled();
        catalogList.Children.Add(Rows.Muted("正在读取插件目录…"));

        _ = Task.Run(async () =>
        {
            try
            {
                var response = await App.Host.GetJsonAsync("/plugins/catalog");
                if (ConfigDraft.Flag(response["ok"]) && response["plugins"] is JsonArray plugins)
                    catalog = (JsonArray)plugins.DeepClone();
                else
                    catalogError = ConfigDraft.Text(response["error"], "插件目录为空");
            }
            catch (Exception ex)
            {
                catalogError = ex.Message;
            }
            w.DispatcherQueue.TryEnqueue(RebuildCatalog);
        });

        return panel;
    }

    private static Border InstalledRow(MainWindow w, JsonObject page, JsonObject widget, Action rebuildInstalled, Action rebuildCatalog)
    {
        var options = widget["options"] as JsonObject ?? new JsonObject();
        widget["options"] = options;
        var meta = $"{ConfigDraft.Text(page["name"], "页面")} · {ConfigDraft.Text(options["pluginVersion"], "未标版本")} · {ConfigDraft.Text(options["pluginUrl"])}";

        var right = Rows.Buttons(
            Rows.Toggle(ConfigDraft.Flag(options["pluginEnabled"], true), v => { options["pluginEnabled"] = v; w.MarkDirty(); }),
            Rows.IconButton("\uE70F", "编辑插件", async () =>
            {
                if (await EditDialogAsync(w, widget)) rebuildInstalled();
            }),
            Rows.IconButton("\uE74D", "删除插件", async () =>
            {
                if (!await w.ConfirmAsync("删除插件", $"确定删除 {ConfigDraft.Text(widget["title"], "这个插件")} 吗", "删除")) return;
                ConfigDraft.WidgetsOf(page).Remove(widget);
                w.MarkDirty();
                rebuildInstalled();
                rebuildCatalog();
            }));

        return Rows.Row(UiText.Clean(ConfigDraft.Text(widget["title"], "JS 插件")), meta, right, "\uE943");
    }

    private static Border CatalogRow(MainWindow w, JsonObject entry, bool installed, Func<JsonObject> targetPage, Action rebuild)
    {
        var id = ConfigDraft.Text(entry["id"]);
        var name = UiText.Clean(ConfigDraft.Text(entry["name"], id));
        var version = ConfigDraft.Text(entry["version"]);
        var desc = UiText.Clean(ConfigDraft.Text(entry["description"]));
        var source = ConfigDraft.Text(entry["source"], "bundled");
        var installable = ConfigDraft.Flag(entry["installable"]);
        var note = UiText.Clean(ConfigDraft.Text(entry["note"]));
        if (desc.Length == 0) desc = $"{source} 插件";
        if (!installable && note.Length > 0) desc += " · " + note;

        var button = Rows.ActionButton(installed ? "已安装" : "安装", async () =>
        {
            Install(w, entry, targetPage());
            rebuild();
        });
        button.IsEnabled = installable && !installed;

        return Rows.Row($"{name}  {version}", desc, button, "\uE896");
    }

    private static void Install(MainWindow w, JsonObject entry, JsonObject page)
    {
        var id = ConfigDraft.Text(entry["id"]);
        if (id.Length == 0) return;

        var pluginUrl = ConfigDraft.Text(entry["entry"]);
        var manifestUrl = ConfigDraft.Text(entry["manifestUrl"]);
        if (manifestUrl.Length == 0 && pluginUrl.EndsWith(".js", StringComparison.OrdinalIgnoreCase))
            manifestUrl = pluginUrl[..^3] + ".manifest.json";

        var options = entry["options"] is JsonObject source
            ? (JsonObject)source.DeepClone() : new JsonObject();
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

        ConfigDraft.WidgetsOf(page).Add(new JsonObject
        {
            ["id"] = ConfigDraft.NewId("plugin"),
            ["type"] = "jsplugin",
            ["title"] = UiText.Clean(ConfigDraft.Text(entry["name"], id)),
            ["size"] = ConfigDraft.Text(entry["size"], "medium"),
            ["options"] = options
        });
        w.MarkDirty();
        w.Notify($"已添加插件 {UiText.Clean(ConfigDraft.Text(entry["name"], id))} 保存后生效", InfoBarSeverity.Informational);
    }

    private static async Task<bool> EditDialogAsync(MainWindow w, JsonObject widget)
    {
        var options = widget["options"] as JsonObject ?? new JsonObject();
        widget["options"] = options;

        var titleBox = new TextBox { Text = ConfigDraft.Text(widget["title"], "JS 插件") };
        var urlBox = new TextBox { Text = ConfigDraft.Text(options["pluginUrl"]) };
        var manifestBox = new TextBox { Text = ConfigDraft.Text(options["manifestUrl"]) };
        var runtimeBox = new ComboBox { HorizontalAlignment = HorizontalAlignment.Stretch };
        runtimeBox.Items.Add(new ComboBoxItem { Content = "Web Worker", Tag = "worker" });
        runtimeBox.Items.Add(new ComboBoxItem { Content = "主线程", Tag = "main" });
        Rows.SelectTag(runtimeBox, ConfigDraft.Text(options["runtime"], "worker"));
        var timeoutBox = new NumberBox { Value = ConfigDraft.Number(options["timeout"], 8000), Minimum = 1000, Maximum = 60000, SpinButtonPlacementMode = NumberBoxSpinButtonPlacementMode.Compact };
        var refreshBox = new NumberBox { Value = ConfigDraft.Number(options["refresh"], 60), Minimum = 0, Maximum = 86400, SpinButtonPlacementMode = NumberBoxSpinButtonPlacementMode.Compact };
        var optionsBox = new TextBox
        {
            Text = options.ToJsonString(ConfigDraft.PrettyJson),
            AcceptsReturn = true,
            TextWrapping = TextWrapping.Wrap,
            FontFamily = new FontFamily("Cascadia Mono, Consolas"),
            FontSize = 12,
            MinHeight = 140,
            MaxHeight = 220
        };

        var panel = new StackPanel { Spacing = 8, MinWidth = 420 };
        void Add(string label, FrameworkElement element)
        {
            panel.Children.Add(new TextBlock { Text = label, FontSize = 12, Opacity = 0.7 });
            panel.Children.Add(element);
        }
        Add("标题", titleBox);
        Add("插件地址", urlBox);
        Add("Manifest 地址", manifestBox);
        Add("运行位置", runtimeBox);
        Add("超时 (毫秒)", timeoutBox);
        Add("刷新间隔 (秒)", refreshBox);
        Add("选项 JSON", optionsBox);
        var error = new TextBlock
        {
            Foreground = new SolidColorBrush(Microsoft.UI.Colors.IndianRed),
            FontSize = 12,
            TextWrapping = TextWrapping.Wrap,
            Visibility = Visibility.Collapsed
        };
        panel.Children.Add(error);

        JsonObject? parsed = null;
        var dialog = new ContentDialog
        {
            XamlRoot = w.Content.XamlRoot,
            Title = "编辑插件",
            Content = new ScrollViewer { Content = panel, MaxHeight = 560 },
            PrimaryButtonText = "确定",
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
                parsed["runtime"] = Rows.SelectedTag(runtimeBox, "worker");
                parsed["timeout"] = (int)Math.Max(1000, double.IsNaN(timeoutBox.Value) ? 8000 : timeoutBox.Value);
                parsed["refresh"] = (int)Math.Max(0, double.IsNaN(refreshBox.Value) ? 60 : refreshBox.Value);
            }
            catch (Exception ex)
            {
                parsed = null;
                error.Text = "选项 JSON 无效 " + ex.Message;
                error.Visibility = Visibility.Visible;
                args.Cancel = true;
            }
        };
        if (await dialog.ShowAsync() != ContentDialogResult.Primary || parsed is null) return false;

        widget["title"] = string.IsNullOrWhiteSpace(titleBox.Text) ? "JS 插件" : titleBox.Text.Trim();
        widget["options"] = parsed;
        w.MarkDirty();
        return true;
    }

    private static async Task<bool> CustomDialogAsync(MainWindow w, JsonObject page)
    {
        var nameBox = new TextBox { PlaceholderText = "自定义插件" };
        var urlBox = new TextBox { PlaceholderText = "./plugins/example.js 或 https://…" };
        var manifestBox = new TextBox { PlaceholderText = "留空则按插件地址推导" };
        var sizeBox = new ComboBox { HorizontalAlignment = HorizontalAlignment.Stretch };
        foreach (var (tag, label) in new[] { ("small", "小"), ("medium", "中"), ("large", "大 2列"), ("full", "整行") })
            sizeBox.Items.Add(new ComboBoxItem { Content = label, Tag = tag });
        Rows.SelectTag(sizeBox, "medium");
        var runtimeBox = new ComboBox { HorizontalAlignment = HorizontalAlignment.Stretch };
        runtimeBox.Items.Add(new ComboBoxItem { Content = "Web Worker", Tag = "worker" });
        runtimeBox.Items.Add(new ComboBoxItem { Content = "主线程", Tag = "main" });
        runtimeBox.SelectedIndex = 0;
        var timeoutBox = new NumberBox { Value = 8000, Minimum = 1000, Maximum = 60000, SpinButtonPlacementMode = NumberBoxSpinButtonPlacementMode.Compact };
        var refreshBox = new NumberBox { Value = 60, Minimum = 0, Maximum = 86400, SpinButtonPlacementMode = NumberBoxSpinButtonPlacementMode.Compact };
        var optionsBox = new TextBox
        {
            Text = "{}",
            AcceptsReturn = true,
            FontFamily = new FontFamily("Cascadia Mono, Consolas"),
            FontSize = 12,
            MinHeight = 90,
            MaxHeight = 160
        };

        var panel = new StackPanel { Spacing = 8, MinWidth = 420 };
        void Add(string label, FrameworkElement element)
        {
            panel.Children.Add(new TextBlock { Text = label, FontSize = 12, Opacity = 0.7 });
            panel.Children.Add(element);
        }
        Add("名称", nameBox);
        Add("插件地址", urlBox);
        Add("Manifest 地址", manifestBox);
        Add("尺寸", sizeBox);
        Add("运行位置", runtimeBox);
        Add("超时 (毫秒)", timeoutBox);
        Add("刷新间隔 (秒)", refreshBox);
        Add("选项 JSON", optionsBox);
        var error = new TextBlock
        {
            Foreground = new SolidColorBrush(Microsoft.UI.Colors.IndianRed),
            FontSize = 12,
            TextWrapping = TextWrapping.Wrap,
            Visibility = Visibility.Collapsed
        };
        panel.Children.Add(error);

        JsonObject? options = null;
        var dialog = new ContentDialog
        {
            XamlRoot = w.Content.XamlRoot,
            Title = "添加自定义插件",
            Content = new ScrollViewer { Content = panel, MaxHeight = 560 },
            PrimaryButtonText = "添加",
            CloseButtonText = "取消",
            DefaultButton = ContentDialogButton.Primary
        };
        dialog.PrimaryButtonClick += (_, args) =>
        {
            try
            {
                var url = urlBox.Text.Trim();
                if (url.Length == 0) throw new InvalidOperationException("请填写插件地址");
                options = JsonNode.Parse(optionsBox.Text) as JsonObject
                    ?? throw new InvalidOperationException("选项必须是 JSON 对象");
                var manifest = manifestBox.Text.Trim();
                if (manifest.Length == 0 && url.EndsWith(".js", StringComparison.OrdinalIgnoreCase))
                    manifest = url[..^3] + ".manifest.json";
                options["pluginUrl"] = url;
                options["manifestUrl"] = manifest;
                options["runtime"] = Rows.SelectedTag(runtimeBox, "worker");
                options["timeout"] = (int)Math.Max(1000, double.IsNaN(timeoutBox.Value) ? 8000 : timeoutBox.Value);
                options["refresh"] = (int)Math.Max(0, double.IsNaN(refreshBox.Value) ? 60 : refreshBox.Value);
                options["pluginEnabled"] = true;
            }
            catch (Exception ex)
            {
                options = null;
                error.Text = ex.Message;
                error.Visibility = Visibility.Visible;
                args.Cancel = true;
            }
        };
        if (await dialog.ShowAsync() != ContentDialogResult.Primary || options is null) return false;

        ConfigDraft.WidgetsOf(page).Add(new JsonObject
        {
            ["id"] = ConfigDraft.NewId("plugin"),
            ["type"] = "jsplugin",
            ["title"] = string.IsNullOrWhiteSpace(nameBox.Text) ? "自定义插件" : UiText.Clean(nameBox.Text.Trim()),
            ["size"] = Rows.SelectedTag(sizeBox, "medium"),
            ["options"] = options
        });
        w.MarkDirty();
        return true;
    }

    private static HashSet<string> InstalledIds(MainWindow w)
    {
        var ids = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        foreach (var page in w.Draft!.Pages.OfType<JsonObject>())
        {
            foreach (var widget in ConfigDraft.WidgetsOf(page).OfType<JsonObject>())
            {
                if (ConfigDraft.Text(widget["type"]) != "jsplugin") continue;
                var id = ConfigDraft.Text((widget["options"] as JsonObject)?["pluginId"]);
                if (id.Length > 0) ids.Add(id);
            }
        }
        return ids;
    }
}
