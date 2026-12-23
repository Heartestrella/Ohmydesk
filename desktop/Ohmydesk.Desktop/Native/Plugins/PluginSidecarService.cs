using System.Buffers.Binary;
using System.Collections.Concurrent;
using System.Diagnostics;
using System.IO;
using System.IO.Compression;
using System.Net;
using System.Net.Http;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.Encodings.Web;
using System.Text.RegularExpressions;
using System.Text.Json;
using System.Text.Json.Nodes;

namespace Ohmydesk.Desktop.Native.Plugins;

/// <summary>从插件 manifest 解析出来的 sidecar 描述。</summary>
public sealed class PluginSidecarDescriptor
{
    public string PluginId { get; init; } = "";
    public string PluginDir { get; init; } = "";
    public string EntryPath { get; init; } = "";
    public int TimeoutMs { get; init; } = 30000;
}

public sealed class SidecarSessionStatus
{
    public string PluginId { get; set; } = "";
    public int Pid { get; set; }
    public bool Alive { get; set; }
    public string StartedAt { get; set; } = "";
    public string LastUsedAt { get; set; } = "";
    public long Calls { get; set; }
    public string? LastError { get; set; }
}

public sealed class SidecarStatusSnapshot
{
    public bool Ok { get; set; } = true;
    public bool RuntimeAvailable { get; set; }
    public string RuntimePath { get; set; } = "";
    public string? RuntimeVersion { get; set; }
    public int IdleMinutes { get; set; }
    public List<SidecarSessionStatus> Sessions { get; set; } = new();
}

/// <summary>
/// 插件 Python sidecar（T2 可信扩展）。
///
/// 边界说明：sidecar 以当前用户身份运行，不是沙箱；它换来的是「插件能真正调用
/// 系统资源」（HID / BLE / 文件 / 串口 / 本地命令），代价是 manifest 会标成高危。
/// 宿主这一层只负责：进程生命周期、私有协议、超时强杀、并发与空闲回收，
/// 以及「只有 static/plugins/&lt;id&gt; 且 manifest 声明了 sidecar 的插件才能启动」。
/// </summary>
public sealed class PluginSidecarService : IDisposable
{
    private const int MaxFrame = 8 * 1024 * 1024;
    private const int DefaultTimeoutMs = 30000;
    private const int MaxTimeoutMs = 120000;
    private const long MaxStageArchiveBytes = 25 * 1024 * 1024;
    private const long MaxStageExtractedBytes = 30 * 1024 * 1024;
    private const int MaxStageFiles = 2000;
    private const string TrustMarkerFile = ".ohmydesk-trust.json";
    private static readonly TimeSpan IdleTimeout = TimeSpan.FromMinutes(5);
    private static readonly Regex PluginIdRegex = new("^[a-z0-9][a-z0-9-]*$", RegexOptions.Compiled);
    private static readonly Regex RepoRegex = new("^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$", RegexOptions.Compiled);
    private static readonly Regex RefRegex = new("^[A-Za-z0-9._-]+$", RegexOptions.Compiled);
    private static readonly JsonSerializerOptions FrameJson = new(JsonSerializerDefaults.Web)
    {
        Encoder = JavaScriptEncoder.UnsafeRelaxedJsonEscaping,
    };

    private readonly string _staticRoot;
    private readonly string _dataRoot;
    private readonly string _cacheRoot;
    private readonly string _runtimeDir;
    private readonly Action<string> _log;
    private readonly ConcurrentDictionary<string, SidecarSession> _sessions = new(StringComparer.Ordinal);
    private readonly System.Threading.Timer _idleTimer;
    private string? _runtimeVersion;
    private bool _disposed;

    public PluginSidecarService(string staticRoot, Action<string>? log = null)
    {
        _staticRoot = staticRoot;
        _dataRoot = Path.Combine(
            Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
            "OhmydeskDesktop", "plugin-data");
        _cacheRoot = ResolveCacheRoot();
        Directory.CreateDirectory(_cacheRoot);
        _runtimeDir = Path.Combine(AppContext.BaseDirectory, "runtime", "python");
        _log = log ?? (_ => { });
        _idleTimer = new System.Threading.Timer(_ => SweepIdle(), null, TimeSpan.FromSeconds(30), TimeSpan.FromSeconds(30));
    }

    /// <summary>外部仓库插件落盘根目录，宿主把它只读映射到 /plugin-cache/ 供前端加载。</summary>
    public string CacheRoot => _cacheRoot;

    private static string ResolveCacheRoot()
    {
        var custom = Environment.GetEnvironmentVariable("OHMYDESK_PLUGIN_CACHE");
        if (!string.IsNullOrWhiteSpace(custom)) return Path.GetFullPath(custom);
        return Path.GetFullPath(Path.Combine(
            Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
            "OhmydeskDesktop", "plugin-cache"));
    }

    public string PythonPath
    {
        get
        {
            var custom = Environment.GetEnvironmentVariable("OHMYDESK_PYTHON");
            return string.IsNullOrWhiteSpace(custom) ? Path.Combine(_runtimeDir, "python.exe") : custom;
        }
    }

    public bool RuntimeAvailable => File.Exists(PythonPath);

    public async Task<JsonNode?> CallAsync(string pluginId, string method, JsonNode? args, CancellationToken cancellationToken = default)
    {
        if (_disposed) throw new ObjectDisposedException(nameof(PluginSidecarService));
        if (string.IsNullOrWhiteSpace(method)) throw new ArgumentException("sidecar 方法不能为空");
        if (!RuntimeAvailable)
            throw new InvalidOperationException("内置 Python 运行时缺失：请先执行 scripts/fetch-python-runtime.ps1");

        var descriptor = ResolveDescriptor(pluginId);
        var session = _sessions.GetOrAdd(descriptor.PluginId, _ => new SidecarSession(descriptor, _dataRoot, PythonPath, _log));
        try
        {
            await session.EnsureStartedAsync(cancellationToken);
            return await session.CallAsync(method, args, descriptor.TimeoutMs, cancellationToken);
        }
        catch (TimeoutException)
        {
            // 超时的进程已经被 Kill，会话也一起丢掉，下一次调用重新拉起。
            if (_sessions.TryRemove(descriptor.PluginId, out var expired)) await expired.StopAsync();
            throw;
        }
        catch (SidecarProcessException ex) when (!ex.SessionAlive)
        {
            // 进程已经死了：丢掉这个会话，下次调用重新拉起。
            if (_sessions.TryRemove(descriptor.PluginId, out var dead)) await dead.StopAsync();
            throw;
        }
    }

