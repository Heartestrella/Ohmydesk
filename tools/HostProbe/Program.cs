using System.Diagnostics;
using System.IO;
using System.Text.Json;
using Ohmydesk.Desktop.Hosting;

// 端到端：真实 NativeHostService + 真实路由 + 真实 Python sidecar，只是没有 WebView2。
var host = new NativeHostService();
await host.StartAsync();
Console.WriteLine($"static    = {host.StaticRoot}");
Console.WriteLine($"runtime   = {File.Exists(Path.Combine(AppContext.BaseDirectory, "runtime", "python", "python.exe"))}");

static string Post(NativeHostService host, string path, object payload)
    => host.Request("POST", path, JsonSerializer.Serialize(payload), null);

static void Show(string label, string raw)
{
    using var doc = JsonDocument.Parse(raw);
    var status = doc.RootElement.GetProperty("status").GetInt32();
    var body = doc.RootElement.GetProperty("body").GetString() ?? "";
    var preview = body.Length > 600 ? body[..600] + "…" : body;
    Console.WriteLine($"{label,-26} HTTP {status} {preview}");
}

Show("status(初始)", host.Request("GET", "/plugins/sidecar/status", null, null));

var watch = Stopwatch.StartNew();
Show("call battery.scan#1", Post(host, "/plugins/sidecar/call", new
{
    pluginId = "peripheral-battery",
    method = "battery.scan",
    @params = new { includeSystem = true },
}));
Console.WriteLine($"{"",-26} 耗时 {watch.ElapsedMilliseconds} ms");

watch.Restart();
Show("call battery.scan#2", Post(host, "/plugins/sidecar/call", new
{
    pluginId = "peripheral-battery",
    method = "battery.scan",
    @params = new { includeSystem = true },
}));
Console.WriteLine($"{"",-26} 耗时 {watch.ElapsedMilliseconds} ms");

Show("非法 pluginId", Post(host, "/plugins/sidecar/call", new
{
    pluginId = "../../windows",
    method = "battery.scan",
}));

Show("未声明 sidecar", Post(host, "/plugins/sidecar/call", new
{
    pluginId = "json",
    method = "battery.scan",
}));

Show("未知方法", Post(host, "/plugins/sidecar/call", new
{
    pluginId = "peripheral-battery",
    method = "no.such.method",
}));

Show("status(调用后)", host.Request("GET", "/plugins/sidecar/status", null, null));

Show("stop", Post(host, "/plugins/sidecar/stop", new { id = "peripheral-battery" }));

host.Dispose();
Console.WriteLine("disposed");