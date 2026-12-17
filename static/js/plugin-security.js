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

  // companion 只暴露明确命名的读接口；动作类接口要单独在 manifest 里声明。
  const COMPANION_OPS = new Set([
    'health',
    'sysinfo',
    'shortcuts',
    'wallpapers',
    'lyrics',
    'media',
    'clipboard',
    'open-url',
    'launch',
    'convert',
    'convert-status',
    'convert-file',
    'media-file',
    'wallpaper-cover',
    'wallpaper-media',
    'wallpaper-convert',
    'arknights',
    'http',
    '*',
  ]);

  const WEAPI_KEYS = new Set([
    'host',
    'props',
    'fps',
    'paused',
    'media',
    'audio',
    'isWallpaper',
    '*',
  ]);

  const SETTING_TYPES = new Set(['text', 'number', 'textarea', 'select', 'switch', 'list', 'shortcuts']);
  const RISKY_APIS = new Set(['openExternal', 'clipboard', 'notify']);
  const RISKY_COMPANION = new Set([
    'open-url', 'launch', 'clipboard', 'convert', 'convert-file', 'media-file', 'http',
  ]);
  const COMPANION_WARNING_TEXT = {
    sysinfo: 'Native Host sysinfo：可读取系统与硬件信息。',
    shortcuts: 'Native Host shortcuts：可读取桌面快捷方式、开始菜单与本地路径。',
    wallpapers: 'Native Host wallpapers：可访问本机壁纸库。',
    lyrics: 'Native Host lyrics：可读取当前媒体歌词。',
    media: 'Native Host media：可读取并控制本机媒体播放。',
    clipboard: 'Native Host clipboard：可读取并写入剪贴板内容。',
    'open-url': 'Native Host open-url：可调用系统默认浏览器打开链接。',
    launch: 'Native Host launch：可启动本机应用或打开指定路径。',
    convert: 'Native Host convert：可读取本地文件并提交到转换服务。',
    'convert-file': 'Native Host convert-file：可读取本地文件并提交到转换服务。',
    'media-file': 'Native Host media-file：可通过本机服务读取本地媒体文件。',
    'wallpaper-cover': 'Native Host wallpaper-cover：可读取本机壁纸封面文件。',
    'wallpaper-media': 'Native Host wallpaper-media：可读取本机壁纸媒体文件。',
    'wallpaper-convert': 'Native Host wallpaper-convert：可转换本机壁纸文件。',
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

  function normalizeCompanion(value) {
    const out = normalizeStringList(value, 'companion');
    for (const item of out) {
      if (!COMPANION_OPS.has(item)) throw new Error(`manifest.companion 含未知接口：${item}`);
    }
    return out;
  }

  function normalizeWeapi(value) {
    const out = normalizeStringList(value, 'weapi');
    for (const item of out) {
      if (!WEAPI_KEYS.has(item)) throw new Error(`manifest.weapi 含未知字段：${item}`);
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
    if (['cors', 'apis', 'companion', 'weapi'].some((key) => list(manifest[key]).includes('*'))) return 'high';
    if (list(manifest.apis).some((item) => RISKY_APIS.has(item))) return 'medium';
    if (list(manifest.companion).some((item) => RISKY_COMPANION.has(item))) return 'medium';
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
      companion: normalizeCompanion(raw.companion),
      weapi: normalizeWeapi(raw.weapi),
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
    const companion = list(manifest.companion);
    const weapi = list(manifest.weapi);
    if (cors.length) bits.push(`CORS：${cors.includes('*') ? '任意域（*）' : cors.join('、')}`);
    else bits.push('CORS：不联网');
    if (apis.length) bits.push(`API：${apis.join('、')}`);
    if (companion.length) bits.push(`Native Host：${companion.join('、')}`);
    if (weapi.length) bits.push(`WE API：${weapi.join('、')}`);
    if (manifest.allowLocalNetwork) bits.push('局域网：允许访问 localhost / 局域网');
    if (manifest.sidecar) bits.push(`外部脚本：${manifest.sidecar.entry}（Python，用户权限）`);
    return bits.join('；');
  }

  function manifestWarnings(manifest) {
    const warnings = [];
    const cors = list(manifest.cors);
    const apis = list(manifest.apis);
    const companion = list(manifest.companion);
    if (cors.includes('*')) {
      warnings.push('CORS 声明为 *：插件可以把数据发往任意网站，存在数据外传风险。');
    }
    if (apis.includes('*')) {
      warnings.push('apis 声明为 *：插件可调用全部宿主 API，包括存储和外部打开能力。');
    }
    if (companion.includes('*')) {
      warnings.push('companion 声明为 *：插件可调用全部 Native Host 本机能力。');
    } else {
      for (const op of companion) {
        const text = COMPANION_WARNING_TEXT[op];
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
      companion: list(manifest?.companion).map(String),
      weapi: list(manifest?.weapi).map(String),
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
      ['companion', 'Native Host'],
      ['weapi', 'WE API'],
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

  function isPrivateHost(hostname) {
    const host = String(hostname || '').toLowerCase();
    if (!host) return true;
    if (host === 'localhost' || host === '::1' || host === '[::1]') return true;
    if (/^127\./.test(host) || /^10\./.test(host) || /^192\.168\./.test(host) || /^169\.254\./.test(host)) return true;
    if (/^172\.(1[6-9]|2\d|3[01])\./.test(host)) return true;
    if (host.endsWith('.local') || host === '0.0.0.0') return true;
    return false;
  }

  function originAllowed(manifest, rawUrl) {
    let url;
    try { url = new URL(String(rawUrl || '')); } catch (_) { return { ok: false, reason: '不是合法 URL' }; }
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return { ok: false, reason: '只允许 http/https' };
    if (url.username || url.password) return { ok: false, reason: 'URL 不能带账号密码' };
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

  function sanitizeInlineStyle(raw) {
    const out = [];
    for (const part of String(raw || '').split(';')) {
      const idx = part.indexOf(':');
      if (idx <= 0) continue;
      const prop = part.slice(0, idx).trim().toLowerCase();
      const value = part.slice(idx + 1).trim();
      if (!SAFE_STYLE_PROPS.has(prop)) continue;
      if (!value || /url\s*\(|@import|expression\s*\(|javascript\s*:|behavior\s*:/i.test(value)) continue;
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
    COMPANION_OPS,
    WEAPI_KEYS,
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
