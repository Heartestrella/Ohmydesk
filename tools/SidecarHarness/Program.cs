using System.Diagnostics;
using System.Text.Json.Nodes;
using Ohmydesk.Desktop.Native.Plugins;

// 用法：
//   SidecarHarness <staticRoot> [pluginId] [method] [jsonParams]
// 例：
//   SidecarHarness C:\repo\static sidecar-slow ping "{}"
//   SidecarHarness --stage <staticRoot> peripheral-battery owner/repo v0.2.0
//
// 外部插件 sidecar 需先通过 --stage 模拟宿主按 tag 下载到本地插件缓存
// （可用 OHMYDESK_PLUGIN_STAGE_BASE 指向本地测试服务器）。

var log = new Action<string>(line => Console.WriteLine($"[log] {line}"));

if (args.ElementAtOrDefault(0) == "--verify-attest")
{
    // 只跑验签 + 磁盘文件比对，不下载、不启动 Python：
    //   SidecarHarness --verify-attest <envelope.json> <pluginDir>
    var envelopePath = args.ElementAtOrDefault(1) ?? "";
    var pluginDir = args.ElementAtOrDefault(2) ?? "";
    var raw = JsonNode.Parse(File.ReadAllText(envelopePath));
    var envelope = raw?["envelope"] ?? raw;
    var subject = envelope?["attestation"]?["subject"];
    var result = PluginAttestationVerifier.VerifyEnvelope(
        envelope,
        subject?["repo"]?.GetValue<string>() ?? "",
        subject?["ref"]?.GetValue<string>() ?? "",
        subject?["plugin_id"]?.GetValue<string>() ?? "",
        subject?["version"]?.GetValue<string>() ?? "",
        subject?["path"]?.GetValue<string>() ?? "");
    Console.WriteLine($"signature = trusted={result.Trusted} tier={result.Tier} reason={result.Reason}");
    if (!result.Trusted) return 1;

    var filesCheck = PluginAttestationVerifier.VerifyExtractedFiles(
        pluginDir, subject?["path"]?.GetValue<string>() ?? "", result.Files);
    Console.WriteLine($"files     = ok={filesCheck.Ok} reason={filesCheck.Reason}");
    Console.WriteLine($"digest    = {result.Digest} files={result.Files.Count}");
    return filesCheck.Ok ? 0 : 2;
}

if (args.ElementAtOrDefault(0) == "--resolve")
{
    // 只解析 sidecar 描述（含启动前缓存复核），不真正启动 Python：
    //   SidecarHarness --resolve <staticRoot> <pluginId>
    var resolveStaticRoot = args.ElementAtOrDefault(1) ?? Path.Combine(Environment.CurrentDirectory, "static");
    var resolveId = args.ElementAtOrDefault(2) ?? "peripheral-battery";
    using var resolveService = new PluginSidecarService(resolveStaticRoot, log);
    try
    {
        var descriptor = resolveService.ResolveDescriptor(resolveId);
        Console.WriteLine($"resolve = ok {descriptor.PluginDir} :: {descriptor.EntryPath}");
        return 0;
    }
    catch (Exception ex)
    {
        Console.WriteLine($"resolve = rejected: {ex.Message}");
        return 2;
    }
}

if (args.ElementAtOrDefault(0) == "--stage")
{
    var stageRoot = args.ElementAtOrDefault(1) ?? Path.Combine(Environment.CurrentDirectory, "static");
    var stageId = args.ElementAtOrDefault(2) ?? "peripheral-battery";
    var stageRepo = args.ElementAtOrDefault(3) ?? "";
    var stageRef = args.ElementAtOrDefault(4) ?? "";
    var envelopeFile = args.ElementAtOrDefault(5);
    JsonNode? envelope = null;
    if (!string.IsNullOrWhiteSpace(envelopeFile))
    {
        var raw = JsonNode.Parse(File.ReadAllText(envelopeFile));
        envelope = raw?["envelope"] ?? raw;
    }
    using var stageService = new PluginSidecarService(stageRoot, log);
    var staged = await stageService.StageAsync(stageId, stageRepo, stageRef, "", "plugin.manifest.json", envelope);
    Console.WriteLine($"staged     = {staged.ToJsonString()}");
    try
    {
        var stagedDescriptor = stageService.ResolveDescriptor(stageId);
        Console.WriteLine($"descriptor = {stagedDescriptor.PluginDir} :: {stagedDescriptor.EntryPath}");
        var ping = await stageService.CallAsync(stageId, "ping", null);
        Console.WriteLine($"ping       = {ping?.ToJsonString() ?? "(null)"}");
    }
    catch (Exception ex)
    {
        // stage/落盘校验已完成；Python 运行时缺失或 sidecar 自身启动失败不影响 stage 结论。
        Console.WriteLine($"runtime    = skipped/failed: {ex.Message}");
    }
    return 0;
}