    public async Task StopAsync(string pluginId)
    {
        var id = (pluginId ?? "").Trim();
        if (id.Length == 0) return;
        if (_sessions.TryRemove(id, out var session)) await session.StopAsync();
    }

    public async Task<SidecarStatusSnapshot> StatusAsync()
    {
        var snapshot = new SidecarStatusSnapshot
        {
            RuntimeAvailable = RuntimeAvailable,
            RuntimePath = PythonPath,
            IdleMinutes = (int)IdleTimeout.TotalMinutes,
        };
        if (RuntimeAvailable)
        {
            snapshot.RuntimeVersion = _runtimeVersion ??= await ProbeVersionAsync();
        }
        foreach (var session in _sessions.Values.OrderBy(s => s.PluginId, StringComparer.Ordinal))
        {
            snapshot.Sessions.Add(session.Snapshot());
        }
        return snapshot;
    }

    private async Task<string?> ProbeVersionAsync()
    {
        try
        {
            var psi = new ProcessStartInfo
            {
                FileName = PythonPath,
                UseShellExecute = false,
                CreateNoWindow = true,
                RedirectStandardOutput = true,
                RedirectStandardError = true,
                WorkingDirectory = Path.GetDirectoryName(PythonPath) ?? _runtimeDir,
            };
            psi.ArgumentList.Add("-I");
            psi.ArgumentList.Add("-B");
            psi.ArgumentList.Add("-c");
            psi.ArgumentList.Add("import sys;print(sys.version.split()[0])");

            using var process = Process.Start(psi);
            if (process is null) return null;
            var text = await process.StandardOutput.ReadToEndAsync();
            using var timeout = new CancellationTokenSource(3000);
            try { await process.WaitForExitAsync(timeout.Token); } catch (OperationCanceledException) { }
            return text.Trim();
        }
        catch
        {
            return null;
        }
    }

    private void SweepIdle()
    {
        if (_disposed) return;
        var now = DateTime.UtcNow;
        foreach (var session in _sessions.Values)
        {
            if (now - session.LastUsedUtc < IdleTimeout) continue;
            if (_sessions.TryRemove(session.PluginId, out var idle))
            {
                _log($"[sidecar] {session.PluginId} 空闲回收 pid={session.Pid}");
                _ = idle.StopAsync();
            }
        }
    }

    /// <summary>
    /// 解析插件的 sidecar 目录：优先 static/plugins/&lt;id&gt;（官方内置），
    /// 其次下载缓存 plugin-cache/&lt;id&gt;（外部 repo 插件在安装/更新时按固定 tag 落地）。
    /// </summary>
    public PluginSidecarDescriptor ResolveDescriptor(string pluginId)
    {
        var id = (pluginId ?? "").Trim();
        if (!PluginIdRegex.IsMatch(id))
            throw new InvalidOperationException($"插件 id 非法：{pluginId}");

        var staticPluginsRoot = Path.GetFullPath(Path.Combine(_staticRoot, "plugins"));
        var staticDir = Path.GetFullPath(Path.Combine(staticPluginsRoot, id));
        string dir;
        var fromStageCache = false;
        if (Directory.Exists(staticDir))
        {
            if (!staticDir.StartsWith(staticPluginsRoot + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase))
                throw new InvalidOperationException("插件目录越界");
            dir = staticDir;
        }
        else
        {
            var cacheRoot = Path.GetFullPath(_cacheRoot);
            var cacheDir = Path.GetFullPath(Path.Combine(cacheRoot, id));
            if (!cacheDir.StartsWith(cacheRoot + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase))
                throw new InvalidOperationException("插件目录越界");
            if (!Directory.Exists(cacheDir))
                throw new InvalidOperationException($"插件 {id} 不是目录形式，无法使用 sidecar");
            dir = cacheDir;
            fromStageCache = true;
        }

        var manifestPath = FindManifest(dir, id)
            ?? throw new InvalidOperationException($"插件 {id} 缺少 manifest，无法启动 sidecar");

        JsonObject manifest;
        try
        {
            manifest = JsonNode.Parse(File.ReadAllText(manifestPath)) as JsonObject
                ?? throw new InvalidOperationException("manifest 不是 JSON 对象");
        }
        catch (JsonException ex)
        {
            throw new InvalidOperationException($"manifest 解析失败：{ex.Message}");
        }

        var manifestId = manifest["id"]?.GetValue<string>()?.Trim();
        if (!string.IsNullOrEmpty(manifestId) && !string.Equals(manifestId, id, StringComparison.Ordinal))
            throw new InvalidOperationException($"manifest.id={manifestId} 与插件目录 {id} 不一致");

        if (manifest["sidecar"] is not JsonObject sidecar)
            throw new InvalidOperationException($"插件 {id} 没有声明 sidecar");
        var entry = sidecar["entry"]?.GetValue<string>()?.Trim() ?? "";
        if (entry.Length == 0) throw new InvalidOperationException("manifest.sidecar.entry 不能为空");
        if (Path.IsPathRooted(entry)) throw new InvalidOperationException("sidecar.entry 必须是插件目录内的相对路径");
        if (!entry.EndsWith(".py", StringComparison.OrdinalIgnoreCase))
            throw new InvalidOperationException("sidecar.entry 必须是 .py 脚本");

        var entryPath = Path.GetFullPath(Path.Combine(dir, entry.Replace('/', Path.DirectorySeparatorChar)));
        if (!entryPath.StartsWith(dir + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase))
            throw new InvalidOperationException("sidecar.entry 越出了插件目录");
        if (!File.Exists(entryPath))
            throw new InvalidOperationException($"sidecar 入口不存在：{entry}");

        if (fromStageCache)
            VerifyStageCacheTrust(dir, id, manifest);

        var timeout = DefaultTimeoutMs;
        if (sidecar["timeoutMs"] is JsonValue timeoutNode && timeoutNode.TryGetValue<int>(out var raw))
        {
            timeout = Math.Clamp(raw, 1000, MaxTimeoutMs);
        }

        return new PluginSidecarDescriptor
        {
            PluginId = id,
            PluginDir = dir,
            EntryPath = entryPath,
            TimeoutMs = timeout,
        };
    }

