using System.Text.Json;
using System.Text.Json.Nodes;
using Windows.ApplicationModel.DataTransfer;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Controls.Primitives;
using Microsoft.UI.Xaml.Media;
using Ohmydesk.Settings.Services;

namespace Ohmydesk.Settings.Ui;

/// <summary>插件管理：已安装列表 + 可搜索的插件目录 + 自定义插件对话框。</summary>
internal static class PluginsSection
{
    private static string? _dragPayload;
    public static Grid Build(MainWindow w)
    {
        var panel = new Grid { RowSpacing = 8 };
        panel.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });
        panel.RowDefinitions.Add(new RowDefinition { Height = new GridLength(1, GridUnitType.Star) });
        panel.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });
        var targetPageId = w.Draft!.ActivePageId;
        var catalog = new JsonArray();
        var catalogError = "";
        var category = "";

        JsonObject TargetPage()
        {
            var pages = w.Draft!.Pages.OfType<JsonObject>().ToList();
            return pages.FirstOrDefault(p => ConfigDraft.Text(p["id"]) == targetPageId) ?? w.Draft!.ActivePage;
        }

        // 顶部工具条：安装目标页 + 自定义添加入口（横向利用宽度）
        var toolbar = new Grid { ColumnSpacing = 12 };
        toolbar.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        toolbar.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
        toolbar.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        var pageOptions = w.Draft!.Pages.OfType<JsonObject>()
            .Select(p => (ConfigDraft.Text(p["id"]), ConfigDraft.Text(p["name"], ConfigDraft.Text(p["id"]))))
            .ToArray();
        var pageBox = Rows.Combo(pageOptions, targetPageId, id => targetPageId = id, 160);
        var installGroup = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 8, VerticalAlignment = VerticalAlignment.Center };
        installGroup.Children.Add(new TextBlock { Text = "安装到页面", FontSize = 12, Opacity = 0.7, VerticalAlignment = VerticalAlignment.Center });
        installGroup.Children.Add(pageBox);
        toolbar.Children.Add(installGroup);
        Grid.SetRow(toolbar, 0);
        panel.Children.Add(toolbar);

        // 双栏：左=已安装列表，右=目录卡片横排 + 分类筛选
        // 双栏自适应：左 20% 已安装 / 右 80% 目录，各自独立滚动
        var split = new Grid { ColumnSpacing = 12 };
        split.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
        split.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        split.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(4, GridUnitType.Star) });
        var divider = new Border { Width = 1, Background = new SolidColorBrush(Microsoft.UI.Colors.Gray) { Opacity = 0.25 }, VerticalAlignment = VerticalAlignment.Stretch };
        Grid.SetColumn(divider, 1);
        split.Children.Add(divider);

        var left = new StackPanel { Spacing = 4 };
        var installedHeader = Rows.Header("已安装");
        installedHeader.Margin = new Thickness(2, 0, 0, 4);
        left.Children.Add(installedHeader);
        var installedList = new StackPanel();
        left.Children.Add(installedList);
        var leftScroll = new ScrollViewer
        {
            Content = left,
            VerticalScrollMode = ScrollMode.Auto,
            VerticalScrollBarVisibility = ScrollBarVisibility.Auto,
            HorizontalScrollMode = ScrollMode.Disabled,
            HorizontalScrollBarVisibility = ScrollBarVisibility.Disabled,
            AllowDrop = true,
            Padding = new Thickness(0, 0, 6, 0)
        };
        Grid.SetColumn(leftScroll, 0);
        split.Children.Add(leftScroll);

        var right = new StackPanel { Spacing = 6 };
        var catalogHeader = Rows.Header("插件目录");
        catalogHeader.Margin = new Thickness(2, 0, 0, 4);
        right.Children.Add(catalogHeader);
        var filter = new TextBox { PlaceholderText = "搜索名称 / 描述 / 标签…", FontSize = 12, Padding = new Thickness(8, 5, 8, 5), MinHeight = 0 };
        right.Children.Add(filter);
        var catBar = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 4 };
        right.Children.Add(new ScrollViewer
        {
            Content = catBar,
            HorizontalScrollMode = ScrollMode.Auto,
            HorizontalScrollBarVisibility = ScrollBarVisibility.Hidden,
            VerticalScrollMode = ScrollMode.Disabled,
            VerticalScrollBarVisibility = ScrollBarVisibility.Hidden
        });
        var catalogItems = new ItemsControl { HorizontalAlignment = HorizontalAlignment.Stretch };
        catalogItems.ItemsPanel = (ItemsPanelTemplate)Microsoft.UI.Xaml.Markup.XamlReader.Load(
            "<ItemsPanelTemplate xmlns='http://schemas.microsoft.com/winfx/2006/xaml/presentation'><ItemsWrapGrid Orientation='Horizontal' ItemWidth='244' ItemHeight='100'/></ItemsPanelTemplate>");
        right.Children.Add(catalogItems);
        var rightScroll = new ScrollViewer
        {
            Content = right,
            VerticalScrollMode = ScrollMode.Auto,
            VerticalScrollBarVisibility = ScrollBarVisibility.Auto,
            HorizontalScrollMode = ScrollMode.Disabled,
            HorizontalScrollBarVisibility = ScrollBarVisibility.Disabled,
            AllowDrop = true,
            Padding = new Thickness(0, 0, 2, 0)
        };
        Grid.SetColumn(rightScroll, 2);
        split.Children.Add(rightScroll);
        Grid.SetRow(split, 1);
        panel.Children.Add(split);
        var hint = Rows.Muted("左侧已安装拖到右侧目录 = 卸载　右侧目录卡片拖到左侧 = 安装　改完点右上角 保存并应用");
        Grid.SetRow(hint, 2);
        panel.Children.Add(hint);

        // 拖拽：右→左 = 安装；左→右 = 卸载
        leftScroll.DragOver += (_, e) =>
        {
            if (_dragPayload is null) return;
            var ok = _dragPayload.StartsWith("install:", StringComparison.Ordinal);
            e.AcceptedOperation = ok ? DataPackageOperation.Copy : DataPackageOperation.None;
            e.DragUIOverride.Caption = ok ? "松开安装到已安装" : "从右侧目录拖过来才能安装";
        };
        leftScroll.Drop += (_, _) =>
        {
            var text = _dragPayload;
            if (text is null || !text.StartsWith("install:", StringComparison.Ordinal)) return;
            var id = text["install:".Length..];
            var entry = catalog.OfType<JsonObject>().FirstOrDefault(n => ConfigDraft.Text(n["id"]) == id);
            if (entry is null) return;
            Install(w, entry, TargetPage());
            RebuildInstalled();
            RebuildCatalog();
        };
        rightScroll.DragOver += (_, e) =>
        {
            if (_dragPayload is null) return;
            var ok = _dragPayload.StartsWith("uninstall:", StringComparison.Ordinal);
            e.AcceptedOperation = ok ? DataPackageOperation.Move : DataPackageOperation.None;
            e.DragUIOverride.Caption = ok ? "松开卸载该插件" : "从左侧已安装拖过来才能卸载";
        };
        rightScroll.Drop += (_, _) =>
        {
            var text = _dragPayload;
            if (text is null || !text.StartsWith("uninstall:", StringComparison.Ordinal)) return;
            var id = text["uninstall:".Length..];
            foreach (var page in w.Draft!.Pages.OfType<JsonObject>())
            {
                var widget = ConfigDraft.WidgetsOf(page).OfType<JsonObject>()
                    .FirstOrDefault(x => ConfigDraft.Text(x["type"]) == "jsplugin" && ConfigDraft.Text(x["id"]) == id);
                if (widget is null) continue;
                ConfigDraft.WidgetsOf(page).Remove(widget);
                w.MarkDirty();
                break;
            }
            RebuildInstalled();
            RebuildCatalog();
        };

        void RebuildInstalled()
        {
            installedList.Children.Clear();
            var rows = new List<(JsonObject Page, JsonObject Widget)>();
            foreach (var page in w.Draft!.Pages.OfType<JsonObject>())
                foreach (var widget in ConfigDraft.WidgetsOf(page).OfType<JsonObject>())
                    if (ConfigDraft.Text(widget["type"]) == "jsplugin")
                        rows.Add((page, widget));
            installedHeader.Text = $"已安装 · {rows.Count}";
            if (rows.Count == 0)
            {
                installedList.Children.Add(Rows.Muted("还没有安装插件 从右侧目录安装"));
                return;
            }
            foreach (var (page, widget) in rows)
                installedList.Children.Add(InstalledRow(w, page, widget, RebuildInstalled, RebuildCatalog));
        }

        void RebuildCategories()
        {
            catBar.Children.Clear();
            var tags = new List<string>();
            foreach (var node in catalog.OfType<JsonObject>())
                if (node["tags"] is JsonArray arr)
                    foreach (var t in arr.Select(x => ConfigDraft.Text(x)).Where(s => s.Length > 0))
                        if (!tags.Contains(t)) tags.Add(t);
            void Chip(string label, string value)
            {
                var chip = new ToggleButton
                {
                    Content = label,
                    IsChecked = category == value,
                    FontSize = 11,
                    Padding = new Thickness(10, 3, 10, 3),
                    MinHeight = 0,
                    CornerRadius = new CornerRadius(4)
                };
                chip.Click += (_, _) => { category = value; RebuildCategories(); RebuildCatalog(); };
                catBar.Children.Add(chip);
            }
            Chip("全部", "");
            foreach (var t in tags) Chip(t, t);
        }

        void RebuildCatalog()
        {
            catalogItems.Items.Clear();
            if (catalogError.Length > 0)
            {
                catalogHeader.Text = "插件目录";
                catalogItems.Items.Add(Rows.Muted("插件目录读取失败 " + catalogError));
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
                var tagList = node["tags"] is JsonArray tagArray
                    ? tagArray.Select(t => ConfigDraft.Text(t)).Where(s => s.Length > 0).ToList()
                    : new List<string>();
                var tags = string.Join(" ", tagList);
                if (category.Length > 0 && !tagList.Contains(category)) continue;
                if (query.Length > 0 &&
                    !name.Contains(query, StringComparison.OrdinalIgnoreCase) &&
                    !desc.Contains(query, StringComparison.OrdinalIgnoreCase) &&
                    !tags.Contains(query, StringComparison.OrdinalIgnoreCase))
                    continue;
                shown++;
                catalogItems.Items.Add(CatalogCard(w, node, installed.Contains(id), TargetPage, () =>
                {
                    RebuildInstalled();
                    RebuildCatalog();
                }));
            }
            catalogHeader.Text = $"插件目录 · {shown}";
            if (shown == 0) catalogItems.Items.Add(Rows.Muted(catalog.Count == 0 ? "插件目录为空" : "没有匹配的插件"));
        }

        var custom = Rows.ActionButton("添加自定义插件…", async () =>
        {
            if (await CustomDialogAsync(w, TargetPage())) { RebuildInstalled(); RebuildCatalog(); }
        });
        Grid.SetColumn(custom, 2);
        toolbar.Children.Add(custom);

        filter.TextChanged += (_, _) => RebuildCatalog();
        RebuildInstalled();
        RebuildCategories();
        catalogItems.Items.Add(Rows.Muted("正在读取插件目录…"));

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
            w.DispatcherQueue.TryEnqueue(() => { RebuildCategories(); RebuildCatalog(); });
        });

        return panel;
    }

    private static Border InstalledRow(MainWindow w, JsonObject page, JsonObject widget, Action rebuildInstalled, Action rebuildCatalog)
    {
        var options = widget["options"] as JsonObject ?? new JsonObject();
        widget["options"] = options;
        var meta = $"v{ConfigDraft.Text(options["pluginVersion"], "—")}";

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

        var border = Rows.Row(UiText.Clean(ConfigDraft.Text(widget["title"], "JS 插件")), meta, right, "\uE943");
        border.CanDrag = true;
        MuteTextHit(border);
        border.DragStarting += (_, e) =>
        {
            _dragPayload = "uninstall:" + ConfigDraft.Text(widget["id"]);
            e.Data.SetText(_dragPayload);
            e.AllowedOperations = DataPackageOperation.Move;
        };
        return border;
    }

    // 让拖拽手势落在可拖的行/卡片本体上：纯展示文字不参与命中测试。
    private static void MuteTextHit(DependencyObject node)
    {
        switch (node)
        {
            case TextBlock tb:
                tb.IsHitTestVisible = false;
                break;
            case Panel panel:
                foreach (var child in panel.Children) MuteTextHit(child);
                break;
            case Border b when b.Child is DependencyObject bc:
                MuteTextHit(bc);
                break;
            case ContentControl cc when cc.Content is DependencyObject content:
                MuteTextHit(content);
                break;
        }
    }

    private static Border CatalogCard(MainWindow w, JsonObject entry, bool installed, Func<JsonObject> targetPage, Action rebuild)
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

        var head = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 6 };
        head.Children.Add(new TextBlock
        {
            Text = name,
            FontSize = 12.5,
            FontWeight = Microsoft.UI.Text.FontWeights.SemiBold,
            TextTrimming = TextTrimming.CharacterEllipsis,
            VerticalAlignment = VerticalAlignment.Center
        });
        if (version.Length > 0)
            head.Children.Add(new TextBlock { Text = version, FontSize = 10.5, Opacity = 0.55, VerticalAlignment = VerticalAlignment.Center });
        head.IsHitTestVisible = false;

        var body = new TextBlock
        {
            Text = desc,
            FontSize = 11,
            Opacity = 0.7,
            TextWrapping = TextWrapping.Wrap,
            TextTrimming = TextTrimming.CharacterEllipsis,
            MaxHeight = 32
        };
        body.IsHitTestVisible = false;

        var button = Rows.ActionButton(installed ? "已安装" : "安装", async () =>
        {
            Install(w, entry, targetPage());
            rebuild();
        });
        button.IsEnabled = installable && !installed;
        button.FontSize = 11;
        button.Padding = new Thickness(10, 3, 10, 3);
        button.MinHeight = 0;
        button.HorizontalAlignment = HorizontalAlignment.Right;

        var foot = new Grid();
        foot.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
        foot.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        Grid.SetColumn(button, 1);
        foot.Children.Add(button);

        var stack = new StackPanel { Spacing = 5 };
        stack.Children.Add(head);
        stack.Children.Add(body);
        stack.Children.Add(foot);

        var card = new Border
        {
            Width = 244,
            Height = 94,
            CornerRadius = new CornerRadius(6),
            Padding = new Thickness(10, 7, 10, 7),
            Background = (Brush)Application.Current.Resources["CardBackgroundFillColorDefaultBrush"],
            BorderBrush = (Brush)Application.Current.Resources["CardStrokeColorDefaultBrush"],
            BorderThickness = new Thickness(1),
            Child = stack
        };
        card.CanDrag = true;
        card.DragStarting += (_, e) =>
        {
            _dragPayload = "install:" + id;
            e.Data.SetText(_dragPayload);
            e.AllowedOperations = DataPackageOperation.Copy;
        };
        return card;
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
