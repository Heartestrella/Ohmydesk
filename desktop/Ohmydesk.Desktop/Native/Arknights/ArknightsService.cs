using System.Globalization;
using System.IO;
using System.Net.Http;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;

namespace Ohmydesk.Desktop.Native.Arknights;

/// <summary>
/// 森空岛 / 明日方舟理智查询与签到，按 wallpaper_ohmydesk companion 的 arknights.go 移植。
/// 只做本机代理：长期票换短票、签名请求、签到，不做任何持久化上传。
/// </summary>
public sealed class ArknightsService
{
    private const string ApiBase = "https://zonai.skland.com";
    private const string GrantUrl = "https://as.hypergryph.com/user/oauth2/v2/grant";
    private const string AppCode = "4ca99fa6b56cc2ba";
    private const string Platform = "3";
    private const string VName = "1.0.0";
    private const string Referer = "https://www.skland.com/";
    private const string UserAgent =
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/129.0.0.0 Safari/537.36; SKLand/1.52.1";

    private const int CredTtlSeconds = 20 * 60;
    private const long MaxBody = 4 << 20;

    private static readonly HttpClient Http = new() { Timeout = TimeSpan.FromSeconds(15) };
    private static readonly string DeviceId = RandomHex(16);
    private static readonly TimeZoneInfo Cst = ResolveCst();

    private readonly object _gate = new();
    private string _memoFingerprint = "";
    private string _memoCred = "";
    private string _memoToken = "";
    private long _memoExpires;

    public sealed record Input(string Credential, string Role, string Action);

    public async Task<JsonObject> QueryAsync(Input input, CancellationToken cancellationToken)
    {
        var (cred, signToken, accountToken) = ResolveCredential(input.Credential);
        if (accountToken.Length == 0)
            return await QueryWithAsync(cred, signToken, input.Role, input.Action, "skland", cancellationToken);

        (cred, signToken) = await CachedExchangeAsync(accountToken, false, cancellationToken);
        try
        {
            return await QueryWithAsync(cred, signToken, input.Role, input.Action, "skland-account", cancellationToken);
        }
        catch (Exception ex) when (IsUnauthorized(ex))
        {
            (cred, signToken) = await CachedExchangeAsync(accountToken, true, cancellationToken);
            return await QueryWithAsync(cred, signToken, input.Role, input.Action, "skland-account", cancellationToken);
        }
    }

    // ---------------------------------------------------------------- 凭据

    private static (string Cred, string SignToken, string AccountToken) ResolveCredential(string raw)
    {
        raw = (raw ?? "").Trim();
        if (raw.Length == 0) throw new InvalidOperationException("森空岛凭证为空");

        if (!raw.StartsWith('{'))
            return ("", "", NormalizeAccountToken(raw));

        JsonObject payload;
        try
        {
            payload = JsonNode.Parse(raw) as JsonObject ?? throw new JsonException();
        }
        catch (JsonException)
        {
            throw new InvalidOperationException("凭证 JSON 格式无效");
        }

        var cred = GetString(payload, "cred").Trim();
        var signToken = FirstNonEmpty(GetString(payload, "signToken"), GetString(payload, "token"));
        var accountToken = NormalizeAccountToken(FirstNonEmpty(
            GetString(payload, "accountToken"), GetString(payload, "account_token"), GetString(payload, "content")));

        if (cred.Length > 0 && signToken.Length > 0) return (cred, signToken, "");
        if (cred.Length > 0) return (cred, "", "");
        if (accountToken.Length > 0) return ("", "", accountToken);

        // 网页上复制下来的是整页 JSON：{"code":0,"data":{"content":"..."},"msg":"..."}
        var wrapped = FirstNonEmpty(
            GetString(payload, "content"),
            payload["data"] is JsonObject data ? GetString(data, "content") : "");
        accountToken = NormalizeAccountToken(wrapped);
        if (accountToken.Length > 0) return ("", "", accountToken);

        throw new InvalidOperationException("凭据 JSON 需要 cred+token、accountToken 或 content");
    }

