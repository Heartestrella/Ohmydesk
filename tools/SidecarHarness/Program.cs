using System.Diagnostics;
using System.Text.Json.Nodes;
using Ohmydesk.Desktop.Native.Plugins;

// 用法：
//   SidecarHarness <staticRoot> [pluginId] [method] [jsonParams]
// 例：
//   SidecarHarness C:\repo\static peripheral-battery battery.scan {"includeSystem":true}

var staticRoot = args.ElementAtOrDefault(0) ?? Path.Combine(Environment.CurrentDirectory, "static");
var pluginId = args.ElementAtOrDefault(1) ?? "peripheral-battery";
var method = args.ElementAtOrDefault(2) ?? "battery.scan";
var json = args.ElementAtOrDefault(3) ?? "{}";

Console.WriteLine($"staticRoot = {staticRoot}");
Console.WriteLine($"python     = {Environment.GetEnvironmentVariable("OHMYDESK_PYTHON") ?? "(default)"}");

var log = new Action<string>(line => Console.WriteLine($"[log] {line}"));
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