if (args.ElementAtOrDefault(0) == "--stage-snapshot")
{
    // Stage real Worker snapshot JSON through the same verifier used by the desktop host:
    //   SidecarHarness --stage-snapshot <staticRoot> <pluginId> <owner/repo> <tag> <snapshot.json> <attestation.json>
    var stageRoot = args.ElementAtOrDefault(1) ?? Path.Combine(Environment.CurrentDirectory, "static");
    var stageId = args.ElementAtOrDefault(2) ?? "";
    var stageRepo = args.ElementAtOrDefault(3) ?? "";
    var stageRef = args.ElementAtOrDefault(4) ?? "";
    var snapshotPath = args.ElementAtOrDefault(5) ?? "";
    var envelopePath = args.ElementAtOrDefault(6) ?? "";
    var snapshot = JsonNode.Parse(File.ReadAllText(snapshotPath))
        ?? throw new InvalidOperationException("Worker snapshot JSON is empty");
    var rawEnvelope = JsonNode.Parse(File.ReadAllText(envelopePath));
    var envelope = rawEnvelope?["envelope"] ?? rawEnvelope;
    using var stageService = new PluginSidecarService(stageRoot, log);
    var staged = await stageService.StageAsync(stageId, stageRepo, stageRef, "", "plugin.manifest.json", envelope, snapshot);
    Console.WriteLine($"staged     = {staged.ToJsonString()}");
    return staged["trust"]?["verified"]?.GetValue<bool>() == true ? 0 : 2;
}

var staticRoot = args.ElementAtOrDefault(0) ?? Path.Combine(Environment.CurrentDirectory, "static");
var pluginId = args.ElementAtOrDefault(1) ?? "sidecar-slow";
var method = args.ElementAtOrDefault(2) ?? "ping";
var json = args.ElementAtOrDefault(3) ?? "{}";

Console.WriteLine($"staticRoot = {staticRoot}");
Console.WriteLine($"python     = {Environment.GetEnvironmentVariable("OHMYDESK_PYTHON") ?? "(default)"}");

using var service = new PluginSidecarService(staticRoot, log);

Console.WriteLine($"runtime    = {service.RuntimeAvailable} / {service.PythonPath}");

// 1. 目录与 manifest 校验：非法 id、越界入口、未声明 sidecar 都必须拒绝。
var guards = new (string Id, string Expect)[]
{
    ("../../windows", "id 非法"),
    ("../peripheral-battery", "id 非法"),
    ("not-exists", "不是目录"),
    ("bookmarks", "不是目录"),
    ("security-tests", "缺少 manifest"),
    ("sidecar-guard", "越出了插件目录"),
};

var guardPass = 0;
foreach (var (id, expect) in guards)
{
    try
    {
        service.ResolveDescriptor(id);
        Console.WriteLine($"guard {id,-24} FAILED（没有拒绝）");
    }
    catch (Exception ex)
    {
        var ok = ex.Message.Contains(expect, StringComparison.Ordinal);
        if (ok) guardPass++;
        Console.WriteLine($"guard {id,-24} {(ok ? "ok" : "FAILED")}：{ex.Message}");
    }
}
Console.WriteLine($"guards     = {guardPass}/{guards.Length}");

// 2. 正常调用两次：第一次冷启动，第二次应该命中进程内缓存。
var paramsNode = JsonNode.Parse(json);
var t0 = Stopwatch.StartNew();
var first = await service.CallAsync(pluginId, method, paramsNode);
Console.WriteLine($"call#1     = {t0.ElapsedMilliseconds} ms");
Console.WriteLine(first?.ToJsonString(new System.Text.Json.JsonSerializerOptions { WriteIndented = true }));

var t1 = Stopwatch.StartNew();
JsonNode? second = null;
try
{
    second = await service.CallAsync(pluginId, method, paramsNode);
    Console.WriteLine($"call#2     = {t1.ElapsedMilliseconds} ms");
    Console.WriteLine($"same       = {first?.ToJsonString() == second?.ToJsonString()}");
}
catch (Exception ex)
{
    Console.WriteLine($"call#2     = FAILED {ex}");
}

// 3. 未定义方法：应该拿到 JSON-RPC error，而不是把进程弄死。
try
{
    await service.CallAsync(pluginId, "no.such.method", null);
    Console.WriteLine("unknown    = FAILED（没有报错）");
}
catch (Exception ex)
{
    Console.WriteLine($"unknown    = ok：{ex.Message}");
}

// 4. 超时守卫：sidecar 卡死时必须被强杀，并且下一次调用能重新拉起。
var timeoutWatch = Stopwatch.StartNew();
try
{
    await service.CallAsync("sidecar-slow", "slow", null);
    Console.WriteLine("timeout    = FAILED（没有超时）");
}
catch (TimeoutException ex)
{
    Console.WriteLine($"timeout    = ok {timeoutWatch.ElapsedMilliseconds} ms：{ex.Message}");
}

var restartWatch = Stopwatch.StartNew();
try
{
    var ping = await service.CallAsync("sidecar-slow", "ping", null);
    Console.WriteLine($"restart    = ok {restartWatch.ElapsedMilliseconds} ms：{ping?.ToJsonString()}");
}
catch (Exception ex)
{
    Console.WriteLine($"restart    = FAILED：{ex.Message}");
}

// 5. 状态与回收
var status = await service.StatusAsync();
Console.WriteLine($"status     = runtime={status.RuntimeAvailable} version={status.RuntimeVersion} sessions={status.Sessions.Count}");
foreach (var session in status.Sessions)
{
    Console.WriteLine($"             {session.PluginId} pid={session.Pid} alive={session.Alive} calls={session.Calls} err={session.LastError}");
}

await service.StopAsync(pluginId);
await service.StopAsync("sidecar-slow");
Console.WriteLine("stopped    = ok");
return guardPass == guards.Length ? 0 : 1;
