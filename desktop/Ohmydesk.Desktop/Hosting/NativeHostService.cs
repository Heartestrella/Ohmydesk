using System.IO;
using System.Net;
using System.Net.Http;
using System.Security.Cryptography;
using System.Text.Json;
using System.Text.Json.Nodes;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.TestHost;
using Microsoft.Extensions.FileProviders;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;
using Ohmydesk.Desktop.Native;
using Ohmydesk.Desktop.Native.Arknights;
using Ohmydesk.Desktop.Native.Transcode;
using Ohmydesk.Desktop.Native.Lyrics;
using Ohmydesk.Desktop.Native.Media;
using Ohmydesk.Desktop.Native.Plugins;

namespace Ohmydesk.Desktop.Hosting;

/// <summary>
/// 内嵌的本机能力服务。它在桌面宿主自己的进程内运行，不监听任何端口：
/// WebView2 通过 host object 直接调用，WebResourceRequested 只负责二进制资源。
/// </summary>
public sealed class NativeHostService : IDisposable
{
    public static readonly string Version =
        typeof(NativeHostService).Assembly.GetName().Version is { } assemblyVersion
            ? $"{assemblyVersion.Major}.{assemblyVersion.Minor}.{assemblyVersion.Build}"
            : "0.8.0";

    public static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web)
    {
        PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
        DictionaryKeyPolicy = JsonNamingPolicy.CamelCase,
        WriteIndented = false
    };

    private readonly ShortcutService _shortcuts = new();
    private readonly MediaStatusService _media = new();
    private WallpaperLibrary _wallpapers = new();
    private ConvertService _convert = new();
    private ArknightsService _arknights = new();
    private PluginRegistry? _plugins;
    private PluginCatalogService? _catalog;
    private PluginSidecarService? _sidecar;
    private WallpaperSettingsService? _settings;
    private OhmydeskConfigStore? _configStore;
    private MediaSourcePolicy _mediaPolicy = MediaSourcePolicy.Default;
    private PausePolicy _autoPause = PausePolicy.Default;
    private WebApplication? _app;
    private HttpClient? _client;

    public string Token { get; private set; } = "";
    /// <summary>页面通过 WebView2 虚拟主机加载，不再占用 localhost 端口。</summary>
    public string BaseUrl => "https://ohmydesk.local/";
    public string StaticRoot { get; private set; } = "";
    public string ConfigRoot => _configStore?.Root ?? "";
    internal PausePolicy AutoPause => Volatile.Read(ref _autoPause);

    /// <summary>桌面注入的调试钩子：由 App 在窗口建好后接上，HTTP 线程里调用会自动切回 UI 线程。</summary>
    public Action<DesktopLayer>? RequestDesktopLayer { get; set; }
    public Func<DesktopLayer>? ReadDesktopLayer { get; set; }
    public Action? RequestOverlayReload { get; set; }
    public Action? RequestOverlayToggle { get; set; }
    public Action? RequestExit { get; set; }

    public async Task StartAsync(CancellationToken cancellationToken = default)
    {
        StaticRoot = ResolveStaticRoot();
        Token = LoadOrCreateToken();

        // TestServer 在进程内路由请求，不监听任何端口。页面通过 WebView2
        // 的虚拟主机加载静态资源，API 则由 host object 直接投递到这里。
        _app = BuildApplication(StaticRoot);
        await _app.StartAsync(cancellationToken);
        _client = _app.GetTestClient();
        _media.Start();
    }

    private WebApplication BuildApplication(string staticRoot)
    {
        var dataDir = Path.Combine(
            Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
            "OhmydeskDesktop");
        Directory.CreateDirectory(dataDir);

        _plugins ??= new PluginRegistry(Path.Combine(dataDir, "plugins.json"));
        _catalog ??= new PluginCatalogService(staticRoot);
        _sidecar ??= new PluginSidecarService(staticRoot, DesktopLog.Write);
        _settings ??= new WallpaperSettingsService(dataDir);
        _configStore ??= new OhmydeskConfigStore();
        var initialConfig = _configStore.Load();
        _mediaPolicy = MediaSourcePolicy.FromConfig(initialConfig);
        Volatile.Write(ref _autoPause, PausePolicy.FromConfig(initialConfig));

        var builder = WebApplication.CreateBuilder(new WebApplicationOptions
        {
            ApplicationName = typeof(NativeHostService).Assembly.GetName().Name,
            ContentRootPath = AppContext.BaseDirectory
        });

        builder.Logging.ClearProviders();
        builder.Logging.AddDebug();
        builder.WebHost.UseTestServer();
        builder.Services.ConfigureHttpJsonOptions(options =>
        {
            options.SerializerOptions.PropertyNamingPolicy = JsonNamingPolicy.CamelCase;
            options.SerializerOptions.DictionaryKeyPolicy = JsonNamingPolicy.CamelCase;
        });

        var app = builder.Build();

        app.Use(async (context, next) =>
        {
            if (IsProtectedPath(context.Request.Path) && !IsAuthorized(context.Request) &&
                !IsPublicStaticAsset(context.Request, staticRoot))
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
                context.Request.Path.StartsWithSegments("/config") ||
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
        // 前端是随程序分发的本地文件，改一行就要重启生效；
        // 让 WebView2 每次都回源，避免"改了 JS 但页面还是旧逻辑"。
        app.Use(async (context, next) =>
        {
            var path = context.Request.Path.Value ?? "";
            if (path.EndsWith(".html", StringComparison.OrdinalIgnoreCase) ||
                path.StartsWith("/js/", StringComparison.OrdinalIgnoreCase) ||
                path.StartsWith("/css/", StringComparison.OrdinalIgnoreCase))
            {
                context.Response.Headers.CacheControl = "no-cache, no-store, must-revalidate";
            }
            await next();
        });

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

        // 调试用：桌面图标矩形（命中测试给图标让路的依据）。
        app.MapGet("/desktop/icons", () => Results.Json(DesktopIcons.DebugSnapshot(), Json));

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

        // 壁纸层的 DWM 表面偶发失效（窗口还在、画面没了），重建窗口是唯一可靠的恢复手段。
        app.MapPost("/desktop/reload", () =>
        {
            if (RequestOverlayReload is null)
                return Results.Json(new { error = "reload 不可用" }, Json, statusCode: 503);

            try
            {
                RequestOverlayReload();
                return Results.Json(new { ok = true }, Json);
            }
            catch (Exception ex)
            {
                return Results.Json(new { error = ex.Message }, Json, statusCode: 500);
            }
        });

        app.MapPost("/desktop/toggle", () =>
        {
            if (RequestOverlayToggle is null)
                return Results.Json(new { error = "toggle 不可用" }, Json, statusCode: 503);

            try
            {
                RequestOverlayToggle();
                return Results.Json(new { ok = true }, Json);
            }
            catch (Exception ex)
            {
                return Results.Json(new { error = ex.Message }, Json, statusCode: 500);
            }
        });

        // 设置窗口的退出入口。先让响应回到客户端，再走正常的退出清理。
        app.MapPost("/app/exit", () =>
        {
            if (RequestExit is null)
                return Results.Json(new { error = "exit 不可用" }, Json, statusCode: 503);

            _ = Task.Run(async () =>
            {
                await Task.Delay(150);
                try { RequestExit(); } catch { }
            });

            return Results.Json(new { ok = true }, Json);
        });


        HttpProxyEndpoint.Map(app, Json);

        MapMediaEndpoints(app);
        MapConfigEndpoints(app);
        MapPluginEndpoints(app);
        MapSettingsEndpoints(app);
        MapWallpaperEndpoints(app);
        MapArknightsEndpoints(app);
        MapLyricsEndpoints(app);
        MapConvertEndpoints(app);

        // 页面侧的错误上报：WebView2 的 console 在托盘进程里看不见，只能自己把它捞出来。
        app.MapPost("/client-log", async (HttpContext context) =>
        {
            using var reader = new StreamReader(context.Request.Body);
            var body = await reader.ReadToEndAsync();
            if (body.Length > 4000) body = body[..4000];
            DesktopLog.Write("[client] " + body);
            return Results.Json(new { ok = true }, Json);
        });

        app.MapGet("/sysinfo", () => Results.Json(SystemInfoReader.Read(), Json));
        app.MapGet("/clipboard", () =>
        {
            var text = ClipboardReader.ReadText();
            return Results.Json(new { ok = true, text }, Json);
        });
        app.MapPost("/clipboard", async (HttpContext context) =>
        {
            using var reader = new StreamReader(context.Request.Body);
            var body = await reader.ReadToEndAsync();
            var text = body;
            try
            {
                var node = JsonNode.Parse(body);
                if (node?["text"] is JsonNode value) text = value.GetValue<string>();
            }
            catch (JsonException)
            {
                // 兼容直接发 text/plain 的调用方。
            }
            ClipboardWriter.SetText(text);
            return Results.Json(new { ok = true }, Json);
        });

        app.MapGet("/shortcuts", (HttpRequest request) =>
        {
            var refresh = request.Query["refresh"].ToString() == "1";
            try
            {
                var snapshot = _shortcuts.GetSnapshot(refresh);
                return Results.Json(snapshot, Json);
            }
            catch (Exception ex)
            {
                DesktopLog.Write($"/shortcuts 失败: {ex.GetType().Name} {ex.Message}");
                return Results.Json(new { error = ex.Message, items = Array.Empty<object>() }, Json, statusCode: 500);
            }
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

        app.MapGet("/api", async (HttpContext context) =>
        {
            var op = (context.Request.Query["op"].ToString() ?? "").Trim().ToLowerInvariant();
            switch (op)
            {
                case "health":
                    return ApiOk(op, HealthPayload());
                case "sysinfo":
                    return ApiOk(op, SystemInfoReader.Read());
                case "shortcuts":
                    return ApiOk(op, _shortcuts.GetSnapshot(context.Request.Query["refresh"].ToString() == "1"));
                case "clipboard":
                    return ApiOk(op, new { ok = true, text = ClipboardReader.ReadText() });
                case "media-status":
                    return ApiOk(op, BuildMediaStatus());
                case "lyrics":
                {
                    var query = context.Request.Query;
                    var title = (query["title"].ToString() ?? "").Trim();
                    if (title.Length == 0) title = (query["q"].ToString() ?? "").Trim();
                    var request = new LyricsService.Request(
                        title,
                        (query["artist"].ToString() ?? "").Trim(),
                        (query["album"].ToString() ?? "").Trim(),
                        double.TryParse(query["duration"].ToString(), out var duration) ? duration : 0,
                        (query["providers"].ToString() ?? "").Trim());
                    if (request.Title.Length == 0)
                        return ApiError(op, "title required", StatusCodes.Status400BadRequest);

                    var json = query["resolve"].ToString() == "1"
                        ? await LyricsService.ResolveAsync(request)
                        : await LyricsService.CandidatesAsync(request);
                    using var document = JsonDocument.Parse(json);
                    return ApiOk(op, document.RootElement.Clone());
                }
                case "wallpapers":
                    return ApiOk(op, BuildWallpaperSnapshot(context.Request.Query["refresh"].ToString() == "1"));
                default:
                    return ApiError(op, "unsupported op", StatusCodes.Status400BadRequest);
            }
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

    private void MapMediaEndpoints(WebApplication app)
    {
        app.MapGet("/media/status", () => Results.Json(BuildMediaStatus(), Json));

        app.MapGet("/media/cover", (HttpContext context) =>
        {
            var version = context.Request.Query["v"].ToString();
            var (data, type) = _media.Cover(version);
            if (data.Length == 0) return Results.NotFound();

            context.Response.Headers.CacheControl = "public, max-age=86400, immutable";
            return Results.File(data, type.Length == 0 ? "image/jpeg" : type);
        });

        // WebView2 的 WebResourceRequested 过滤器对带查询串的封面地址
        // 不稳定（会落到虚拟主机的 ERR_FILE_NOT_FOUND）。页面统一走
        // host object 取 base64，避免封面时有时无。
        app.MapGet("/media/cover-base64", (HttpContext context) =>
        {
            var version = context.Request.Query["v"].ToString();
            var (data, type) = _media.Cover(version);
            if (data.Length == 0)
                return Results.Json(new { ok = false }, Json);

            return Results.Json(new
            {
                ok = true,
                type = type.Length == 0 ? "image/jpeg" : type,
                data = Convert.ToBase64String(data)
            }, Json);
        });

        app.MapPost("/media", async (HttpContext context) =>
        {
            var request = await context.Request.ReadFromJsonAsync<MediaActionRequest>(Json);
            var action = (request?.Action ?? "").Trim().ToLowerInvariant();
            var target = (request?.App ?? "").Trim();
            if (target.Length > 512)
                return Results.Json(new { error = "app too long" }, Json, statusCode: 400);

            try
            {
                if (target.Length > 0)
                    MediaControl.SendActionForApp(action, target);
                else
                    MediaControl.SendAction(action);

                return Results.Json(new { ok = true, action }, Json);
            }
            catch (Exception ex)
            {
                return Results.Json(new { error = ex.Message }, Json, statusCode: 400);
            }
        });

        app.MapPost("/media/seek", async (HttpContext context) =>
        {
            var request = await context.Request.ReadFromJsonAsync<MediaSeekRequest>(Json);
            var seconds = request?.Seconds ?? -1;
            if (seconds < 0 || seconds > 86400)
                return Results.Json(new { error = "seconds out of range" }, Json, statusCode: 400);

            var target = (request?.App ?? "").Trim();
            if (target.Length > 512)
                return Results.Json(new { error = "app too long" }, Json, statusCode: 400);

            try
            {
                MediaControl.Seek(seconds, target);
                return Results.Json(new { ok = true, seconds }, Json);
            }
            catch (Exception ex)
            {
                return Results.Json(new { error = ex.Message }, Json, statusCode: 502);
            }
        });

        // 页面把本地壁纸/封面文件绝对路径交给这里代理，避免 WebView2 直接读 file://。
        string[] allowedExt = { ".webm", ".ogv", ".ogg", ".png", ".jpg", ".jpeg", ".gif", ".webp", ".avif", ".bmp", ".svg" };
        var contentTypes = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase)
        {
            [".webm"] = "video/webm",
            [".ogv"] = "video/ogg",
            [".ogg"] = "video/ogg",
            [".png"] = "image/png",
            [".jpg"] = "image/jpeg",
            [".jpeg"] = "image/jpeg",
            [".gif"] = "image/gif",
            [".webp"] = "image/webp",
            [".avif"] = "image/avif",
            [".bmp"] = "image/bmp",
            [".svg"] = "image/svg+xml"
        };

        app.MapGet("/media-file", (HttpContext context) =>
        {
            var raw = (context.Request.Query["path"].ToString() ?? "").Trim();
            if (raw.Length == 0 || raw.Length > 4096)
                return Results.Json(new { error = "path required" }, Json, statusCode: 400);
            if (!Path.IsPathFullyQualified(raw) || raw.StartsWith(@"\\"))
                return Results.Json(new { error = "absolute path required" }, Json, statusCode: 400);

            var ext = Path.GetExtension(raw);
            if (!allowedExt.Contains(ext, StringComparer.OrdinalIgnoreCase) ||
                !contentTypes.TryGetValue(ext, out var contentType))
                return Results.Json(new { error = "unsupported media type" }, Json, statusCode: 403);

            if (!File.Exists(raw))
                return Results.Json(new { error = "file not found" }, Json, statusCode: 404);

            context.Response.Headers.CacheControl = "no-store";
            return Results.File(raw, contentType, enableRangeProcessing: true);
        });
    }

    private void MapPluginEndpoints(WebApplication app)
    {
        app.MapGet("/plugins", () => Results.Json(_plugins!.Snapshot(), Json));

        app.MapPost("/plugins/sync", async (HttpContext context) =>
        {
            PluginSyncRequest? request;
            try
            {
                request = await context.Request.ReadFromJsonAsync<PluginSyncRequest>(Json);
            }
            catch (JsonException)
            {
                return Results.Json(new { ok = false, error = "bad json" }, Json, statusCode: 400);
            }

            try
            {
                var state = _plugins!.Sync(request?.Plugins ?? new List<InstalledPlugin>(),
                    request?.Authoritative ?? false);
                return Results.Json(state, Json);
            }
            catch (Exception ex)
            {
                return Results.Json(new { ok = false, error = ex.Message }, Json, statusCode: 500);
            }
        });

        app.MapPost("/plugins/toggle", async (HttpContext context) =>
        {
            var request = await context.Request.ReadFromJsonAsync<PluginToggleRequest>(Json);
            try
            {
                return Results.Json(_plugins!.SetEnabled((request?.Id ?? "").Trim(), request?.Enabled ?? false), Json);
            }
            catch (KeyNotFoundException ex)
            {
                return Results.Json(new { ok = false, error = ex.Message }, Json, statusCode: 404);
            }
        });

        app.MapPost("/plugins/delete", async (HttpContext context) =>
        {
            var request = await context.Request.ReadFromJsonAsync<PluginIdRequest>(Json);
            try
            {
                return Results.Json(_plugins!.Remove((request?.Id ?? "").Trim()), Json);
            }
            catch (KeyNotFoundException ex)
            {
                return Results.Json(new { ok = false, error = ex.Message }, Json, statusCode: 404);
            }
        });

        app.MapGet("/plugins/catalog", () => Results.Json(_catalog!.Load(), Json));

        app.MapPost("/plugins/install", async (HttpContext context) =>
        {
            var request = await context.Request.ReadFromJsonAsync<PluginIdRequest>(Json);
            var id = (request?.Id ?? "").Trim();
            var catalog = _catalog!.Load();
            if (!catalog.Ok)
                return Results.Json(new { ok = false, error = catalog.Error }, Json, statusCode: 400);

            var entry = catalog.Plugins.FirstOrDefault(p => p.Id == id);
            if (entry is null)
                return Results.Json(new { ok = false, error = $"插件不存在：{id}" }, Json, statusCode: 400);
            if (!entry.Installable)
                return Results.Json(new { ok = false, error = string.IsNullOrEmpty(entry.Note) ? "插件不可安装" : entry.Note },
                    Json, statusCode: 400);

            var state = _plugins!.Queue(new PendingPlugin
            {
                Id = entry.Id,
                Name = entry.Name,
                Version = entry.Version,
                Description = entry.Description,
                Source = entry.Source,
                Entry = entry.Entry,
                ManifestUrl = entry.ManifestUrl,
                Repo = entry.Repo,
                Icon = entry.Icon,
                Size = entry.Size,
                Tags = entry.Tags,
                Options = entry.Options,
                Official = entry.Official
            });
            return Results.Json(state, Json);
        });

        app.MapPost("/plugins/install/cancel", async (HttpContext context) =>
        {
            var request = await context.Request.ReadFromJsonAsync<PluginIdRequest>(Json);
            try
            {
                return Results.Json(_plugins!.CancelPending((request?.Id ?? "").Trim()), Json);
            }
            catch (KeyNotFoundException ex)
            {
                return Results.Json(new { ok = false, error = ex.Message }, Json, statusCode: 404);
            }
        });

        // 插件 Python sidecar：官方内置走 static/plugins/<id>，外部 repo 插件在安装/更新时
        // 由页面按固定 tag 调用 /plugins/sidecar/stage 落到本地 plugin-cache/<id>。
        app.MapPost("/plugins/sidecar/stage", async (HttpContext context) =>
        {
            PluginStageRequest? request;
            try
            {
                request = await context.Request.ReadFromJsonAsync<PluginStageRequest>(Json);
            }
            catch (JsonException)
            {
                return Results.Json(new { ok = false, error = "bad json" }, Json, statusCode: 400);
            }
            try
            {
                var result = await _sidecar!.StageAsync(
                    request?.Id ?? "",
                    request?.Repo ?? "",
                    request?.Ref ?? "",
                    request?.Path ?? "",
                    request?.Manifest ?? "plugin.manifest.json",
                    context.RequestAborted);
                return Results.Json(result, Json);
            }
            catch (Exception ex)
            {
                DesktopLog.Write($"[sidecar] stage {request?.Id} 失败: {ex.Message}");
                return Results.Json(new { ok = false, error = ex.Message }, Json, statusCode: 400);
            }
        });

        app.MapGet("/plugins/sidecar/status", async () =>
            Results.Json(await _sidecar!.StatusAsync(), Json));

        app.MapPost("/plugins/sidecar/call", async (HttpContext context) =>
        {
            SidecarCallRequest? request;
            try
            {
                request = await context.Request.ReadFromJsonAsync<SidecarCallRequest>(Json);
            }
            catch (JsonException)
            {
                return Results.Json(new { ok = false, error = "bad json" }, Json, statusCode: 400);
            }

            var pluginId = (request?.PluginId ?? "").Trim();
            var method = (request?.Method ?? "").Trim();
            if (pluginId.Length == 0 || method.Length == 0)
                return Results.Json(new { ok = false, error = "pluginId 和 method 必填" }, Json, statusCode: 400);

            try
            {
                var data = await _sidecar!.CallAsync(pluginId, method, request?.Params, context.RequestAborted);
                return Results.Json(new { ok = true, data }, Json);
            }
            catch (TimeoutException ex)
            {
                return Results.Json(new { ok = false, error = ex.Message }, Json, statusCode: 504);
            }
            catch (Exception ex)
            {
                DesktopLog.Write($"[sidecar] {pluginId}.{method} 失败: {ex.Message}");
                return Results.Json(new { ok = false, error = ex.Message }, Json, statusCode: 400);
            }
        });

        app.MapPost("/plugins/sidecar/stop", async (HttpContext context) =>
        {
            var request = await context.Request.ReadFromJsonAsync<PluginIdRequest>(Json);
            await _sidecar!.StopAsync((request?.Id ?? "").Trim());
            return Results.Json(new { ok = true }, Json);
        });
    }

    private void MapConfigEndpoints(WebApplication app)
    {
        app.MapGet("/config", () =>
        {
            var config = _configStore!.Load();
            return Results.Json(new
            {
                ok = true,
                root = _configStore.Root,
                main = "main.json",
                initialized = _configStore.HasStoredConfig,
                files = _configStore.ListFiles(),
                config
            }, Json);
        });

        app.MapPost("/config", async (HttpContext context) =>
        {
            try
            {
                var node = await JsonNode.ParseAsync(context.Request.Body);
                if (node is not JsonObject config)
                    return Results.Json(new { ok = false, error = "config 必须是 JSON 对象" }, Json, statusCode: 400);

                var saved = _configStore!.Save(config);
                _mediaPolicy = MediaSourcePolicy.FromConfig(config);
                Volatile.Write(ref _autoPause, PausePolicy.FromConfig(config));
                return Results.Json(new
                {
                    ok = true,
                    root = saved.Root,
                    main = "main.json",
                    files = saved.Files,
                    message = $"已保存到 {saved.Root}"
                }, Json);
            }
            catch (Exception ex)
            {
                DesktopLog.Write($"/config 保存失败: {ex.GetType().Name} {ex.Message}");
                return Results.Json(new { ok = false, error = ex.Message }, Json, statusCode: 500);
            }
        });

        app.MapPost("/config/reveal", () =>
        {
            try
            {
                System.Diagnostics.Process.Start(new System.Diagnostics.ProcessStartInfo
                {
                    FileName = "explorer.exe",
                    Arguments = $"\"{_configStore!.Root}\"",
                    UseShellExecute = true
                });
                return Results.Json(new { ok = true, root = _configStore.Root }, Json);
            }
            catch (Exception ex)
            {
                return Results.Json(new { ok = false, error = ex.Message }, Json, statusCode: 500);
            }
        });
    }

    private void MapSettingsEndpoints(WebApplication app)
    {
        app.MapGet("/settings", () =>
            Results.Json(new { ok = true, settings = _settings!.Read() }, Json));

        app.MapPost("/settings", async (HttpContext context) =>
        {
            // 以当前值为底再合并，允许只提交部分字段。
            var current = _settings!.Read();
            try
            {
                var bodyNode = await JsonNode.ParseAsync(context.Request.Body);
                if (bodyNode is not JsonObject body)
                    return Results.Json(new { ok = false, error = "bad json", settings = current }, Json, statusCode: 400);

                var currentNode = JsonSerializer.SerializeToNode(current, Json)?.AsObject() ?? new JsonObject();
                foreach (var (key, value) in body)
                    currentNode[key] = value?.DeepClone();

                var merged = currentNode.Deserialize<WallpaperSettings>(Json) ?? current;
                var saved = _settings.Save(merged);
                return Results.Json(new { ok = true, settings = saved, applied = true, message = "已保存" }, Json);
            }
            catch (Exception ex)
            {
                return Results.Json(new { ok = false, error = ex.Message, settings = current }, Json);
            }
        });

        // 页面也可以用 /icon/{id} 直接取 PNG，而不是把 base64 塞进 JSON。
        app.MapGet("/icon/{id}", (string id) =>
        {
            var item = _shortcuts.Find(id);
            var icon = item?.Icon ?? "";
            const string prefix = "data:image/png;base64,";
            if (!icon.StartsWith(prefix, StringComparison.Ordinal)) return Results.NotFound();

            try
            {
                var data = Convert.FromBase64String(icon[prefix.Length..]);
                return Results.File(data, "image/png");
            }
            catch (FormatException)
            {
                return Results.NotFound();
            }
        });
    }

    private WallpaperSnapshot BuildWallpaperSnapshot(bool refresh)
    {
        var snapshot = _wallpapers.Get(refresh);
        foreach (var item in snapshot.Items)
        {
            if (item.PreviewPath.Length > 0)
                item.CoverUrl = $"{BaseUrl}wallpaper-cover?token={Uri.EscapeDataString(Token)}&id={Uri.EscapeDataString(item.Id)}";
            if (item.MediaPath.Length > 0)
                item.MediaUrl = $"{BaseUrl}wallpaper-media?token={Uri.EscapeDataString(Token)}&id={Uri.EscapeDataString(item.Id)}";
        }

        return snapshot;
    }

    private MediaStatusInfo BuildMediaStatus()
    {
        var status = _mediaPolicy.Apply(_media.Snapshot());
        string Url(string version) =>
            version.Length == 0
                ? ""
                : $"{BaseUrl}media/cover?token={Uri.EscapeDataString(Token)}&v={Uri.EscapeDataString(version)}";

        status.Thumbnail = Url(_media.CoverVersion(status.Source ?? ""));
        if (status.Sessions != null)
        {
            foreach (var session in status.Sessions)
                session.Cover = Url(_media.CoverVersion(session.App));
        }

        return status;
    }

    private void MapWallpaperEndpoints(WebApplication app)
    {
        app.MapGet("/wallpapers", (HttpContext context) =>
        {
            var refresh = context.Request.Query["refresh"].ToString() == "1";
            return Results.Json(BuildWallpaperSnapshot(refresh), Json);
        });

        IResult ServeAsset(HttpContext context, bool media)
        {
            var item = _wallpapers.Find(context.Request.Query["id"].ToString());
            if (item is null) return Results.NotFound();

            var path = media ? item.MediaPath : item.PreviewPath;
            if (path.Length == 0 || !File.Exists(path)) return Results.NotFound();
            if (!media && !IsWithin(item.ProjectDir, path)) return Results.NotFound();

            var ext = Path.GetExtension(path).ToLowerInvariant();
            var contentType = ext switch
            {
                ".webm" => "video/webm",
                ".ogv" or ".ogg" => "video/ogg",
                ".mp4" or ".m4v" => "video/mp4",
                ".png" => "image/png",
                ".jpg" or ".jpeg" => "image/jpeg",
                ".gif" => "image/gif",
                ".webp" => "image/webp",
                ".avif" => "image/avif",
                ".bmp" => "image/bmp",
                _ => "application/octet-stream"
            };

            context.Response.Headers.CacheControl = "private, max-age=600";
            return Results.File(path, contentType, enableRangeProcessing: true);
        }

        app.MapGet("/wallpaper-cover", (HttpContext context) => ServeAsset(context, false));
        app.MapGet("/wallpaper-media", (HttpContext context) => ServeAsset(context, true));

        // Scene 壁纸没法嵌进 Web 页，只能交给已安装的 Wallpaper Engine 打开。
        app.MapPost("/wallpaper-open", (HttpContext context) =>
        {
            var id = context.Request.Query["id"].ToString().Trim();
            var item = _wallpapers.Find(id);
            if (item is null)
                return Results.Json(new { error = "壁纸不存在或列表已刷新" }, Json, statusCode: 404);
            if (!string.Equals(item.Type, "scene", StringComparison.OrdinalIgnoreCase))
                return Results.Json(new { error = "只有 Scene 壁纸需要交给 Wallpaper Engine 打开" }, Json, statusCode: 400);

            var project = Path.Combine(item.ProjectDir, "project.json");
            if (!File.Exists(project))
                return Results.Json(new { error = "Scene 项目的 project.json 不存在" }, Json, statusCode: 404);

            var exe = FindWallpaperEngineExe(item.ProjectDir);
            if (exe is null)
                return Results.Json(new { error = "没有找到 wallpaper64.exe，请确认 Wallpaper Engine 已安装" }, Json, statusCode: 404);

            try
            {
                var psi = new System.Diagnostics.ProcessStartInfo(exe)
                {
                    UseShellExecute = false,
                    CreateNoWindow = true
                };
                foreach (var arg in new[] { "-control", "openWallpaper", "-file", project }) psi.ArgumentList.Add(arg);
                System.Diagnostics.Process.Start(psi);
                return Results.Json(new { ok = true, id, engine = exe }, Json);
            }
            catch (Exception ex)
            {
                return Results.Json(new { error = "启动 Wallpaper Engine 失败：" + ex.Message }, Json, statusCode: 500);
            }
        });
    }

    private static bool IsWithin(string baseDir, string target)
    {
        var rel = Path.GetRelativePath(baseDir, target);
        return rel != ".." && !rel.StartsWith(".." + Path.DirectorySeparatorChar, StringComparison.Ordinal);
    }

    private static string? FindWallpaperEngineExe(string projectDir)
    {
        string[] names = { "wallpaper64.exe", "wallpaper32.exe" };

        static string? Check(string dir, string[] names)
        {
            foreach (var name in names)
            {
                var path = Path.Combine(dir, name);
                if (File.Exists(path)) return path;
            }
            return null;
        }

        var current = Path.GetFullPath(projectDir);
        while (true)
        {
            var exe = Check(current, names);
            if (exe != null) return exe;

            if (string.Equals(Path.GetFileName(current), "steamapps", StringComparison.OrdinalIgnoreCase))
            {
                exe = Check(Path.Combine(current, "common", "wallpaper_engine"), names);
                if (exe != null) return exe;
            }

            var parent = Path.GetDirectoryName(current);
            if (parent is null || parent == current) break;
            current = parent;
        }

        return null;
    }

    private object HealthPayload() => new
    {
        ok = true,
        version = Version,
        count = _shortcuts.Count,
        error = "",
        media = true,
        mediaStatus = _media.IsRunning,
        clipboard = true,
        sysinfo = true,
        ffmpeg = ConvertService.ExistingFfmpeg(),
        native = true
    };

    private static IResult ApiOk(string op, object data) =>
        Results.Json(new { ok = true, op, data }, Json);

    private static IResult ApiError(string op, string error, int statusCode) =>
        Results.Json(new { ok = false, op, error }, Json, statusCode: statusCode);

    private void MapArknightsEndpoints(WebApplication app)
    {
        // 插件专用代理：长期票换短票 + 签名查询 + 签到。语义对齐 Go companion 的 /arknights。
        app.MapMethods("/arknights", new[] { "GET", "POST" }, async (HttpContext context) =>
        {
            string credential;
            string role;
            string action;

            if (HttpMethods.IsPost(context.Request.Method))
            {
                // 16KB 上限：凭证 + 角色提示够用了，别让外部把内存打满。
                using var reader = new StreamReader(context.Request.Body, System.Text.Encoding.UTF8);
                var body = await reader.ReadToEndAsync(context.RequestAborted);
                if (body.Length > 16 * 1024)
                    return Results.Json(new { ok = false, error = "request too large" }, Json, statusCode: 413);

                JsonObject? payload;
                try
                {
                    payload = JsonNode.Parse(body) as JsonObject;
                }
                catch (JsonException)
                {
                    return Results.Json(new { ok = false, error = "invalid JSON" }, Json, statusCode: 400);
                }

                credential = payload?["credential"]?.ToString() ?? "";
                role = payload?["role"]?.ToString() ?? "";
                action = payload?["action"]?.ToString() ?? "";
            }
            else
            {
                credential = context.Request.Query["credential"].ToString();
                role = context.Request.Query["role"].ToString();
                action = context.Request.Query["action"].ToString();
            }

            if (string.IsNullOrWhiteSpace(credential))
                return Results.Json(new { ok = false, error = "缺少森空岛凭证" }, Json, statusCode: 400);

            try
            {
                var result = await _arknights.QueryAsync(
                    new ArknightsService.Input(credential, role, action.Trim()), context.RequestAborted);
                return Results.Json(result, Json);
            }
            catch (Exception ex) when (ex is InvalidOperationException or HttpRequestException or TaskCanceledException)
            {
                DesktopLog.Write($"/arknights 失败: {ex.GetType().Name} {ex.Message}");
                // 上游明确返回 401/403 时不要把“凭证过期”伪装成 502。
                var statusCode = ex is HttpRequestException &&
                    (ex.Message.Contains("HTTP 401") || ex.Message.Contains("HTTP 403"))
                    ? StatusCodes.Status401Unauthorized
                    : StatusCodes.Status502BadGateway;
                return Results.Json(new { ok = false, error = ex.Message }, Json, statusCode: statusCode);
            }
        });
    }

    private static void MapLyricsEndpoints(WebApplication app)
    {
        // 歌词代理：resolve=1 走聚合（插件 0.5.11+），否则返回候选数组（旧契约）。
        app.MapGet("/lyrics", async (HttpContext context) =>
        {
            var query = context.Request.Query;
            var title = (query["title"].ToString() ?? "").Trim();
            if (title.Length == 0) title = (query["q"].ToString() ?? "").Trim();
            var request = new LyricsService.Request(
                title,
                (query["artist"].ToString() ?? "").Trim(),
                (query["album"].ToString() ?? "").Trim(),
                double.TryParse(query["duration"].ToString(), out var duration) ? duration : 0,
                (query["providers"].ToString() ?? "").Trim());
            if (request.Title.Length == 0 && (query["q"].ToString() ?? "").Trim().Length == 0)
            {
                context.Response.Headers.CacheControl = "no-store";
                return Results.Json(new { error = "title required" }, Json, statusCode: 400);
            }
            context.Response.Headers.CacheControl = "no-store";
            var resolve = query["resolve"].ToString() == "1";
            var json = resolve
                ? await LyricsService.ResolveAsync(request)
                : await LyricsService.CandidatesAsync(request);
            return Results.Content(json, "application/json; charset=utf-8");
        });
    }

    private void MapConvertEndpoints(WebApplication app)
    {
        // 浏览器上传 → ffmpeg 任务，语义对齐 companion 的 /convert 系列。
        app.MapPost("/convert", async (HttpContext context) =>
        {
            context.Response.Headers.CacheControl = "no-store";
            if (!context.Request.HasFormContentType)
                return Results.Json(new { error = "需要 multipart/form-data 上传" }, Json, statusCode: 400);

            var form = await context.Request.ReadFormAsync();
            var file = form.Files.GetFile("file");
            if (file is null || file.Length == 0)
                return Results.Json(new { error = "缺少 file 上传字段" }, Json, statusCode: 400);
            var format = ConvertService.FindFormat(form["format"].ToString());
            if (format is null)
                return Results.Json(new { error = "不支持的目标格式：" + form["format"] }, Json, statusCode: 400);

            var crf = int.TryParse(form["crf"].ToString(), out var parsedCrf) ? parsedCrf : 0;
            var useGpu = form["gpu"].ToString() != "0";

            var job = _convert.CreateUpload(file.FileName, format.Ext);
            var input = _convert.InputPath(job) + (Path.GetExtension(file.FileName) is { Length: > 1 and < 12 } ext ? ext : ".bin");
            await using (var stream = File.Create(input))
                await file.CopyToAsync(stream);

            _ = Task.Run(() => _convert.RunAsync(job, input, crf, useGpu));
            return Results.Json(new { id = job.Id, state = "running", job = "/convert/status?id=" + job.Id }, Json, statusCode: 202);
        });

        app.MapGet("/convert/status", (HttpContext context) =>
        {
            context.Response.Headers.CacheControl = "no-store";
            var job = _convert.Get(context.Request.Query["id"].ToString());
            return job is null
                ? Results.Json(new { error = "转换任务不存在或已过期" }, Json, statusCode: 404)
                : Results.Json(job.Snapshot(), Json);
        });

        app.MapGet("/convert/file", (HttpContext context) =>
        {
            context.Response.Headers.CacheControl = "no-store";
            var job = _convert.Get(context.Request.Query["id"].ToString());
            if (job is null) return Results.Json(new { error = "转换任务不存在或已过期" }, Json, statusCode: 404);
            var (state, output, inputName, format) = job.Peek();
            if (state != "done") return Results.Json(new { error = "转换尚未完成" }, Json, statusCode: 409);
            if (!File.Exists(output)) return Results.Json(new { error = "输出文件不存在" }, Json, statusCode: 404);
            var name = Path.GetFileNameWithoutExtension(inputName) + "." + format;
            var contentType = format switch
            {
                "webm" => "video/webm",
                "mp4" => "video/mp4",
                "gif" => "image/gif",
                "mp3" => "audio/mpeg",
                "wav" => "audio/wav",
                "png" => "image/png",
                "jpg" => "image/jpeg",
                _ => "application/octet-stream",
            };
            return Results.File(output, contentType, name, enableRangeProcessing: true);
        });

        // 壁纸库自动转码：把视频源转成 ohmydesk_output.webm，供 /wallpaper-media 播放。
        app.MapPost("/wallpaper-convert", (HttpContext context) =>
        {
            context.Response.Headers.CacheControl = "no-store";
            var id = context.Request.Query["id"].ToString();
            var item = _wallpapers.Find(id);
            if (item is null) return Results.Json(new { error = "壁纸不存在" }, Json, statusCode: 404);

            var output = Path.Combine(item.ProjectDir, "ohmydesk_output.webm");
            if (item.Converted && File.Exists(output))
                return Results.Json(new { id = "", state = "done", mediaUrl = WallpaperMediaUrl(item.Id) }, Json);

            var source = item.MediaPath.Length > 0 ? item.MediaPath : item.SourcePath;
            if (source.Length == 0 || !File.Exists(source))
                return Results.Json(new { error = "这个壁纸没有可转码的视频源" }, Json, statusCode: 400);

            var job = _convert.CreateWallpaperJob(id, Path.GetFileName(source), output);
            _ = Task.Run(() => _convert.RunAsync(job, source, 32, false));
            return Results.Json(new { id = job.Id, state = "running", job = "/wallpaper-convert/status?id=" + job.Id }, Json, statusCode: 202);
        });

        app.MapGet("/wallpaper-convert/status", (HttpContext context) =>
        {
            context.Response.Headers.CacheControl = "no-store";
            var job = _convert.Get(context.Request.Query["id"].ToString());
            if (job is null) return Results.Json(new { error = "转换任务不存在或已过期" }, Json, statusCode: 404);
            var snapshot = job.Snapshot();
            if (snapshot["state"] as string == "done" && job.WallpaperId is { Length: > 0 } wallpaperId)
            {
                BuildWallpaperSnapshot(true); // 刷新缓存，让 /wallpaper-media 立刻能拿到新文件
                snapshot["mediaUrl"] = WallpaperMediaUrl(wallpaperId);
            }
            return Results.Json(snapshot, Json);
        });
    }

    private string WallpaperMediaUrl(string id) =>
        $"{BaseUrl}wallpaper-media?token={Uri.EscapeDataString(Token)}&id={Uri.EscapeDataString(id)}";

    private static bool IsProtectedPath(PathString path)
    {
        return path.StartsWithSegments("/api") ||
               path.StartsWithSegments("/http") ||
               path.StartsWithSegments("/sysinfo") ||
               path.StartsWithSegments("/shortcuts") ||
               path.StartsWithSegments("/media") ||
               path.StartsWithSegments("/plugins") ||
               path.StartsWithSegments("/settings") ||
               path.StartsWithSegments("/config") ||
               path.StartsWithSegments("/wallpaper") ||
               path.StartsWithSegments("/arknights") ||
               path.StartsWithSegments("/lyrics") ||
               path.StartsWithSegments("/convert") ||
               path.StartsWithSegments("/icon") ||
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
            token = request.Headers["X-Ohmydesk-Token"].ToString();
        return string.Equals(token, Token, StringComparison.Ordinal);
    }

    /// <summary>
    /// 插件清单（/plugins/xxx.manifest.json）和插件脚本是前端用普通 fetch/script 加载的，
    /// 带不上 token；这些只是静态文件，读它们不产生副作用，所以放行 GET/HEAD。
    /// 写操作（安装/启停/删除）仍然要求 token。
    /// </summary>
    private static bool IsPublicStaticAsset(HttpRequest request, string staticRoot)
    {
        if (!HttpMethods.IsGet(request.Method) && !HttpMethods.IsHead(request.Method)) return false;
        var relative = (request.Path.Value ?? "").TrimStart('/').Replace('/', Path.DirectorySeparatorChar);
        if (relative.Length == 0) return false;
        try
        {
            var root = Path.GetFullPath(staticRoot);
            var full = Path.GetFullPath(Path.Combine(root, relative));
            if (!full.StartsWith(root + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase)) return false;
            return File.Exists(full);
        }
        catch
        {
            return false;
        }
    }

    /// <summary>
    /// WebView2 host object 的唯一入口：请求直接在进程内交给 TestServer，
    /// 不经过 socket、localhost 端口或浏览器网络栈。
    /// </summary>
    public string Request(string method, string path, string? body, string? headersJson)
    {
        // COM host object 的调用线程可能是 WPF 的 STA 调度线程。TestServer 的
        // 请求管道会 await，同步等待时不要占用 UI 线程，否则会互相等死。
        return Task.Run(() => RequestCore(method, path, body, headersJson))
            .GetAwaiter().GetResult();
    }

    private string RequestCore(string method, string path, string? body, string? headersJson)
    {
        try
        {
            var client = _client ?? throw new InvalidOperationException("host service not started");
            var target = path;
            if (Uri.TryCreate(path, UriKind.Absolute, out var absolute)) target = absolute.PathAndQuery;

            using var request = new HttpRequestMessage(new HttpMethod(
                string.IsNullOrWhiteSpace(method) ? "GET" : method.Trim().ToUpperInvariant()), target);

            if (!string.IsNullOrWhiteSpace(headersJson))
            {
                try
                {
                    var headers = JsonSerializer.Deserialize<Dictionary<string, string>>(headersJson, Json);
                    foreach (var (key, value) in headers ?? new Dictionary<string, string>())
                    {
                        if (string.Equals(key, "content-type", StringComparison.OrdinalIgnoreCase))
                            continue;
                        if (!request.Headers.TryAddWithoutValidation(key, value))
                            request.Content?.Headers.TryAddWithoutValidation(key, value);
                    }
                }
                catch
                {
                    // 忽略格式错误的可选请求头；token 仍由下面强制补齐。
                }
            }

            if (!string.IsNullOrEmpty(body))
                request.Content = new StringContent(body, System.Text.Encoding.UTF8, "application/json");

            request.Headers.TryAddWithoutValidation("X-Ohmydesk-Token", Token);

            using var response = client.SendAsync(request, HttpCompletionOption.ResponseContentRead)
                .GetAwaiter().GetResult();
            var text = response.Content.ReadAsStringAsync().GetAwaiter().GetResult();
            var contentType = response.Content.Headers.ContentType?.ToString() ?? "application/json";
            return JsonSerializer.Serialize(new
            {
                status = (int)response.StatusCode,
                body = text,
                contentType
            }, Json);
        }
        catch (Exception ex)
        {
            return JsonSerializer.Serialize(new
            {
                status = 502,
                body = JsonSerializer.Serialize(new { error = ex.Message }, Json),
                contentType = "application/json"
            }, Json);
        }
    }

    /// <summary>二进制资源（封面、图标、媒体文件）的内部读取，不经过端口。</summary>
    public (byte[] Body, string ContentType, int Status) RequestBytes(
        string method, string path, byte[]? body, string? contentType)
    {
        return Task.Run(() => RequestBytesCore(method, path, body, contentType))
            .GetAwaiter().GetResult();
    }

    private (byte[] Body, string ContentType, int Status) RequestBytesCore(
        string method, string path, byte[]? body, string? contentType)
    {
        var client = _client ?? throw new InvalidOperationException("host service not started");
        var target = path;
        if (Uri.TryCreate(path, UriKind.Absolute, out var absolute)) target = absolute.PathAndQuery;

        using var request = new HttpRequestMessage(new HttpMethod(
            string.IsNullOrWhiteSpace(method) ? "GET" : method.Trim().ToUpperInvariant()), target);
        request.Headers.TryAddWithoutValidation("X-Ohmydesk-Token", Token);

        if (body is { Length: > 0 })
        {
            var content = new ByteArrayContent(body);
            if (!string.IsNullOrWhiteSpace(contentType))
                content.Headers.TryAddWithoutValidation("Content-Type", contentType);
            request.Content = content;
        }

        using var response = client.SendAsync(request, HttpCompletionOption.ResponseContentRead)
            .GetAwaiter().GetResult();
        var bytes = response.Content.ReadAsByteArrayAsync().GetAwaiter().GetResult();
        var type = response.Content.Headers.ContentType?.ToString() ?? "application/octet-stream";
        return (bytes, type, (int)response.StatusCode);
    }

    public string BuildBootstrapScript(bool desktopOverlay, bool hitTest = false, bool transparent = false, bool settingsWindow = false)
    {
        var config = new
        {
            embedded = true,
            native = true,
            standalone = true,
            desktopOverlay,
            settingsWindow,
            // 真注入（Progman 子窗口）时窗口在图标层下面，点击会先被 DefView 接走；
            // 页面要持续上报交互区域，热区窗口才能把鼠标转发进来。
            hitTest,
            // 桌面层只画组件，背景透出真正的桌面壁纸；控制面板不渲染壁纸。
            transparent,
            version = Version
        };
        var script = $"window.__OHMYDESK_NATIVE__ = {JsonSerializer.Serialize(config, Json)};";
        // 把页面里的报错回传到进程日志，否则桌面注入模式下前端出错完全没有痕迹。
        script += """
            ;(function(){
              if (window.__ohmydeskLogHooked) return; window.__ohmydeskLogHooked = true;
              function send(kind, text){
                try{
                  fetch('/client-log', {
                    method:'POST', headers:{'Content-Type':'text/plain'},
                    body: '[' + kind + '] ' + text
                  });
                }catch(e){}
              }
              window.addEventListener('error', function(e){
                send('error', (e.message || '') + ' @ ' + (e.filename || '') + ':' + (e.lineno || 0) + ':' + (e.colno || 0));
              });
              window.addEventListener('unhandledrejection', function(e){
                var r = e.reason; send('reject', (r && (r.stack || r.message)) || String(r));
              });
              var origError = console.error.bind(console);
              console.error = function(){
                send('console', Array.prototype.map.call(arguments, function(a){
                  return (a && a.stack) || (typeof a === 'object' ? JSON.stringify(a) : String(a));
                }).join(' '));
                origError.apply(console, arguments);
              };
            })();
            """;
        return script + (transparent ? BuildTransparentBackdropScript() : "");
    }

    /// <summary>
    /// 桌面层不画任何页面背景，让真正的 Windows 壁纸透出来；控制面板不调用这段。
    /// </summary>
    private static string BuildTransparentBackdropScript() => """
        ;(function(){
          var css = [
            'html, body { background: transparent !important; }',
            'html body::before { display: none !important; }',
            '.page-bg { display: none !important; }',
            '.app, .workspace, .main { background: transparent !important; }'
          ].join('\n');
          function apply() {
            if (!document.head) return;
            var style = document.getElementById('ohmydesk-desktop-transparent');
            if (!style) {
              style = document.createElement('style');
              style.id = 'ohmydesk-desktop-transparent';
              document.head.appendChild(style);
            }
            style.textContent = css;
          }
          if (document.head) apply();
          else document.addEventListener('DOMContentLoaded', apply);

          // 页面 applyBackground() 之后仍可能尝试 play()；桌面层直接按停，
          // 不改用户配置，也不会在 UI 下面多解码一份视频。
          document.addEventListener('play', function (event) {
            var video = event.target;
            if (video && video.id === 'pageBgVideo') {
              try { video.pause(); } catch (_) { }
            }
          }, true);
        })();
        """;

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
            "OhmydeskDesktop");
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
        _sidecar?.Dispose();
        _media.Dispose();
        _client?.Dispose();
        _client = null;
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
    private sealed record MediaActionRequest(string? Action, string? App);
    private sealed record MediaSeekRequest(double Seconds, string? App);
    private sealed record PluginSyncRequest(List<InstalledPlugin>? Plugins, bool? Authoritative);
    private sealed record PluginToggleRequest(string? Id, bool? Enabled);
    private sealed record PluginIdRequest(string? Id);
    private sealed record SidecarCallRequest(string? PluginId, string? Method, JsonNode? Params);
    private sealed record PluginStageRequest(string? Id, string? Repo, string? Ref, string? Path, string? Manifest);
}