    /// <summary>
    /// sidecar 启动前复核：带信任标记的缓存必须重新通过凭证签名和逐文件哈希校验。
    /// 没有标记的是旧版本/未签发缓存，保持放行（与安装时“无凭证不阻断”一致）。
    /// </summary>
    private void VerifyStageCacheTrust(string pluginDir, string id, JsonObject manifest)
    {
        var markerPath = Path.Combine(pluginDir, TrustMarkerFile);
        if (!File.Exists(markerPath)) return;

        JsonObject? marker;
        try
        {
            marker = JsonNode.Parse(File.ReadAllText(markerPath)) as JsonObject;
        }
        catch (Exception ex)
        {
            throw new InvalidOperationException($"插件信任标记损坏：{ex.Message}");
        }

        if (marker?["verified"]?.GetValue<bool>() != true || marker["envelope"] is not JsonObject envelope)
            return;

        var source = marker["source"] as JsonObject;
        var expectedRepo = source?["repo"]?.GetValue<string>() ?? "";
        var expectedRef = source?["ref"]?.GetValue<string>() ?? "";
        var expectedPath = source?["path"]?.GetValue<string>() ?? "";
        var expectedVersion = manifest["version"]?.GetValue<string>()?.Trim() ?? "";

        var verification = PluginAttestationVerifier.VerifyEnvelope(
            envelope, expectedRepo, expectedRef, id, expectedVersion, expectedPath);
        if (!verification.Trusted)
        {
            _log($"[sidecar] {id} 启动前凭证校验拒绝：{verification.Reason}");
            throw new InvalidOperationException($"插件缓存凭证校验失败，拒绝启动 sidecar：{verification.Reason}");
        }

        // pluginDir 是 manifest 目录（stage 时已剥掉 GitHub 顶层目录和 path 前缀），
        // 这里用凭证里的仓库内 path 再剥一层，剩余相对路径直接对到缓存目录。
        var filesCheck = PluginAttestationVerifier.VerifyExtractedFiles(
            pluginDir, expectedPath, verification.Files, TrustMarkerFile);
        if (!filesCheck.Ok)
        {
            _log($"[sidecar] {id} 启动前文件哈希拒绝：{filesCheck.Reason}");
            throw new InvalidOperationException($"插件缓存文件已被改动，拒绝启动 sidecar：{filesCheck.Reason}");
        }

        _log($"[sidecar] {id} 启动前复核通过 files={verification.Files.Count}");
    }

