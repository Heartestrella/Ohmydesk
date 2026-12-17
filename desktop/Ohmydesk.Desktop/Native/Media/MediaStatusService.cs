using System.Diagnostics;
using System.IO;
using System.Reflection;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;

namespace Ohmydesk.Desktop.Native.Media;

/// <summary>一条 SMTC 会话（一个播放器）。字段名对齐 Go nativeHost 的 JSON。</summary>
public sealed class MediaSessionInfo
{
    public string App { get; set; } = "";
    public string Title { get; set; } = "";
    public string Artist { get; set; } = "";
    public string Album { get; set; } = "";
    public double Position { get; set; }
    public double Duration { get; set; }
    public string State { get; set; } = "";
    public bool CanSeek { get; set; }
    public bool IsCurrent { get; set; }

    // 脚本只在确认新封面时才带 thumbnail；解码后就不再外泄，页面用 cover 地址取图。
    public string? Thumbnail { get; set; }
    public string ThumbnailKey { get; set; } = "";
    public string Cover { get; set; } = "";
}

/// <summary>SMTC 快照。字段名对齐 Go nativeHost 的 /media/status。</summary>
public sealed class MediaStatusInfo
{
    public bool Ok { get; set; }
    public string? Title { get; set; }
    public string? Artist { get; set; }
    public string? Album { get; set; }
    public double Position { get; set; }
    public double Duration { get; set; }
    public string? State { get; set; }
    public bool CanSeek { get; set; }
    public string? Source { get; set; }
    public long ReadAt { get; set; }
    public long AgeMs { get; set; }
    public string? Error { get; set; }
    public string? Thumbnail { get; set; }
    public string? ThumbnailKey { get; set; }
    public List<MediaSessionInfo>? Sessions { get; set; }
}

/// <summary>
/// 用一个常驻的 PowerShell SMTC 读取器喂缓存：脚本每 250ms 打一行 JSON，
/// 这里解析成快照供页面 500ms 轮询。和 Go nativeHost 的做法保持一致，
/// 免得每次轮询都重新起一个 PowerShell（几百毫秒起步）。
/// </summary>
public sealed class MediaStatusService : IDisposable
{
    private static readonly JsonSerializerOptions ReadOptions = new()
    {
        PropertyNameCaseInsensitive = true
    };

    private readonly object _gate = new();
    private readonly Dictionary<string, (byte[] Data, string Type)> _thumbs = new();
    private readonly List<string> _thumbOrder = new();
    private readonly Dictionary<string, string> _sessionKeys = new();
    private readonly Dictionary<string, string> _sessionCovers = new();
    private readonly NeteaseProgressReader _netease = new();

    private MediaStatusInfo _status = new() { Ok = false, Error = "SMTC reader starting" };
    private DateTime _updatedUtc;
    private string _thumbKey = "";
    private string _thumbVersion = "";
    private volatile bool _stopping;
    private Process? _process;
    private Thread? _thread;

    public bool IsRunning
    {
        get
        {
            try
            {
                return _process is { HasExited: false };
            }
            catch
            {
                return false;
            }
        }
    }

    public void Start()
    {
        if (_thread != null) return;
        _netease.Start();
        _thread = new Thread(RunLoop) { IsBackground = true, Name = "smtc-reader" };
        _thread.Start();
    }