    private static string NormalizeAccountToken(string raw)
    {
        var value = (raw ?? "").Trim();
        if (value.Length == 0) return "";

        var index = value.IndexOf("ACCOUNT_TOKEN=", StringComparison.Ordinal);
        if (index >= 0)
        {
            value = value[(index + "ACCOUNT_TOKEN=".Length)..];
            var cut = value.IndexOfAny(new[] { ';', '\n', '\r' });
            if (cut >= 0) value = value[..cut];
        }

        return value.Trim().Trim('"', '\'');
    }

    private static string GetString(JsonObject obj, string key)
    {
        var node = obj[key];
        if (node is null) return "";
        try
        {
            return node.GetValueKind() switch
            {
                JsonValueKind.String => node.GetValue<string>(),
                JsonValueKind.Number => node.ToJsonString(),
                _ => ""
            };
        }
        catch
        {
            return "";
        }
    }

    // ---------------------------------------------------------------- 换票

    private async Task<(string Cred, string SignToken)> CachedExchangeAsync(
        string accountToken, bool force, CancellationToken cancellationToken)
    {
        var fingerprint = Fingerprint(accountToken);
        var now = DateTimeOffset.UtcNow.ToUnixTimeSeconds();

        if (!force)
        {
            lock (_gate)
            {
                if (_memoFingerprint == fingerprint && _memoExpires > now && _memoCred.Length > 0)
                    return (_memoCred, _memoToken);
            }
        }

        var (cred, token, _) = await ExchangeAsync(accountToken, cancellationToken);
        lock (_gate)
        {
            _memoFingerprint = fingerprint;
            _memoCred = cred;
            _memoToken = token;
            _memoExpires = now + CredTtlSeconds;
        }
        return (cred, token);
    }

    private async Task<(string Cred, string SignToken, string UserId)> ExchangeAsync(
        string accountToken, CancellationToken cancellationToken)
    {
        accountToken = (accountToken ?? "").Trim();
        if (accountToken.Length > 8192) throw new InvalidOperationException("ACCOUNT_TOKEN 过长");

        var grantBody = new JsonObject
        {
            ["token"] = accountToken,
            ["appCode"] = AppCode,
            ["type"] = 0
        };
        var grant = await PostJsonAsync(GrantUrl, grantBody, null, cancellationToken);
        var grantStatus = GetInt(grant, "status");
        if (grantStatus != 0)
        {
            var message = FirstNonEmpty(GetString(grant, "msg"), GetString(grant, "message"), "token 可能已失效");
            throw new InvalidOperationException("鹰角授权失败：" + message);
        }

        var code = grant["data"] is JsonObject grantData ? GetString(grantData, "code") : "";
        if (code.Length == 0) throw new InvalidOperationException("鹰角授权未返回 code");

        var headers = new Dictionary<string, string>
        {
            ["Content-Type"] = "application/json",
            ["User-Agent"] = UserAgent,
            ["Origin"] = "https://www.skland.com",
            ["Referer"] = Referer,
            ["platform"] = Platform,
            ["timestamp"] = DateTimeOffset.UtcNow.ToUnixTimeSeconds().ToString(CultureInfo.InvariantCulture),
            ["dId"] = DeviceId,
            ["vName"] = VName
        };

        var body = new JsonObject { ["code"] = code, ["kind"] = 1 };
        var gen = await PostJsonAsync(ApiBase + "/web/v1/user/auth/generate_cred_by_code", body, headers, cancellationToken);
        if (GetInt(gen, "code") != 0)
        {
            var message = FirstNonEmpty(GetString(gen, "message"), "code 无效");
            throw new InvalidOperationException("森空岛换证失败：" + message);
        }

        var data = gen["data"] as JsonObject;
        var cred = data is null ? "" : GetString(data, "cred");
        var token = data is null ? "" : GetString(data, "token");
        var userId = data is null ? "" : GetString(data, "userId");
        if (cred.Length == 0 || token.Length == 0) throw new InvalidOperationException("森空岛换证未返回 cred/token");
        return (cred, token, userId);
    }

    // ---------------------------------------------------------------- 查询

