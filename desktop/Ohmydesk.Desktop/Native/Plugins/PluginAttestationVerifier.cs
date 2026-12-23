using System.IO;
using System.Security.Cryptography;
using System.Text;
using System.Text.Encodings.Web;
using System.Text.Json;
using System.Text.Json.Nodes;

namespace Ohmydesk.Desktop.Native.Plugins;

/// <summary>凭证里的一个签名文件。</summary>
public sealed record SignedPluginFile(string Path, long Size, string Sha256);

/// <summary>
/// 外部插件落盘前的可信凭证校验结果。
/// Trusted=false 只在“客户端明确拿到了凭证但验不过”时用于拒绝 sidecar 落盘；
/// 完全没有凭证的旧链路不调用本类，由上层按未验证处理（不阻断安装）。
/// </summary>
public sealed class PluginAttestationResult
{
    public bool Trusted { get; init; }
    public string Reason { get; init; } = "";
    public string Tier { get; init; } = "";
    public string Digest { get; init; } = "";
    public JsonObject? Attestation { get; init; }
    public List<SignedPluginFile> Files { get; init; } = new();

    public JsonObject ToJson() => new()
    {
        ["verified"] = Trusted,
        ["reason"] = Reason,
        ["tier"] = Tier,
        ["digest"] = Digest,
        ["files"] = Files.Count,
    };
}

/// <summary>
/// 校验 ohmydesk 插件凭证信封：
/// 内置根公钥 → Worker 证书签名 → 凭证签名 → 项目摘要 → （磁盘文件哈希由调用方继续比对）。
/// 规范化规则必须与 Cloudflare Worker 的 lib/canonical.js / lib/format.js 逐字节一致。
/// </summary>
public static class PluginAttestationVerifier
{
    public const string RootKeyId = "p256-6749b27da30d36b1";
    public const string CertType = "ohmydesk-plugin-worker-cert";
    public const string AttestationKind = "ohmydesk-plugin-attestation";
    public const string EnvelopeKind = "ohmydesk-plugin-attestation-envelope";
    public const string Scope = "plugin-attestation";
    public const int Schema = 1;

    // 来自 keys/prod/client-trust.json 的根公钥（仅公钥，可公开）。
    private const string RootX = "BgdolFDkXjAhcattqqUaF582Dg3qV_Lt1sf4kE8jX18";
    private const string RootY = "ULpiOz8S6fcKKniQA1DxQ1RRG5m_0HifRC0Nzg_KtBs";

    private static readonly JsonWriterOptions CanonicalOptions = new()
    {
        Encoder = JavaScriptEncoder.UnsafeRelaxedJsonEscaping,
        Indented = false,
    };

    private static readonly HashSet<string> CertFields = new(StringComparer.Ordinal)
    {
        "schema", "type", "issuer", "issuer_key_id", "key_id",
        "public_key", "scopes", "not_before", "not_after",
    };

    private static readonly HashSet<string> AttestationFields = new(StringComparer.Ordinal)
    {
        "schema", "kind", "issuer", "key_id", "subject",
        "permissions", "files", "review", "issued_at", "expires_at",
    };

