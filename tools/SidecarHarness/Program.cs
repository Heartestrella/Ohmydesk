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

if (args.ElementAtOrDefault(0) == "--stage")
{
    var stageRoot = args.ElementAtOrDefault(1) ?? Path.Combine(Environment.CurrentDirectory, "static");
    var stageId = args.ElementAtOrDefault(2) ?? "peripheral-battery";
    var stageRepo = args.ElementAtOrDefault(3) ?? "";
    var stageRef = args.ElementAtOrDefault(4) ?? "";
    using var stageService = new PluginSidecarService(stageRoot, log);
    var staged = await stageService.StageAsync(stageId, stageRepo, stageRef);
    Console.WriteLine($"staged     = {staged.ToJsonString()}");
    var stagedDescriptor = stageService.ResolveDescriptor(stageId);
    Console.WriteLine($"descriptor = {stagedDescriptor.PluginDir} :: {stagedDescriptor.EntryPath}");
    var ping = await stageService.CallAsync(stageId, "ping", null);
    Console.WriteLine($"ping       = {ping?.ToJsonString() ?? "(null)"}");
    return 0;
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