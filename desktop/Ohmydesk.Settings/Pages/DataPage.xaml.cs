using System.Text.Json;
using System.Text.Json.Nodes;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using Ohmydesk.Settings.Services;
using Windows.Storage;
using Windows.Storage.Pickers;

namespace Ohmydesk.Settings.Pages;

public sealed partial class DataPage : Page
{
    private ConfigDraft? _draft;

    public DataPage()
    {
        InitializeComponent();
        Loaded += async (_, _) => await ReloadAsync();
    }

    private async Task ReloadAsync()
    {
        try
        {
            _draft = App.Config ?? await App.LoadConfigAsync();
            RootText.Text = string.IsNullOrWhiteSpace(_draft.RootPath) ? App.ConfigRoot : _draft.RootPath;
            PreviewBox.Text = _draft.Root.ToJsonString(ConfigDraft.PrettyJson);
        }
        catch (Exception ex)
        {
            ShowMessage("读取配置失败 " + ex.Message, InfoBarSeverity.Error);
        }
    }

    private async void Export_Click(object sender, RoutedEventArgs e)
    {
        if (_draft is null || App.MainWindow is null) return;
        try
        {
            var picker = new FileSavePicker
            {
                SuggestedStartLocation = PickerLocationId.DocumentsLibrary,
                SuggestedFileName = "ohmydesk-config"
            };
            picker.FileTypeChoices.Add("JSON 配置", new List<string> { ".json" });
            WinRT.Interop.InitializeWithWindow.Initialize(
                picker, WinRT.Interop.WindowNative.GetWindowHandle(App.MainWindow));

            var file = await picker.PickSaveFileAsync();
            if (file is null) return;

            var json = _draft.Root.ToJsonString(ConfigDraft.PrettyJson);
            await FileIO.WriteTextAsync(file, json);
            ShowMessage("配置已导出 " + file.Path, InfoBarSeverity.Success);
        }
        catch (Exception ex)
        {
            ShowMessage("导出失败 " + ex.Message, InfoBarSeverity.Error);
        }
    }

    private async void Import_Click(object sender, RoutedEventArgs e)
    {
        if (_draft is null || App.MainWindow is null) return;
        try
        {
            var picker = new FileOpenPicker
            {
                SuggestedStartLocation = PickerLocationId.DocumentsLibrary,
                ViewMode = PickerViewMode.List
            };
            picker.FileTypeFilter.Add(".json");
            WinRT.Interop.InitializeWithWindow.Initialize(
                picker, WinRT.Interop.WindowNative.GetWindowHandle(App.MainWindow));

            var file = await picker.PickSingleFileAsync();
            if (file is null) return;

            var json = await FileIO.ReadTextAsync(file);
            var root = JsonNode.Parse(json) as JsonObject
                ?? throw new InvalidOperationException("配置文件必须是 JSON 对象");

            var dialog = new ContentDialog
            {
                XamlRoot = XamlRoot,
                Title = "导入配置",
                Content = "导入会覆盖当前所有页面 组件和设置 确定继续吗",
                PrimaryButtonText = "导入",
                CloseButtonText = "取消",
                DefaultButton = ContentDialogButton.Close
            };
            if (await dialog.ShowAsync() != ContentDialogResult.Primary) return;

            var draft = ConfigDraft.FromRoot(root, _draft.RootPath);
            await App.SaveConfigAsync(draft);
            ShowMessage("配置已导入 桌面组件已重载", InfoBarSeverity.Success);
            await ReloadAsync();
        }
        catch (Exception ex)
        {
            ShowMessage("导入失败 " + ex.Message, InfoBarSeverity.Error);
        }
    }

    private async void OpenFolder_Click(object sender, RoutedEventArgs e)
    {
        try
        {
            var result = await App.Host.PostJsonAsync("/config/reveal");
            if (!ConfigDraft.Flag(result["ok"], false))
                ShowMessage(ConfigDraft.Text(result["error"], "打开目录失败"), InfoBarSeverity.Error);
        }
        catch (Exception ex)
        {
            ShowMessage("打开目录失败 " + ex.Message, InfoBarSeverity.Error);
        }
    }

    private async void Reload_Click(object sender, RoutedEventArgs e) => await ReloadAsync();

    private void ShowMessage(string text, InfoBarSeverity severity)
    {
        MessageBar.Title = UiText.Clean(text);
        MessageBar.Severity = severity;
        MessageBar.IsOpen = true;
    }
}