    private async Task<JsonObject> QueryWithAsync(
        string cred, string signToken, string roleHint, string action, string source,
        CancellationToken cancellationToken)
    {
        if (cred.Length == 0) throw new InvalidOperationException("森空岛凭证为空");
        if (signToken.Length == 0) return await QueryLegacyAsync(cred, cancellationToken);

        var role = await FetchRoleAsync(cred, signToken, roleHint, cancellationToken);
        var (status, serverTs) = await FetchInfoAsync(cred, signToken, role.Uid, cancellationToken);

        if (GetString(status, "name") is { Length: > 0 } name) role.Name = name;
        if (TryGetNumber(status["level"], out var level) && level > 0) role.Level = (int)level;

        var ap = status["ap"] as JsonObject;
        var result = new JsonObject
        {
            ["ok"] = true,
            ["source"] = source,
            ["role"] = role.ToJson(),
            ["status"] = StatusExtras(status),
            ["serverTs"] = serverTs,
            ["fetchedAt"] = DateTimeOffset.UtcNow.ToUnixTimeSeconds()
        };

        result["ap"] = new JsonObject
        {
            ["current"] = NumberOrZero(ap, "current"),
            ["max"] = NumberOrZero(ap, "max"),
            ["lastApAddTime"] = NormalizeUnix((long)NumberOrZero(ap, "lastApAddTime")),
            ["completeRecoveryTime"] = NormalizeUnix((long)NumberOrZero(ap, "completeRecoveryTime"))
        };

        if (action == "sign")
        {
            try
            {
                result["signMessage"] = await SignAsync(cred, signToken, role.Uid, cancellationToken);
                result["signed"] = true;
            }
            catch (Exception ex)
            {
                result["signMessage"] = "签到失败：" + ex.Message;
            }
        }

        try
        {
            var attendance = await FetchAttendanceAsync(cred, signToken, role.Uid, serverTs, cancellationToken);
            result["attendance"] = attendance.ToJson();
        }
        catch
        {
            // 签到记录拿不到不影响主数据。
        }

        return result;
    }

    private sealed class RoleInfo
    {
        public string Uid { get; set; } = "";
        public string GameId { get; set; } = "";
        public string Name { get; set; } = "";
        public string Server { get; set; } = "";
        public int Level { get; set; }
        public string Channel { get; set; } = "";

        public JsonObject ToJson()
        {
            var obj = new JsonObject
            {
                ["uid"] = Uid,
                ["name"] = Name,
                ["server"] = Server,
                ["level"] = Level
            };
            if (GameId.Length > 0) obj["gameId"] = GameId;
            if (Channel.Length > 0) obj["channel"] = Channel;
            return obj;
        }
    }

    private async Task<RoleInfo> FetchRoleAsync(string cred, string signToken, string hint, CancellationToken cancellationToken)
    {
        var body = await GetAsync(cred, signToken, "/api/v1/game/player/binding", null, cancellationToken);
        var env = ParseObject(body, "森空岛绑定信息不是有效 JSON");
        if (GetInt(env, "code") != 0)
        {
            var message = FirstNonEmpty(GetString(env, "message"), "凭证可能已失效");
            throw new InvalidOperationException("读取绑定角色失败：" + message);
        }

        hint = (hint ?? "").Trim().ToLowerInvariant();
        RoleInfo? fallback = null;

        if (env["data"] is JsonObject data && data["list"] is JsonArray list)
        {
            foreach (var appNode in list)
            {
                if (appNode is not JsonObject app || GetString(app, "appCode") != "arknights") continue;
                if (app["bindingList"] is not JsonArray bindings) continue;

                foreach (var itemNode in bindings)
                {
                    if (itemNode is not JsonObject item) continue;
                    if (item["isDelete"]?.GetValueKind() == JsonValueKind.True) continue;

                    var role = new RoleInfo
                    {
                        Uid = GetString(item, "uid"),
                        GameId = RawJsonString(item["channelMasterId"]),
                        Name = GetString(item, "nickName"),
                        Server = GetString(item, "channelName"),
                        Channel = GetString(item, "channelName")
                    };

                    if (item["roles"] is JsonArray roles && roles.Count > 0)
                    {
                        JsonObject chosen = roles[0] as JsonObject ?? new JsonObject();
                        foreach (var roleNode in roles)
                        {
                            if (roleNode is JsonObject r && r["isDefault"]?.GetValueKind() == JsonValueKind.True)
                            {
                                chosen = r;
                                break;
                            }
                        }

                        var nick = GetString(chosen, "nickname");
                        if (nick.Length > 0) role.Name = nick;
                        var serverName = GetString(chosen, "serverName");
                        if (serverName.Length > 0) role.Server = serverName;
                        if (TryGetNumber(chosen["level"], out var lv) && lv > 0) role.Level = (int)lv;
                    }

                    if (hint.Length > 0 && RoleMatches(role, item, hint)) return role;
                    if (fallback is null || item["isDefault"]?.GetValueKind() == JsonValueKind.True) fallback = role;
                }
            }
        }

        return fallback ?? throw new InvalidOperationException("该森空岛账号下没有找到明日方舟角色");
    }