    /// <summary>
    /// 把外部 repo 插件按固定 tag 下载到 plugin-cache/&lt;id&gt;/，供本地入口与 sidecar 使用。
    /// 只接受 GitHub owner/repo + 稳定 tag 形式的 ref；zip 只解压 manifest 所在目录及其子目录。
    /// </summary>
    public async Task<JsonObject> StageAsync(
        string pluginId,
        string repo,
        string reference,
        string path = "",
        string manifestFile = "plugin.manifest.json",
        JsonNode? attestation = null,
        JsonNode? snapshot = null,
        CancellationToken cancellationToken = default)
    {
        if (_disposed) throw new ObjectDisposedException(nameof(PluginSidecarService));
        var id = (pluginId ?? "").Trim();
        if (!PluginIdRegex.IsMatch(id)) throw new InvalidOperationException($"插件 id 非法：{pluginId}");
        var repoName = (repo ?? "").Trim().Trim('/');
        if (!RepoRegex.IsMatch(repoName)) throw new InvalidOperationException($"插件仓库非法：{repo}");
        var refName = (reference ?? "").Trim();
        if (refName.Length == 0 || refName is "." or ".." || !RefRegex.IsMatch(refName))
            throw new InvalidOperationException($"插件版本 tag 非法：{reference}");

        var relDir = NormalizeStagePath(path, allowEmpty: true);
        var manifestRel = NormalizeStagePath(manifestFile.Length == 0 ? "plugin.manifest.json" : manifestFile, allowEmpty: false);
        if (!manifestRel.EndsWith(".json", StringComparison.OrdinalIgnoreCase))
            throw new InvalidOperationException("manifest 必须是 .json 文件");

        var staticDir = Path.GetFullPath(Path.Combine(_staticRoot, "plugins", id));
        if (Directory.Exists(staticDir))
        {
            return new JsonObject
            {
                ["ok"] = true,
                ["id"] = id,
                ["builtin"] = true,
                ["skipped"] = true,
            };
        }

        var cacheRoot = Path.GetFullPath(_cacheRoot);
        Directory.CreateDirectory(cacheRoot);
        var stagingRoot = Path.GetFullPath(Path.Combine(cacheRoot, $".stage-{id}-{Guid.NewGuid():N}"));
        Directory.CreateDirectory(stagingRoot);

        try
        {
            using var archive = snapshot is JsonObject snapshotObject
                ? BuildSnapshotArchive(snapshotObject, repoName, refName, relDir)
                : new ZipArchive(new MemoryStream(await DownloadStageArchiveAsync(repoName, refName, cancellationToken), writable: false), ZipArchiveMode.Read);

            var wanted = relDir.Length > 0 ? $"{relDir}/{manifestRel}" : manifestRel;
            ZipArchiveEntry? manifestEntry = null;
            var manifestFullName = "";
            var bestPrefixLength = int.MaxValue;
            foreach (var entry in archive.Entries)
            {
                var full = NormalizeZipPath(entry.FullName);
                if (full.Length == 0 || full.EndsWith('/')) continue;
                string? prefix = null;
                if (full.Equals(wanted, StringComparison.Ordinal)) prefix = "";
                else if (full.EndsWith("/" + wanted, StringComparison.Ordinal)) prefix = full[..^(wanted.Length)];
                if (prefix is null) continue;
                if (prefix.Length < bestPrefixLength)
                {
                    bestPrefixLength = prefix.Length;
                    manifestEntry = entry;
                    manifestFullName = full;
                }
            }
            if (manifestEntry is null)
                throw new InvalidOperationException($"插件仓库 {repoName}@{refName} 中找不到 {wanted}");

            // manifest 所在目录就是插件根目录（保留尾部 /）
            var prefixLength = manifestFullName.Length - manifestRel.Length;
            var pluginPrefix = manifestFullName[..prefixLength];
            if (pluginPrefix.Length > 0 && !pluginPrefix.EndsWith('/'))
                throw new InvalidOperationException("插件 manifest 路径异常");

            JsonObject manifest;
            await using (var manifestStream = manifestEntry.Open())
            {
                var manifestBytes = await ReadLimitedAsync(manifestStream, 1024 * 1024, cancellationToken);
                try
                {
                    manifest = JsonNode.Parse(manifestBytes) as JsonObject
                        ?? throw new InvalidOperationException("插件 manifest 不是 JSON 对象");
                }
                catch (JsonException ex)
                {
                    throw new InvalidOperationException($"插件 manifest 解析失败：{ex.Message}");
                }
            }

            var manifestId = manifest["id"]?.GetValue<string>()?.Trim() ?? "";
            if (!string.Equals(manifestId, id, StringComparison.Ordinal))
                throw new InvalidOperationException($"插件仓库 manifest.id={manifestId} 与预期 id={id} 不一致");
            // 纯 JS 仓库插件没有 sidecar：stage 仍然负责下载、验签和本地化入口，
            // 只是不校验 Python 入口。sidecar 存在时入口必须在归档里。
            var hasSidecar = manifest["sidecar"] is JsonObject;
            string? sidecarRel = null;
            if (hasSidecar)
            {
                var sidecar = (JsonObject)manifest["sidecar"]!;
                var sidecarEntry = sidecar["entry"]?.GetValue<string>()?.Trim() ?? "";
                sidecarRel = NormalizeStagePath(sidecarEntry, allowEmpty: false);
                if (!sidecarRel.EndsWith(".py", StringComparison.OrdinalIgnoreCase))
                    throw new InvalidOperationException("sidecar.entry 必须是 .py 脚本");

                var sidecarFull = pluginPrefix + sidecarRel;
                var sidecarFound = archive.Entries.Any((entry) => NormalizeZipPath(entry.FullName).Equals(sidecarFull, StringComparison.Ordinal));
                if (!sidecarFound)
                    throw new InvalidOperationException($"sidecar 脚本不存在：{sidecarRel}");
            }

            long totalBytes = 0;
            var fileCount = 0;
            var extracted = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            foreach (var entry in archive.Entries)
            {
                var full = NormalizeZipPath(entry.FullName);
                if (full.Length == 0 || full.EndsWith('/')) continue;
                if (!full.StartsWith(pluginPrefix, StringComparison.Ordinal)) continue;
                var rel = full[pluginPrefix.Length..];
                var safeRel = NormalizeStagePath(rel, allowEmpty: false);
                if (((uint)entry.ExternalAttributes >> 16 & 0xF000) == 0xA000)
                    throw new InvalidOperationException($"插件仓库包含符号链接：{safeRel}");
                if (entry.Length < 0 || entry.Length > 8 * 1024 * 1024)
                    throw new InvalidOperationException($"插件文件过大：{safeRel}");
                fileCount += 1;
                if (fileCount > MaxStageFiles)
                    throw new InvalidOperationException($"插件文件数量超过上限 {MaxStageFiles}");
                totalBytes += entry.Length;
                if (totalBytes > MaxStageExtractedBytes)
                    throw new InvalidOperationException("插件解压后体积超过上限");

                var targetPath = Path.GetFullPath(Path.Combine(stagingRoot, safeRel.Replace('/', Path.DirectorySeparatorChar)));
                if (!targetPath.StartsWith(stagingRoot + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase))
                    throw new InvalidOperationException($"插件仓库包含越界路径：{safeRel}");
                Directory.CreateDirectory(Path.GetDirectoryName(targetPath)!);
                await using var input = entry.Open();
                await using var output = File.Create(targetPath);
                await CopyLimitedAsync(input, output, 8 * 1024 * 1024, cancellationToken);
                extracted.Add(safeRel);
            }

            if (!extracted.Contains(manifestRel))
                throw new InvalidOperationException($"解压后缺少 manifest：{manifestRel}");
            if (sidecarRel is not null && !extracted.Contains(sidecarRel))
                throw new InvalidOperationException($"解压后缺少 sidecar：{sidecarRel}");

            // 凭证强校验：调用方（前端）拿到 Worker 签发的 envelope 后随 stage 请求传入。
            // 验签或逐文件哈希失败时，压缩包内容绝不移动到正式缓存目录。
            // 完全没有凭证的旧链路仍允许安装，但在返回里标记 verified=false。
            JsonObject trustInfo;
            if (attestation is not null)
            {
                var expectedVersion = manifest["version"]?.GetValue<string>()?.Trim() ?? "";
                var verification = PluginAttestationVerifier.VerifyEnvelope(
                    attestation, repoName, refName, id, expectedVersion, relDir);
                if (!verification.Trusted)
                {
                    _log($"[sidecar] {id} 凭证校验拒绝：{verification.Reason}");
                    throw new InvalidOperationException($"插件凭证校验失败，已拒绝落盘：{verification.Reason}");
                }

                var filesCheck = PluginAttestationVerifier.VerifyExtractedFiles(
                    stagingRoot, relDir, verification.Files);
                if (!filesCheck.Ok)
                {
                    _log($"[sidecar] {id} 文件哈希拒绝：{filesCheck.Reason}");
                    throw new InvalidOperationException($"插件文件与签名不一致，已拒绝落盘：{filesCheck.Reason}");
                }

                trustInfo = new JsonObject
                {
                    ["verified"] = true,
                    ["tier"] = verification.Tier,
                    ["digest"] = verification.Digest,
                    ["files"] = verification.Files.Count,
                };

                // 落盘信任标记：sidecar 每次启动前据此重新验签和哈希，
                // 防止缓存目录在两次安装之间被同机进程改写。
                var trustMarker = new JsonObject
                {
                    ["version"] = 1,
                    ["verified"] = true,
                    ["source"] = new JsonObject
                    {
                        ["repo"] = repoName,
                        ["ref"] = refName,
                        ["path"] = relDir,
                    },
                    ["envelope"] = attestation!.DeepClone(),
                };
                await File.WriteAllTextAsync(
                    Path.Combine(stagingRoot, TrustMarkerFile),
                    trustMarker.ToJsonString(),
                    cancellationToken);
                _log($"[sidecar] {id} 凭证校验通过 tier={verification.Tier} files={verification.Files.Count}");
            }
            else
            {
                trustInfo = new JsonObject
                {
                    ["verified"] = false,
                    ["reason"] = "no_attestation",
                };
            }

            await StopAsync(id);
            var targetDir = Path.GetFullPath(Path.Combine(cacheRoot, id));
            if (!targetDir.StartsWith(cacheRoot + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase))
                throw new InvalidOperationException("插件缓存目录越界");
            if (Directory.Exists(targetDir)) Directory.Delete(targetDir, recursive: true);
            Directory.Move(stagingRoot, targetDir);
            var entryFile = (manifest["entry"]?.GetValue<string>() ?? "plugin.js")
                .Trim().Replace('\\', '/');
            while (entryFile.StartsWith("./", StringComparison.Ordinal)) entryFile = entryFile[2..];
            entryFile = entryFile.TrimStart('/');
            var manifestRelative = manifestFullName[pluginPrefix.Length..].Replace('\\', '/');
            _log($"[sidecar] {id} staged {repoName}@{refName} files={fileCount} bytes={totalBytes}");
            return new JsonObject
            {
                ["ok"] = true,
                ["id"] = id,
                ["builtin"] = false,
                ["ref"] = refName,
                ["repo"] = repoName,
                ["files"] = fileCount,
                ["bytes"] = totalBytes,
                ["dir"] = targetDir,
                ["urlPath"] = $"/plugin-cache/{Uri.EscapeDataString(id)}/",
                ["entryFile"] = entryFile,
                ["manifestFile"] = manifestRelative,
                ["trust"] = trustInfo,
            };
        }
        catch
        {
            try
            {
                if (Directory.Exists(stagingRoot)) Directory.Delete(stagingRoot, recursive: true);
            }
            catch { /* 清理失败不覆盖原始异常 */ }
            throw;
        }
    }