    public static PluginAttestationResult VerifyEnvelope(
        JsonNode? envelopeNode,
        string expectedRepo,
        string expectedRef,
        string expectedPluginId,
        string expectedVersion,
        string expectedPath,
        DateTimeOffset? now = null)
    {
        var at = now ?? DateTimeOffset.UtcNow;
        try
        {
            if (envelopeNode is not JsonObject envelope)
                return Fail("凭证不是合法 JSON 对象");
            if (envelope["schema"]?.GetValue<int>() != Schema ||
                envelope["kind"]?.GetValue<string>() != EnvelopeKind)
                return Fail("凭证信封格式或版本不支持");

            if (envelope["certificate"] is not JsonObject cert ||
                envelope["attestation"] is not JsonObject attestation)
                return Fail("凭证缺少 certificate 或 attestation");

            // 1. 证书结构与有效期。
            if (cert["schema"]?.GetValue<int>() != Schema ||
                cert["type"]?.GetValue<string>() != CertType)
                return Fail("签名公钥证书类型非法");
            if (cert["scopes"] is not JsonArray scopes ||
                !scopes.Any(s => s?.GetValue<string>() == Scope))
                return Fail("签名公钥证书缺少插件签发权限");
            if (!TryParseTime(cert["not_before"], out var certNotBefore) ||
                !TryParseTime(cert["not_after"], out var certNotAfter))
                return Fail("证书有效期格式非法");
            if (at < certNotBefore) return Fail("签名公钥证书尚未生效");
            if (at > certNotAfter) return Fail("签名公钥证书已过期");
            if (cert["issuer_key_id"]?.GetValue<string>() != RootKeyId)
                return Fail("证书签发者不是内置信任根");

            // 2. 根公钥验证书签名。
            var rootJwk = new JsonObject
            {
                ["kty"] = "EC",
                ["crv"] = "P-256",
                ["x"] = RootX,
                ["y"] = RootY,
            };
            var certPayload = Project(cert, CertFields);
            if (!VerifySignature(rootJwk, Canonicalize(certPayload), cert["signature"]?["value"]?.GetValue<string>()))
                return Fail("证书根签名无效");

            // 3. 证书 key_id 与公钥匹配。
            if (cert["public_key"] is not JsonObject workerJwk)
                return Fail("证书缺少签名公钥");
            var expectedKeyId = PublicKeyId(workerJwk);
            if (expectedKeyId == null || cert["key_id"]?.GetValue<string>() != expectedKeyId)
                return Fail("证书 key_id 与公钥不匹配");

            // 4. 凭证结构、时间与 Worker 签名。
            if (attestation["schema"]?.GetValue<int>() != Schema ||
                attestation["kind"]?.GetValue<string>() != AttestationKind)
                return Fail("插件凭证格式非法");
            if (attestation["key_id"]?.GetValue<string>() != cert["key_id"]?.GetValue<string>())
                return Fail("凭证与签名证书不匹配");
            if (attestation["signature"]?["alg"]?.GetValue<string>() != "ECDSA_P256_SHA256")
                return Fail("凭证签名算法不支持");
            if (!TryParseTime(attestation["issued_at"], out var issuedAt) ||
                !TryParseTime(attestation["expires_at"], out var expiresAt))
                return Fail("凭证时间格式非法");
            if (at > expiresAt) return Fail("插件凭证已过期");

            var attestationPayload = Project(attestation, AttestationFields);
            if (!VerifySignature(workerJwk, Canonicalize(attestationPayload),
                    attestation["signature"]?["value"]?.GetValue<string>()))
                return Fail("插件凭证签名无效，内容可能已被替换");

            // 5. subject 与本次安装目标一致。
            if (attestation["subject"] is not JsonObject subject)
                return Fail("凭证缺少 subject");

            var repo = subject["repo"]?.GetValue<string>() ?? "";
            var reference = subject["ref"]?.GetValue<string>() ?? "";
            var pluginId = subject["plugin_id"]?.GetValue<string>() ?? "";
            var version = subject["version"]?.GetValue<string>() ?? "";
            var path = (subject["path"]?.GetValue<string>() ?? "").Trim('/');
            var manifestSha = subject["manifest_sha256"]?.GetValue<string>() ?? "";
            var digest = subject["digest"]?.GetValue<string>() ?? "";

            if (!string.Equals(repo, expectedRepo, StringComparison.OrdinalIgnoreCase))
                return Fail("凭证对应的仓库不匹配");
            if (!string.Equals(reference, expectedRef, StringComparison.Ordinal))
                return Fail("凭证对应的 tag 不匹配");
            if (!string.Equals(pluginId, expectedPluginId, StringComparison.Ordinal))
                return Fail("凭证对应的插件 id 不匹配");
            if (!string.Equals(version, expectedVersion, StringComparison.Ordinal))
                return Fail("凭证版本与 manifest 不一致");
            if (!string.Equals(path, expectedPath.Trim('/'), StringComparison.Ordinal))
                return Fail("凭证对应的插件目录不匹配");

            // 6. 文件清单与项目摘要自洽。
            if (attestation["files"] is not JsonArray fileArray || fileArray.Count == 0)
                return Fail("凭证没有文件摘要");

            var files = new List<SignedPluginFile>();
            foreach (var item in fileArray)
            {
                if (item is not JsonObject file) return Fail("凭证文件项格式非法");
                var filePath = file["path"]?.GetValue<string>() ?? "";
                var sha = file["sha256"]?.GetValue<string>() ?? "";
                if (filePath.Length == 0 || !IsSafeRelativePath(filePath) ||
                    file["size"] is not JsonValue sizeValue || !sizeValue.TryGetValue<long>(out var size) ||
                    sha.Length != 64)
                {
                    return Fail($"凭证文件项非法：{filePath}");
                }
                files.Add(new SignedPluginFile(filePath, size, sha.ToLowerInvariant()));
            }

            var manifestEntry = files.FirstOrDefault(f => f.Path == (path.Length > 0 ? $"{path}/plugin.manifest.json" : "plugin.manifest.json"));
            if (manifestEntry == null ||
                !string.Equals(manifestEntry.Sha256, manifestSha, StringComparison.OrdinalIgnoreCase))
                return Fail("manifest 哈希与文件清单不一致");

            var recomputedDigest = ComputeDigest(repo, path, reference,
                subject["commit"]?.GetValue<string>() ?? "", pluginId, version, manifestSha, files);
            if (!string.Equals(recomputedDigest, digest, StringComparison.OrdinalIgnoreCase))
                return Fail("凭证项目摘要与签名内容不一致");

            var tier = attestation["review"]?["tier"]?.GetValue<string>() ?? "unknown";
            return new PluginAttestationResult
            {
                Trusted = true,
                Tier = tier,
                Digest = digest,
                Attestation = attestation,
                Files = files,
            };
        }
        catch (Exception ex)
        {
            return Fail($"凭证校验异常：{ex.Message}");
        }
    }

