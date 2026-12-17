using System.Collections.Concurrent;
using System.Diagnostics;
using System.IO;
using System.IO.Compression;
using System.Net.Http;
using System.Text;
using System.Text.RegularExpressions;
using Ohmydesk.Desktop.Native;

namespace Ohmydesk.Desktop.Native.Transcode;

/// <summary>目标格式表，与 main 分支 companion 的 convert.go 保持一致。</summary>
public sealed record TargetFormat(string Ext, string Label, string Kind, string? VideoCodec, string? AudioCodec);

public sealed class ConvertJob
{
    public string Id { get; init; } = "";
    public string? WallpaperId { get; init; }
    public string State { get; set; } = "running";
    public string Stage { get; set; } = "准备转换";
    public double Progress { get; set; }
    public string InputName { get; init; } = "";
    public string Format { get; init; } = "";
    public string Output { get; init; } = "";
    public string Error { get; set; } = "";
    public DateTime Created { get; init; } = DateTime.UtcNow;

    private readonly object _gate = new();

    public void Update(double progress, string? stage)
    {
        lock (_gate)
        {
            if (progress > Progress) Progress = Math.Clamp(progress, 0, 1);
            if (!string.IsNullOrWhiteSpace(stage)) Stage = stage;
        }
    }

    public void Finish(Exception? error)
    {
        lock (_gate)
        {
            if (error != null)
            {
                State = "error";
                Stage = "转换失败";
                Error = error.Message;
                return;
            }
            State = "done";
            Stage = "完成";
            Progress = 1;
        }
    }

    public Dictionary<string, object?> Snapshot()
    {
        lock (_gate)
        {
            long size = 0;
            try
            {
                var info = new FileInfo(Output);
                if (info.Exists) size = info.Length;
            }
            catch { }
            return new Dictionary<string, object?>
            {
                ["id"] = Id,
                ["state"] = State,
                ["stage"] = Stage,
                ["progress"] = Math.Clamp(Progress, 0, 1),
                ["input"] = InputName,
                ["format"] = Format,
                ["filename"] = string.IsNullOrEmpty(Output) ? "" : Path.GetFileName(Output),
                ["size"] = size,
                ["error"] = Error,
            };
        }
    }

    public (string State, string Output, string InputName, string Format) Peek()
    {
        lock (_gate) return (State, Output, InputName, Format);
    }
}

/// <summary>
/// 浏览器上传 → ffmpeg 转码的任务队列，语义对齐 companion 的 convert_api.go。
/// 浏览器只拿到 job id，不接触本机路径；任务两小时后回收。
/// </summary>
public sealed class ConvertService
{
    public static readonly TargetFormat[] Formats =
    {
        new("mp4", "MP4 · H.264 / AAC", "video", "h264", "aac"),
        new("mkv", "MKV · H.264 / AAC", "video", "h264", "aac"),
        new("webm", "WebM · VP9 / Opus", "video", "vp9", "opus"),
        new("mov", "MOV · H.264 / AAC", "video", "h264", "aac"),
        new("avi", "AVI · MPEG-4 / MP3", "video", "mpeg4", "libmp3lame"),
        new("gif", "GIF · 动图", "video", "gif", null),
        new("mp3", "MP3 · 音频", "audio", null, "libmp3lame"),
        new("wav", "WAV · 无损音频", "audio", null, "pcm_s16le"),
        new("flac", "FLAC · 无损音频", "audio", null, "flac"),
        new("m4a", "M4A · AAC", "audio", null, "aac"),
        new("ogg", "OGG · Vorbis", "audio", null, "libvorbis"),
        new("opus", "OPUS · 音频", "audio", null, "libopus"),
        new("png", "PNG · 视频首帧", "image", "png", null),
        new("jpg", "JPG · 视频首帧", "image", "mjpeg", null),
        new("webp", "WebP · 视频首帧", "image", "libwebp", null),
    };

