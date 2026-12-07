using System.IO;
using System.Net;
using System.Security.Cryptography;
using System.Text.Json;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Server.Kestrel.Core;
using Microsoft.Extensions.FileProviders;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;
using Mypage.Desktop.Native;

namespace Mypage.Desktop.Hosting;

/// <summary>
/// 内嵌的本机能力服务。它不是原来的 Go companion 进程：
/// 它和桌面覆盖层在同一个 C# 进程里，只监听 loopback，供同源的 WebView2 页面调用。
/// </summary>
public sealed class NativeHostService : IDisposable
{
    public const string Version = "0.7.0-desktop";
    public const int DefaultPort = 17399;

    public static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web)
    {
        PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
        DictionaryKeyPolicy = JsonNamingPolicy.CamelCase,
        WriteIndented = false
    };

    private readonly ShortcutService _shortcuts = new();
    private WebApplication? _app;

    public string Token { get; private set; } = "";
    public int Port { get; private set; } = DefaultPort;
    public string BaseUrl => $"http://127.0.0.1:{Port}/";
    public string StaticRoot { get; private set; } = "";

    /// <summary>桌面注入的调试钩子：由 App 在窗口建好后接上，HTTP 线程里调用会自动切回 UI 线程。</summary>
    public Action<DesktopLayer>? RequestDesktopLayer { get; set; }
    public Func<DesktopLayer>? ReadDesktopLayer { get; set; }

    public async Task StartAsync(CancellationToken cancellationToken = default)
    {
        StaticRoot = ResolveStaticRoot();
        Token = LoadOrCreateToken();

        Exception? lastError = null;
        for (var port = DefaultPort; port < DefaultPort + 32; port++)
        {
            try
            {
                Port = port;
                _app = BuildApplication(port, StaticRoot);
                await _app.StartAsync(cancellationToken);
                return;
            }
            catch (Exception ex) when (ex is IOException or InvalidOperationException)
            {
                lastError = ex;
                _app?.DisposeAsync().AsTask().GetAwaiter().GetResult();
                _app = null;
            }
        }

        throw new InvalidOperationException(
            $"无法在 127.0.0.1:{DefaultPort}-{DefaultPort + 31} 启动内嵌服务。", lastError);
    }

    private WebApplication BuildApplication(int port, string staticRoot)
    {
        var builder = WebApplication.CreateBuilder(new WebApplicationOptions
        {
            ApplicationName = typeof(NativeHostService).Assembly.GetName().Name,
            ContentRootPath = AppContext.BaseDirectory
        });

        builder.Logging.ClearProviders();
        builder.Logging.AddDebug();
        builder.WebHost.UseKestrel(options =>
        {
            options.AddServerHeader = false;
            options.ListenLocalhost(port);
        });
        builder.Services.ConfigureHttpJsonOptions(options =>
        {
            options.SerializerOptions.PropertyNamingPolicy = JsonNamingPolicy.CamelCase;
            options.SerializerOptions.DictionaryKeyPolicy = JsonNamingPolicy.CamelCase;
        });

        var app = builder.Build();

        app.Use(async (context, next) =>
        {
            if (IsProtectedPath(context.Request.Path) && !IsAuthorized(context.Request))
            {
                context.Response.StatusCode = StatusCodes.Status401Unauthorized;
                context.Response.Headers.CacheControl = "no-store";
                await context.Response.WriteAsJsonAsync(new { error = "token required" }, Json);
                return;
            }

            if (context.Request.Path.StartsWithSegments("/api") ||
                context.Request.Path.StartsWithSegments("/health") ||
                context.Request.Path.StartsWithSegments("/sysinfo") ||
                context.Request.Path.StartsWithSegments("/shortcuts") ||
                context.Request.Path.StartsWithSegments("/clipboard") ||
                context.Request.Path.StartsWithSegments("/open-url") ||
                context.Request.Path.StartsWithSegments("/launch") ||
                context.Request.Path.StartsWithSegments("/desktop") ||
                context.Request.Path.StartsWithSegments("/ui"))
            {
                context.Response.Headers.CacheControl = "no-store";
            }

            await next();
        });

        var fileProvider = new PhysicalFileProvider(staticRoot);
        app.UseDefaultFiles(new DefaultFilesOptions { FileProvider = fileProvider });
        app.UseStaticFiles(new StaticFileOptions
        {
            FileProvider = fileProvider,
            ServeUnknownFileTypes = false
        });

        app.MapGet("/health", () => Results.Json(HealthPayload(), Json));

        // 调试用：看/切桌面注入层级。壁纸层=图标下，桌面层=图标上可点击，悬浮窗=旧的置顶覆盖。
        app.MapGet("/desktop/status", () =>
        {
            var layer = ReadDesktopLayer?.Invoke() ?? DesktopLayer.Floating;
            return Results.Json(new { ok = true, layer = layer.ToString().ToLowerInvariant() }, Json);
        });

        app.MapPost("/desktop/layer", async (HttpContext context) =>
        {
            var request = await context.Request.ReadFromJsonAsync<DesktopLayerRequest>(Json);
            var raw = request?.Layer?.Trim().ToLowerInvariant() ?? "";
            var layer = raw switch
            {
                "wallpaper" => DesktopLayer.Wallpaper,
                "desktop" => DesktopLayer.Desktop,
                "floating" => DesktopLayer.Floating,
                _ => (DesktopLayer?)null
            };

            if (layer is null)
                return Results.Json(new { error = "layer 只能是 wallpaper / desktop / floating" }, Json, statusCode: 400);

            try
            {
                RequestDesktopLayer?.Invoke(layer.Value);
                return Results.Json(new { ok = true, layer = layer.Value.ToString().ToLowerInvariant() }, Json);
            }
            catch (Exception ex)
            {
                return Results.Json(new { error = ex.Message }, Json, statusCode: 500);
            }
        });

        app.MapGet("/sysinfo", () => Results.Json(SystemInfoReader.Read(), Json));

        app.MapGet("/clipboard", () =>
        {
            var text = ClipboardReader.ReadText();
            return Results.Json(new { ok = true, text }, Json);
        });

        app.MapGet("/shortcuts", (HttpRequest request) =>
        {
            var refresh = request.Query["refresh"].ToString() == "1";
            var snapshot = _shortcuts.GetSnapshot(refresh);
            return Results.Json(snapshot, Json);
        });

        app.MapPost("/open-url", async (HttpContext context) =>
        {
            var request = await context.Request.ReadFromJsonAsync<OpenUrlRequest>(Json);
            var url = request?.Url?.Trim() ?? "";
            if (!ShellLauncher.IsHttpUrl(url))
                return Results.Json(new { error = "只允许 http(s) 链接" }, Json, statusCode: 400);

            try
            {
                ShellLauncher.OpenUrl(url);
                return Results.Json(new { ok = true, url }, Json);
            }
            catch (Exception ex)
            {
                return Results.Json(new { error = ex.Message }, Json, statusCode: 502);
            }
        });

        app.MapPost("/launch", async (HttpContext context) =>
        {
            var request = await context.Request.ReadFromJsonAsync<LaunchRequest>(Json);
            var id = request?.Id?.Trim() ?? "";
            if (string.IsNullOrEmpty(id))
                return Results.Json(new { error = "id required" }, Json, statusCode: 400);

            var item = _shortcuts.Find(id);
            if (item is null)
                return Results.Json(new { error = "shortcut not found" }, Json, statusCode: 404);

            try
            {
                ShellLauncher.Launch(item);
                return Results.Json(new { ok = true, id }, Json);
            }
            catch (Exception ex)
            {
                return Results.Json(new { error = ex.Message }, Json, statusCode: 500);
            }
        });

        // WebView2 没有“关闭 companion 小窗”这个概念，这里保留兼容空实现。
        app.MapPost("/ui", () => Results.Json(new { ok = true }, Json));

        app.MapGet("/api", (HttpContext context) =>
        {
            var op = (context.Request.Query["op"].ToString() ?? "").Trim().ToLowerInvariant();
            return op switch
            {
                "health" => ApiOk(op, HealthPayload()),
                "sysinfo" => ApiOk(op, SystemInfoReader.Read()),
                "shortcuts" => ApiOk(op, _shortcuts.GetSnapshot(context.Request.Query["refresh"].ToString() == "1")),
                "clipboard" => ApiOk(op, new { ok = true, text = ClipboardReader.ReadText() }),
                _ => ApiError(op, "unsupported op", StatusCodes.Status400BadRequest)
            };
        });

        app.MapPost("/api", async (HttpContext context) =>
        {
            var op = (context.Request.Query["op"].ToString() ?? "").Trim().ToLowerInvariant();
            if (op == "open-url")
            {
                var request = await context.Request.ReadFromJsonAsync<OpenUrlRequest>(Json);
                var url = request?.Url?.Trim() ?? "";
                if (!ShellLauncher.IsHttpUrl(url))
                    return Results.Json(new { error = "只允许 http(s) 链接" }, Json, statusCode: 400);
                try
                {
                    ShellLauncher.OpenUrl(url);
                    return Results.Json(new { ok = true, url }, Json);
                }
                catch (Exception ex)
                {
                    return Results.Json(new { error = ex.Message }, Json, statusCode: 502);
                }
            }

            return Results.Json(new { error = "unsupported op" }, Json, statusCode: 400);
        });

        return app;
    }

    private object HealthPayload() => new
    {
        ok = true,
        version = Version,
        count = _shortcuts.Count,
        error = "",
        media = true,
        mediaStatus = false,
        clipboard = true,
        sysinfo = true,
        ffmpeg = (object?)null,
        native = true
    };

    private static IResult ApiOk(string op, object data) =>
        Results.Json(new { ok = true, op, data }, Json);

    private static IResult ApiError(string op, string error, int statusCode) =>
        Results.Json(new { ok = false, op, error }, Json, statusCode: statusCode);

    private static bool IsProtectedPath(PathString path)
    {
        return path.StartsWithSegments("/api") ||
               path.StartsWithSegments("/sysinfo") ||
               path.StartsWithSegments("/shortcuts") ||
               path.StartsWithSegments("/clipboard") ||
               path.StartsWithSegments("/open-url") ||
               path.StartsWithSegments("/launch") ||
               path.StartsWithSegments("/desktop") ||
               path.StartsWithSegments("/ui");
    }

    private bool IsAuthorized(HttpRequest request)
    {
        var token = request.Query["token"].ToString();
        if (string.IsNullOrEmpty(token))
            token = request.Headers["X-Mypage-Token"].ToString();
        return string.Equals(token, Token, StringComparison.Ordinal);
    }

    public string BuildBootstrapScript(bool desktopOverlay)
    {
        var config = new
        {
            embedded = true,
            native = true,
            desktopOverlay,
            companionUrl = BaseUrl,
            token = Token,
            version = Version
        };
        return $"window.__MYPAGE_NATIVE__ = {JsonSerializer.Serialize(config, Json)};";
    }

    private static string ResolveStaticRoot()
    {
        var candidates = new[]
        {
            Path.Combine(AppContext.BaseDirectory, "static"),
            Path.GetFullPath(Path.Combine(AppContext.BaseDirectory, "..", "..", "..", "..", "static")),
            Path.GetFullPath(Path.Combine(AppContext.BaseDirectory, "..", "..", "..", "..", "..", "static"))
        };

        foreach (var candidate in candidates)
        {
            if (Directory.Exists(candidate) && File.Exists(Path.Combine(candidate, "index.html")))
                return candidate;
        }

        throw new DirectoryNotFoundException("找不到 static/ 目录；请确认发布目录包含 static/。");
    }

    private static string LoadOrCreateToken()
    {
        var dir = Path.Combine(
            Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
            "MypageDesktop");
        Directory.CreateDirectory(dir);
        var file = Path.Combine(dir, "token.txt");

        try
        {
            if (File.Exists(file))
            {
                var existing = File.ReadAllText(file).Trim();
                if (existing.Length >= 24) return existing;
            }
        }
        catch
        {
            // 读不到就重新生成，不阻塞启动。
        }

        var token = Convert.ToBase64String(RandomNumberGenerator.GetBytes(32))
            .Replace("+", "-")
            .Replace("/", "_")
            .TrimEnd('=');
        try { File.WriteAllText(file, token); } catch { }
        return token;
    }

    public void Dispose()
    {
        if (_app is null) return;
        try
        {
            _app.StopAsync(TimeSpan.FromSeconds(2)).GetAwaiter().GetResult();
        }
        catch
        {
            // 退出阶段忽略。
        }
        _app.DisposeAsync().AsTask().GetAwaiter().GetResult();
        _app = null;
    }

    private sealed record OpenUrlRequest(string? Url);
    private sealed record LaunchRequest(string? Id);
    private sealed record DesktopLayerRequest(string? Layer);
}
