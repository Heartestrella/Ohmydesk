using System.IO;
using System.Text.Json;

namespace Ohmydesk.Desktop.Native;

/// <summary>
/// 壁纸属性（与 Wallpaper Engine project.json 的 general.properties 同名）。
/// 桌面版不需要把这些写回 WE，只是持久化一份给页面/设置面板用。
/// </summary>
public sealed class WallpaperSettings
{
    public string Theme { get; set; } = "dark";
    public bool Showclock { get; set; } = true;
    public bool Showwidgets { get; set; } = true;
    public bool Showstatus { get; set; } = true;
    public string Accentcolor { get; set; } = "0.96 0.96 0.96";
    public double Cardopacity { get; set; } = 0.78;
    public bool Visualizer { get; set; } = true;
    public bool Nowplaying { get; set; } = true;
    public bool Lyricsindependent { get; set; } = true;
    public bool Lyricsambient { get; set; } = true;
    public int Lyricsambientseconds { get; set; } = 10;
    public bool Shortcuts { get; set; } = true;
    public int Shortcutlimit { get; set; } = 12;
    public string Backgroundtype { get; set; } = "theme";
    public string Backgroundurl { get; set; } = "";
    public double Backgroundopacity { get; set; } = 0.72;
    public double Backgroundblur { get; set; }
    public double Backgrounddim { get; set; } = 0.28;
    public string? UpdatedAt { get; set; }
}

public sealed class WallpaperSettingsService
{
    private readonly object _gate = new();
    private readonly string _path;

    public WallpaperSettingsService(string dir)
    {
        _path = Path.Combine(dir, "wallpaper-settings.json");
    }

    public WallpaperSettings Read()
    {
        lock (_gate)
        {
            try
            {
                if (File.Exists(_path))
                {
                    var settings = JsonSerializer.Deserialize<WallpaperSettings>(
                        File.ReadAllText(_path), Plugins.Json.Options);
                    if (settings is not null) return Normalize(settings);
                }
            }
            catch (Exception ex)
            {
                DesktopLog.Write($"读取壁纸设置失败: {ex.Message}");
            }

            return new WallpaperSettings();
        }
    }

    public WallpaperSettings Save(WallpaperSettings settings)
    {
        lock (_gate)
        {
            var normalized = Normalize(settings);
            normalized.UpdatedAt = DateTime.UtcNow.ToString("yyyy-MM-dd'T'HH:mm:ss'Z'");
            try
            {
                Directory.CreateDirectory(Path.GetDirectoryName(_path)!);
                File.WriteAllText(_path, JsonSerializer.Serialize(normalized, Plugins.Json.Options));
            }
            catch (Exception ex)
            {
                DesktopLog.Write($"写入壁纸设置失败: {ex.Message}");
                throw;
            }
            return normalized;
        }
    }

    private static WallpaperSettings Normalize(WallpaperSettings s)
    {
        var theme = (s.Theme ?? "").Trim().ToLowerInvariant();
        s.Theme = theme is "light" or "dark" or "auto" ? theme : "dark";

        s.Cardopacity = Clamp(s.Cardopacity, 0, 1);
        s.Backgroundopacity = Clamp(s.Backgroundopacity, 0, 1);
        s.Backgroundblur = Clamp(s.Backgroundblur, 0, 40);
        s.Backgrounddim = Clamp(s.Backgrounddim, 0, 1);
        s.Lyricsambientseconds = (int)Clamp(s.Lyricsambientseconds, 0, 60);
        s.Shortcutlimit = (int)Clamp(s.Shortcutlimit, 1, 64);

        var type = (s.Backgroundtype ?? "").Trim().ToLowerInvariant();
        s.Backgroundtype = type is "theme" or "color" or "image" or "url" ? type : "theme";
        s.Backgroundurl = s.Backgroundurl ?? "";
        s.Accentcolor = NormalizeAccent(s.Accentcolor);
        return s;
    }

    private static double Clamp(double v, double min, double max) =>
        double.IsNaN(v) || double.IsInfinity(v) ? min : Math.Clamp(v, min, max);

    private static string NormalizeAccent(string? value)
    {
        var raw = (value ?? "").Trim();
        if (raw.Length == 0) return "0.96 0.96 0.96";

        // 允许 "#RRGGBB" 或 "r g b"（0..1），统一存成 WE 的 "r g b"。
        if (raw.StartsWith('#'))
        {
            var hex = raw[1..];
            if (hex.Length == 3) hex = string.Concat(hex.Select(c => new string(c, 2)));
            if (hex.Length == 6 && int.TryParse(hex, System.Globalization.NumberStyles.HexNumber, null, out var rgb))
            {
                var r = ((rgb >> 16) & 0xFF) / 255.0;
                var g = ((rgb >> 8) & 0xFF) / 255.0;
                var b = (rgb & 0xFF) / 255.0;
                return $"{r:0.###} {g:0.###} {b:0.###}";
            }
        }

        var parts = raw.Split(' ', StringSplitOptions.RemoveEmptyEntries);
        if (parts.Length == 3 &&
            double.TryParse(parts[0], System.Globalization.NumberStyles.Float, System.Globalization.CultureInfo.InvariantCulture, out var rr) &&
            double.TryParse(parts[1], System.Globalization.NumberStyles.Float, System.Globalization.CultureInfo.InvariantCulture, out var gg) &&
            double.TryParse(parts[2], System.Globalization.NumberStyles.Float, System.Globalization.CultureInfo.InvariantCulture, out var bb))
        {
            return $"{Clamp(rr, 0, 1):0.###} {Clamp(gg, 0, 1):0.###} {Clamp(bb, 0, 1):0.###}";
        }

        return "0.96 0.96 0.96";
    }
}