    public static TargetFormat? FindFormat(string? ext)
    {
        var key = (ext ?? "").Trim().TrimStart('.').ToLowerInvariant();
        if (key == "jpeg") key = "jpg";
        return Formats.FirstOrDefault(f => f.Ext == key);
    }

    private static readonly HttpClient Http = new() { Timeout = TimeSpan.FromMinutes(30) };
    private static readonly object FfmpegGate = new();
    private static string? _ffmpeg;

    private readonly ConcurrentDictionary<string, ConvertJob> _jobs = new();
    private readonly string _tempRoot = Path.Combine(Path.GetTempPath(), "Wallpaper-ohmydesk-convert");

    public string TempRoot => _tempRoot;

    public ConvertJob? Get(string? id) =>
        !string.IsNullOrWhiteSpace(id) && _jobs.TryGetValue(id!, out var job) ? job : null;

    public ConvertJob CreateUpload(string inputName, string format, string? wallpaperId = null)
    {
        Cleanup();
        var id = Guid.NewGuid().ToString("N")[..16];
        var dir = Path.Combine(_tempRoot, id);
        Directory.CreateDirectory(dir);
        var target = FindFormat(format)!;
        var job = new ConvertJob
        {
            Id = id,
            WallpaperId = wallpaperId,
            InputName = Path.GetFileName(inputName),
            Format = target.Ext,
            Output = Path.Combine(dir, "output." + target.Ext),
        };
        _jobs[id] = job;
        return job;
    }

    /// <summary>壁纸库自动转码：输出固定写到项目目录下的 ohmydesk_output.webm。</summary>
    public ConvertJob CreateWallpaperJob(string id, string inputName, string outputPath)
    {
        Cleanup();
        var job = new ConvertJob
        {
            Id = id,
            WallpaperId = id,
            InputName = Path.GetFileName(inputName),
            Format = "webm",
            Output = outputPath,
        };
        _jobs[job.Id] = job;
        return job;
    }

    public string InputPath(ConvertJob job) => Path.Combine(_tempRoot, job.Id, "input");

    private void Cleanup()
    {
        var cutoff = DateTime.UtcNow.AddHours(-2);
        foreach (var (id, job) in _jobs)
        {
            if (job.Created >= cutoff) continue;
            _jobs.TryRemove(id, out _);
            try { Directory.Delete(Path.Combine(_tempRoot, id), true); } catch { }
        }
    }

    // ---- ffmpeg 定位 / 自动下载 ---------------------------------------------

    public static string? ExistingFfmpeg()
    {
        lock (FfmpegGate)
        {
            if (_ffmpeg != null && File.Exists(_ffmpeg)) return _ffmpeg;
            var env = Environment.GetEnvironmentVariable("OHMYDESK_FFMPEG");
            if (!string.IsNullOrWhiteSpace(env) && File.Exists(env)) return _ffmpeg = env;
            var local = Path.Combine(
                Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                "OhmydeskDesktop", "ffmpeg", "ffmpeg.exe");
            if (File.Exists(local)) return _ffmpeg = local;
            var path = Environment.GetEnvironmentVariable("PATH") ?? "";
            foreach (var dir in path.Split(Path.PathSeparator))
            {
                try
                {
                    var candidate = Path.Combine(dir.Trim(), "ffmpeg.exe");
                    if (File.Exists(candidate)) return _ffmpeg = candidate;
                }
                catch { }
            }
            return null;
        }
    }

