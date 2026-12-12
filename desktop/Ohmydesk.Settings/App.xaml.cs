using System.Text.Json.Nodes;
using Microsoft.UI.Xaml;
using Ohmydesk.Settings.Services;

namespace Ohmydesk.Settings;

public partial class App : Application
{
    public static HostClient Host { get; } = new();
    public static ConfigDraft? Config { get; private set; }
    public static string ConfigRoot { get; private set; } = "";

    public static MainWindow? MainWindow { get; private set; }

    public App()
    {
        InitializeComponent();
    }

    protected override void OnLaunched(LaunchActivatedEventArgs args)
    {
        MainWindow = new MainWindow();
        MainWindow.Activate();
    }

    public static async Task<ConfigDraft> LoadConfigAsync()
    {
        var envelope = await Host.GetJsonAsync("/config");
        Config = ConfigDraft.FromEnvelope(envelope);
        ConfigRoot = Config.RootPath;
        return Config;
    }

    public static async Task<bool> SaveConfigAsync(ConfigDraft draft)
    {
        var result = await Host.PostJsonAsync("/config", draft.ToJson());
        if (result["ok"]?.GetValue<bool>() != true)
            throw new InvalidOperationException(result["error"]?.GetValue<string>() ?? "配置保存失败");

        Config = draft;
        if (!string.IsNullOrWhiteSpace(draft.RootPath)) ConfigRoot = draft.RootPath;

        // 覆盖层关闭时不再回写旧配置，这里可以让它重新读盘。
        try
        {
            var reload = await Host.PostJsonAsync("/desktop/reload");
            return reload["ok"]?.GetValue<bool>() == true;
        }
        catch
        {
            return false;
        }
    }

    public static async Task<string> GetVersionAsync()
    {
        try
        {
            var health = await Host.GetJsonAsync("/health");
            return health["version"]?.GetValue<string>() ?? "0.8.0";
        }
        catch
        {
            return "0.8.0";
        }
    }

    public static JsonObject? TryParse(string json)
    {
        try { return JsonNode.Parse(json) as JsonObject; }
        catch { return null; }
    }
}
