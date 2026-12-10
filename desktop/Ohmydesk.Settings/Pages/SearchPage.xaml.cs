using System.Text.Json;
using System.Text.Json.Nodes;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using Ohmydesk.Settings.Services;

namespace Ohmydesk.Settings.Pages;

public sealed partial class SearchPage : Page
{
    private ConfigDraft? _draft;

    public SearchPage()
    {
        InitializeComponent();
        Loaded += async (_, _) => await ReloadAsync();
    }

    private async Task ReloadAsync()
    {
        try
        {
            _draft = App.Config ?? await App.LoadConfigAsync();
            var search = _draft.GetObject("search");
            var engines = search["engines"] as JsonArray ?? new JsonArray();
            EngineBox.Items.Clear();
            foreach (var engine in engines.OfType<JsonObject>())
            {
                EngineBox.Items.Add(new ComboBoxItem
                {
                    Content = $"{UiText.Clean(ConfigDraft.Text(engine["name"], ConfigDraft.Text(engine["key"])))}  {ConfigDraft.Text(engine["key"])}",
                    Tag = ConfigDraft.Text(engine["key"])
                });
            }
            SelectTag(EngineBox, ConfigDraft.Text(search["engine"], "bing"));
            EnginesBox.Text = engines.ToJsonString(ConfigDraft.PrettyJson);
        }
        catch (Exception ex)
        {
            ShowMessage("读取配置失败 " + ex.Message, InfoBarSeverity.Error);
        }
    }

    private async void Save_Click(object sender, RoutedEventArgs e)
    {
        if (_draft is null) return;
        try
        {
            var engines = JsonNode.Parse(EnginesBox.Text) as JsonArray
                ?? throw new InvalidOperationException("搜索引擎必须是 JSON 数组");
            if (engines.Count == 0)
                throw new InvalidOperationException("搜索引擎不能为空");

            foreach (var node in engines)
            {
                if (node is not JsonObject engine)
                    throw new InvalidOperationException("每个搜索引擎必须是 JSON 对象");
                if (string.IsNullOrWhiteSpace(ConfigDraft.Text(engine["name"])) ||
                    string.IsNullOrWhiteSpace(ConfigDraft.Text(engine["key"])) ||
                    string.IsNullOrWhiteSpace(ConfigDraft.Text(engine["url"])))
                {
                    throw new InvalidOperationException("搜索引擎需要 name key url");
                }
            }

            var search = _draft.GetObject("search");
            search["engines"] = engines;
            search["engine"] = SelectedTag(EngineBox, "bing");
            await App.SaveConfigAsync(_draft);
            ShowMessage("搜索设置已保存", InfoBarSeverity.Success);
            await ReloadAsync();
        }
        catch (Exception ex)
        {
            ShowMessage("保存失败 " + ex.Message, InfoBarSeverity.Error);
        }
    }

    private async void Reload_Click(object sender, RoutedEventArgs e) => await ReloadAsync();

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
        if (box.Items.Count > 0) box.SelectedIndex = 0;
    }

    private void ShowMessage(string text, InfoBarSeverity severity)
    {
        MessageBar.Title = UiText.Clean(text);
        MessageBar.Severity = severity;
        MessageBar.IsOpen = true;
    }
}