    private void RunLoop()
    {
        while (!_stopping)
        {
            try
            {
                var script = LoadScript().Replace("__PARENT_PID__", Environment.ProcessId.ToString());
                var psi = new ProcessStartInfo("powershell.exe")
                {
                    UseShellExecute = false,
                    CreateNoWindow = true,
                    RedirectStandardOutput = true,
                    RedirectStandardError = true,
                    StandardOutputEncoding = Encoding.UTF8,
                    StandardErrorEncoding = Encoding.UTF8
                };
                foreach (var arg in new[]
                         {
                             "-NoLogo", "-NoProfile", "-NonInteractive",
                             "-ExecutionPolicy", "Bypass",
                             "-EncodedCommand", EncodeCommand(script)
                         })
                {
                    psi.ArgumentList.Add(arg);
                }

                using var process = Process.Start(psi);
                if (process is null)
                {
                    Publish(new MediaStatusInfo { Ok = false, Error = "无法启动 PowerShell SMTC 读取器" });
                    Thread.Sleep(3000);
                    continue;
                }

                _process = process;
                // 不读 stderr 会把管道塞满卡住脚本。
                _ = process.StandardError.ReadToEndAsync();

                string? line;
                while ((line = process.StandardOutput.ReadLine()) != null)
                {
                    line = line.Trim().TrimStart('\uFEFF');
                    if (line.Length == 0) continue;

                    MediaStatusInfo? status;
                    try
                    {
                        status = JsonSerializer.Deserialize<MediaStatusInfo>(line, ReadOptions);
                    }
                    catch (JsonException)
                    {
                        continue;
                    }

                    if (status != null) Publish(status);
                }

                process.WaitForExit();
                Publish(new MediaStatusInfo { Ok = false, Error = "SMTC reader stopped" });
            }
            catch (Exception ex)
            {
                Publish(new MediaStatusInfo { Ok = false, Error = ex.Message });
            }
            finally
            {
                _process = null;
            }

            for (var i = 0; i < 20 && !_stopping; i++) Thread.Sleep(100);
        }
    }

    private void Publish(MediaStatusInfo status)
    {
        // 网易云的 SMTC timeline 不可用，读取器就绪后覆盖真实进度；
        // 这里先处理，后面的封面/缓存逻辑完全不受影响。
        _netease.Apply(status);

        lock (_gate)
        {
            if (status.ReadAt == 0) status.ReadAt = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();

            if (!string.Equals(status.ThumbnailKey, _thumbKey, StringComparison.Ordinal))
            {
                _thumbKey = status.ThumbnailKey ?? "";
                _thumbVersion = "";
            }

            if (!string.IsNullOrEmpty(status.Thumbnail) &&
                TryDecodeDataUri(status.Thumbnail, out var data, out var type))
            {
                var version = Hash(data);
                _thumbVersion = version;
                PutThumbLocked(version, data, type);
            }
            status.Thumbnail = null;

            if (status.Sessions != null)
            {
                foreach (var session in status.Sessions)
                {
                    if (string.IsNullOrEmpty(session.App)) continue;

                    if (string.IsNullOrEmpty(session.ThumbnailKey))
                    {
                        _sessionKeys.Remove(session.App);
                        _sessionCovers.Remove(session.App);
                        session.Thumbnail = null;
                        continue;
                    }

                    _sessionKeys.TryGetValue(session.App, out var oldKey);
                    if (!string.Equals(oldKey, session.ThumbnailKey, StringComparison.Ordinal))
                    {
                        _sessionKeys[session.App] = session.ThumbnailKey;
                        _sessionCovers.Remove(session.App);
                    }

                    if (!string.IsNullOrEmpty(session.Thumbnail) &&
                        TryDecodeDataUri(session.Thumbnail, out var sdata, out var stype))
                    {
                        var sversion = Hash(sdata);
                        PutThumbLocked(sversion, sdata, stype);
                        _sessionCovers[session.App] = sversion;
                    }
                    session.Thumbnail = null;
                }
            }

            _status = status;
            _updatedUtc = DateTime.UtcNow;
        }
    }

    private void PutThumbLocked(string version, byte[] data, string type)
    {
        if (!_thumbs.ContainsKey(version)) _thumbOrder.Add(version);
        _thumbs[version] = (data, type);

        while (_thumbOrder.Count > 32)
        {
            var old = _thumbOrder[0];
            _thumbOrder.RemoveAt(0);
            if (old == _thumbVersion) continue;
            _thumbs.Remove(old);
            foreach (var app in _sessionCovers.Where(kv => kv.Value == old).Select(kv => kv.Key).ToList())
                _sessionCovers.Remove(app);
        }
    }

