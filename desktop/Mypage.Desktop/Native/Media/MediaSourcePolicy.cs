using System.Text.Json.Nodes;

namespace Mypage.Desktop.Native.Media;

/// <summary>
/// 从 lyrics.mediaSource 读取 SMTC 来源策略。桌面卡只消费这里的顶层快照，
/// 避免浏览器/其他播放器的会话把当前歌词顶掉。
/// </summary>
public sealed class MediaSourcePolicy
{
    public static readonly MediaSourcePolicy Default = new();

    public string Mode { get; init; } = "auto";
    public IReadOnlyList<string> Apps { get; init; } = Array.Empty<string>();
    public bool Only { get; init; }

    public static MediaSourcePolicy FromConfig(JsonObject? config)
    {
        var lyrics = config?["lyrics"] as JsonObject;
        var media = lyrics?["mediaSource"] as JsonObject;
        var mode = Text(media?["mode"]).ToLowerInvariant();
        if (mode is not ("auto" or "playing" or "priority")) mode = "auto";

        var apps = new List<string>();
        if (media?["apps"] is JsonArray rows)
        {
            foreach (var row in rows)
            {
                var value = Text(row);
                if (value.Length > 0 && !apps.Contains(value, StringComparer.OrdinalIgnoreCase))
                    apps.Add(value);
            }
        }

        return new MediaSourcePolicy
        {
            Mode = mode,
            Apps = apps,
            Only = Flag(media?["only"]) && apps.Count > 0
        };
    }

    public MediaStatusInfo Apply(MediaStatusInfo status)
    {
        var sessions = status.Sessions?
            .Where(session => !string.IsNullOrWhiteSpace(session.Title))
            .ToList() ?? new List<MediaSessionInfo>();
        if (sessions.Count == 0) return status;

        var matches = sessions
            .Where(session => Matches(session.App))
            .OrderBy(session => PriorityIndex(session.App))
            .ThenByDescending(session => IsPlaying(session))
            .ThenByDescending(session => session.IsCurrent)
            .ToList();

        MediaSessionInfo? selected = null;
        if (Mode == "priority" && matches.Count > 0)
        {
            selected = matches[0];
        }
        else if (Mode == "priority" && Only)
        {
            return Empty(status);
        }
        else if (Mode == "playing")
        {
            selected = sessions
                .Where(IsPlaying)
                .OrderByDescending(session => session.IsCurrent)
                .FirstOrDefault();
        }
        else if (Mode == "auto")
        {
            selected = sessions.FirstOrDefault(session => session.IsCurrent)
                       ?? sessions.FirstOrDefault(session =>
                           string.Equals(session.App, status.Source, StringComparison.OrdinalIgnoreCase));
        }

        // 优先列表未命中时允许回退到系统当前会话；只有显式开启“只监听”
        // 才空掉卡片，避免其他 SMTC 会话乱入。
        if (selected is null && Only)
            return Empty(status);
        selected ??= sessions.FirstOrDefault(session => session.IsCurrent)
                     ?? sessions.FirstOrDefault(session =>
                         string.Equals(session.App, status.Source, StringComparison.OrdinalIgnoreCase))
                     ?? sessions.FirstOrDefault(IsPlaying)
                     ?? sessions[0];

        var outputSessions = Only && Mode == "priority" ? matches : sessions;
        foreach (var session in outputSessions)
            session.IsCurrent = ReferenceEquals(session, selected);

        status.Ok = true;
        status.Title = selected.Title;
        status.Artist = selected.Artist;
        status.Album = selected.Album;
        status.Position = selected.Position;
        status.Duration = selected.Duration;
        status.State = selected.State;
        status.CanSeek = selected.CanSeek;
        status.Source = selected.App;
        status.ThumbnailKey = selected.ThumbnailKey;
        status.Sessions = outputSessions;
        return status;
    }

    private bool Matches(string app)
    {
        if (string.IsNullOrWhiteSpace(app) || Apps.Count == 0) return false;
        foreach (var token in Apps)
        {
            if (app.Contains(token, StringComparison.OrdinalIgnoreCase)) return true;

            // 用户常填 cloudmusic.exe；AUMID 里可能是更长的包名。
            var withoutExe = token.EndsWith(".exe", StringComparison.OrdinalIgnoreCase)
                ? token[..^4]
                : token;
            if (withoutExe.Length >= 3 &&
                app.Contains(withoutExe, StringComparison.OrdinalIgnoreCase))
                return true;
        }
        return false;
    }

    private int PriorityIndex(string app)
    {
        for (var i = 0; i < Apps.Count; i++)
        {
            var token = Apps[i];
            if (app.Contains(token, StringComparison.OrdinalIgnoreCase)) return i;
            var withoutExe = token.EndsWith(".exe", StringComparison.OrdinalIgnoreCase)
                ? token[..^4]
                : token;
            if (withoutExe.Length >= 3 &&
                app.Contains(withoutExe, StringComparison.OrdinalIgnoreCase))
                return i;
        }
        return int.MaxValue;
    }

    private static bool IsPlaying(MediaSessionInfo session)
        => string.Equals(session.State, "Playing", StringComparison.OrdinalIgnoreCase);

    private static MediaStatusInfo Empty(MediaStatusInfo source) => new()
    {
        Ok = true,
        Title = null,
        Artist = null,
        Album = null,
        Position = 0,
        Duration = 0,
        State = "",
        CanSeek = false,
        Source = "",
        ReadAt = source.ReadAt,
        AgeMs = 0,
        Error = "",
        Sessions = new List<MediaSessionInfo>()
    };

    private static string Text(JsonNode? node)
    {
        try { return node?.GetValue<string>()?.Trim() ?? ""; }
        catch { return ""; }
    }

    private static bool Flag(JsonNode? node)
    {
        try { return node?.GetValue<bool>() ?? false; }
        catch { return false; }
    }
}