    private static string NormalizeStagePath(string raw, bool allowEmpty)
    {
        var text = (raw ?? "").Trim().Replace('\\', '/').Trim('/');
        if (text.Length == 0)
        {
            if (allowEmpty) return "";
            throw new InvalidOperationException("路径不能为空");
        }
        if (text.StartsWith('/') || text.Contains(':') || text.Contains('\\'))
            throw new InvalidOperationException($"必须是插件仓库内的相对路径：{raw}");
        var parts = text.Split('/');
        if (parts.Any((part) => part.Length == 0 || part == "." || part == ".."))
            throw new InvalidOperationException($"路径不能包含 . / .. 或空段：{raw}");
        return string.Join('/', parts);
    }

    private static string NormalizeZipPath(string raw)
    {
        var text = (raw ?? "").Replace('\\', '/').TrimStart('/');
        if (text.StartsWith('/') || text.Split('/').Any((part) => part == "..")) return "";
        return text;
    }

    private static async Task<byte[]> DownloadStageArchiveAsync(string repo, string reference, CancellationToken cancellationToken)
    {
        var baseUrl = Environment.GetEnvironmentVariable("OHMYDESK_PLUGIN_STAGE_BASE");
        if (string.IsNullOrWhiteSpace(baseUrl)) baseUrl = "https://codeload.github.com";
        var url = $"{baseUrl.TrimEnd('/')}/{repo}/zip/refs/tags/{Uri.EscapeDataString(reference)}";
        using var handler = new HttpClientHandler
        {
            AutomaticDecompression = DecompressionMethods.All,
            AllowAutoRedirect = true,
            UseProxy = true,
        };
        using var client = new HttpClient(handler) { Timeout = TimeSpan.FromSeconds(45) };
        using var response = await client.GetAsync(url, HttpCompletionOption.ResponseHeadersRead, cancellationToken);
        if (!response.IsSuccessStatusCode)
            throw new InvalidOperationException($"下载插件仓库失败：HTTP {(int)response.StatusCode}（{repo}@{reference}）");
        if (response.Content.Headers.ContentLength is long length && length > MaxStageArchiveBytes)
            throw new InvalidOperationException("插件仓库压缩包超过上限");
        await using var input = await response.Content.ReadAsStreamAsync(cancellationToken);
        using var output = new MemoryStream();
        await CopyLimitedAsync(input, output, MaxStageArchiveBytes, cancellationToken);
        return output.ToArray();
    }

    private static ZipArchive BuildSnapshotArchive(JsonObject snapshot, string repo, string reference, string path)
    {
        if (!string.Equals(snapshot["repo"]?.GetValue<string>(), repo, StringComparison.OrdinalIgnoreCase) ||
            !string.Equals(snapshot["ref"]?.GetValue<string>(), reference, StringComparison.Ordinal))
            throw new InvalidOperationException("Worker 插件快照与请求仓库或版本不匹配");
        var stream = new MemoryStream();
        using (var writer = new ZipArchive(stream, ZipArchiveMode.Create, leaveOpen: true))
        {
            if (snapshot["files"] is not JsonArray files) throw new InvalidOperationException("Worker 插件快照缺少 files");
            foreach (var file in files.OfType<JsonObject>())
            {
                var name = file["path"]?.GetValue<string>() ?? "";
                if (path.Length > 0 && name.StartsWith(path + "/", StringComparison.Ordinal)) name = name[(path.Length + 1)..];
                if (name.Length == 0 || name.StartsWith('/') || name.Contains('\\') || name.Split('/').Any(part => part is "" or "." or ".."))
                    throw new InvalidOperationException("Worker 插件快照包含非法文件路径");
                var content = file["text"]?.GetValue<string>() ?? "";
                var entry = writer.CreateEntry($"snapshot/{name}", CompressionLevel.Optimal);
                using var output = entry.Open();
                var bytes = System.Text.Encoding.UTF8.GetBytes(content);
                output.Write(bytes, 0, bytes.Length);
            }
        }
        stream.Position = 0;
        return new ZipArchive(stream, ZipArchiveMode.Read);
    }