    /// <summary>本机没有 ffmpeg 时下载一份静态构建，进度映射到任务前 20%。</summary>
    public static async Task<string> EnsureFfmpegAsync(Action<double, string>? progress)
    {
        if (ExistingFfmpeg() is { } found) return found;

        var root = Path.Combine(
            Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
            "OhmydeskDesktop", "ffmpeg");
        Directory.CreateDirectory(root);
        var zipPath = Path.Combine(root, "ffmpeg.zip");

        string[] urls =
        {
            "https://gh-proxy.com/https://github.com/BtbN/FFmpeg-Builds/releases/download/latest/ffmpeg-master-latest-win64-gpl.zip",
            "https://ghfast.top/https://github.com/BtbN/FFmpeg-Builds/releases/download/latest/ffmpeg-master-latest-win64-gpl.zip",
            "https://github.com/BtbN/FFmpeg-Builds/releases/download/latest/ffmpeg-master-latest-win64-gpl.zip",
        };

        Exception? last = null;
        foreach (var url in urls)
        {
            try
            {
                progress?.Invoke(0.01, "正在下载 ffmpeg");
                using var response = await Http.GetAsync(url, HttpCompletionOption.ResponseHeadersRead);
                response.EnsureSuccessStatusCode();
                var total = response.Content.Headers.ContentLength ?? 0;
                await using (var source = await response.Content.ReadAsStreamAsync())
                await using (var target = File.Create(zipPath))
                {
                    var buffer = new byte[81920];
                    long read = 0;
                    int n;
                    while ((n = await source.ReadAsync(buffer)) > 0)
                    {
                        await target.WriteAsync(buffer.AsMemory(0, n));
                        read += n;
                        if (total > 0)
                            progress?.Invoke(0.02 + 0.14 * read / total, $"正在下载 ffmpeg {read * 100 / total}%");
                    }
                }
                progress?.Invoke(0.17, "正在解压 ffmpeg");
                using (var archive = ZipFile.OpenRead(zipPath))
                {
                    var entry = archive.Entries.FirstOrDefault(e => e.FullName.EndsWith("bin/ffmpeg.exe", StringComparison.OrdinalIgnoreCase));
                    if (entry == null) throw new InvalidOperationException("下载的压缩包里没有 ffmpeg.exe");
                    entry.ExtractToFile(Path.Combine(root, "ffmpeg.exe"), true);
                }
                try { File.Delete(zipPath); } catch { }
                progress?.Invoke(0.2, "ffmpeg 就绪");
                return _ffmpeg = Path.Combine(root, "ffmpeg.exe");
            }
            catch (Exception ex)
            {
                last = ex;
            }
        }
        throw new InvalidOperationException("自动下载 ffmpeg 失败：" + (last?.Message ?? "未知错误"), last);
    }

    // ---- 转码执行 ------------------------------------------------------------

    public async Task RunAsync(ConvertJob job, string input, int crf, bool useGpu)
    {
        try
        {
            job.Update(0, "准备转换");
            var ffmpeg = await EnsureFfmpegAsync((p, stage) => job.Update(p, stage));
            job.Update(0.2, "正在启动 ffmpeg");
            var format = FindFormat(job.Format) ?? throw new InvalidOperationException("不支持的目标格式：" + job.Format);
            var duration = await ProbeDurationAsync(ffmpeg, input);
            await ExecuteAsync(ffmpeg, input, job.Output, format, crf, duration,
                (p, stage) => job.Update(0.2 + p * 0.8, stage));
            job.Finish(null);
        }
        catch (Exception ex)
        {
            job.Finish(ex);
        }
    }

    private static async Task<double> ProbeDurationAsync(string ffmpeg, string input)
    {
        try
        {
            var info = new ProcessStartInfo(ffmpeg, $"-hide_banner -i \"{input}\"")
            {
                RedirectStandardError = true,
                RedirectStandardOutput = true,
                UseShellExecute = false,
                CreateNoWindow = true,
            };
            using var process = Process.Start(info)!;
            var stderr = await process.StandardError.ReadToEndAsync();
            await process.WaitForExitAsync().WaitAsync(TimeSpan.FromSeconds(20));
            var match = Regex.Match(stderr, @"Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)");
            if (!match.Success) return 0;
            return int.Parse(match.Groups[1].Value) * 3600 +
                   int.Parse(match.Groups[2].Value) * 60 +
                   double.Parse(match.Groups[3].Value, System.Globalization.CultureInfo.InvariantCulture);
        }
        catch
        {
            return 0;
        }
    }

