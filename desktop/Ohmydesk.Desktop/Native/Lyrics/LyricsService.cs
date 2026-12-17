using System.Globalization;
using System.IO;
using System.IO.Compression;
using System.Net;
using System.Net.Http;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;

namespace Ohmydesk.Desktop.Native.Lyrics;

/// <summary>
/// 歌词检索代理：WebView2 直接访问 LRCLIB / 网易云会被 CORS 拦住，
/// 由本机后端代取。移植自 main 分支 nativeHost 的 lyrics.go / lyrics_match.go，
/// 当前实现 LRCLIB、QQ 音乐和网易云三个来源；酷狗/汽水仍未接入。
/// </summary>
public static class LyricsService
{
    private static readonly HttpClient Http = CreateClient();
    private static readonly Regex LrcTimePattern =
        new(@"\[(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?\]", RegexOptions.Compiled);
    private static readonly Regex LrcWordTagPattern =
        new(@"<(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?>", RegexOptions.Compiled);
    private static readonly Regex CreditPattern =
        new(@"^(?:作词|作曲|编曲|制作人|监制|混音|混音工程|母带|录音|录音助理|录音工程|和声|合声|合声编写|吉他|贝斯|鼓|键盘|弦乐|OP|SP|出品|发行|统筹|企划|封面|人声|制作助理|艺人统筹|宣传|文案|导演|剪辑|摄影|美术|造型|化妆|发型|舞蹈|编舞|乐队队长|词|曲)\s*[:：]",
            RegexOptions.Compiled);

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
        public string Mid { get; init; } = "";
        public string TrackName { get; init; } = "";
        public string ArtistName { get; init; } = "";
        public double Duration { get; init; }
        public string SyncedLyrics { get; init; } = "";
        public string PlainLyrics { get; init; } = "";
        public bool Instrumental { get; init; }
        public string Source { get; init; } = "";
        public int Score { get; set; }
        public bool WordLevel { get; init; }
        public List<LyricLine>? ParsedLines { get; init; }
    }

    public sealed class LyricLine
    {
        public double Start { get; init; }
        public double End { get; set; }
        public string Text { get; init; } = "";
        public string Trans { get; set; } = "";
        public string Roma { get; set; } = "";

        /// <summary>逐字（逐音节）时间轴；没有真实逐字数据时为空，前端据此决定是否画擦亮。</summary>
        public List<LyricWord> Words { get; set; } = new();
    }

    /// <summary>一个音节：起止时间（秒，绝对时间轴）与它承担的文本。</summary>
    public sealed class LyricWord
    {
        public double Start { get; init; }
        public double End { get; set; }
        public string Text { get; init; } = "";
    }

    /// <summary>
    /// 音节时间的唯一处理：剥掉尾随空格。YRC/QRC 把换气写成「口 」这种
    /// 「字 + 空格」的音节，空格也占时长；把它算进字符数会让这个字提前亮完。
    /// 时长本身一律照抄来源 —— 拖音就是拖音，网易云客户端也是按原始时长
    /// 线性推进的，擅自压缩只会和真人声错开。
    /// </summary>
    private static void NormalizeWordTiming(List<LyricWord> words)
    {
        for (var i = 0; i < words.Count; i += 1)
        {
            var word = words[i];
            var visible = word.Text.TrimEnd();
            if (visible.Length == 0 || visible.Length == word.Text.Length) continue;
            words[i] = new LyricWord { Start = word.Start, End = word.End, Text = visible };
        }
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
        if (c == t) return true;
        // 只允许短后缀的版本标记（Live / 电影主题曲等）参与匹配。
        // 不能再让“晴天”命中“晴天 (Cover 某翻唱歌手)”这种长标题。
        if (c.Contains(t, StringComparison.Ordinal) && c.Length - t.Length <= 32) return true;
        if (t.Contains(c, StringComparison.Ordinal) && t.Length - c.Length <= 32) return true;
        return false;
    }

    private static double TitleSimilarity(string title, string candidate)
    {
        var t = Normalize(title);
        var c = Normalize(candidate);
        if (t.Length == 0 || c.Length == 0) return 0.5;
        if (c == t) return 1;
        if (c.Contains(t, StringComparison.Ordinal) && c.Length - t.Length <= 32) return 0.82;
        if (t.Contains(c, StringComparison.Ordinal) && t.Length - c.Length <= 32) return 0.82;
        return 0;
    }

    private static IEnumerable<string> ArtistTokens(string value) =>
        value.Split(new[] { ',', '，', '/', '、', ';', '；', '&', '＆', '|', ' ' },
            StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries);

    private static double ArtistSimilarity(string requested, string candidate)
    {
        // 点歌端没有歌手信息时不要误杀；候选缺歌手则给中性分。
        if (string.IsNullOrWhiteSpace(requested)) return 0.65;
        if (string.IsNullOrWhiteSpace(candidate)) return 0.5;

        var a = Normalize(requested);
        var b = Normalize(candidate);
        if (a.Length == 0 || b.Length == 0) return 0.5;
        if (a == b || b.Contains(a, StringComparison.Ordinal) || a.Contains(b, StringComparison.Ordinal)) return 1;

        var best = 0.0;
        foreach (var left in ArtistTokens(requested))
        {
            var na = Normalize(left);
            if (na.Length == 0) continue;
            foreach (var right in ArtistTokens(candidate))
            {
                var nb = Normalize(right);
                if (nb.Length == 0) continue;
                if (na == nb || nb.Contains(na, StringComparison.Ordinal) || na.Contains(nb, StringComparison.Ordinal))
                {
                    best = 1;
                    break;
                }
                if (na.Length >= 2 && nb.Length >= 2 &&
                    (na.StartsWith(nb, StringComparison.Ordinal) || nb.StartsWith(na, StringComparison.Ordinal)))
                    best = Math.Max(best, 0.75);
            }
            if (best >= 1) break;
        }
        return best;
    }

    private static double DurationSimilarity(double requested, double candidate)
    {
        if (requested <= 0 || candidate <= 0) return 0.5;
        var diff = Math.Abs(requested - candidate);
        if (diff <= 2) return 1;
        if (diff <= 5) return 0.8;
        if (diff <= 10) return 0.5;
        return 0;
    }

    /// <summary>
    /// 标题 45、歌手 40、时长 15。旧版“同名即 70 分”会把翻唱/同名曲
    /// 顶到正版前面；这里让歌手不匹配的同名候选最多 60 分，直接被 65 分门槛过滤。
    /// </summary>
    private static int Score(LyricHit hit, Request req)
    {
        var title = TitleSimilarity(req.Title, hit.TrackName);
        var artist = ArtistSimilarity(req.Artist, hit.ArtistName);
        var duration = DurationSimilarity(req.Duration, hit.Duration);
        var total = 100 * (0.45 * title + 0.40 * artist + 0.15 * duration);
        return Math.Clamp((int)Math.Round(total), 0, 100);
    }

    private static int SourceRank(string source) => source switch
    {
        "LRCLIB" => 0,
        "NetEase" => 1,
        "qqmusic" or "QQMusic" => 2,
        _ => 3,
    };

    /// <summary>该候选的匹配分是否落在“与最佳候选相差 window 分以内”的同一档。</summary>
    private static bool Within(int score, List<LyricHit> all, int window)
    {
        var best = 0;
        foreach (var hit in all) if (hit.Score > best) best = hit.Score;
        return best - score <= window;
    }

    private static bool HasWords(LyricHit hit) =>
        hit.ParsedLines is { Count: > 0 } lines && lines.Any(line => line.Words.Count > 0);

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

            var lyricUrl = $"https://music.163.com/api/song/lyric?id={id}&lv=1&kv=1&tv=-1&yv=1";
            using var lyricDoc = await GetJsonAsync(lyricUrl, headers);
            if (lyricDoc == null) continue;
            var synced = lyricDoc.RootElement.TryGetProperty("lrc", out var lrc) ? Str(lrc, "lyric").Trim() : "";
            if (synced.Length == 0 || !synced.Contains('[')) continue;
            var trans = lyricDoc.RootElement.TryGetProperty("tlyric", out var tlrc) ? Str(tlrc, "lyric").Trim() : "";
            // yrc 是网易云的逐字文本；拿不到才退回行级 lrc。
            var yrc = lyricDoc.RootElement.TryGetProperty("yrc", out var yrcEl) ? Str(yrcEl, "lyric").Trim() : "";
            var lines = ParseTimedWords(yrc, trans, "", ParenSyllablePattern);
            if (lines.Count == 0 || !lines.Any(l => l.Words.Count > 0)) lines = ParseLrc(synced);
            if (lines.Count == 0) continue;
            if (trans.Contains('[')) AttachTranslations(lines, trans);
            hits.Add(new LyricHit
            {
                Id = "netease:" + id,
                TrackName = name,
                ArtistName = artists,
                Duration = Num(song, "duration") / 1000.0,
                SyncedLyrics = synced,
                ParsedLines = lines,
                Source = "NetEase",
            });
        }
        return hits;
    }

    /// <summary>
    /// 把翻译按时间戳附加到原文行，而不是把翻译行塞进 LRC。
    /// 翻译是当前行的副字幕，不能占用下一句的位置。
    /// </summary>
    private static List<LyricLine> AttachTranslations(List<LyricLine> lines, string translation)
    {
        var trans = ParseTimedText(translation);
        if (trans.Count == 0) return lines;
        foreach (var line in lines)
        {
            var value = NearestText(trans, line.Start);
            if (!string.IsNullOrWhiteSpace(value)) line.Trans = value;
        }
        return lines;
    }

    // ---- QQ 音乐 ------------------------------------------------------------

    private static async Task<List<LyricHit>> FetchQQMusicAsync(Request req)
    {
        var query = string.Join(' ', new[] { req.Title, req.Artist }.Where(s => !string.IsNullOrWhiteSpace(s)));
        if (query.Length == 0) return new();

        var payload = new Dictionary<string, object>
        {
            ["comm"] = new Dictionary<string, object>
            {
                ["ct"] = "11",
                ["v"] = "20080508",
                ["tmeLoginType"] = "0",
                ["tmeLoginMethod"] = "0"
            },
            ["music.search.SearchCgiService.DoSearchForQQMusicMobile"] = new Dictionary<string, object>
            {
                ["module"] = "music.search.SearchCgiService",
                ["method"] = "DoSearchForQQMusicMobile",
                ["param"] = new Dictionary<string, object>
                {
                    ["query"] = query,
                    ["highlight"] = 1,
                    ["searchid"] = "",
                    ["sub_searchid"] = 0,
                    ["search_type"] = 0,
                    ["nqc_flag"] = 0,
                    ["sin"] = 0,
                    ["ein"] = 30,
                    ["page_num"] = 1,
                    ["num_per_page"] = 30,
                    ["cat"] = 2,
                    ["grp"] = 1,
                    ["remoteplace"] = "",
                    ["from"] = "",
                    ["multi_zhida"] = 1,
                    ["sem"] = 0,
                    ["related_data"] = "",
                    ["ambi_data"] = ""
                }
            }
        };

        using var doc = await PostJsonAsync(
            "https://u6.y.qq.com/cgi-bin/musicu.fcg",
            JsonSerializer.Serialize(payload),
            "application/x-www-form-urlencoded",
            new Dictionary<string, string>
            {
                ["User-Agent"] = "QQMusic 20080508(android)",
                ["Referer"] = "https://y.qq.com/"
            });
        if (doc is null) return new();

        var hits = new List<LyricHit>();
        foreach (var property in doc.RootElement.EnumerateObject())
        {
            if (property.Name is "code" or "ts" or "start_ts" or "traceid") continue;
            if (property.Value.ValueKind != JsonValueKind.Object) continue;
            if (property.Value.TryGetProperty("code", out var topCode) && topCode.GetInt32() != 0) continue;
            if (!property.Value.TryGetProperty("data", out var data) ||
                data.ValueKind != JsonValueKind.Object) continue;
            if (data.TryGetProperty("code", out var dataCode) && dataCode.GetInt32() != 0) continue;
            if (!data.TryGetProperty("body", out var body) ||
                !body.TryGetProperty("item_song", out var songs) ||
                songs.ValueKind != JsonValueKind.Array) continue;

            foreach (var song in songs.EnumerateArray())
            {
                var name = Str(song, "name");
                if (name.Length == 0) continue;
                var id = song.TryGetProperty("id", out var idElement) ? idElement.ToString() : "";
                var mid = Str(song, "mid");
                var artists = "";
                if (song.TryGetProperty("singer", out var singer) && singer.ValueKind == JsonValueKind.Array)
                    artists = string.Join("/", singer.EnumerateArray().Select(a => Str(a, "name")).Where(s => s.Length > 0));
                var album = "";
                if (song.TryGetProperty("album", out var albumElement) && albumElement.ValueKind == JsonValueKind.Object)
                    album = Str(albumElement, "name");

                hits.Add(new LyricHit
                {
                    Id = id,
                    Mid = mid,
                    TrackName = name,
                    ArtistName = artists,
                    Duration = Num(song, "interval"),
                    Source = "qqmusic"
                });
            }
        }

        foreach (var hit in hits) hit.Score = Score(hit, req);
        var ordered = hits.Where(h => h.Score >= 50).OrderByDescending(h => h.Score).Take(4).ToList();
        var results = new List<LyricHit>();
        foreach (var hit in ordered)
        {
            var (main, trans, roma) = await FetchQQTextAsync(hit);
            if (main.Length == 0) continue;
            var lines = ParseQrc(main, trans, roma);
            if (lines.Count == 0) lines = ParseLrc(main);
            if (lines.Count > 0 && lines[0].Start < 1 && lines[0].Text.Contains(" - "))
                lines.RemoveAt(0);
            if (lines.Count == 0) continue;

            results.Add(new LyricHit
            {
                Id = "qqmusic:" + hit.Id,
                Mid = hit.Mid,
                TrackName = hit.TrackName,
                ArtistName = hit.ArtistName,
                Duration = hit.Duration,
                SyncedLyrics = ToLrc(lines),
                Source = "qqmusic",
                WordLevel = lines.Any(line => line.Words.Count > 0),
                ParsedLines = lines,
                Score = hit.Score
            });
            break;
        }
        return results;
    }

    private static async Task<(string Main, string Trans, string Roma)> FetchQQTextAsync(LyricHit hit)
    {
        if (hit.Id.Length > 0)
        {
            var form = new Dictionary<string, string>
            {
                ["version"] = "15",
                ["miniversion"] = "82",
                ["lrctype"] = "4",
                ["musicid"] = hit.Id
            };
            var xml = await PostFormAsync(
                "https://c.y.qq.com/qqmusic/fcgi-bin/lyric_download.fcg", form,
                new Dictionary<string, string> { ["Referer"] = "https://y.qq.com/" });
            if (!string.IsNullOrWhiteSpace(xml))
            {
                var parsed = ParseQQDownload(xml);
                if (parsed.Main.Length > 0 || parsed.Trans.Length > 0) return parsed;
            }
        }

        if (hit.Mid.Length == 0) return ("", "", "");
        var legacy = await PostFormAsync(
            "https://c.y.qq.com/lyric/fcgi-bin/fcg_query_lyric_new.fcg",
            new Dictionary<string, string>
            {
                ["songmid"] = hit.Mid,
                ["format"] = "json",
                ["nobase64"] = "1",
                ["g_tk"] = "5381",
                ["inCharset"] = "utf8",
                ["outCharset"] = "utf-8"
            },
            new Dictionary<string, string> { ["Referer"] = "https://y.qq.com/" });
        if (string.IsNullOrWhiteSpace(legacy)) return ("", "", "");

        try
        {
            using var doc = JsonDocument.Parse(legacy);
            var root = doc.RootElement;
            return (DecodeQQText(Str(root, "lyric")), DecodeQQText(Str(root, "trans")), "");
        }
        catch (JsonException)
        {
            return ("", "", "");
        }
    }

    private static (string Main, string Trans, string Roma) ParseQQDownload(string raw)
    {
        raw = raw.Replace("<!--", "", StringComparison.Ordinal)
                 .Replace("-->", "", StringComparison.Ordinal);

        string Extract(string tag)
        {
            var match = Regex.Match(raw,
                "<" + Regex.Escape(tag) + "\\b[^>]*>\\s*<!\\[CDATA\\[(.*?)\\]\\]>",
                RegexOptions.Singleline | RegexOptions.IgnoreCase);
            return match.Success ? match.Groups[1].Value : "";
        }

        var main = DecryptQrc(Extract("content"));
        var trans = DecryptQrc(Extract("contentts"));
        var roma = DecryptQrc(Extract("contentroma"));

        if (main.Length == 0)
        {
            var attribute = Regex.Match(raw,
                "<Lyric_1\\b[^>]*LyricContent\\s*=\\s*\"([^\"]*)\"",
                RegexOptions.IgnoreCase);
            if (attribute.Success) main = DecryptQrc(attribute.Groups[1].Value);
        }

        return (main, trans, roma);
    }

    private static string DecodeQQText(string value)
    {
        value = value.Trim();
        if (value.Length == 0) return "";
        if (value.StartsWith('[')) return value;
        return DecryptQrc(value);
    }

    /// <summary>QQ QRC：三重 DES（ECB）+ zlib。密钥和 nativeHost 保持一致。</summary>
    private static string DecryptQrc(string hexText)
    {
        hexText = hexText.Trim();
        if (hexText.Length == 0 || hexText.Length % 2 != 0) return "";

        byte[] encrypted;
        try
        {
            encrypted = Convert.FromHexString(hexText);
        }
        catch (FormatException)
        {
            return "";
        }
        if (encrypted.Length == 0 || encrypted.Length % 8 != 0) return "";

        try
        {
            using var des = TripleDES.Create();
            des.Key = Encoding.UTF8.GetBytes("!@#)(*$%123ZXC!@!@#)(NHL");
            des.Mode = CipherMode.ECB;
            des.Padding = PaddingMode.None;
            using var decryptor = des.CreateDecryptor();
            var plain = decryptor.TransformFinalBlock(encrypted, 0, encrypted.Length);

            using var input = new MemoryStream(plain);
            using var zlib = new ZLibStream(input, CompressionMode.Decompress);
            using var output = new MemoryStream();
            zlib.CopyTo(output);
            var data = output.ToArray();
            if (data.Length >= 3 && data[0] == 0xEF && data[1] == 0xBB && data[2] == 0xBF)
                data = data[3..];
            return Encoding.UTF8.GetString(data);
        }
        catch (CryptographicException)
        {
            return "";
        }
        catch (InvalidDataException)
        {
            return "";
        }
    }

    private static string ToLrc(IEnumerable<LyricLine> lines)
    {
        return string.Join('\n', lines.Select(line =>
        {
            var total = Math.Max(0, line.Start);
            var minutes = (int)(total / 60);
            var seconds = total - minutes * 60;
            return $"[{minutes:00}:{seconds:00.00}]{line.Text}";
        }));
    }

    // QRC / YRC 都用「(字起,字长[,保留])文本」写音节，KRC 用「<字起,字长,保留>文本」。
    // QRC/KRC 的字起相对行首，YRC 是绝对时间；两者靠「第一个音节是否明显晚于/早于行首」区分。
    private static readonly Regex LineTimingPattern = new(@"^\[(\d+),(\d+)\](.*)$", RegexOptions.Compiled);
    private static readonly Regex ParenSyllablePattern = new(@"\((-?\d+),(\d+)(?:,-?\d+)?\)([^\(]*)", RegexOptions.Compiled);
    private static readonly Regex QrcTagPattern = new(@"\((-?\d+),(\d+)(?:,-?\d+)?\)", RegexOptions.Compiled);

    /// <summary>
    /// 解析带音节的歌词（QQ 音乐 QRC、网易云 YRC）。没有音节时返回空表，交给行级 LRC 兜底。
    /// </summary>
    private static List<LyricLine> ParseQrc(string main, string trans, string roma) =>
        ParseQrcLines(main, trans, roma);

    /// <summary>
    /// QRC：文本写在它自己的时间片前面，「字(起始,时长)」如此重复；时间是绝对毫秒。
    /// A&amp;B(1000,500) 表示「A&amp;B」这一个音节从 1000ms 唱到 1500ms。
    /// </summary>
    private static List<LyricLine> ParseQrcLines(string main, string trans, string roma)
    {
        var lines = new List<LyricLine>();
        if (string.IsNullOrWhiteSpace(main)) return lines;

        var translations = ParseTimedText(trans);
        var romanizations = ParseTimedText(roma);

        foreach (var raw in main.Replace("\r", "").Split('\n'))
        {
            var match = LineTimingPattern.Match(raw.Trim());
            if (!match.Success) continue;

            var start = double.Parse(match.Groups[1].Value, CultureInfo.InvariantCulture) / 1000.0;
            var length = double.Parse(match.Groups[2].Value, CultureInfo.InvariantCulture) / 1000.0;
            var body = match.Groups[3].Value;
            var tags = QrcTagPattern.Matches(body);

            var words = new List<LyricWord>();
            var text = new StringBuilder();
            if (tags.Count == 0)
            {
                // 逐字字段里偶尔混进行级行，保留文字但不产生逐字时间轴。
                var plainLine = body.Trim();
                if (plainLine.Length == 0 || CreditPattern.IsMatch(plainLine)) continue;
                lines.Add(new LyricLine
                {
                    Start = start,
                    End = start + Math.Max(0, length),
                    Text = plainLine,
                    Trans = NearestText(translations, start),
                    Roma = NearestText(romanizations, start)
                });
                continue;
            }

            for (var i = 0; i < tags.Count; i += 1)
            {
                var from = i == 0 ? 0 : tags[i - 1].Index + tags[i - 1].Length;
                if (tags[i].Index <= from) continue;
                var piece = body[from..tags[i].Index];
                if (piece.Length == 0) continue;
                var wordStart = double.Parse(tags[i].Groups[1].Value, CultureInfo.InvariantCulture) / 1000.0;
                var wordLength = double.Parse(tags[i].Groups[2].Value, CultureInfo.InvariantCulture) / 1000.0;
                words.Add(new LyricWord
                {
                    Start = wordStart,
                    End = wordStart + wordLength,
                    Text = piece
                });
                text.Append(piece);
            }

            // 最后一个时间片之后可能还有文字（个别来源把尾巴写在末尾）
            var tailFrom = tags[^1].Index + tags[^1].Length;
            if (tailFrom < body.Length && words.Count > 0)
            {
                var tail = body[tailFrom..];
                if (tail.Length > 0 && !string.IsNullOrWhiteSpace(tail))
                {
                    var last = words[^1];
                    words[^1] = new LyricWord
                    {
                        Start = last.Start,
                        End = last.End,
                        Text = last.Text + tail
                    };
                    text.Append(tail);
                }
            }

            var content = text.ToString().Trim();
            if (content.Length == 0 || CreditPattern.IsMatch(content)) continue;

            // 少数来源把 QRC 的音节写成相对行首的偏移：第一个音节明显早于行首时整体平移。
            if (words.Count > 0 && words[0].Start + 0.35 < start)
            {
                for (var i = 0; i < words.Count; i += 1)
                {
                    words[i] = new LyricWord
                    {
                        Start = words[i].Start + start,
                        End = words[i].End + start,
                        Text = words[i].Text
                    };
                }
            }

            var lineEnd = start + Math.Max(0, length);
            var usable = new List<LyricWord>(words.Count);
            foreach (var word in words)
            {
                var wordStart = Math.Max(start, Math.Min(lineEnd, word.Start));
                var wordEnd = Math.Max(start, Math.Min(lineEnd, word.End));
                if (wordEnd <= wordStart) continue;
                usable.Add(new LyricWord { Start = wordStart, End = wordEnd, Text = word.Text });
            }
            NormalizeWordTiming(usable);

            lines.Add(new LyricLine
            {
                Start = start,
                End = lineEnd,
                Text = content,
                Trans = NearestText(translations, start),
                Roma = NearestText(romanizations, start),
                Words = usable
            });
        }

        return lines.OrderBy(l => l.Start).ToList();
    }

    private static List<LyricLine> ParseTimedWords(
        string main,
        string trans,
        string roma,
        Regex syllablePattern)
    {
        var lines = new List<LyricLine>();
        if (string.IsNullOrWhiteSpace(main)) return lines;

        var translations = ParseTimedText(trans);
        var romanizations = ParseTimedText(roma);

        foreach (var raw in main.Replace("\r", "").Split('\n'))
        {
            var match = LineTimingPattern.Match(raw.Trim());
            if (!match.Success) continue;

            var start = double.Parse(match.Groups[1].Value, CultureInfo.InvariantCulture) / 1000.0;
            var length = double.Parse(match.Groups[2].Value, CultureInfo.InvariantCulture) / 1000.0;
            var body = match.Groups[3].Value;

            var words = new List<LyricWord>();
            var text = new StringBuilder();
            foreach (Match syllable in syllablePattern.Matches(body))
            {
                var rawStart = double.Parse(syllable.Groups[1].Value, CultureInfo.InvariantCulture) / 1000.0;
                var rawLength = double.Parse(syllable.Groups[2].Value, CultureInfo.InvariantCulture) / 1000.0;
                var piece = syllable.Groups[3].Value;
                if (piece.Length == 0 && rawLength <= 0) continue;
                words.Add(new LyricWord { Start = rawStart, End = rawStart + rawLength, Text = piece });
                text.Append(piece);
            }

            var content = text.ToString().Trim();
            if (content.Length == 0 || CreditPattern.IsMatch(content)) continue;

            // 相对时间轴还原：真实 QRC 第一个音节就落在行首附近，若它比行首早了半秒以上，
            // 说明整条音节轴是从 0 开始的偏移量，需要整体平移到行首。
            if (words.Count > 0 && words[0].Start + 0.35 < start)
            {
                for (var i = 0; i < words.Count; i++)
                {
                    words[i] = new LyricWord
                    {
                        Start = words[i].Start + start,
                        End = words[i].End + start,
                        Text = words[i].Text
                    };
                }
            }

            var lineEnd = start + Math.Max(0, length);
            var usable = new List<LyricWord>(words.Count);
            foreach (var word in words)
            {
                var wordStart = Math.Max(start, Math.Min(lineEnd, word.Start));
                var wordEnd = Math.Max(start, Math.Min(lineEnd, word.End));
                if (wordEnd <= wordStart) continue;
                usable.Add(new LyricWord { Start = wordStart, End = wordEnd, Text = word.Text });
            }
            NormalizeWordTiming(usable);

            lines.Add(new LyricLine
            {
                Start = start,
                End = lineEnd,
                Text = content,
                Trans = NearestText(translations, start),
                Roma = NearestText(romanizations, start),
                Words = usable
            });
        }

        return lines.OrderBy(l => l.Start).ToList();
    }

    private static Dictionary<double, string> ParseTimedText(string raw)
    {
        var output = new Dictionary<double, string>();
        if (string.IsNullOrWhiteSpace(raw)) return output;

        foreach (var row in raw.Replace("\r", "").Split('\n'))
        {
            var matches = LrcTimePattern.Matches(row);
            if (matches.Count == 0) continue;
            var text = LrcTimePattern.Replace(row, "").Trim();
            if (text.Length == 0) continue;
            foreach (Match match in matches)
            {
                var start = StampTime(match);
                output[start] = text;
            }
        }
        return output;
    }

    private static string NearestText(Dictionary<double, string> source, double time)
    {
        var best = "";
        var bestDiff = 0.5;
        foreach (var (key, value) in source)
        {
            var diff = Math.Abs(key - time);
            if (diff <= bestDiff)
            {
                bestDiff = diff;
                best = value;
            }
        }
        return best;
    }

    private static double StampTime(Match match)
    {
        var minutes = int.Parse(match.Groups[1].Value, CultureInfo.InvariantCulture);
        var seconds = int.Parse(match.Groups[2].Value, CultureInfo.InvariantCulture);
        var fraction = match.Groups[3].Success ? match.Groups[3].Value : "0";
        var ms = fraction.Length switch
        {
            1 => int.Parse(fraction, CultureInfo.InvariantCulture) * 100,
            2 => int.Parse(fraction, CultureInfo.InvariantCulture) * 10,
            _ => int.Parse(fraction, CultureInfo.InvariantCulture)
        };
        return minutes * 60 + seconds + ms / 1000.0;
    }

    // ---- 聚合 ----------------------------------------------------------------

    public static async Task<string> ResolveAsync(Request req)
    {
        var startedAt = Environment.TickCount64;
        var providers = string.IsNullOrWhiteSpace(req.Providers)
            ? "lrclib,netease,qqmusic"
            : req.Providers.ToLowerInvariant();

        var tasks = new List<(string Name, Task<List<LyricHit>> Task)>();
        if (providers.Contains("qqmusic") || providers.Contains("qq"))
            tasks.Add(("qqmusic", FetchQQMusicAsync(req)));
        if (providers.Contains("lrclib")) tasks.Add(("lrclib", FetchLrclibAsync(req)));
        if (providers.Contains("netease")) tasks.Add(("netease", FetchNetEaseAsync(req)));

        var tried = new List<object>();
        var all = new List<LyricHit>();
        var deadline = Task.Delay(TimeSpan.FromSeconds(6));
        var started = tasks.Select(t => (t.Name, Task: t.Task)).ToList();
        var joined = Task.WhenAll(started.Select(t => t.Task));
        await Task.WhenAny(joined, deadline);

        foreach (var (name, task) in started)
        {
            List<LyricHit> hits;
            if (!task.IsCompletedSuccessfully)
            {
                tried.Add(new { source = name, score = 0, state = "error" });
                continue;
            }

            hits = task.Result;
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

        var winner = all
            .Where(h => h.Score >= 65 &&
                        ((h.ParsedLines?.Count ?? 0) > 0 || h.SyncedLyrics.Length > 0))
            .OrderByDescending(h => h.Score)
            // 匹配分接近时优先真正带逐字时间轴的来源：行级来源只能整行常亮，
            // 有音节的来源才能跟着人声推进。差距超过 5 分仍尊重匹配质量。
            .ThenByDescending(h => Within(h.Score, all, 5) && HasWords(h))
            .ThenBy(h => SourceRank(h.Source))
            .ThenBy(h => h.Duration > 0 && req.Duration > 0 ? Math.Abs(h.Duration - req.Duration) : 0)
            .FirstOrDefault();

        var latency = (int)(Environment.TickCount64 - startedAt);
        if (winner == null)
        {
            var instrumental = all.FirstOrDefault(h => h.Instrumental);
            return JsonSerializer.Serialize(new
            {
                found = false,
                status = "none",
                hint = instrumental is null ? "没有找到歌词" : "纯音乐",
                source = instrumental?.Source ?? "",
                score = instrumental?.Score ?? 0,
                lines = Array.Empty<object>(),
                lrc = "",
                tried,
                latencyMs = latency,
                duration = instrumental?.Duration ?? 0,
                instrumental = instrumental is not null,
                wordLevel = false,
            });
        }

        var lines = winner.ParsedLines is { Count: > 0 }
            ? winner.ParsedLines
            : ParseLrc(winner.SyncedLyrics);
        var linePayload = lines.Select(line => new
        {
            // start 是前端统一字段，time 保留给旧消费方。
            start = Math.Round(line.Start, 3),
            time = Math.Round(line.Start, 3),
            end = Math.Round(line.End, 3),
            text = line.Text,
            trans = line.Trans,
            roma = line.Roma,
            // 逐字时间轴：紧凑三元组 [起, 止, 文本]，没有逐字数据时为 null，
            // 前端据此决定画擦亮还是只显示整行。
            words = line.Words.Count == 0
                ? null
                : line.Words.Select(word => new object[]
                {
                    Math.Round(word.Start, 3),
                    Math.Round(word.End, 3),
                    word.Text
                }).ToArray()
        }).ToList();
        return JsonSerializer.Serialize(new
        {
            found = lines.Count > 0,
            status = lines.Count > 0 ? "ready" : "none",
            hint = lines.Count > 0 ? "" : "没有找到歌词",
            source = winner.Source,
            score = winner.Score,
            lines = linePayload,
            lrc = winner.SyncedLyrics,
            tried,
            latencyMs = latency,
            duration = winner.Duration,
            instrumental = winner.Instrumental,
            wordLevel = lines.Any(line => line.Words.Count > 0),
            trackName = winner.TrackName,
            artistName = winner.ArtistName,
            albumName = "",
        });
    }

    /// <summary>旧接口：返回候选数组，前端自己评分。</summary>
    public static async Task<string> CandidatesAsync(Request req)
    {
        var list = new List<LyricHit>();
        var providers = string.IsNullOrWhiteSpace(req.Providers) ? "lrclib,netease,qqmusic" : req.Providers.ToLowerInvariant();
        if (providers.Contains("qqmusic") || providers.Contains("qq"))
        {
            try { list.AddRange(await FetchQQMusicAsync(req)); } catch { }
        }
        if (providers.Contains("lrclib"))
        {
            try { list.AddRange(await FetchLrclibAsync(req)); } catch { }
        }
        if (providers.Contains("netease"))
        {
            try { list.AddRange(await FetchNetEaseAsync(req)); } catch { }
        }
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

    public static List<LyricLine> ParseLrc(string lrc)
    {
        var parsed = new List<LyricLine>();
        if (string.IsNullOrWhiteSpace(lrc)) return parsed;

        var offset = 0.0;
        var offsetIndex = lrc.IndexOf("[offset:", StringComparison.OrdinalIgnoreCase);
        if (offsetIndex >= 0)
        {
            var end = lrc.IndexOf(']', offsetIndex);
            if (end > offsetIndex &&
                double.TryParse(lrc[(offsetIndex + 8)..end].Trim(), NumberStyles.Float,
                    CultureInfo.InvariantCulture, out var parsedOffset))
                offset = parsedOffset / 1000.0;
        }

        foreach (var raw in lrc.Replace("\r", "").Split('\n'))
        {
            var line = raw.Trim();
            if (line.Length == 0) continue;
            var matches = LrcTimePattern.Matches(line);
            if (matches.Count == 0) continue;
            var plain = LrcTimePattern.Replace(line, "").Trim();
            if (plain.Length == 0 || CreditPattern.IsMatch(plain)) continue;

            foreach (Match match in matches)
            {
                var start = StampTime(match) + offset;
                if (start < 0) start = 0;
                var (text, words) = SplitWordTags(plain, start + 0.001);
                parsed.Add(new LyricLine
                {
                    Start = Math.Round(start, 3),
                    Text = text,
                    Words = words
                });
            }
        }

        // 有些来源把原文和翻译写成同一时间戳的两行。合并成“原文 + trans”，
        // 否则前端会把翻译当成下一句，当前行也会被翻译顶掉。
        var sorted = parsed.OrderBy(line => line.Start).ToList();
        var output = new List<LyricLine>();
        foreach (var line in sorted)
        {
            var previous = output.Count > 0 ? output[^1] : null;
            if (previous != null && Math.Abs(previous.Start - line.Start) < 0.12)
            {
                if (string.Equals(previous.Text, line.Text, StringComparison.Ordinal)) continue;
                if (string.IsNullOrWhiteSpace(previous.Trans))
                    previous.Trans = line.Text;
                else if (!previous.Trans.Contains(line.Text, StringComparison.Ordinal))
                    previous.Trans += " / " + line.Text;
                continue;
            }
            output.Add(line);
        }

        for (var i = 0; i < output.Count - 1; i++) output[i].End = output[i + 1].Start;
        for (var i = 0; i < output.Count; i++)
        {
            var line = output[i];
            var lineEnd = i + 1 < output.Count
                ? output[i + 1].Start
                : (line.Words.Count > 0 ? line.Words[^1].Start + 2.5 : line.Start + 4);
            if (lineEnd > line.Start) line.End = lineEnd;
            foreach (var word in line.Words)
            {
                if (word.End <= word.Start) word.End = lineEnd > word.Start ? lineEnd : word.Start + 0.6;
            }
        }
        return output;
    }

    /// <summary>
    /// <summary>
    /// 增强 LRC（A2 扩展）把逐字时间写成 &lt;mm:ss.xx&gt; 前缀：拆出文字与音节，
    /// 音节起点是绝对时间。没有标签时原样返回，等于普通 LRC。
    /// </summary>
    private static (string Text, List<LyricWord> Words) SplitWordTags(string text, double fallbackStart)
    {
        var matches = LrcWordTagPattern.Matches(text);
        if (matches.Count == 0) return (text, new List<LyricWord>());

        var pieces = new List<LyricWord>();
        var plain = new StringBuilder();
        for (var i = 0; i < matches.Count; i++)
        {
            var from = matches[i].Index + matches[i].Length;
            var to = i + 1 < matches.Count ? matches[i + 1].Index : text.Length;
            if (to <= from) continue;
            var piece = text[from..to];
            if (piece.Length == 0) continue;
            plain.Append(piece);
            pieces.Add(new LyricWord
            {
                Start = Math.Max(0, StampTime(matches[i])),
                End = 0,
                Text = piece
            });
        }

        if (pieces.Count == 0) return (LrcWordTagPattern.Replace(text, "").Trim(), new List<LyricWord>());

        var words = new List<LyricWord>(pieces.Count);
        for (var i = 0; i < pieces.Count; i++)
        {
            var start = pieces[i].Start > 0 ? pieces[i].Start : fallbackStart;
            var end = i + 1 < pieces.Count ? pieces[i + 1].Start : 0;
            words.Add(new LyricWord { Start = start, End = end, Text = pieces[i].Text });
        }

        return (plain.ToString().Trim(), words);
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

    private static async Task<JsonDocument?> PostJsonAsync(string url, string json, string contentType,
        Dictionary<string, string>? headers)
    {
        using var request = new HttpRequestMessage(HttpMethod.Post, url)
        {
            Content = new StringContent(json, Encoding.UTF8, contentType)
        };
        if (headers != null)
            foreach (var (k, v) in headers) request.Headers.TryAddWithoutValidation(k, v);
        using var response = await Http.SendAsync(request, HttpCompletionOption.ResponseHeadersRead);
        if (!response.IsSuccessStatusCode) return null;
        await using var stream = await response.Content.ReadAsStreamAsync();
        try
        {
            return await JsonDocument.ParseAsync(stream);
        }
        catch (JsonException)
        {
            return null;
        }
    }

    private static async Task<string> PostFormAsync(string url, Dictionary<string, string> form,
        Dictionary<string, string>? headers)
    {
        using var request = new HttpRequestMessage(HttpMethod.Post, url)
        {
            Content = new FormUrlEncodedContent(form)
        };
        if (headers != null)
            foreach (var (k, v) in headers) request.Headers.TryAddWithoutValidation(k, v);
        using var response = await Http.SendAsync(request, HttpCompletionOption.ResponseHeadersRead);
        if (!response.IsSuccessStatusCode) return "";
        return await response.Content.ReadAsStringAsync();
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