    /// <summary>
    /// 把解压后的插件目录与签名文件逐一比对，并要求目录里不存在清单之外的额外文件。
    /// pathPrefix 是仓库内插件目录（subject.path），diskRoot 是解压后的同一目录。
    /// ignoredRootFile 仅用于缓存目录根下的信任标记文件。
    /// </summary>
    public static (bool Ok, string Reason) VerifyExtractedFiles(
        string diskRoot, string pathPrefix, IReadOnlyList<SignedPluginFile> files,
        string? ignoredRootFile = null)
    {
        var prefix = (pathPrefix ?? "").Replace('\\', '/').Trim('/');
        var root = Path.GetFullPath(diskRoot);
        var expected = new HashSet<string>(StringComparer.OrdinalIgnoreCase);

        foreach (var signed in files)
        {
            var repoPath = signed.Path.Replace('\\', '/').TrimStart('/');
            if (!IsSafeRelativePath(repoPath))
                return (false, $"凭证包含非法路径：{signed.Path}");

            string relative;
            if (prefix.Length > 0)
            {
                if (!repoPath.StartsWith(prefix + "/", StringComparison.Ordinal))
                    return (false, $"凭证文件不在插件目录内：{signed.Path}");
                relative = repoPath[(prefix.Length + 1)..];
            }
            else
            {
                relative = repoPath;
            }

            if (!expected.Add(relative))
                return (false, $"凭证包含重复文件：{relative}");

            var full = Path.GetFullPath(Path.Combine(root, relative.Replace('/', Path.DirectorySeparatorChar)));
            if (!full.StartsWith(root + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase))
                return (false, $"文件路径越界：{signed.Path}");
            if (!File.Exists(full))
                return (false, $"解压结果缺少签名文件：{relative}");

            var info = new FileInfo(full);
            if (info.Length != signed.Size)
                return (false, $"文件大小不一致：{relative}");

            using var sha = SHA256.Create();
            using var stream = File.OpenRead(full);
            var actual = Convert.ToHexString(sha.ComputeHash(stream)).ToLowerInvariant();
            if (!string.Equals(actual, signed.Sha256, StringComparison.OrdinalIgnoreCase))
                return (false, $"文件哈希与凭证不一致：{relative}");
        }

        if (!Directory.Exists(root))
            return (false, "插件目录不存在");

        foreach (var diskFile in Directory.EnumerateFiles(root, "*", SearchOption.AllDirectories))
        {
            var relative = Path.GetRelativePath(root, diskFile).Replace('\\', '/');
            if (!string.IsNullOrEmpty(ignoredRootFile) &&
                string.Equals(relative, ignoredRootFile, StringComparison.OrdinalIgnoreCase))
                continue;
            if (!expected.Contains(relative))
                return (false, $"发现未签名文件：{relative}");
        }

        return (true, "");
    }

    private static string ComputeDigest(
        string repo, string path, string reference, string commit,
        string pluginId, string version, string manifestSha,
        IReadOnlyList<SignedPluginFile> files)
    {
        var sorted = files
            .OrderBy(f => f.Path, StringComparer.Ordinal)
            .Select(f => new JsonObject
            {
                ["path"] = f.Path,
                ["size"] = f.Size,
                ["sha256"] = f.Sha256,
            })
            .ToArray();

        var body = new JsonObject
        {
            ["schema"] = Schema,
            ["repo"] = repo.ToLowerInvariant(),
            ["path"] = path,
            ["ref"] = reference,
            ["commit"] = commit.ToLowerInvariant(),
            ["plugin_id"] = pluginId,
            ["version"] = version,
            ["manifest_sha256"] = manifestSha,
            ["files"] = new JsonArray(sorted),
        };
        return Sha256Hex(Canonicalize(body));
    }

