/* Ohmydesk 插件可信凭证客户端验签（经典脚本，暴露 window.OhmydeskPluginTrust）
 * 内置离线根公钥；只做本地验签提示，任何情况下都不阻止安装。
 */
(function () {
  'use strict';

  const TRUST_ROOT = {
  "schema": 1,
  "issuer": "ohmydesk-plugin-trust-root",
  "root_keys": {
    "p256-6749b27da30d36b1": {
      "kty": "EC",
      "crv": "P-256",
      "x": "BgdolFDkXjAhcattqqUaF582Dg3qV_Lt1sf4kE8jX18",
      "y": "ULpiOz8S6fcKKniQA1DxQ1RRG5m_0HifRC0Nzg_KtBs",
      "ext": true,
      "key_ops": [
        "verify"
      ]
    }
  }
};
  const SCHEMA = 1;
  const CERT_TYPE = 'ohmydesk-plugin-worker-cert';
  const ATTESTATION_KIND = 'ohmydesk-plugin-attestation';
  const ATTESTATION_ENVELOPE_KIND = 'ohmydesk-plugin-attestation-envelope';
  const ATTESTATION_SCOPE = 'plugin-attestation';
  const SIGNATURE_ALG = 'ECDSA_P256_SHA256';
  const ECDSA_PARAMS = { name: 'ECDSA', namedCurve: 'P-256' };

  function canonicalize(value) {
    if (value === null) return 'null';
    if (typeof value === 'string' || typeof value === 'boolean') return JSON.stringify(value);
    if (typeof value === 'number') {
      if (!Number.isFinite(value)) throw new Error('canonical JSON 不支持 NaN/Infinity');
      return JSON.stringify(value);
    }
    if (Array.isArray(value)) {
      return `[${value.map((item) => (item === undefined ? 'null' : canonicalize(item))).join(',')}]`;
    }
    if (typeof value === 'object') {
      const keys = Object.keys(value).filter((key) => value[key] !== undefined).sort();
      return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalize(value[key])}`).join(',')}}`;
    }
    throw new Error(`canonical JSON 不支持类型：${typeof value}`);
  }

  function utf8(value) {
    return new TextEncoder().encode(String(value));
  }

  function bytesToHex(bytes) {
    let out = '';
    for (const byte of bytes) out += byte.toString(16).padStart(2, '0');
    return out;
  }

  function base64ToBytes(value) {
    const normalized = String(value).replace(/\s+/g, '');
    const binary = atob(normalized);
    const out = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) out[i] = binary.charCodeAt(i);
    return out;
  }

  function base64UrlToBytes(value) {
    let normalized = String(value || '').replace(/-/g, '+').replace(/_/g, '/');
    while (normalized.length % 4) normalized += '=';
    return base64ToBytes(normalized);
  }

  function normalizePublicJwk(jwk) {
    if (!jwk || jwk.kty !== 'EC' || jwk.crv !== 'P-256' || !jwk.x || !jwk.y) {
      throw new Error('只支持 EC P-256 JWK 公钥');
    }
    return {
      kty: 'EC',
      crv: 'P-256',
      x: jwk.x,
      y: jwk.y,
      ext: true,
      key_ops: ['verify'],
    };
  }

  async function sha256Bytes(input) {
    if (!globalThis.crypto || !globalThis.crypto.subtle) {
      throw new Error('当前环境不支持 WebCrypto');
    }
    let bytes;
    if (input instanceof Uint8Array) bytes = input;
    else if (input instanceof ArrayBuffer) bytes = new Uint8Array(input);
    else bytes = utf8(input);
    return new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  }

  async function sha256Hex(input) {
    return bytesToHex(await sha256Bytes(input));
  }

  async function publicKeyId(jwk) {
    const normalized = normalizePublicJwk(jwk);
    const core = { crv: normalized.crv, kty: normalized.kty, x: normalized.x, y: normalized.y };
    return `p256-${(await sha256Hex(canonicalize(core))).slice(0, 16)}`;
  }

  async function importPublicKey(jwk) {
    return crypto.subtle.importKey('jwk', normalizePublicJwk(jwk), ECDSA_PARAMS, false, ['verify']);
  }

  async function verifyCanonical(publicKey, payload, signatureBase64Url) {
    try {
      const signature = base64UrlToBytes(signatureBase64Url);
      return await crypto.subtle.verify(
        { name: 'ECDSA', hash: 'SHA-256' },
        publicKey,
        signature,
        utf8(canonicalize(payload)),
      );
    } catch {
      return false;
    }
  }

  function comparePaths(a, b) {
    return a < b ? -1 : a > b ? 1 : 0;
  }

  function sortedFiles(files) {
    return [...(files || [])]
      .map((file) => ({ path: file.path, size: file.size, sha256: file.sha256 }))
      .sort((a, b) => comparePaths(a.path, b.path));
  }

  async function computeSnapshotDigest({ repo, path = '', ref, commit, pluginId, version, manifestSha256, files }) {
    const body = {
      schema: 1,
      repo: String(repo).toLowerCase(),
      path: path || '',
      ref,
      commit: String(commit).toLowerCase(),
      plugin_id: pluginId,
      version,
      manifest_sha256: manifestSha256,
      files: sortedFiles(files),
    };
    return sha256Hex(canonicalize(body));
  }

  function certificatePayload(cert) {
    return {
      schema: cert.schema,
      type: cert.type,
      issuer: cert.issuer,
      issuer_key_id: cert.issuer_key_id,
      key_id: cert.key_id,
      public_key: cert.public_key,
      scopes: cert.scopes,
      not_before: cert.not_before,
      not_after: cert.not_after,
    };
  }

  function attestationPayload(attestation) {
    return {
      schema: attestation.schema,
      kind: attestation.kind,
      issuer: attestation.issuer,
      key_id: attestation.key_id,
      subject: attestation.subject,
      permissions: attestation.permissions,
      files: attestation.files,
      review: attestation.review,
      issued_at: attestation.issued_at,
      expires_at: attestation.expires_at,
    };
  }

  function fail(reason, extra = {}) {
    return { trusted: false, status: 'unverified', reason, warnings: [], ...extra };
  }

  function parseTime(value) {
    const ms = Date.parse(String(value || ''));
    return Number.isFinite(ms) ? ms : NaN;
  }

  function resolveRootKey(trustRoot, keyId) {
    if (!trustRoot || typeof trustRoot !== 'object') return null;
    const keys = trustRoot.root_keys || trustRoot.rootKeys;
    if (keys && typeof keys === 'object' && !Array.isArray(keys)) return keys[keyId] || null;
    if (Array.isArray(keys)) {
      const found = keys.find((entry) => entry && entry.key_id === keyId);
      return found ? (found.public_key || found.publicKey || null) : null;
    }
    if (trustRoot.key_id && trustRoot.key_id === keyId && trustRoot.public_key) return trustRoot.public_key;
    return null;
  }

  async function sha256FromExpectedFile(file) {
    if (file.sha256) return { sha256: file.sha256, size: file.size ?? null };
    let bytes;
    if (file.bytes instanceof Uint8Array) bytes = file.bytes;
    else if (file.bytes instanceof ArrayBuffer) bytes = new Uint8Array(file.bytes);
    else if (typeof file.content === 'string') bytes = utf8(file.content);
    else return null;
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
    return { sha256: bytesToHex(digest), size: bytes.length };
  }

  async function verifyEnvelopeInner(envelope, expected = {}, options = {}) {
    const trustRoot = options.trustRoot || TRUST_ROOT;
    const now = options.now ?? Date.now();
    if (!envelope || typeof envelope !== 'object') return fail('未提供插件可信凭证');
    if (envelope.schema !== SCHEMA || envelope.kind !== ATTESTATION_ENVELOPE_KIND) return fail('凭证格式不支持');
    const cert = envelope.certificate;
    const attestation = envelope.attestation;
    if (!cert || !attestation) return fail('凭证缺少 certificate 或 attestation');

    if (cert.schema !== 1 || cert.type !== CERT_TYPE) return fail('签名公钥证书类型非法');
    if (!Array.isArray(cert.scopes) || !cert.scopes.includes(ATTESTATION_SCOPE)) {
      return fail('签名公钥证书不包含插件凭证签发权限');
    }
    const certNotBefore = parseTime(cert.not_before);
    const certNotAfter = parseTime(cert.not_after);
    if (!Number.isFinite(certNotBefore) || !Number.isFinite(certNotAfter)) return fail('签名公钥证书时间非法');
    if (now < certNotBefore) return fail('签名公钥证书尚未生效');
    if (now > certNotAfter) return fail('签名公钥证书已过期');

    const rootKeyJwk = resolveRootKey(trustRoot, cert.issuer_key_id);
    if (!rootKeyJwk) return fail('内置信任根中没有匹配的根公钥，凭证不可信');
    try {
      const rootPublicKey = await importPublicKey(rootKeyJwk);
      const certOk = await verifyCanonical(rootPublicKey, certificatePayload(cert), cert.signature && cert.signature.value);
      if (!certOk) return fail('签名公钥证书的根签名无效，凭证不可信');
    } catch (_) {
      return fail('内置根公钥格式非法');
    }

    try {
      const certKeyId = await publicKeyId(normalizePublicJwk(cert.public_key));
      if (certKeyId !== cert.key_id) return fail('签名公钥证书 key_id 与公钥不匹配');
    } catch (_) {
      return fail('签名公钥证书公钥格式非法');
    }

    if (attestation.schema !== SCHEMA || attestation.kind !== ATTESTATION_KIND) return fail('插件凭证格式非法');
    if (attestation.key_id !== cert.key_id) return fail('插件凭证与签名公钥证书不匹配');
    if (!attestation.signature || attestation.signature.alg !== SIGNATURE_ALG) return fail('插件凭证签名算法不支持');
    if (typeof attestation.issuer !== 'string' || !attestation.issuer.trim()) return fail('插件凭证缺少签发者');

    try {
      const signerKey = await importPublicKey(cert.public_key);
      const payloadOk = await verifyCanonical(signerKey, attestationPayload(attestation), attestation.signature.value);
      if (!payloadOk) return fail('插件凭证签名无效，内容可能已被替换');
    } catch (_) {
      return fail('签名公钥无法用于验签');
    }

    const issuedAt = parseTime(attestation.issued_at);
    const expiresAt = parseTime(attestation.expires_at);
    if (!Number.isFinite(issuedAt) || !Number.isFinite(expiresAt)) return fail('插件凭证时间非法');
    if (now > expiresAt) return fail('插件凭证已过期');

    const subject = attestation.subject || {};
    if (expected.repo && String(subject.repo || '').toLowerCase() !== String(expected.repo).toLowerCase()) {
      return fail('凭证对应的插件仓库不匹配');
    }
    if (expected.path !== undefined && String(subject.path || '') !== String(expected.path || '')) {
      return fail('凭证对应的插件路径不匹配');
    }
    if (expected.pluginId && subject.plugin_id !== expected.pluginId) return fail('凭证对应的插件 id 不匹配');
    if (expected.version && subject.version !== expected.version) return fail('凭证对应的插件版本不匹配');
    if (expected.ref && subject.ref !== expected.ref) return fail('凭证对应的 tag 不匹配');
    if (expected.commit && String(subject.commit || '').toLowerCase() !== String(expected.commit).toLowerCase()) {
      return fail('凭证对应的 commit 不匹配');
    }

    const signedFiles = sortedFiles(attestation.files || []);
    if (!signedFiles.length) return fail('插件凭证没有文件摘要');
    const manifestEntry = signedFiles.find((file) => file.path === subject.manifest_path);
    if (!manifestEntry || manifestEntry.sha256 !== subject.manifest_sha256) {
      return fail('manifest 哈希与凭证文件列表不一致');
    }

    const recomputedDigest = await computeSnapshotDigest({
      repo: subject.repo,
      path: subject.path || '',
      ref: subject.ref,
      commit: subject.commit,
      pluginId: subject.plugin_id,
      version: subject.version,
      manifestSha256: subject.manifest_sha256,
      files: signedFiles,
    });
    if (recomputedDigest !== subject.digest) return fail('凭证项目摘要与签名内容不一致');

    if (Array.isArray(expected.files)) {
      const expectedFiles = [];
      for (const file of expected.files) {
        const digest = await sha256FromExpectedFile(file);
        if (!digest) return fail(`待校验文件缺少内容或哈希：${file.path}`);
        expectedFiles.push({ path: file.path, size: digest.size ?? file.size, sha256: digest.sha256 });
      }
      const sortedExpected = sortedFiles(expectedFiles);
      if (sortedExpected.length !== signedFiles.length) return fail('本地插件文件数量与凭证不一致');
      for (let i = 0; i < signedFiles.length; i += 1) {
        const signed = signedFiles[i];
        const actual = sortedExpected[i];
        if (signed.path !== actual.path || signed.sha256 !== actual.sha256) {
          return fail(`本地插件文件与凭证不一致：${signed.path}`);
        }
        if (actual.size != null && signed.size !== actual.size) {
          return fail(`本地插件文件大小与凭证不一致：${signed.path}`);
        }
      }
    }

    if (expected.digest && String(expected.digest).toLowerCase() !== String(subject.digest).toLowerCase()) {
      return fail('本地计算的插件摘要与凭证不一致');
    }

    return {
      trusted: true,
      status: 'trusted',
      reason: '',
      warnings: [],
      tier: attestation.review && attestation.review.tier ? attestation.review.tier : 'unknown',
      subject,
      files: signedFiles,
      review: attestation.review,
      certificate: cert,
      attestation,
    };
  }

  async function verifyEnvelope(envelope, expected = {}, options = {}) {
    try {
      return await verifyEnvelopeInner(envelope, expected, options);
    } catch (err) {
      return fail(`校验过程出错：${err && err.message ? err.message : err}`);
    }
  }

  function tierLabel(tier) {
    if (tier === 'builtin') return '内置签名';
    if (tier === 'human') return '人工复核';
    if (tier === 'ai') return 'AI 审查';
    if (tier === 'unknown' || !tier) return '已签发';
    return '已签发';
  }

  function trustBadgeLabel(result) {
    if (!result || !result.trusted) return '未验证';
    return tierLabel(result.tier);
  }

  function formatTrustNotice(result) {
    if (!result) return { level: 'warning', blockInstall: false, tier: 'unknown', message: '未找到插件可信凭证，仍可继续安装。' };
    if (result.trusted) {
      const label = tierLabel(result.tier);
      return {
        level: 'info',
        blockInstall: false,
        tier: result.tier,
        message: `插件凭证可信（${label}）。`,
      };
    }
    if (result.status === 'missing') {
      return { level: 'warning', blockInstall: false, tier: 'unknown', message: '未找到插件可信凭证，仍可继续安装。' };
    }
    return {
      level: 'warning',
      blockInstall: false,
      tier: result.tier || 'unknown',
      message: `未找到可信凭证或凭证不可信（${result.reason || '未验证'}），仍可继续安装。`,
    };
  }

  window.OhmydeskPluginTrust = Object.freeze({
    VERSION: '1.0.0',
    TRUST_ROOT,
    TRUST_ROOT_KEY_IDS: Object.freeze(Object.keys(TRUST_ROOT.root_keys || {})),
    verifyEnvelope,
    formatTrustNotice,
    tierLabel,
    trustBadgeLabel,
  });
})();