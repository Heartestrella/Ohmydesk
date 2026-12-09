using System.IO;
using System.Net;
using System.Net.Http;
using System.Security.Cryptography;
using System.Text.Json;
using System.Text.Json.Nodes;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Server.Kestrel.Core;
using Microsoft.Extensions.FileProviders;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;
using Mypage.Desktop.Native;
using Mypage.Desktop.Native.Arknights;
using Mypage.Desktop.Native.Transcode;
using Mypage.Desktop.Native.Lyrics;
using Mypage.Desktop.Native.Media;
using Mypage.Desktop.Native.Plugins;

namespace Mypage.Desktop.Hosting;

/// <summary>
/// 内嵌的本机能力服务。它不是原来的 Go companion 进程：
/// 它和桌面覆盖层在同一个 C# 进程里，只监听 loopback，供同源的 WebView2 页面调用。
/// </summary>
public sealed class NativeHostService : IDisposable
{
    public const string Version = "0.7.5-desktop";
    public const int DefaultPort = 17399;

    public static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web)
    {
        PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
        DictionaryKeyPolicy = JsonNamingPolicy.CamelCase,
        WriteIndented = false
    };

    private readonly ShortcutService _shortcuts = new();
    private readonly MediaStatusService _media = new();
    private readonly WallpaperLibrary _wallpapers = new();
    private readonly ConvertService _convert = new();
    private readonly ArknightsService _arknights = new();
    private PluginRegistry? _plugins;
    private PluginCatalogService? _catalog;
    private WallpaperSettingsService? _settings;
    private WebApplication? _app;

    public string Token { get; private set; } = "";
    public int Port { get; private set; } = DefaultPort;
    public string BaseUrl => $"http://127.0.0.1:{Port}/";
    public string StaticRoot { get; private set; } = "";

    /// <summary>桌面注入的调试钩子：由 App 在窗口建好后接上，HTTP 线程里调用会自动切回 UI 线程。</summary>
    public Action<DesktopLayer>? RequestDesktopLayer { get; set; }
    public Func<DesktopLayer>? ReadDesktopLayer { get; set; }
    public Action? RequestOverlayReload { get; set; }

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
                _media.Start();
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
        var dataDir = Path.Combine(
            Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
            "MypageDesktop");
        Directory.CreateDirectory(dataDir);

        _plugins ??= new PluginRegistry(Path.Combine(dataDir, "plugins.json"));
        _catalog ??= new PluginCatalogService(staticRoot);
        _settings ??= new WallpaperSettingsService(dataDir);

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

        HttpProxyEndpoint.Map(app, Json);

        MapMediaEndpoints(app);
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

        app.MapGet("/api", (HttpContext context) =>
        {
            var op = (context.Request.Query["op"].ToString() ?? "").Trim().ToLowerInvariant();
            return op switch
            {
                "health" => ApiOk(op, HealthPayload()),
                "sysinfo" => ApiOk(op, SystemInfoReader.Read()),
                "shortcuts" => ApiOk(op, _shortcuts.GetSnapshot(context.Request.Query["refresh"].ToString() == "1")),
                "clipboard" => ApiOk(op, new { ok = true, text = ClipboardReader.ReadText() }),
                "media-status" => ApiOk(op, BuildMediaStatus()),
                "wallpapers" => ApiOk(op, BuildWallpaperSnapshot(context.Request.Query["refresh"].ToString() == "1")),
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
                var body = await JsonSerializer.DeserializeAsync<WallpaperSettings>(
                    context.Request.Body, Json);
                if (body is null)
                    return Results.Json(new { ok = false, error = "bad json", settings = current }, Json, statusCode: 400);

                current.Theme = body.Theme;
                current.Showclock = body.Showclock;
                current.Showwidgets = body.Showwidgets;
                current.Showstatus = body.Showstatus;
                current.Accentcolor = body.Accentcolor;
                current.Cardopacity = body.Cardopacity;
                current.Visualizer = body.Visualizer;
                current.Nowplaying = body.Nowplaying;
                current.Lyricsindependent = body.Lyricsindependent;
                current.Lyricsambient = body.Lyricsambient;
                current.Lyricsambientseconds = body.Lyricsambientseconds;
                current.Shortcuts = body.Shortcuts;
                current.Shortcutlimit = body.Shortcutlimit;
                current.Backgroundtype = body.Backgroundtype;
                current.Backgroundurl = body.Backgroundurl;
                current.Backgroundopacity = body.Backgroundopacity;
                current.Backgroundblur = body.Backgroundblur;
                current.Backgrounddim = body.Backgrounddim;

                var saved = _settings.Save(current);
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
        var status = _media.Snapshot();
        string Url(string version) =>
            version.Length == 0
                ? ""
                : $"{BaseUrl}media/cover?token={Uri.EscapeDataString(Token)}&v={Uri.EscapeDataString(version)}";

        status.Thumbnail = Url(_media.CoverVersion(""));
        if (status.Sessions != null)
        {
            foreach (var session in status.Sessions)
                session.Cover = Url(_media.CoverVersion(session.App));
        }

        return status;
    }

    private void MapWallpaperEndpoints(WebApplication app)
    {
        string AssetUrl(string endpoint, string id) =>
            $"{BaseUrl}{endpoint}?token={Uri.EscapeDataString(Token)}&id={Uri.EscapeDataString(id)}";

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
                return Results.Json(new { ok = false, error = ex.Message }, Json, statusCode: 502);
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

        // 壁纸库自动转码：把视频源转成 mypage_output.webm，供 /wallpaper-media 播放。
        app.MapPost("/wallpaper-convert", (HttpContext context) =>
        {
            context.Response.Headers.CacheControl = "no-store";
            var id = context.Request.Query["id"].ToString();
            var item = _wallpapers.Find(id);
            if (item is null) return Results.Json(new { error = "壁纸不存在" }, Json, statusCode: 404);

            var output = Path.Combine(item.ProjectDir, "mypage_output.webm");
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
            token = request.Headers["X-Mypage-Token"].ToString();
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

    public string BuildBootstrapScript(bool desktopOverlay, bool hitTest = false, bool weBackdrop = false)
    {
        var config = new
        {
            embedded = true,
            native = true,
            desktopOverlay,
            // 真注入（Progman 子窗口）时窗口在图标层下面，点击会先被 DefView 接走；
            // 页面要持续上报交互区域，热区窗口才能把鼠标转发进来。
            hitTest,
            // 真注入时页面不加载任何背景媒体，壁纸由下层 Wallpaper Engine 提供。
            weBackdrop,
            companionUrl = BaseUrl,
            token = Token,
            version = Version
        };
        var script = $"window.__MYPAGE_NATIVE__ = {JsonSerializer.Serialize(config, Json)};";
        // 把页面里的报错回传到进程日志，否则桌面注入模式下前端出错完全没有痕迹。
        script += """
            ;(function(){
              if (window.__mypageLogHooked) return; window.__mypageLogHooked = true;
              var base = window.__MYPAGE_NATIVE__.companionUrl;
              var token = window.__MYPAGE_NATIVE__.token;
              function send(kind, text){
                try{
                  fetch(base + 'client-log?token=' + encodeURIComponent(token), {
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
        return script + (weBackdrop ? BuildWeBackdropScript() : "");
    }

    /// <summary>
    /// 真注入桌面时背景交给 Wallpaper Engine（或 Windows 壁纸）自己渲染，
    /// 页面只保留 UI：html/body 透明、隐藏 .page-bg，并阻止页面里的背景视频播放，
    /// 否则 WebView2 会在 UI 下面再解码一份 webm（双份 GPU/CPU，还会盖住 WE 层）。
    /// 只在 ProgmanChild + Wallpaper 模式注入，浮窗/覆盖层模式仍有自己的不透明背景。
    /// </summary>
    private static string BuildWeBackdropScript() => """
        ;(function(){
          // 桌面宿主首次接管背景时，把“全局组件不透明度”默认压到 45%；
          // 只做一次，之后用户在设置里改成多少就保留多少。
          try {
            var key = 'wallpaper_mypage-config-v1';
            if (localStorage.getItem('mypage-desktop-opacity-45') !== '1') {
              var cfg = JSON.parse(localStorage.getItem(key) || '{}');
              if (!cfg || typeof cfg !== 'object') cfg = {};
              cfg.componentOpacity = 0.45;
              localStorage.setItem(key, JSON.stringify(cfg));
              localStorage.setItem('mypage-desktop-opacity-45', '1');
            }
          } catch (_) { }

          var css = [
            'html, body { background: transparent !important; }',
            'html.we-wallpaper, html.we-wallpaper body { background: transparent !important; }',
            'html body::before { display: none !important; }',
            // 背景层完全透明：连 .page-bg 的底色和 scrim 都不画，
            // 整块桌面只剩悬浮组件，壁纸由下层 Wallpaper Engine 提供。
            '.page-bg { display: none !important; }',
            '.app, .workspace, .main { background: transparent !important; }'
          ].join('\n');
          function apply() {
            if (!document.head) return;
            var style = document.getElementById('mypage-we-backdrop');
            if (!style) {
              style = document.createElement('style');
              style.id = 'mypage-we-backdrop';
              document.head.appendChild(style);
            }
            style.textContent = css;
          }
          if (document.head) apply();
          else document.addEventListener('DOMContentLoaded', apply);

          // 页面 applyBackground() 之后还会尝试 play()；捕获阶段直接按停，
          // 不改页面配置，之后用户切回 WE 里跑时行为不变。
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
        _media.Dispose();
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
}