    private static bool RoleMatches(RoleInfo role, JsonObject binding, string hint)
    {
        if (role.Uid.Equals(hint, StringComparison.OrdinalIgnoreCase) ||
            role.Name.ToLowerInvariant().Contains(hint) ||
            role.Server.ToLowerInvariant().Contains(hint))
            return true;

        if (binding["roles"] is JsonArray roles)
        {
            foreach (var node in roles)
            {
                if (node is not JsonObject r) continue;
                if (GetString(r, "roleId").Equals(hint, StringComparison.OrdinalIgnoreCase) ||
                    GetString(r, "nickname").ToLowerInvariant().Contains(hint))
                    return true;
            }
        }

        return false;
    }

    private async Task<(JsonObject Status, long ServerTs)> FetchInfoAsync(
        string cred, string signToken, string uid, CancellationToken cancellationToken)
    {
        var body = await GetAsync(cred, signToken, "/api/v1/game/player/info",
            new Dictionary<string, string> { ["uid"] = uid }, cancellationToken);
        var env = ParseObject(body, "森空岛玩家信息不是有效 JSON");
        if (GetInt(env, "code") != 0)
        {
            var message = FirstNonEmpty(GetString(env, "message"), "凭证可能已失效");
            throw new InvalidOperationException("读取玩家信息失败：" + message);
        }

        var data = env["data"] as JsonObject ?? new JsonObject();
        var status = data["status"] as JsonObject ?? new JsonObject();
        var ap = status["ap"] as JsonObject;

        var current = NumberOrZero(ap, "current");
        var max = NumberOrZero(ap, "max");
        if (current <= 0 && max <= 0) throw new InvalidOperationException("森空岛没有返回理智数据");

        var serverTs = NormalizeUnix(RawInt64(data["currentTs"]));
        if (serverTs == 0) serverTs = DateTimeOffset.UtcNow.ToUnixTimeSeconds();
        return (status, serverTs);
    }

    private async Task<JsonObject> QueryLegacyAsync(string cred, CancellationToken cancellationToken)
    {
        using var request = new HttpRequestMessage(HttpMethod.Get, ApiBase + "/api/v1/user/me");
        // Go 的 Header.Set 对大小写不敏感，Cred/cred 会互相覆盖；
        // .NET 的 TryAddWithoutValidation 会追加成 "Cred: xxx, xxx"，上游会判定未登录。
        request.Headers.TryAddWithoutValidation("Cred", cred);
        request.Headers.TryAddWithoutValidation("User-Agent", UserAgent);
        request.Headers.TryAddWithoutValidation("Accept", "application/json");
        request.Headers.TryAddWithoutValidation("Referer", Referer);

        var body = await SendAsync(request, cancellationToken);
        var root = ParseObject(body, "森空岛返回不是有效 JSON");
        if (TryGetNumber(root["code"], out var code) && code != 0)
            throw new InvalidOperationException("森空岛返回错误：" + GetString(root, "message"));

        var data = root["data"] as JsonObject ?? root;
        if (!TryGetNumber(data["current"], out var current) || !TryGetNumber(data["lastApAddTime"], out var last))
            throw new InvalidOperationException("旧接口未返回 current/lastApAddTime");

        var max = NumberOrZero(data, "max");
        var complete = NumberOrZero(data, "completeRecoveryTime");
        var serverTs = NumberOrZero(data, "currentTs");
        if (serverTs == 0) serverTs = DateTimeOffset.UtcNow.ToUnixTimeSeconds();

        return new JsonObject
        {
            ["ok"] = true,
            ["source"] = "skland-legacy",
            ["role"] = new JsonObject
            {
                ["name"] = GetString(data, "nickName"),
                ["server"] = GetString(data, "channelName")
            },
            ["ap"] = new JsonObject
            {
                ["current"] = (long)current,
                ["max"] = (long)max,
                ["lastApAddTime"] = NormalizeUnix((long)last),
                ["completeRecoveryTime"] = NormalizeUnix((long)complete)
            },
            ["serverTs"] = NormalizeUnix((long)serverTs),
            ["fetchedAt"] = DateTimeOffset.UtcNow.ToUnixTimeSeconds(),
            ["note"] = "旧接口只返回算术值；填入 cred+token 可获得角色名和精确恢复时间"
        };
    }

