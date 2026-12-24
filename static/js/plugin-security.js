/*
 * 插件 manifest / 权限 / HTML 清洗。
 *
 * 这个文件是普通脚本，暴露 window.OhmydeskPluginSecurity，供 app.js 使用；
 * Worker 不直接依赖它，所有权限判断都在宿主侧完成。
 */
(() => {
  'use strict';

  const MANIFEST_SCHEMA = 1;
  const ID_RE = /^[a-z0-9][a-z0-9-]*$/;
  const SEMVER_RE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
  const MAX_SETTINGS = 48;
  const MAX_TAGS = 8;
  const TAG_RE = /^[A-Za-z0-9\u4e00-\u9fa5][A-Za-z0-9\u4e00-\u9fa5 ._+#-]{0,15}$/;
  const MAX_SETTINGS_HTML = 120000;
  const MAX_HTML = 240000;

  // 插件唯一能调用的宿主能力。新增能力必须同时更新这里、docs/PLUGIN-SPEC.md
  // 和 scripts/check-plugins.mjs。
  const APIS = new Set([
    'http',
    'storage',
    'media',
    'openExternal',
    'clipboard',
    'notify',
    '*',
  ]);

  // Native Host 只暴露明确命名的接口；动作类接口要单独在 manifest 里声明。
  const NATIVE_HOST_OPS = new Set([
    'health',
    'sysinfo',
    'shortcuts',
    'lyrics',
    'media',
    'clipboard',
    'open-url',
    'launch',
    'convert',
    'convert-status',
    'convert-file',
    'media-file',
    'arknights',
    'http',
    '*',
  ]);

  const SETTING_TYPES = new Set(['text', 'number', 'textarea', 'select', 'switch', 'list', 'shortcuts']);
  const RISKY_APIS = new Set(['openExternal', 'clipboard', 'notify']);
  const RISKY_NATIVE_HOST = new Set([
    'open-url', 'launch', 'clipboard', 'convert', 'convert-file', 'media-file', 'http',
  ]);
  const NATIVE_HOST_WARNING_TEXT = {
    sysinfo: 'Native Host sysinfo：可读取系统与硬件信息。',
    shortcuts: 'Native Host shortcuts：可读取桌面快捷方式、开始菜单与本地路径。',
    lyrics: 'Native Host lyrics：可读取当前媒体歌词。',
    media: 'Native Host media：可读取并控制本机媒体播放。',
    clipboard: 'Native Host clipboard：可读取并写入剪贴板内容。',
    'open-url': 'Native Host open-url：可调用系统默认浏览器打开链接。',
    launch: 'Native Host launch：可启动本机应用或打开指定路径。',
    convert: 'Native Host convert：可读取本地文件并提交到转换服务。',
    'convert-file': 'Native Host convert-file：可读取本地文件并提交到转换服务。',
    'media-file': 'Native Host media-file：可通过本机服务读取本地媒体文件。',
    arknights: 'Native Host arknights：可读取并操作森空岛 / 明日方舟账户数据。',
    http: 'Native Host http：可通过本机宿主发起网络请求，可能携带本机凭据。',
  };

  function list(value) {
    return Array.isArray(value) ? value : [];
  }

  function normalizeStringList(value, fieldName) {
    if (value == null) return [];
    if (!Array.isArray(value)) throw new Error(`manifest.${fieldName} 必须是数组`);
    const out = [];
    const seen = new Set();
    for (const item of value) {
      const text = String(item == null ? '' : item).trim();
      if (!text) continue;
      if (seen.has(text)) continue;
      seen.add(text);
      out.push(text);
    }
    if (out.length > 64) throw new Error(`manifest.${fieldName} 条目过多`);
    return out;
  }

  function normalizeOrigin(value) {
    const text = String(value || '').trim();
    if (!text) return '';
    if (text === '*' || text === 'self') return text;
    let url;
    try { url = new URL(text); } catch (_) { throw new Error(`manifest.cors 不是合法域：${text}`); }
    if (url.protocol !== 'https:' && url.protocol !== 'http:') {
      throw new Error(`manifest.cors 只允许 http/https：${text}`);
    }
    if (url.username || url.password) throw new Error(`manifest.cors 不能包含账号密码：${text}`);
    return url.origin;
  }

  function normalizeCors(value) {
    return normalizeStringList(value, 'cors').map(normalizeOrigin);
  }

  function normalizeTags(value) {
    const out = normalizeStringList(value, 'tags');
    if (out.length > MAX_TAGS) throw new Error(`manifest.tags 最多 ${MAX_TAGS} 个`);
    for (const item of out) {
      if (!TAG_RE.test(item)) throw new Error(`manifest.tags 含非法标签：${item}`);
    }
    return out;
  }

  function normalizeApis(value) {
    const out = normalizeStringList(value, 'apis');
    for (const item of out) {
      if (!APIS.has(item)) throw new Error(`manifest.apis 含未知能力：${item}`);
    }
    return out;
  }

  function normalizeNativeHost(value) {
    const out = normalizeStringList(value, 'nativeHost');
    for (const item of out) {
      if (!NATIVE_HOST_OPS.has(item)) throw new Error(`manifest.nativeHost 含未知接口：${item}`);
    }
    return out;
  }

  // Python sidecar：插件自带的 .py 入口，由宿主拉起独立进程。
  // 它拿的是和宿主同级的用户权限，不是沙箱，所以一律按高危对待。
  function normalizeSidecar(value) {
    if (value == null || value === false) return null;
    if (typeof value !== 'object' || Array.isArray(value)) throw new Error('manifest.sidecar 必须是对象');
    const entry = String(value.entry || '').trim();
    if (!entry) throw new Error('manifest.sidecar.entry 不能为空');
    if (/^[\\/]/.test(entry) || /^[A-Za-z]:[\\/]/.test(entry) || entry.split(/[\\/]/).includes('..')) {
      throw new Error('manifest.sidecar.entry 必须是插件目录内的相对路径');
    }
    if (!/\.py$/i.test(entry)) throw new Error('manifest.sidecar.entry 必须是 .py 脚本');
    const timeout = Number(value.timeoutMs);
    return {
      entry,
      timeoutMs: Number.isFinite(timeout) ? Math.min(120000, Math.max(1000, Math.round(timeout))) : 30000,
    };
  }

  function normalizeSettings(value) {
    if (value == null) return [];
    if (!Array.isArray(value)) throw new Error('manifest.settings 必须是数组');
    if (value.length > MAX_SETTINGS) throw new Error('manifest.settings 条目过多');
    return value
      .filter((field) => field && typeof field === 'object')
      .map((field) => {
        const out = { ...field };
        out.key = String(out.key || '');
        out.label = String(out.label || out.key || '');
        out.type = String(out.type || 'text');
        if (!SETTING_TYPES.has(out.type)) out.type = 'text';
        if (out.type === 'select') {
          out.options = list(out.options)
            .filter((option) => option && option.value != null)
            .slice(0, 40)
            .map((option) => ({ value: String(option.value), label: String(option.label || option.value) }));
        }
        if (out.type === 'list') out.columns = list(out.columns).slice(0, 12);
        return out;
      })
      .filter((field) => field.key && /^[A-Za-z][A-Za-z0-9_-]*$/.test(field.key));
  }

  function riskOf(manifest) {
    if (manifest.sidecar) return 'high';
    if (['cors', 'apis', 'nativeHost'].some((key) => list(manifest[key]).includes('*'))) return 'high';
    if (list(manifest.apis).some((item) => RISKY_APIS.has(item))) return 'medium';
    if (list(manifest.nativeHost).some((item) => RISKY_NATIVE_HOST.has(item))) return 'medium';
    return 'low';
  }

  function normalizeManifest(raw, expected = {}) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('manifest 必须是 JSON 对象');
    if (Number(raw.schema) !== MANIFEST_SCHEMA) throw new Error(`manifest.schema 必须是 ${MANIFEST_SCHEMA}`);
    const id = String(raw.id || '').trim();
    if (!ID_RE.test(id)) throw new Error('manifest.id 必须是 kebab-case');
    if (expected.id && String(expected.id) !== id) throw new Error(`manifest.id=${id} 与插件 ${expected.id} 不一致`);
    const version = String(raw.version || '').trim();
    if (!SEMVER_RE.test(version)) throw new Error('manifest.version 必须是语义化版本');
    // 已安装卡片可能还带着旧版本号；manifest 版本由文件本身决定，不因
    // 组件的 pluginVersion 过期而拒绝加载。安装器会单独比较版本。
    if (expected.version && String(expected.version) !== version) {
      // no-op: 保留兼容，不把旧卡片锁死
    }
    const name = String(raw.name || '').trim();
    if (!name) throw new Error('manifest.name 不能为空');

    const manifest = {
      schema: MANIFEST_SCHEMA,
      id,
      name,
      version,
      author: String(raw.author || '').trim(),
      description: String(raw.description || '').trim().slice(0, 1000),
      tags: normalizeTags(raw.tags),
      entry: String(raw.entry || '').trim(),
      cors: normalizeCors(raw.cors),
      apis: normalizeApis(raw.apis),
      nativeHost: normalizeNativeHost(raw.nativeHost),
      settings: normalizeSettings(raw.settings),
      settingsHtml: typeof raw.settingsHtml === 'string' ? raw.settingsHtml.slice(0, MAX_SETTINGS_HTML) : '',
      allowLocalNetwork: raw.allowLocalNetwork === true,
      sidecar: normalizeSidecar(raw.sidecar),
    };
    manifest.risk = riskOf(manifest);
    return manifest;
  }

  function isWildcard(listValue) {
    return list(listValue).includes('*');
  }

  function riskLabel(risk) {
    return risk === 'high' ? '高危' : risk === 'medium' ? '中风险' : '低风险';
  }

  function permissionText(manifest) {
    if (!manifest) return '未声明权限';
    const bits = [];
    const cors = list(manifest.cors);
    const apis = list(manifest.apis);
    const nativeHost = list(manifest.nativeHost);
    if (cors.length) bits.push(`CORS：${cors.includes('*') ? '任意域（*）' : cors.join('、')}`);
    else bits.push('CORS：不联网');
    if (apis.length) bits.push(`API：${apis.join('、')}`);
    if (nativeHost.length) bits.push(`Native Host：${nativeHost.join('、')}`);
    if (manifest.allowLocalNetwork) bits.push('局域网：允许访问 localhost / 局域网');
    if (manifest.sidecar) bits.push(`外部脚本：${manifest.sidecar.entry}（Python，用户权限）`);
    return bits.join('；');
  }

  function manifestWarnings(manifest) {
    const warnings = [];
    const cors = list(manifest.cors);
    const apis = list(manifest.apis);
    const nativeHost = list(manifest.nativeHost);
    if (cors.includes('*')) {
      warnings.push('CORS 声明为 *：插件可以把数据发往任意网站，存在数据外传风险。');
    }
    if (apis.includes('*')) {
      warnings.push('apis 声明为 *：插件可调用全部宿主 API，包括存储和外部打开能力。');
    }
    if (nativeHost.includes('*')) {
      warnings.push('Native Host 声明为 *：插件可调用全部本机能力。');
    } else {
      for (const op of nativeHost) {
        const text = NATIVE_HOST_WARNING_TEXT[op];
        if (text) warnings.push(text);
      }
    }
    if (manifest.allowLocalNetwork) {
      warnings.push('允许访问 localhost / 局域网：插件可能探测本机服务。');
    }
    if (cors.includes('http://') || cors.some((origin) => origin.startsWith('http://'))) {
      warnings.push('CORS 含明文 http:// 域：数据可能被中间人读取。');
    }
    if (manifest.sidecar) {
      warnings.push('声明了 Python sidecar：脚本以你的用户权限运行，可以读写文件、调用系统接口，不受插件 Worker 沙箱限制。');
    }
    return warnings;
  }

  function permissionsOf(manifest) {
    const sidecarEntry = manifest?.sidecar?.entry ? String(manifest.sidecar.entry) : '';
    return {
      cors: list(manifest?.cors).map(String),
      apis: list(manifest?.apis).map(String),
      nativeHost: list(manifest?.nativeHost).map(String),
      allowLocalNetwork: manifest?.allowLocalNetwork === true,
      sidecar: sidecarEntry ? { entry: sidecarEntry } : null,
      risk: manifest?.risk || 'low',
    };
  }

  function permissionDelta(previous, next) {
    if (!previous) return [];
    const changes = [];
    const groups = [
      ['cors', 'CORS'],
      ['apis', 'API'],
      ['nativeHost', 'Native Host'],
    ];
    for (const [key, label] of groups) {
      const before = new Set(list(previous?.[key]).map(String));
      const after = new Set(list(next?.[key]).map(String));
      const added = [...after].filter((item) => !before.has(item));
      const removed = [...before].filter((item) => !after.has(item));
      if (added.length) changes.push(`${label} 新增 ${added.join('、')}`);
      if (removed.length) changes.push(`${label} 移除 ${removed.join('、')}`);
    }
    if (Boolean(previous?.allowLocalNetwork) !== Boolean(next?.allowLocalNetwork)) {
      changes.push(next?.allowLocalNetwork
        ? '新增局域网访问：允许访问 localhost / 局域网'
        : '移除局域网访问：不再允许 localhost / 局域网');
    }
    const beforeSidecar = String(previous?.sidecar?.entry || previous?.sidecar || '').trim();
    const afterSidecar = String(next?.sidecar?.entry || next?.sidecar || '').trim();
    if (afterSidecar && !beforeSidecar) {
      changes.push(`新增外部脚本 sidecar：${afterSidecar}（Python，用户权限）`);
    } else if (!afterSidecar && beforeSidecar) {
      changes.push(`移除外部脚本 sidecar：${beforeSidecar}`);
    } else if (afterSidecar && beforeSidecar && afterSidecar !== beforeSidecar) {
      changes.push(`外部脚本 sidecar 入口变更：${beforeSidecar} → ${afterSidecar}`);
    }
    const rank = { low: 0, medium: 1, high: 2 };
    if ((rank[next?.risk] || 0) > (rank[previous?.risk] || 0)) {
      changes.push(`风险等级 ${previous?.risk || 'low'} → ${next?.risk || 'low'}`);
    }
    return changes;
  }

  function parseIPv4(host) {
    const parts = String(host || '').split('.');
    if (parts.length !== 4) return null;
    const bytes = [];
    for (const part of parts) {
      if (!/^\d{1,3}$/.test(part)) return null;
      const value = Number(part);
      if (value < 0 || value > 255) return null;
      bytes.push(value);
    }
    return bytes;
  }

  function isPrivateIPv4Bytes(b) {
    if (!b || b.length !== 4) return false;
    if (b[0] === 0 || b[0] === 10 || b[0] === 127) return true;
    if (b[0] === 100 && b[1] >= 64 && b[1] <= 127) return true;
    if (b[0] === 169 && b[1] === 254) return true;
    if (b[0] === 172 && b[1] >= 16 && b[1] <= 31) return true;
    if (b[0] === 192 && b[1] === 168) return true;
    if (b[0] === 192 && b[1] === 0 && b[2] === 0) return true;
    if (b[0] === 198 && (b[1] === 18 || b[1] === 19)) return true;
    if (b[0] >= 224) return true;
    return false;
  }

  function parseIPv6Groups(raw) {
    let host = String(raw || '').trim().toLowerCase();
    if (host.startsWith('[') && host.endsWith(']')) host = host.slice(1, -1);
    if (host.includes('%')) host = host.split('%')[0];
    if (!host.includes(':')) return null;

    if (host.includes('.')) {
      const lastColon = host.lastIndexOf(':');
      if (lastColon < 0) return null;
      const v4 = parseIPv4(host.slice(lastColon + 1));
      if (!v4) return null;
      const hi = ((v4[0] << 8) | v4[1]).toString(16);
      const lo = ((v4[2] << 8) | v4[3]).toString(16);
      host = `${host.slice(0, lastColon + 1)}${hi}:${lo}`;
    }

    const parseGroups = (text) => {
      if (!text) return [];
      const out = [];
      for (const part of text.split(':')) {
        if (!/^[0-9a-f]{1,4}$/.test(part)) return null;
        out.push(parseInt(part, 16));
      }
      return out;
    };

    if (host.includes('::')) {
      const halves = host.split('::');
      if (halves.length !== 2) return null;
      const left = parseGroups(halves[0]);
      const right = parseGroups(halves[1]);
      if (!left || !right) return null;
      const zeros = 8 - left.length - right.length;
      if (zeros < 1) return null;
      return [...left, ...Array(zeros).fill(0), ...right];
    }

    const groups = parseGroups(host);
    return groups && groups.length === 8 ? groups : null;
  }

  function isPrivateIPv6Groups(g) {
    if (!g || g.length !== 8) return false;
    if (g.every((part) => part === 0)) return true;
    if (g.slice(0, 7).every((part) => part === 0) && g[7] === 1) return true;
    if ((g[0] & 0xfe00) === 0xfc00) return true; // fc00::/7 unique local
    if ((g[0] & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
    if ((g[0] & 0xffc0) === 0xfec0) return true; // fec0::/10 site-local
    if ((g[0] & 0xff00) === 0xff00) return true; // ff00::/8 multicast
    const embeddedV4 = () => isPrivateIPv4Bytes([
      (g[6] >> 8) & 0xff, g[6] & 0xff,
      (g[7] >> 8) & 0xff, g[7] & 0xff,
    ]);
    // IPv4-mapped ::ffff:0:0/96 与 IPv4-compatible ::/96。
    if (g[0] === 0 && g[1] === 0 && g[2] === 0 && g[3] === 0 && g[4] === 0) {
      if (g[5] === 0xffff || g[5] === 0) return embeddedV4();
    }
    // NAT64 64:ff9b::/96。
    if (g[0] === 0x64 && g[1] === 0xff9b && g[2] === 0 && g[3] === 0 &&
        g[4] === 0 && g[5] === 0) {
      return embeddedV4();
    }
    return false;
  }

  function isPrivateHost(hostname) {
    const host = String(hostname || '').toLowerCase().replace(/^\[|\]$/g, '').replace(/\.+$/, '');
    if (!host) return true;
    if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local')) return true;
    const v4 = parseIPv4(host);
    if (v4) return isPrivateIPv4Bytes(v4);
    if (host.includes(':')) {
      const groups = parseIPv6Groups(host);
      return groups ? isPrivateIPv6Groups(groups) : true;
    }
    return false;
  }

  // Native Host 与 WebResourceRequested 暴露在页面同源下的内部接口路径。
  // 插件通用 HTTP 即使声明了 allowLocalNetwork / cors: self 也不能访问这些路径。
  const HOST_INTERNAL_EXACT = new Set([
    '/health', '/sysinfo', '/shortcuts', '/clipboard', '/open-url', '/launch',
    '/ui', '/api', '/client-log', '/settings', '/config', '/plugins', '/http',
    '/lyrics', '/arknights', '/media', '/media-file', '/app/exit', '/convert', '/icon',
  ]);
  const HOST_INTERNAL_PREFIXES = [
    '/desktop/', '/config/', '/media/', '/plugins/sync', '/plugins/toggle',
    '/plugins/delete', '/plugins/catalog', '/plugins/install', '/plugins/sidecar',
    '/plugins/stage', '/plugin-cache/', '/convert/', '/icon/', '/api/',
  ];

  function normalizeHostPath(pathname) {
    let path = String(pathname || '');
    try { path = decodeURIComponent(path); } catch (_) { /* 保留原始路径继续做字面匹配 */ }
    path = path.replace(/\\/g, '/').replace(/\/{2,}/g, '/').toLowerCase();
    if (path.length > 1) path = path.replace(/\/+$/, '');
    return path;
  }

  function isHostInternalPath(pathname) {
    const path = normalizeHostPath(pathname);
    if (!path || !path.startsWith('/')) return false;
    if (HOST_INTERNAL_EXACT.has(path)) return true;
    return HOST_INTERNAL_PREFIXES.some((prefix) => path.startsWith(prefix));
  }

  function originAllowed(manifest, rawUrl) {
    let url;
    try { url = new URL(String(rawUrl || '')); } catch (_) { return { ok: false, reason: '不是合法 URL' }; }
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return { ok: false, reason: '只允许 http/https' };
    if (url.username || url.password) return { ok: false, reason: 'URL 不能带账号密码' };
    if (typeof location !== 'undefined' &&
        String(url.hostname || '').toLowerCase() === String(location.hostname || '').toLowerCase() &&
        isHostInternalPath(url.pathname)) {
      return { ok: false, reason: '不能访问宿主内部接口' };
    }
    if (isPrivateHost(url.hostname) && !manifest.allowLocalNetwork) {
      return { ok: false, reason: 'manifest 未允许访问 localhost/局域网' };
    }
    if (url.protocol === 'http:' && !isPrivateHost(url.hostname)) {
      return { ok: false, reason: '远程接口必须使用 https' };
    }
    if (manifest.cors.includes('*')) return { ok: true };
    if (manifest.cors.includes('self') && url.origin === location.origin) return { ok: true };
    if (manifest.cors.includes(url.origin)) return { ok: true };
    return { ok: false, reason: `manifest.cors 未声明 ${url.origin}` };
  }

  // 允许的标签尽量覆盖返回数据卡片，但绝不接受脚本 / iframe / 表单。
  const ALLOWED_TAGS = new Set([
    'a', 'b', 'blockquote', 'br', 'code', 'dd', 'div', 'dl', 'dt', 'em',
    'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'hr', 'i', 'li', 'ol', 'p', 'pre',
    'section', 'small', 'span', 'strong', 'table', 'tbody', 'td', 'tfoot',
    'th', 'thead', 'tr', 'u', 'ul',
  ]);
  const SETTINGS_TAGS = new Set([
    ...ALLOWED_TAGS, 'label', 'input', 'select', 'option', 'button',
  ]);
  const DROP_TAGS = new Set([
    'script', 'style', 'iframe', 'frame', 'frameset', 'object', 'embed',
    'link', 'meta', 'base', 'form', 'textarea', 'svg', 'math', 'video',
    'audio', 'img', 'canvas', 'template',
  ]);
  const SAFE_INPUT_TYPES = new Set(['text', 'number', 'url', 'search', 'checkbox', 'radio', 'range', 'password']);


  const SAFE_STYLE_PROPS = new Set([
    'display', 'flex', 'flex-direction', 'flex-wrap', 'gap', 'align-items', 'align-self',
    'justify-content', 'width', 'height', 'min-width', 'max-width', 'min-height', 'max-height',
    'margin', 'margin-top', 'margin-right', 'margin-bottom', 'margin-left',
    'padding', 'padding-top', 'padding-right', 'padding-bottom', 'padding-left',
    'border', 'border-top', 'border-right', 'border-bottom', 'border-left',
    'border-color', 'border-style', 'border-width', 'border-radius',
    'background', 'background-color', 'color', 'font-size', 'font-weight',
    'letter-spacing', 'line-height', 'grid-template-columns', 'box-shadow', 'inset',
    'opacity', 'text-align', 'white-space', 'overflow', 'overflow-wrap', 'word-break',
  ]);

  const UNSAFE_STYLE_VALUE = /\\|\/\*|\*\/|["']|url\s*\(|(?:-webkit-)?image-set\s*\(|image\s*\(|(?:-webkit-)?cross-fade\s*\(|paint\s*\(|expression\s*\(|javascript\s*:|behavior\s*:|@import/i;

  function sanitizeInlineStyle(raw) {
    const out = [];
    for (const part of String(raw || '').split(';')) {
      const idx = part.indexOf(':');
      if (idx <= 0) continue;
      const prop = part.slice(0, idx).trim().toLowerCase();
      const value = part.slice(idx + 1).trim();
      if (!SAFE_STYLE_PROPS.has(prop)) continue;
      // 反斜杠/CSS 转义可把 \75 rl( 还原成 url(，image-set("…") 也能直接发起请求。
      if (!value || UNSAFE_STYLE_VALUE.test(value)) continue;
      out.push(`${prop}:${value}`);
    }
    return out.join(';');
  }

  function sanitizeAttributes(el, allowedTags) {
    for (const attr of [...el.attributes]) {
      const name = attr.name.toLowerCase();
      const value = attr.value || '';
      if (/^on/i.test(name)) { el.removeAttribute(attr.name); continue; }
      if (name === 'style') {
        const safeStyle = sanitizeInlineStyle(value);
        if (safeStyle) el.setAttribute('style', safeStyle);
        else el.removeAttribute('style');
        continue;
      }
      if (name === 'src' || name === 'srcset' || name === 'formaction' || name === 'xlink:href') {
        el.removeAttribute(attr.name); continue;
      }
      if (name === 'href') {
        let url;
        try { url = new URL(value, location.href); } catch (_) { el.removeAttribute(attr.name); continue; }
        if (url.protocol !== 'https:' && url.protocol !== 'http:') { el.removeAttribute(attr.name); continue; }
        el.setAttribute('href', url.href);
        el.setAttribute('target', '_blank');
        el.setAttribute('rel', 'noopener noreferrer');
        continue;
      }
      if (name === 'target' || name === 'rel') continue;
      if (name === 'type' && el.tagName.toLowerCase() === 'input') {
        if (!SAFE_INPUT_TYPES.has(value.toLowerCase())) el.setAttribute('type', 'text');
        continue;
      }
      const safe = name === 'class' || name === 'title' || name === 'role'
        || name.startsWith('aria-') || name.startsWith('data-')
        || (allowedTags.has('input') && ['type', 'placeholder', 'min', 'max', 'step', 'value', 'checked', 'disabled'].includes(name))
        || (allowedTags.has('option') && ['value', 'selected', 'disabled'].includes(name))
        || (allowedTags.has('button') && name === 'disabled');
      if (!safe) el.removeAttribute(attr.name);
    }
  }

  function sanitizeHtml(raw, options = {}) {
    const text = String(raw == null ? '' : raw);
    if (!text) return '';
    if (text.length > MAX_HTML) return '<div class="empty">插件 HTML 超过大小限制，已拦截</div>';
    const template = document.createElement('template');
    template.innerHTML = text;
    const allowed = options.settings ? SETTINGS_TAGS : ALLOWED_TAGS;
    const walk = (node) => {
      for (const child of [...node.children]) {
        const tag = child.tagName.toLowerCase();
        if (DROP_TAGS.has(tag)) { child.remove(); continue; }
        if (!allowed.has(tag)) {
          const replacement = document.createTextNode(child.textContent || '');
          child.replaceWith(replacement);
          continue;
        }
        sanitizeAttributes(child, allowed);
        walk(child);
      }
    };
    walk(template.content);
    return template.innerHTML;
  }

  function sanitizeSettingsHtml(raw) {
    return sanitizeHtml(raw, { settings: true });
  }

  function deriveManifestUrl(pluginUrl, explicit) {
    const direct = String(explicit || '').trim();
    if (direct) return new URL(direct, location.href).href;
    const raw = String(pluginUrl || '').trim();
    if (!raw || /^(data:|blob:)/i.test(raw)) return '';
    const url = new URL(raw, location.href);
    if (!/\.js$/i.test(url.pathname)) return '';
    const next = new URL(url.href);
    next.pathname = next.pathname.replace(/\.js$/i, '.manifest.json');
    next.search = '';
    next.hash = '';
    return next.href;
  }

  function isRemotePluginUrl(raw) {
    try {
      const url = new URL(String(raw || ''), location.href);
      return /^https?:$/.test(url.protocol) && url.origin !== location.origin;
    } catch (_) { return false; }
  }

  window.OhmydeskPluginSecurity = {
    MANIFEST_SCHEMA,
    APIS,
    NATIVE_HOST_OPS,
    normalizeManifest,
    manifestWarnings,
    permissionText,
    permissionsOf,
    permissionDelta,
    riskLabel,
    riskOf,
    originAllowed,
    isPrivateHost,
    sanitizeHtml,
    sanitizeSettingsHtml,
    deriveManifestUrl,
    isRemotePluginUrl,
    isWildcard,
  };
})();