    private static string? PublicKeyId(JsonObject jwk)
    {
        try
        {
            var core = new JsonObject
            {
                ["crv"] = jwk["crv"]?.GetValue<string>(),
                ["kty"] = jwk["kty"]?.GetValue<string>(),
                ["x"] = jwk["x"]?.GetValue<string>(),
                ["y"] = jwk["y"]?.GetValue<string>(),
            };
            var hex = Sha256Hex(Canonicalize(core));
            return $"p256-{hex[..16]}";
        }
        catch
        {
            return null;
        }
    }

    private static bool VerifySignature(JsonObject publicJwk, string canonical, string? signatureBase64Url)
    {
        if (string.IsNullOrEmpty(signatureBase64Url)) return false;
        try
        {
            var x = Base64UrlDecode(publicJwk["x"]!.GetValue<string>());
            var y = Base64UrlDecode(publicJwk["y"]!.GetValue<string>());
            using var ec = ECDsa.Create(new ECParameters
            {
                Curve = ECCurve.NamedCurves.nistP256,
                Q = new ECPoint { X = x, Y = y },
            });
            var data = Encoding.UTF8.GetBytes(canonical);
            var signature = Base64UrlDecode(signatureBase64Url);
            return ec.VerifyData(data, signature, HashAlgorithmName.SHA256,
                DSASignatureFormat.IeeeP1363FixedFieldConcatenation);
        }
        catch
        {
            return false;
        }
    }

    private static JsonObject Project(JsonObject source, HashSet<string> allowed)
    {
        // 先深拷贝再删字段，保留 JSON null 与嵌套结构；规范化时 key 会统一排序。
        var copy = JsonNode.Parse(source.ToJsonString())!.AsObject();
        foreach (var key in copy.Select(kv => kv.Key).Where(k => !allowed.Contains(k)).ToList())
        {
            copy.Remove(key);
        }
        return copy;
    }

    private static string Canonicalize(JsonNode? node)
    {
        using var ms = new MemoryStream();
        using (var writer = new Utf8JsonWriter(ms, CanonicalOptions))
        {
            WriteCanonical(node, writer);
        }
        return Encoding.UTF8.GetString(ms.ToArray());
    }

    private static void WriteCanonical(JsonNode? node, Utf8JsonWriter writer)
    {
        switch (node)
        {
            case null:
                writer.WriteNullValue();
                break;
            case JsonObject obj:
                writer.WriteStartObject();
                foreach (var kv in obj.OrderBy(k => k.Key, StringComparer.Ordinal))
                {
                    writer.WritePropertyName(kv.Key);
                    WriteCanonical(kv.Value, writer);
                }
                writer.WriteEndObject();
                break;
            case JsonArray array:
                writer.WriteStartArray();
                foreach (var item in array) WriteCanonical(item, writer);
                writer.WriteEndArray();
                break;
            default:
                // JsonValue 直接写原始 token，避免数字被转成浮点格式。
                node!.WriteTo(writer);
                break;
        }
    }

    private static bool TryParseTime(JsonNode? node, out DateTimeOffset value)
    {
        value = default;
        var text = node?.GetValue<string>();
        return !string.IsNullOrWhiteSpace(text) && DateTimeOffset.TryParse(text, out value);
    }

    private static bool IsSafeRelativePath(string path)
    {
        if (string.IsNullOrEmpty(path) || path.StartsWith('/') || path.Contains('\\') || path.Contains(':'))
            return false;
        return path.Split('/').All(part => part.Length > 0 && part != "." && part != "..");
    }

    private static byte[] Base64UrlDecode(string text)
    {
        var s = text.Replace('-', '+').Replace('_', '/');
        switch (s.Length % 4)
        {
            case 2: s += "=="; break;
            case 3: s += "="; break;
        }
        return Convert.FromBase64String(s);
    }

    private static string Sha256Hex(string text)
    {
        var bytes = SHA256.HashData(Encoding.UTF8.GetBytes(text));
        return Convert.ToHexString(bytes).ToLowerInvariant();
    }

    private static PluginAttestationResult Fail(string reason) => new()
    {
        Trusted = false,
        Reason = reason,
    };
}