    // ---------------------------------------------------------------- 签到

    private sealed class Attendance
    {
        public int Total { get; set; }
        public bool Today { get; set; }
        public List<long> Records { get; } = new();

        public JsonObject ToJson()
        {
            var obj = new JsonObject { ["total"] = Total, ["today"] = Today };
            if (Records.Count > 0)
            {
                var arr = new JsonArray();
                foreach (var record in Records) arr.Add(record);
                obj["records"] = arr;
            }
            return obj;
        }
    }

    private async Task<Attendance> FetchAttendanceAsync(
        string cred, string signToken, string uid, long serverTs, CancellationToken cancellationToken)
    {
        var body = await GetAsync(cred, signToken, "/api/v1/game/attendance",
            new Dictionary<string, string> { ["uid"] = uid }, cancellationToken);
        var env = ParseObject(body, "签到记录不是有效 JSON");
        if (GetInt(env, "code") != 0)
        {
            var message = FirstNonEmpty(GetString(env, "message"), "凭证可能已失效");
            throw new InvalidOperationException("读取签到记录失败：" + message);
        }

        var attendance = new Attendance();
        var data = env["data"] as JsonObject ?? new JsonObject();
        attendance.Total = GetInt(data, "total");

        if (data["records"] is JsonArray records)
        {
            foreach (var node in records)
            {
                if (node is not JsonObject record) continue;
                var stamp = NormalizeUnix(RawInt64(record["ts"]));
                if (stamp <= 0) continue;
                attendance.Records.Add(stamp);
                if (SameDay(stamp, serverTs)) attendance.Today = true;
            }
        }

        if (attendance.Total <= 0) attendance.Total = attendance.Records.Count;
        return attendance;
    }

    private async Task<string> SignAsync(string cred, string signToken, string uid, CancellationToken cancellationToken)
    {
        var body = new JsonObject { ["uid"] = uid, ["gameId"] = 1 };
        try
        {
            var raw = await PostAsync(cred, signToken, "/api/v1/game/attendance", body, cancellationToken);
            var env = ParseObject(raw, "签到返回不是有效 JSON");
            if (GetInt(env, "code") != 0)
            {
                var message = FirstNonEmpty(GetString(env, "message"), "签到失败");
                if (IsSignedAlready(message)) return message;
                throw new InvalidOperationException(message);
            }
            return "签到成功";
        }
        catch (Exception ex) when (IsSignedAlready(ex.Message))
        {
            return "今天已经签到过了";
        }
    }

    private static bool IsSignedAlready(string text) =>
        text.Contains("已签到") || text.Contains("重复");

    private static bool SameDay(long a, long b)
    {
        if (a <= 0) return false;
        if (b <= 0) b = DateTimeOffset.UtcNow.ToUnixTimeSeconds();

        var x = TimeZoneInfo.ConvertTime(DateTimeOffset.FromUnixTimeSeconds(a), Cst);
        var y = TimeZoneInfo.ConvertTime(DateTimeOffset.FromUnixTimeSeconds(b), Cst);
        return x.Year == y.Year && x.DayOfYear == y.DayOfYear;
    }

