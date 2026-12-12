using System.Text.Json.Nodes;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Media;
using Ohmydesk.Settings.Services;

namespace Ohmydesk.Settings.Ui;

/// <summary>页面管理：一行一个页面，名称/图标就地编辑，排序与删除用图标按钮。</summary>
internal static class PagesSection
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

    public static StackPanel Build(MainWindow w)
    {
        var panel = new StackPanel();
        panel.Children.Add(Rows.Header("桌面页面"));

        panel.Children.Add(Rows.Row("收起侧栏", "桌面侧栏只显示图标",
            Rows.Toggle(ConfigDraft.Flag(w.Draft!.GetObject("ui")["sidebarCollapsed"]),
                v => { w.Draft!.GetObject("ui")["sidebarCollapsed"] = v; w.MarkDirty(); }), "\uE700"));

        var list = new StackPanel();
        panel.Children.Add(list);

        void Rebuild()
        {
            list.Children.Clear();
            var pages = w.Draft!.Pages.OfType<JsonObject>().ToList();
            var activeId = w.Draft!.ActivePageId;
            for (var i = 0; i < pages.Count; i++)
                list.Children.Add(PageRow(w, pages[i], i, pages.Count, activeId, Rebuild));
        }
        Rebuild();

        var add = Rows.ActionButton("新建页面", () =>
        {
            var pages = w.Draft!.Pages;
            var index = pages.Count + 1;
            string id;
            do { id = $"page-{index++}"; }
            while (pages.OfType<JsonObject>().Any(p => ConfigDraft.Text(p["id"]) == id));
            pages.Add(new JsonObject
            {
                ["id"] = id,
                ["name"] = "新页面",
                ["icon"] = "grid",
                ["widgets"] = new JsonArray()
            });
            w.Draft!.SetActivePage(id);
            w.MarkDirty();
            Rebuild();
        });
        add.Margin = new Thickness(2, 8, 0, 0);
        add.HorizontalAlignment = HorizontalAlignment.Left;
        panel.Children.Add(add);
        panel.Children.Add(Rows.Muted("修改后点右上角 保存并应用 生效"));
        return panel;
    }

    private static Border PageRow(MainWindow w, JsonObject page, int index, int total, string activeId, Action rebuild)
    {
        var id = ConfigDraft.Text(page["id"]);
        var isActive = id == activeId;

        var grid = new Grid { ColumnSpacing = 8 };
        grid.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        grid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
        grid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(116) });
        grid.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        grid.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });

        var icon = new FontIcon
        {
            Glyph = GlyphFor(ConfigDraft.Text(page["icon"], "grid")),
            FontSize = 15,
            Opacity = 0.75,
            VerticalAlignment = VerticalAlignment.Center
        };
        grid.Children.Add(icon);

        var name = Rows.Text(ConfigDraft.Text(page["name"], $"页面 {index + 1}"), "页面名称",
            v => { page["name"] = v.Trim(); w.MarkDirty(); }, double.NaN);
        name.HorizontalAlignment = HorizontalAlignment.Stretch;
        name.VerticalAlignment = VerticalAlignment.Center;
        Grid.SetColumn(name, 1);
        grid.Children.Add(name);

        var iconBox = Rows.Combo(Icons.Select(i => (i.Key, i.Label)).ToArray(),
            ConfigDraft.Text(page["icon"], "grid"),
            v => { page["icon"] = v; icon.Glyph = GlyphFor(v); w.MarkDirty(); }, 112);
        iconBox.VerticalAlignment = VerticalAlignment.Center;
        Grid.SetColumn(iconBox, 2);
        grid.Children.Add(iconBox);

        var current = new TextBlock
        {
            Text = isActive ? "当前" : "",
            FontSize = 11,
            Opacity = 0.6,
            Width = 30,
            VerticalAlignment = VerticalAlignment.Center
        };
        Grid.SetColumn(current, 3);
        grid.Children.Add(current);

        var actions = Rows.Buttons(
            Rows.IconButton("\uE73E", "设为当前页面", () =>
            {
                w.Draft!.SetActivePage(id);
                w.MarkDirty();
                rebuild();
            }, !isActive),
            Rows.IconButton("\uE70E", "上移", () => Move(w, page, index - 1, rebuild), index > 0),
            Rows.IconButton("\uE70D", "下移", () => Move(w, page, index + 1, rebuild), index < total - 1),
            Rows.IconButton("\uE74D", "删除页面", async () =>
            {
                if (w.Draft!.Pages.Count <= 1)
                {
                    w.Notify("至少保留一个页面", InfoBarSeverity.Warning);
                    return;
                }
                if (!await w.ConfirmAsync("删除页面", $"确定删除 {ConfigDraft.Text(page["name"], "这个页面")} 吗 页面里的组件也会一起删除", "删除")) return;
                var wasActive = id == w.Draft!.ActivePageId;
                w.Draft!.Pages.Remove(page);
                if (wasActive)
                    w.Draft!.SetActivePage(ConfigDraft.Text((w.Draft!.Pages[0] as JsonObject)?["id"]));
                w.MarkDirty();
                rebuild();
            }));
        Grid.SetColumn(actions, 4);
        grid.Children.Add(actions);

        return new Border
        {
            Child = grid,
            Padding = new Thickness(2, 5, 2, 5),
            MinHeight = 42,
            BorderThickness = new Thickness(0, 0, 0, 1),
            BorderBrush = (Brush)Application.Current.Resources["DividerStrokeColorDefaultBrush"]
        };
    }

    private static void Move(MainWindow w, JsonObject page, int target, Action rebuild)
    {
        var pages = w.Draft!.Pages;
        target = Math.Clamp(target, 0, pages.Count - 1);
        if (!pages.Remove(page)) return;
        pages.Insert(target, page);
        w.MarkDirty();
        rebuild();
    }

    private static string GlyphFor(string icon)
        => Icons.FirstOrDefault(i => string.Equals(i.Key, icon, StringComparison.OrdinalIgnoreCase)).Glyph ?? "\uE80F";
}