    public MediaStatusInfo Snapshot()
    {
        MediaStatusInfo status;
        DateTime updated;
        lock (_gate)
        {
            status = new MediaStatusInfo
            {
                Ok = _status.Ok,
                Title = _status.Title,
                Artist = _status.Artist,
                Album = _status.Album,
                Position = _status.Position,
                Duration = _status.Duration,
                State = _status.State,
                CanSeek = _status.CanSeek,
                Source = _status.Source,
                ReadAt = _status.ReadAt,
                Error = _status.Error,
                ThumbnailKey = _status.ThumbnailKey,
                Sessions = _status.Sessions?
                    .Select(s => new MediaSessionInfo
                    {
                        App = s.App,
                        Title = s.Title,
                        Artist = s.Artist,
                        Album = s.Album,
                        Position = s.Position,
                        Duration = s.Duration,
                        State = s.State,
                        CanSeek = s.CanSeek,
                        IsCurrent = s.IsCurrent,
                        ThumbnailKey = s.ThumbnailKey
                    })
                    .ToList()
            };
            updated = _updatedUtc;
        }

        if (updated == default) return new MediaStatusInfo { Ok = false, Error = "SMTC reader starting" };

        status.AgeMs = (long)(DateTime.UtcNow - updated).TotalMilliseconds;
        if (status.AgeMs > 2500)
        {
            status.Ok = false;
            status.Error = "SMTC snapshot stale";
        }

        return status;
    }

    public string CoverVersion(string app)
    {
        if (string.IsNullOrEmpty(app))
        {
            lock (_gate)
            {
                return _thumbVersion;
            }
        }

        lock (_gate)
        {
            return _sessionCovers.TryGetValue(app, out var version) ? version : "";
        }
    }

    public (byte[] Data, string Type) Cover(string version)
    {
        lock (_gate)
        {
            if (version.Length > 0 && _thumbs.TryGetValue(version, out var entry))
                return (entry.Data, entry.Type);
        }
        return (Array.Empty<byte>(), "");
    }

    private static string Hash(byte[] data)
    {
        var sum = SHA1.HashData(data);
        return Convert.ToHexString(sum).ToLowerInvariant()[..12];
    }

    private static bool TryDecodeDataUri(string value, out byte[] data, out string contentType)
    {
        data = Array.Empty<byte>();
        contentType = "";

        if (!value.StartsWith("data:", StringComparison.Ordinal)) return false;
        var comma = value.IndexOf(',');
        if (comma < 0) return false;

        var meta = value[5..comma];
        var parts = meta.Split(';');
        if (parts.Length < 2 || !parts[^1].Equals("base64", StringComparison.OrdinalIgnoreCase)) return false;

        contentType = parts[0].Trim();
        if (contentType.Length == 0) contentType = "image/jpeg";

        try
        {
            data = Convert.FromBase64String(value[(comma + 1)..]);
        }
        catch (FormatException)
        {
            return false;
        }

        return data.Length > 0;
    }

    private static string EncodeCommand(string script)
    {
        return Convert.ToBase64String(Encoding.Unicode.GetBytes(script));
    }

    private static string LoadScript()
    {
        var assembly = Assembly.GetExecutingAssembly();
        var name = assembly.GetManifestResourceNames()
            .FirstOrDefault(n => n.EndsWith("media_status_windows.ps1", StringComparison.OrdinalIgnoreCase));

        if (name != null)
        {
            using var stream = assembly.GetManifestResourceStream(name);
            if (stream != null)
            {
                using var reader = new StreamReader(stream, Encoding.UTF8);
                return reader.ReadToEnd();
            }
        }

        // 开发模式下资源没嵌进去时，退回到输出目录旁边的脚本。
        var fallback = Path.Combine(AppContext.BaseDirectory, "Native", "Media", "media_status_windows.ps1");
        return File.Exists(fallback)
            ? File.ReadAllText(fallback)
            : throw new FileNotFoundException("找不到 media_status_windows.ps1");
    }

    public void Dispose()
    {
        _stopping = true;
        _netease.Dispose();
        try
        {
            if (_process is { HasExited: false }) _process.Kill(true);
        }
        catch
        {
            // 进程可能已经退出。
        }
    }
}