    private static JsonObject? StatusExtras(JsonObject status)
    {
        var output = new JsonObject();
        foreach (var (key, node) in status)
        {
            if (key is "ap" or "avatar" or "charInfo" or "name" or "level" or "server" or "channel" or "uid") continue;
            if (node is null) continue;

            switch (node.GetValueKind())
            {
                case JsonValueKind.String:
                    var text = node.GetValue<string>();
                    if (!string.IsNullOrWhiteSpace(text)) output[key] = text;
                    break;
                case JsonValueKind.Number:
                case JsonValueKind.True:
                case JsonValueKind.False:
                    output[key] = node.DeepClone();
                    break;
            }
        }

        return output.Count > 0 ? output : null!;
    }

    // ---------------------------------------------------------------- HTTP 与签名

    private static async Task<byte[]> GetAsync(
        string cred, string signToken, string path, Dictionary<string, string>? query,
        CancellationToken cancellationToken)
    {
        var rawQuery = query is null ? "" : string.Join("&", query.Select(kv =>
            $"{Uri.EscapeDataString(kv.Key)}={Uri.EscapeDataString(kv.Value)}"));
        var endpoint = ApiBase + path + (rawQuery.Length > 0 ? "?" + rawQuery : "");

        using var request = new HttpRequestMessage(HttpMethod.Get, endpoint);
        ApplySignHeaders(request, cred, signToken, path, rawQuery, "");
        return await SendAsync(request, cancellationToken);
    }

    private static async Task<byte[]> PostAsync(
        string cred, string signToken, string path, JsonObject body, CancellationToken cancellationToken)
    {
        var payload = body.ToJsonString();
        using var request = new HttpRequestMessage(HttpMethod.Post, ApiBase + path)
        {
            Content = new StringContent(payload, Encoding.UTF8, "application/json")
        };
        ApplySignHeaders(request, cred, signToken, path, "", payload);
        return await SendAsync(request, cancellationToken);
    }

    private static void ApplySignHeaders(
        HttpRequestMessage request, string cred, string signToken, string path, string rawQuery, string body)
    {
        if (cred.Length == 0 || signToken.Length == 0)
            throw new InvalidOperationException("森空岛签名缺少 cred 或 token");

        var timestamp = (DateTimeOffset.UtcNow.ToUnixTimeSeconds() - 2).ToString(CultureInfo.InvariantCulture);
        var headerJson =
            $"{{\"platform\":\"{Platform}\",\"timestamp\":\"{timestamp}\",\"dId\":\"{DeviceId}\",\"vName\":\"{VName}\"}}";
        var payload = path + rawQuery + body + timestamp + headerJson;

        using var hmac = new HMACSHA256(Encoding.UTF8.GetBytes(signToken));
        var hmacHex = Convert.ToHexString(hmac.ComputeHash(Encoding.UTF8.GetBytes(payload))).ToLowerInvariant();
        var sign = Convert.ToHexString(MD5.HashData(Encoding.UTF8.GetBytes(hmacHex))).ToLowerInvariant();

        request.Headers.TryAddWithoutValidation("Accept", "application/json");
        request.Headers.TryAddWithoutValidation("Cred", cred);
        request.Headers.TryAddWithoutValidation("Origin", "https://www.skland.com");
        request.Headers.TryAddWithoutValidation("Referer", Referer);
        request.Headers.TryAddWithoutValidation("User-Agent", UserAgent);
        request.Headers.TryAddWithoutValidation("X-Requested-With", "com.hypergryph.skland");
        request.Headers.TryAddWithoutValidation("dId", DeviceId);
        request.Headers.TryAddWithoutValidation("platform", Platform);
        request.Headers.TryAddWithoutValidation("sign", sign);
        request.Headers.TryAddWithoutValidation("timestamp", timestamp);
        request.Headers.TryAddWithoutValidation("vName", VName);
    }

    private static async Task<JsonObject> PostJsonAsync(
        string endpoint, JsonObject body, Dictionary<string, string>? headers, CancellationToken cancellationToken)
    {
        using var request = new HttpRequestMessage(HttpMethod.Post, endpoint)
        {
            Content = new StringContent(body.ToJsonString(), Encoding.UTF8, "application/json")
        };
        request.Headers.TryAddWithoutValidation("Accept", "application/json");
        request.Headers.TryAddWithoutValidation("User-Agent", UserAgent);
        if (headers != null)
        {
            foreach (var (key, value) in headers) request.Headers.TryAddWithoutValidation(key, value);
        }

        return ParseObject(await SendAsync(request, cancellationToken), "上游返回不是有效 JSON");
    }