    private static async Task<byte[]> ReadLimitedAsync(Stream input, long limit, CancellationToken cancellationToken)
    {
        using var output = new MemoryStream();
        await CopyLimitedAsync(input, output, limit, cancellationToken);
        return output.ToArray();
    }

    private static async Task CopyLimitedAsync(Stream input, Stream output, long limit, CancellationToken cancellationToken)
    {
        var buffer = new byte[81920];
        long total = 0;
        while (true)
        {
            var read = await input.ReadAsync(buffer.AsMemory(0, buffer.Length), cancellationToken);
            if (read <= 0) break;
            total += read;
            if (total > limit) throw new InvalidOperationException("插件内容超过大小上限");
            await output.WriteAsync(buffer.AsMemory(0, read), cancellationToken);
        }
    }

    private static string? FindManifest(string dir, string id)
    {
        var preferred = Path.Combine(dir, "plugin.manifest.json");
        if (File.Exists(preferred)) return preferred;
        var named = Path.Combine(dir, $"{id}.manifest.json");
        if (File.Exists(named)) return named;
        // 只认这两种名字：目录里堆着别人的 manifest（例如测试夹具目录）时必须拒绝，
        // 否则可以借别的插件的 sidecar 声明启动脚本。
        return null;
    }

    public void Dispose()
    {
        if (_disposed) return;
        _disposed = true;
        _idleTimer.Dispose();
        foreach (var session in _sessions.Values)
        {
            try { session.Dispose(); } catch { /* 退出阶段忽略 */ }
        }
        _sessions.Clear();
    }

    private sealed class SidecarSession : IDisposable
    {
        private readonly PluginSidecarDescriptor _descriptor;
        private readonly string _dataDir;
        private readonly string _tmpDir;
        private readonly string _pythonPath;
        private readonly Action<string> _log;
        private readonly ConcurrentDictionary<int, TaskCompletionSource<JsonNode?>> _pending = new();
        private readonly SemaphoreSlim _gate = new(1, 1);
        private readonly DateTime _startedUtc = DateTime.UtcNow;
        private SidecarProcess? _process;
        private System.Threading.Timer? _shutdownTimer;
        private int _nextId;
        private long _calls;
        private volatile bool _dead;
        private string? _lastError;
        private DateTime _lastUsedUtc = DateTime.UtcNow;

        public SidecarSession(PluginSidecarDescriptor descriptor, string dataRoot, string pythonPath, Action<string> log)
        {
            _descriptor = descriptor;
            _dataDir = Path.Combine(dataRoot, descriptor.PluginId);
            _tmpDir = Path.Combine(_dataDir, "tmp");
            _pythonPath = pythonPath;
            _log = log;
        }

        public string PluginId => _descriptor.PluginId;
        public int Pid => _process?.Pid ?? 0;
        public DateTime LastUsedUtc => _lastUsedUtc;

        public SidecarSessionStatus Snapshot() => new()
        {
            PluginId = PluginId,
            Pid = Pid,
            Alive = !_dead && _process is { HasExited: false },
            StartedAt = _startedUtc.ToString("o"),
            LastUsedAt = _lastUsedUtc.ToString("o"),
            Calls = Interlocked.Read(ref _calls),
            LastError = _lastError,
        };

        public async Task EnsureStartedAsync(CancellationToken cancellationToken)
        {
            if (_process is { HasExited: false } && !_dead) return;
            await _gate.WaitAsync(cancellationToken);
            try
            {
                if (_process is { HasExited: false } && !_dead) return;
                if (_dead) throw new SidecarProcessException("sidecar 上次调用失败，正在重启", false, true);

                Directory.CreateDirectory(_dataDir);
                Directory.CreateDirectory(_tmpDir);

                var python = _pythonPath;
                if (!File.Exists(python))
                    throw new InvalidOperationException("内置 Python 运行时缺失：请先执行 scripts/fetch-python-runtime.ps1");

                var psi = new ProcessStartInfo
                {
                    FileName = python,
                    WorkingDirectory = _descriptor.PluginDir,
                    UseShellExecute = false,
                    CreateNoWindow = true,
                    RedirectStandardInput = true,
                    RedirectStandardOutput = true,
                    RedirectStandardError = true,
                };
                psi.ArgumentList.Add("-I");
                psi.ArgumentList.Add("-B");
                psi.ArgumentList.Add(_descriptor.EntryPath);

                psi.Environment.Clear();
                psi.Environment["SYSTEMROOT"] = Environment.GetEnvironmentVariable("SYSTEMROOT") ?? @"C:\Windows";
                psi.Environment["WINDIR"] = Environment.GetEnvironmentVariable("WINDIR") ?? @"C:\Windows";
                psi.Environment["TEMP"] = _tmpDir;
                psi.Environment["TMP"] = _tmpDir;
                psi.Environment["PATH"] = Path.GetDirectoryName(python) + ";" + Environment.SystemDirectory;
                psi.Environment["PYTHONHOME"] = Path.GetDirectoryName(python);
                psi.Environment["PYTHONUTF8"] = "1";
                psi.Environment["PYTHONUNBUFFERED"] = "1";
                psi.Environment["PYTHONDONTWRITEBYTECODE"] = "1";
                psi.Environment["PYTHONNOUSERSITE"] = "1";
                psi.Environment["OHMYDESK_PLUGIN_ID"] = PluginId;
                psi.Environment["OHMYDESK_DATA_DIR"] = _dataDir;

                var process = Process.Start(psi)
                    ?? throw new InvalidOperationException("Python 进程启动失败");
                var job = JobObject.TryCreate(1024, 1536, 4);
                job?.Assign(process);

                _process = new SidecarProcess(this, process, job);
                _dead = false;
                _lastError = null;

                var init = await CallCoreAsync("init", new JsonObject
                {
                    ["pluginId"] = PluginId,
                    ["trust"] = "user",
                    ["dataDir"] = _dataDir,
                    ["tmpDir"] = _tmpDir,
                }, TimeSpan.FromSeconds(10), cancellationToken);
                _log($"[sidecar] {PluginId} 启动 pid={process.Id} init={init?.ToJsonString()}");
            }
            finally
            {
                _gate.Release();
            }
        }

