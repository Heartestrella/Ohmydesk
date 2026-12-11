using System.Text.Json.Nodes;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using Ohmydesk.Settings.Services;
using Microsoft.UI.Xaml.Controls.Primitives;

namespace Ohmydesk.Settings.Pages;

public sealed partial class LyricsPage : Page
{
    private bool _loading;

    public LyricsPage()
    {
        InitializeComponent();
        Loaded += async (_, _) => await ReloadAsync();
    }

    private async Task ReloadAsync()
    {
        try
        {
            _loading = true;
            var draft = await App.LoadConfigAsync();
            var lyrics = draft.GetObject("lyrics");

            IndependentSwitch.IsOn = GetBool(lyrics, "independent", true);
            AmbientSwitch.IsOn = GetBool(lyrics, "ambient", true);
            BilingualSwitch.IsOn = GetBool(lyrics, "bilingual", true);
            AmbientSecondsSlider.Value = Math.Clamp(GetInt(lyrics, "ambientSeconds", 10), 3, 120);

            var media = lyrics["mediaSource"] as JsonObject;
            var mode = GetString(media, "mode", "auto");
            MediaSourceModeCombo.SelectedIndex = mode switch
            {
                "playing" => 1,
                "keyword" or "priority" => 2,
                _ => 0
            };
            MediaKeywordsBox.Text = string.Join(Environment.NewLine,
                GetArray(media, "apps").Select(node => node?.GetValue<string>() ?? "")
                    .Where(value => !string.IsNullOrWhiteSpace(value))
                    .Select(value => value.Trim()));
            MediaOnlySwitch.IsOn = GetBool(media, "only", false);
            UpdateMediaSourceControls();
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

    private async void Reload_Click(object sender, RoutedEventArgs e) => await ReloadAsync();

    private async void Save_Click(object sender, RoutedEventArgs e)
    {
        try
        {
            var draft = App.Config ?? await App.LoadConfigAsync();
            var lyrics = draft.GetObject("lyrics");
            lyrics["independent"] = IndependentSwitch.IsOn;
            lyrics["ambient"] = AmbientSwitch.IsOn;
            lyrics["bilingual"] = BilingualSwitch.IsOn;
            lyrics["ambientSeconds"] = (int)AmbientSecondsSlider.Value;

            var media = lyrics["mediaSource"] as JsonObject ?? new JsonObject();
            media["mode"] = SelectedMediaMode();
            var apps = new JsonArray();
            foreach (var line in MediaKeywordsBox.Text.Split(
                         new[] { "\r\n", "\n", "\r", ",", "，", ";", "；" },
                         StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries))
            {
                var value = line.Trim();
                if (value.Length > 0 && !apps.Any(node =>
                        string.Equals(node?.GetValue<string>(), value, StringComparison.OrdinalIgnoreCase)))
                    apps.Add(value);
            }
            media["apps"] = apps;
            media["only"] = MediaOnlySwitch.IsOn && SelectedMediaMode() == "keyword";
            lyrics["mediaSource"] = media;

            await App.SaveConfigAsync(draft);
            ShowMessage("歌词设置已保存 桌面组件已重载", InfoBarSeverity.Success);
        }
        catch (Exception ex)
        {
            ShowMessage("保存失败 " + ex.Message, InfoBarSeverity.Error);
        }
    }

    private void MediaSourceModeCombo_SelectionChanged(object sender, SelectionChangedEventArgs e)
    {
        if (!_loading) UpdateMediaSourceControls();
    }

    private void UpdateMediaSourceControls()
    {
        var keyword = SelectedMediaMode() == "keyword";
        MediaKeywordsBox.IsEnabled = keyword;
        MediaOnlySwitch.IsEnabled = keyword;
    }

    private string SelectedMediaMode()
        => (MediaSourceModeCombo.SelectedItem as ComboBoxItem)?.Tag?.ToString() ?? "auto";

    private void AmbientSecondsSlider_ValueChanged(object sender, RangeBaseValueChangedEventArgs e)
    {
        if (AmbientSecondsValue is not null) AmbientSecondsValue.Text = $"{(int)e.NewValue} 秒";
    }

    private void ShowMessage(string text, InfoBarSeverity severity)
    {
        MessageBar.Title = UiText.Clean(text);
        MessageBar.Severity = severity;
        MessageBar.IsOpen = true;
    }

    private static bool GetBool(JsonObject? obj, string key, bool fallback)
    {
        try { return obj?[key]?.GetValue<bool>() ?? fallback; }
        catch { return fallback; }
    }

    private static int GetInt(JsonObject obj, string key, int fallback)
    {
        try { return obj[key]?.GetValue<int>() ?? fallback; }
        catch { return fallback; }
    }

    private static string GetString(JsonObject? obj, string key, string fallback)
    {
        try { return obj?[key]?.GetValue<string>()?.Trim() ?? fallback; }
        catch { return fallback; }
    }

    private static JsonArray GetArray(JsonObject? obj, string key)
        => obj?[key] as JsonArray ?? new JsonArray();
}