    private static async Task<byte[]> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
    {
        using var response = await Http.SendAsync(request, HttpCompletionOption.ResponseHeadersRead, cancellationToken);
        var stream = await response.Content.ReadAsStreamAsync(cancellationToken);
        using var buffer = new MemoryStream();
        var chunk = new byte[81920];
        int read;
        while ((read = await stream.ReadAsync(chunk, cancellationToken)) > 0)
        {
            buffer.Write(chunk, 0, read);
            if (buffer.Length > MaxBody) throw new InvalidOperationException("上游响应过大");
        }

        var raw = buffer.ToArray();
        if (!response.IsSuccessStatusCode)
        {
            var text = Encoding.UTF8.GetString(raw);
            if (text.Length > 180) text = text[..180];
            throw new HttpRequestException($"HTTP {(int)response.StatusCode}：{text.Replace('\n', ' ').Trim()}");
        }

        return raw;
    }

    // ---------------------------------------------------------------- 工具

    private static JsonObject ParseObject(byte[] raw, string error)
    {
        try
        {
            return JsonNode.Parse(raw) as JsonObject ?? throw new JsonException();
        }
        catch (JsonException)
        {
            throw new InvalidOperationException(error);
        }
    }

    private static int GetInt(JsonObject obj, string key) =>
        TryGetNumber(obj[key], out var value) ? (int)value : 0;

    private static double NumberOrZero(JsonObject? obj, string key) =>
        obj != null && TryGetNumber(obj[key], out var value) ? value : 0;

    private static bool TryGetNumber(JsonNode? node, out double value)
    {
        value = 0;
        if (node is null) return false;

        try
        {
            switch (node.GetValueKind())
            {
                case JsonValueKind.Number:
                    value = node.GetValue<double>();
                    return true;
                case JsonValueKind.String:
                    return double.TryParse(node.GetValue<string>(), NumberStyles.Float,
                        CultureInfo.InvariantCulture, out value);
                default:
                    return false;
            }
        }
        catch
        {
            return false;
        }
    }

    private static long RawInt64(JsonNode? node)
    {
        var text = RawJsonString(node).Trim();
        return long.TryParse(text, out var value) ? value : 0;
    }

    private static string RawJsonString(JsonNode? node)
    {
        if (node is null) return "";
        try
        {
            return node.GetValueKind() switch
            {
                JsonValueKind.String => node.GetValue<string>(),
                JsonValueKind.Number => node.ToJsonString(),
                _ => node.ToJsonString().Trim('"')
            };
        }
        catch
        {
            return "";
        }
    }

    private static long NormalizeUnix(long value) => value > 1_000_000_000_000 ? value / 1000 : value;

    private static string Fingerprint(string token) =>
        Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(token)))[..16].ToLowerInvariant();

    private static string FirstNonEmpty(params string?[] values) =>
        values.FirstOrDefault(v => !string.IsNullOrWhiteSpace(v))?.Trim() ?? "";

    private static bool IsUnauthorized(Exception ex)
    {
        var text = ex.Message;
        return text.Contains("HTTP 401") || text.Contains("HTTP 403") ||
               text.Contains("用户未登录") || text.Contains("未授权");
    }

    private static string RandomHex(int bytes) =>
        Convert.ToHexString(RandomNumberGenerator.GetBytes(bytes)).ToLowerInvariant();

    private static TimeZoneInfo ResolveCst()
    {
        foreach (var id in new[] { "China Standard Time", "Asia/Shanghai" })
        {
            try
            {
                return TimeZoneInfo.FindSystemTimeZoneById(id);
            }
            catch
            {
                // 继续尝试下一个 id。
            }
        }

        return TimeZoneInfo.CreateCustomTimeZone("CST+8", TimeSpan.FromHours(8), "CST", "CST");
    }
}