        public async Task<JsonNode?> CallAsync(string method, JsonNode? args, int timeoutMs, CancellationToken cancellationToken)
        {
            _lastUsedUtc = DateTime.UtcNow;
            await _gate.WaitAsync(cancellationToken);
            try
            {
                if (_dead) throw new SidecarProcessException("sidecar 已退出", false, true);
                Interlocked.Increment(ref _calls);
                return await CallCoreAsync(method, args, TimeSpan.FromMilliseconds(timeoutMs), cancellationToken);
            }
            finally
            {
                _lastUsedUtc = DateTime.UtcNow;
                _gate.Release();
            }
        }

        private async Task<JsonNode?> CallCoreAsync(string method, JsonNode? args, TimeSpan timeout, CancellationToken cancellationToken)
        {
            var process = _process;
            if (process is null || process.HasExited) throw new SidecarProcessException("sidecar 未运行", false, true);

            var id = Interlocked.Increment(ref _nextId);
            var tcs = new TaskCompletionSource<JsonNode?>(TaskCreationOptions.RunContinuationsAsynchronously);
            _pending[id] = tcs;

            var message = new JsonObject
            {
                ["jsonrpc"] = "2.0",
                ["id"] = id,
                ["method"] = method,
                // JsonNode 只能有一个父节点，参数必须克隆后再挂进消息。
                ["params"] = args?.DeepClone() ?? new JsonObject(),
            };

            try
            {
                process.WriteFrame(message);
                using var timeoutSource = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
                timeoutSource.CancelAfter(timeout);
                return await tcs.Task.WaitAsync(timeoutSource.Token);
            }
            catch (OperationCanceledException) when (!cancellationToken.IsCancellationRequested)
            {
                _pending.TryRemove(id, out _);
                _lastError = $"{method} 超时 {timeout.TotalMilliseconds:F0}ms";
                Kill();
                throw new TimeoutException($"sidecar 调用 {method} 超时（{timeout.TotalSeconds:F0}s），进程已强制结束");
            }
            catch
            {
                _pending.TryRemove(id, out _);
                throw;
            }
        }

        internal void Dispatch(JsonNode? frame)
        {
            var id = frame?["id"]?.GetValue<int>() ?? -1;
            if (!_pending.TryRemove(id, out var tcs)) return;
            var error = frame?["error"];
            if (error is not null)
            {
                var text = error["message"]?.GetValue<string>() ?? "sidecar 调用失败";
                _lastError = text;
                tcs.TrySetException(new SidecarProcessException(text, true, false));
            }
            else
            {
                tcs.TrySetResult(frame?["result"]);
            }
        }

        internal void FailPending(string reason)
        {
            _dead = true;
            _lastError = reason;
            foreach (var (id, tcs) in _pending)
            {
                if (_pending.TryRemove(id, out _))
                    tcs.TrySetException(new SidecarProcessException(reason, false, true));
            }
        }

        internal void LogStderr(string line)
        {
            _log($"[sidecar:{PluginId}] {line}");
        }

        private void Kill()
        {
            var process = _process;
            if (process is null) return;
            try { process.Kill(); } catch { /* 已退出 */ }
        }

        public async Task StopAsync()
        {
            var process = _process;
            if (process is null) return;
            try
            {
                process.WriteFrame(new JsonObject { ["jsonrpc"] = "2.0", ["id"] = 0, ["method"] = "shutdown", ["params"] = new JsonObject() });
                _shutdownTimer = new System.Threading.Timer(_ => Kill(), null, 800, Timeout.Infinite);
                await process.WaitForExitAsync(TimeSpan.FromSeconds(2));
            }
            catch
            {
                Kill();
            }
            finally
            {
                _shutdownTimer?.Dispose();
                _shutdownTimer = null;
                process.Dispose();
                _process = null;
                _dead = true;
            }
        }

        public void Dispose()
        {
            try { Kill(); } catch { }
            _shutdownTimer?.Dispose();
            _process?.Dispose();
            _process = null;
            _gate.Dispose();
        }
    }

    private sealed class SidecarProcess
    {
        private readonly SidecarSession _session;
        private readonly Process _process;
        private readonly JobObject? _job;
        private readonly Stream _stdin;
        private readonly Stream _stdout;
        private readonly object _writeLock = new();
        private readonly Thread _readThread;
        private readonly Thread _stderrThread;

        public SidecarProcess(SidecarSession session, Process process, JobObject? job)
        {
            _session = session;
            _process = process;
            _job = job;
            _stdin = process.StandardInput.BaseStream;
            _stdout = process.StandardOutput.BaseStream;

            // 关键：管道读必须跑在专用线程上。之前 POC 用异步读 + 默认线程池，
            // 2 核机器上两个阻塞读就把 worker 线程占满，冷启动从 110ms 掉到 2s。
            _readThread = new Thread(ReadLoop) { IsBackground = true, Name = $"sidecar-{session.PluginId}-out" };
            _stderrThread = new Thread(StderrLoop) { IsBackground = true, Name = $"sidecar-{session.PluginId}-err" };
            _readThread.Start();
            _stderrThread.Start();

            _process.EnableRaisingEvents = true;
            _process.Exited += (_, _) => _session.FailPending($"sidecar 进程退出（code {SafeExitCode()}）");
        }

        public int Pid => _process.Id;

        public bool HasExited
        {
            get { try { return _process.HasExited; } catch { return true; } }
        }

