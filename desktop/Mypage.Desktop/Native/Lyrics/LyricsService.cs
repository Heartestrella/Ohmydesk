using System.Globalization;
using System.Net;
using System.Net.Http;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;

namespace Mypage.Desktop.Native.Lyrics;

/// <summary>
/// 歌词检索代理：WebView2 直接访问 LRCLIB / 网易云会被 CORS 拦住，
/// 由本机后端代取。移植自 main 分支 companion 的 lyrics.go / lyrics_match.go，
/// 保留 LRCLIB + NetEase 两个来源与统一评分口径；QQ/酷狗/汽水需要额外签名，暂未实现。
/// </summary>
public static class LyricsService
{
    private static readonly HttpClient Http = CreateClient();

    private static HttpClient CreateClient()
    {
        var handler = new HttpClientHandler
        {
            AllowAutoRedirect = true,
            AutomaticDecompression = DecompressionMethods.GZip | DecompressionMethods.Deflate,
        };
        var client = new HttpClient(handler) { Timeout = TimeSpan.FromSeconds(7) };
        client.DefaultRequestHeaders.TryAddWithoutValidation(
            "User-Agent",
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/124 Safari/537.36");
        return client;
    }

    public sealed class LyricHit
    {
        public string Id { get; init; } = "";
        public string TrackName { get; init; } = "";
        public string ArtistName { get; init; } = "";
        public double Duration { get; init; }
        public string SyncedLyrics { get; init; } = "";
        public string PlainLyrics { get; init; } = "";
        public bool Instrumental { get; init; }
        public string Source { get; init; } = "";
        public int Score { get; set; }
    }

    public sealed record Request(string Title, string Artist, string Album, double Duration, string Providers);

    // ---- 文本归一化 / 匹配 ---------------------------------------------------

    private static string Normalize(string value)
    {
        var sb = new StringBuilder(value.Length);
        foreach (var ch in value.Trim().ToLowerInvariant())
        {
            if (char.IsWhiteSpace(ch)) continue;
            switch (ch)
            {
                case '-' or '_' or '—' or '|' or '(' or ')' or '（' or '）' or '[' or ']' or '【' or '】':
                case '·' or '•' or '.' or '，' or ',' or '!' or '！' or '?' or '？' or ':' or '：' or ';' or '；':
                case '\'' or '"' or '“' or '”' or '‘' or '’':
                    continue;
                default:
                    sb.Append(ch);
                    break;
            }
        }
        return sb.ToString();
    }

    private static bool TitleMatches(string title, string candidate)
    {
        var t = Normalize(title);
        var c = Normalize(candidate);
        if (t.Length == 0 || c.Length == 0) return true;
        if (c.Contains(t, StringComparison.Ordinal) || t.Contains(c, StringComparison.Ordinal)) return true;
        return t.Length >= 4 && c.StartsWith(t[..4], StringComparison.Ordinal);
    }

    /// <summary>简单评分：标题/艺人对上给基础分，时长越接近加分越多。</summary>
    private static int Score(LyricHit hit, Request req)
    {
        var score = 0;
        if (req.Title.Length > 0)
            score += Normalize(hit.TrackName) == Normalize(req.Title) ? 70 : TitleMatches(req.Title, hit.TrackName) ? 45 : 10;
        else score += 40;
        if (req.Artist.Length > 0 && hit.ArtistName.Length > 0)
        {
            var a = Normalize(req.Artist);
            var b = Normalize(hit.ArtistName);
            if (b.Contains(a, StringComparison.Ordinal) || a.Contains(b, StringComparison.Ordinal)) score += 25;
        }
        else score += 12;
        if (req.Duration > 0 && hit.Duration > 0)
        {
            var diff = Math.Abs(req.Duration - hit.Duration);
            score += diff <= 2 ? 15 : diff <= 5 ? 10 : diff <= 12 ? 4 : 0;
        }
        return Math.Clamp(score, 0, 100);
    }

    // ---- LRCLIB --------------------------------------------------------------

    private static async Task<List<LyricHit>> FetchLrclibAsync(Request req)
    {
        var query = string.Join(' ', new[] { req.Title, req.Artist }.Where(s => !string.IsNullOrWhiteSpace(s)));
        if (query.Length == 0) return new();
        var url = "https://lrclib.net/api/search?q=" + Uri.EscapeDataString(query);
        using var doc = await GetJsonAsync(url, null);
        if (doc == null) return new();
        var list = new List<LyricHit>();
        if (doc.RootElement.ValueKind != JsonValueKind.Array) return list;
        foreach (var row in doc.RootElement.EnumerateArray())
        {
            var track = Str(row, "trackName");
            if (track.Length == 0) continue;
            var id = row.TryGetProperty("id", out var idEl) ? idEl.ToString() : "";
            list.Add(new LyricHit
            {
                Id = "lrclib:" + id,
                TrackName = track,
                ArtistName = Str(row, "artistName"),
                Duration = Num(row, "duration"),
                SyncedLyrics = Str(row, "syncedLyrics"),
                PlainLyrics = Str(row, "plainLyrics"),
                Instrumental = row.TryGetProperty("instrumental", out var ins) && ins.ValueKind == JsonValueKind.True,
                Source = "LRCLIB",
            });
        }
        return list;
    }

    // ---- 网易云 --------------------------------------------------------------

    private static async Task<List<LyricHit>> FetchNetEaseAsync(Request req)
    {
        var query = string.Join(' ', new[] { req.Title, req.Artist }.Where(s => !string.IsNullOrWhiteSpace(s)));
        if (query.Length == 0) return new();
        var headers = new Dictionary<string, string> { ["Referer"] = "https://music.163.com/" };
        var searchUrl = "https://music.163.com/api/search/get/web?csrf_token=&type=1&offset=0&total=true&limit=8&s=" +
                        Uri.EscapeDataString(query);
        using var doc = await GetJsonAsync(searchUrl, headers);
        if (doc == null || !doc.RootElement.TryGetProperty("result", out var result) ||
            !result.TryGetProperty("songs", out var songs) || songs.ValueKind != JsonValueKind.Array)
            return new();

        var hits = new List<LyricHit>();
        foreach (var song in songs.EnumerateArray())
        {
            if (hits.Count >= 4) break;
            var name = Str(song, "name");
            var id = song.TryGetProperty("id", out var idEl) && idEl.TryGetInt64(out var sid) ? sid : 0;
            if (id == 0 || name.Length == 0) continue;
            if (req.Title.Length > 0 && !TitleMatches(req.Title, name)) continue;

            var artists = "";
            if (song.TryGetProperty("artists", out var arr) && arr.ValueKind == JsonValueKind.Array)
                artists = string.Join(", ", arr.EnumerateArray().Select(a => Str(a, "name")).Where(s => s.Length > 0));

            var lyricUrl = $"https://music.163.com/api/song/lyric?id={id}&lv=1&kv=1&tv=-1";
            using var lyricDoc = await GetJsonAsync(lyricUrl, headers);
            if (lyricDoc == null) continue;
            var synced = lyricDoc.RootElement.TryGetProperty("lrc", out var lrc) ? Str(lrc, "lyric").Trim() : "";
            if (synced.Length == 0 || !synced.Contains('[')) continue;
            var trans = lyricDoc.RootElement.TryGetProperty("tlyric", out var tlrc) ? Str(tlrc, "lyric").Trim() : "";
            hits.Add(new LyricHit
            {
                Id = "netease:" + id,
                TrackName = name,
                ArtistName = artists,
                Duration = Num(song, "duration") / 1000.0,
                SyncedLyrics = trans.Contains('[') ? MergeTranslation(synced, trans) : synced,
                Source = "NetEase",
            });
        }
        return hits;
    }

    /// <summary>把翻译按同一时间戳拼到原文后面，播放器的 LRC 解析会当成双语行。</summary>
    private static string MergeTranslation(string original, string translation)
    {
        var trans = new Dictionary<string, List<string>>(StringComparer.Ordinal);
        foreach (var raw in translation.Split('\n'))
        {
            var line = raw.Trim();
            var close = line.IndexOf(']');
            if (close <= 0) continue;
            var key = line[..(close + 1)].Trim();
            var value = line[(close + 1)..].Trim();
            if (value.Length == 0) continue;
            if (!trans.TryGetValue(key, out var bucket)) trans[key] = bucket = new List<string>();
            bucket.Add(value);
        }
        if (trans.Count == 0) return original;

        var output = new List<string>();
        foreach (var raw in original.Split('\n'))
        {
            var line = raw.Trim();
            if (line.Length == 0) continue;
            output.Add(line);
            var close = line.IndexOf(']');
            if (close <= 0) continue;
            var key = line[..(close + 1)].Trim();
            if (!trans.TryGetValue(key, out var values)) continue;
            foreach (var value in values) output.Add(key + value);
        }
        return string.Join('\n', output);
    }

    // ---- 聚合 ----------------------------------------------------------------

    public static async Task<string> ResolveAsync(Request req)
    {
        var started = Environment.TickCount64;
        var providers = string.IsNullOrWhiteSpace(req.Providers)
            ? "lrclib,netease"
            : req.Providers.ToLowerInvariant();

        var tasks = new List<(string Name, Task<List<LyricHit>> Task)>();
        if (providers.Contains("lrclib")) tasks.Add(("lrclib", FetchLrclibAsync(req)));
        if (providers.Contains("netease")) tasks.Add(("netease", FetchNetEaseAsync(req)));

        var tried = new List<object>();
        var all = new List<LyricHit>();
        var budget = TimeSpan.FromSeconds(6);
        var deadline = Task.Delay(budget);
        foreach (var (name, task) in tasks)
        {
            List<LyricHit> hits;
            try
            {
                // 共同预算 6 秒：慢源只等到预算用完，不拖住整个请求。
                if (await Task.WhenAny(task, deadline) != task) throw new TimeoutException();
                hits = await task;
            }
            catch { hits = new(); }
            if (hits.Count == 0)
            {
                tried.Add(new { source = name, score = 0, state = "miss" });
                continue;
            }
            foreach (var hit in hits) hit.Score = Score(hit, req);
            var best = hits.OrderByDescending(h => h.Score).First();
            all.AddRange(hits);
            tried.Add(new { source = name, score = best.Score, state = "hit" });
        }

        var winner = all.Where(h => h.SyncedLyrics.Length > 0)
                        .OrderByDescending(h => h.Score)
                        .ThenBy(h => h.Duration > 0 && req.Duration > 0 ? Math.Abs(h.Duration - req.Duration) : 0)
                        .FirstOrDefault();

        var latency = (int)(Environment.TickCount64 - started);
        if (winner == null)
        {
            return JsonSerializer.Serialize(new
            {
                found = false,
                status = "none",
                hint = "没有找到歌词",
                source = "",
                score = 0,
                lines = Array.Empty<object>(),
                lrc = "",
                tried,
                latencyMs = latency,
                duration = 0,
                instrumental = false,
                wordLevel = false,
            });
        }

        var lines = ParseLrc(winner.SyncedLyrics);
        return JsonSerializer.Serialize(new
        {
            found = lines.Count > 0,
            status = lines.Count > 0 ? "ready" : "none",
            hint = lines.Count > 0 ? "" : "没有找到歌词",
            source = winner.Source,
            score = winner.Score,
            lines,
            lrc = winner.SyncedLyrics,
            tried,
            latencyMs = latency,
            duration = winner.Duration,
            instrumental = winner.Instrumental,
            wordLevel = false,
            trackName = winner.TrackName,
            artistName = winner.ArtistName,
            albumName = "",
        });
    }

    /// <summary>旧接口：返回候选数组，前端自己评分。</summary>
    public static async Task<string> CandidatesAsync(Request req)
    {
        var list = new List<LyricHit>();
        try { list.AddRange(await FetchLrclibAsync(req)); } catch { }
        try { list.AddRange(await FetchNetEaseAsync(req)); } catch { }
        var payload = list.Select(h => new
        {
            id = h.Id,
            trackName = h.TrackName,
            artistName = h.ArtistName,
            duration = h.Duration,
            syncedLyrics = h.SyncedLyrics,
            plainLyrics = h.PlainLyrics,
            instrumental = h.Instrumental,
            source = h.Source,
        });
        return JsonSerializer.Serialize(payload);
    }

    public static List<object> ParseLrc(string lrc)
    {
        var output = new List<object>();
        var time = new Regex(@"\[(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?\]", RegexOptions.Compiled);
        foreach (var raw in lrc.Split('\n'))
        {
            var line = raw.Trim();
            if (line.Length == 0) continue;
            var matches = time.Matches(line);
            if (matches.Count == 0) continue;
            var text = time.Replace(line, "").Trim();
            foreach (Match m in matches)
            {
                var minutes = int.Parse(m.Groups[1].Value, CultureInfo.InvariantCulture);
                var seconds = int.Parse(m.Groups[2].Value, CultureInfo.InvariantCulture);
                var fraction = m.Groups[3].Success ? m.Groups[3].Value : "0";
                var ms = fraction.Length switch
                {
                    1 => int.Parse(fraction) * 100,
                    2 => int.Parse(fraction) * 10,
                    _ => int.Parse(fraction),
                };
                var secondsTotal = minutes * 60 + seconds + ms / 1000.0;
                output.Add(new { time = Math.Round(secondsTotal, 3), text, trans = "" });
            }
        }
        return output.OrderBy(o => (double)o.GetType().GetProperty("time")!.GetValue(o)!).ToList();
    }

    // ---- 工具 ----------------------------------------------------------------

    private static async Task<JsonDocument?> GetJsonAsync(string url, Dictionary<string, string>? headers)
    {
        using var request = new HttpRequestMessage(HttpMethod.Get, url);
        if (headers != null)
            foreach (var (k, v) in headers) request.Headers.TryAddWithoutValidation(k, v);
        using var response = await Http.SendAsync(request, HttpCompletionOption.ResponseHeadersRead);
        if (!response.IsSuccessStatusCode) return null;
        await using var stream = await response.Content.ReadAsStreamAsync();
        return await JsonDocument.ParseAsync(stream);
    }

    private static string Str(JsonElement element, string name) =>
        element.TryGetProperty(name, out var value) && value.ValueKind == JsonValueKind.String
            ? value.GetString() ?? ""
            : "";

    private static double Num(JsonElement element, string name)
    {
        if (!element.TryGetProperty(name, out var value)) return 0;
        return value.ValueKind switch
        {
            JsonValueKind.Number => value.GetDouble(),
            JsonValueKind.String => double.TryParse(value.GetString(), NumberStyles.Float, CultureInfo.InvariantCulture, out var d) ? d : 0,
            _ => 0,
        };
    }
}