    private static async Task ExecuteAsync(string ffmpeg, string input, string output, TargetFormat format,
        int crf, double duration, Action<double, string> progress)
    {
        var args = new List<string> { "-y", "-hide_banner", "-loglevel", "error", "-progress", "pipe:1", "-nostats", "-i", input };
        crf = crf is >= 1 and <= 51 ? crf : 32;

        switch (format.Kind)
        {
            case "audio":
                args.AddRange(new[] { "-vn", "-sn", "-dn", "-c:a", format.AudioCodec! });
                switch (format.AudioCodec)
                {
                    case "libmp3lame": args.AddRange(new[] { "-q:a", "2" }); break;
                    case "aac": args.AddRange(new[] { "-b:a", "192k" }); break;
                    case "libvorbis": args.AddRange(new[] { "-q:a", "5" }); break;
                    case "libopus": args.AddRange(new[] { "-b:a", "128k" }); break;
                }
                break;
            case "image":
                args.AddRange(new[] { "-frames:v", "1", "-an", "-sn", "-dn", "-c:v", format.VideoCodec! });
                if (format.VideoCodec == "mjpeg") args.AddRange(new[] { "-q:v", "2" });
                args.AddRange(new[] { "-update", "1" });
                break;
            default:
                switch (format.VideoCodec)
                {
                    case "h264":
                        args.AddRange(new[] { "-c:v", "libx264", "-crf", crf.ToString(), "-preset", "medium",
                            "-pix_fmt", "yuv420p", "-vf", "scale=trunc(iw/2)*2:trunc(ih/2)*2",
                            "-c:a", format.AudioCodec!, "-b:a", "192k" });
                        if (format.Ext is "mp4" or "mov") args.AddRange(new[] { "-movflags", "+faststart" });
                        break;
                    case "mpeg4":
                        args.AddRange(new[] { "-c:v", "mpeg4", "-q:v", "3", "-pix_fmt", "yuv420p",
                            "-vf", "scale=trunc(iw/2)*2:trunc(ih/2)*2", "-c:a", format.AudioCodec!, "-b:a", "192k" });
                        break;
                    case "vp9":
                        args.AddRange(new[] { "-c:v", "libvpx-vp9", "-crf", crf.ToString(), "-b:v", "0",
                            "-row-mt", "1", "-pix_fmt", "yuv420p", "-c:a", "libopus", "-b:a", "128k" });
                        break;
                    case "gif":
                        args.AddRange(new[] { "-an", "-sn", "-dn", "-filter_complex",
                            "fps=12,scale='min(960,iw)':-2:flags=lanczos,split[s0][s1];[s0]palettegen=max_colors=128[p];[s1][p]paletteuse=dither=bayer",
                            "-loop", "0" });
                        break;
                }
                break;
        }
        args.Add(output);

        var startInfo = new ProcessStartInfo(ffmpeg)
        {
            RedirectStandardOutput = true,
            RedirectStandardError = true,
            UseShellExecute = false,
            CreateNoWindow = true,
        };
        foreach (var arg in args) startInfo.ArgumentList.Add(arg);

        using var process = Process.Start(startInfo) ?? throw new InvalidOperationException("无法启动 ffmpeg");
        var errorBuffer = new StringBuilder();
        process.ErrorDataReceived += (_, e) => { if (e.Data != null) errorBuffer.AppendLine(e.Data); };
        process.BeginErrorReadLine();

        while (await process.StandardOutput.ReadLineAsync() is { } line)
        {
            if (line.StartsWith("out_time_ms=", StringComparison.Ordinal) &&
                double.TryParse(line[12..], out var ms) && duration > 0)
            {
                progress(Math.Clamp(ms / 1_000_000 / duration, 0, 1), "正在转码");
            }
        }
        await process.WaitForExitAsync();
        if (process.ExitCode != 0)
            throw new InvalidOperationException("ffmpeg 退出码 " + process.ExitCode + "：" +
                errorBuffer.ToString().Trim().Split('\n').LastOrDefault());
    }
}