        public void WriteFrame(JsonNode message)
        {
            var payload = Encoding.UTF8.GetBytes(message.ToJsonString(FrameJson));
            if (payload.Length <= 0 || payload.Length > MaxFrame)
                throw new InvalidOperationException($"帧过大：{payload.Length} 字节");

            var header = new byte[4];
            BinaryPrimitives.WriteInt32LittleEndian(header, payload.Length);
            lock (_writeLock)
            {
                _stdin.Write(header, 0, header.Length);
                _stdin.Write(payload, 0, payload.Length);
                _stdin.Flush();
            }
        }

        private void ReadLoop()
        {
            try
            {
                while (true)
                {
                    var header = new byte[4];
                    try
                    {
                        _stdout.ReadExactly(new Span<byte>(header, 0, 4));
                    }
                    catch (EndOfStreamException)
                    {
                        break;
                    }

                    var length = BinaryPrimitives.ReadInt32LittleEndian(header);
                    if (length <= 0 || length > MaxFrame)
                        throw new InvalidDataException($"非法帧长度：{length}");

                    var payload = new byte[length];
                    _stdout.ReadExactly(new Span<byte>(payload, 0, length));
                    var frame = JsonNode.Parse(payload);
                    _session.Dispatch(frame);
                }
                _session.FailPending("sidecar 输出流已关闭");
            }
            catch (Exception ex)
            {
                _session.FailPending($"sidecar 读线程失败：{ex.Message}");
            }
        }

        private void StderrLoop()
        {
            try
            {
                string? line;
                while ((line = _process.StandardError.ReadLine()) is not null)
                {
                    _session.LogStderr(line);
                }
            }
            catch
            {
                // 进程退出时管道关闭，忽略。
            }
        }

        private int SafeExitCode()
        {
            try { return _process.ExitCode; } catch { return -1; }
        }

        public async Task WaitForExitAsync(TimeSpan timeout)
        {
            using var cts = new CancellationTokenSource(timeout);
            try { await _process.WaitForExitAsync(cts.Token); }
            catch (OperationCanceledException) { /* 超时由调用方 kill */ }
        }

        public void Kill()
        {
            if (HasExited) return;
            try { _process.Kill(entireProcessTree: true); } catch { }
        }

        public void Dispose()
        {
            Kill();
            _job?.Dispose();
            _process.Dispose();
        }
    }

    /// <summary>Job Object：宿主退出时连子进程树一起收掉，避免残留 python.exe。</summary>
    private sealed class JobObject : IDisposable
    {
        private const uint JobObjectExtendedLimitInformation = 9;
        private const uint KillOnJobClose = 0x00002000;
        private const uint ProcessMemory = 0x00000100;
        private const uint JobMemory = 0x00000200;
        private const uint ActiveProcess = 0x00000008;

        private IntPtr _handle;
        private bool _assigned;

        private JobObject(IntPtr handle) => _handle = handle;

        public bool Assigned => _assigned;

        public static JobObject? TryCreate(int processMemoryMb, int jobMemoryMb, int activeProcessLimit)
        {
            var handle = CreateJobObject(IntPtr.Zero, null);
            if (handle == IntPtr.Zero) return null;

            var info = new JobObjectExtendedLimitInformationStruct
            {
                BasicLimitInformation = new JobObjectBasicLimitInformation
                {
                    LimitFlags = KillOnJobClose | ProcessMemory | JobMemory | ActiveProcess,
                    ActiveProcessLimit = (uint)activeProcessLimit,
                },
                ProcessMemoryLimit = (UIntPtr)(processMemoryMb * 1024L * 1024L),
                JobMemoryLimit = (UIntPtr)(jobMemoryMb * 1024L * 1024L),
            };

            var size = Marshal.SizeOf<JobObjectExtendedLimitInformationStruct>();
            var ptr = Marshal.AllocHGlobal(size);
            try
            {
                Marshal.StructureToPtr(info, ptr, false);
                if (!SetInformationJobObject(handle, JobObjectExtendedLimitInformation, ptr, (uint)size))
                {
                    CloseHandle(handle);
                    return null;
                }
            }
            finally
            {
                Marshal.FreeHGlobal(ptr);
            }

            return new JobObject(handle);
        }

        public void Assign(Process process)
        {
            if (_handle == IntPtr.Zero) return;
            _assigned = AssignProcessToJobObject(_handle, process.Handle);
        }

        public void Dispose()
        {
            if (_handle == IntPtr.Zero) return;
            CloseHandle(_handle);
            _handle = IntPtr.Zero;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct JobObjectBasicLimitInformation
        {
            public long PerProcessUserTimeLimit;
            public long PerJobUserTimeLimit;
            public uint LimitFlags;
            public UIntPtr MinimumWorkingSetSize;
            public UIntPtr MaximumWorkingSetSize;
            public uint ActiveProcessLimit;
            public UIntPtr Affinity;
            public uint PriorityClass;
            public uint SchedulingClass;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct IoCounters
        {
            public ulong ReadOperationCount;
            public ulong WriteOperationCount;
            public ulong OtherOperationCount;
            public ulong ReadTransferCount;
            public ulong WriteTransferCount;
            public ulong OtherTransferCount;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct JobObjectExtendedLimitInformationStruct
        {
            public JobObjectBasicLimitInformation BasicLimitInformation;
            public IoCounters IoInfo;
            public UIntPtr ProcessMemoryLimit;
            public UIntPtr JobMemoryLimit;
            public UIntPtr PeakProcessMemoryUsed;
            public UIntPtr PeakJobMemoryUsed;
        }

        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        private static extern IntPtr CreateJobObject(IntPtr lpJobAttributes, string? lpName);

        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern bool SetInformationJobObject(IntPtr hJob, uint jobObjectInfoClass, IntPtr lpJobObjectInfo, uint cbJobObjectInfoLength);

        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern bool AssignProcessToJobObject(IntPtr hJob, IntPtr hProcess);

        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern bool CloseHandle(IntPtr hObject);
    }
}

public sealed class SidecarProcessException : Exception
{
    public SidecarProcessException(string message, bool sessionAlive, bool fatal)
        : base(message)
    {
        SessionAlive = sessionAlive;
        Fatal = fatal;
    }

    /// <summary>这次失败之后进程是否还活着（false 表示需要重启）。</summary>
    public bool SessionAlive { get; }
    public bool Fatal { get; }
}
