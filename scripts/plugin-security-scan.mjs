#!/usr/bin/env node
/*
 * 插件后门 / 危险操作静态扫描。
 *
 * 这不是沙箱，也不能证明插件安全；它只负责把最常见、最危险的模式
 * 变成确定性的失败项，给 PR 审查和 Copilot review 一个硬门槛。
 *
 * 用法：
 *   node scripts/security-scan.mjs
 *   node scripts/security-scan.mjs plugin.js plugin.manifest.json
 *   node scripts/security-scan.mjs --json
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const jsonMode = args.includes('--json');
const positional = args.filter((arg) => !arg.startsWith('--'));
const entryFile = path.resolve(root, positional[0] || 'plugin.js');
const manifestFile = path.resolve(root, positional[1] || 'plugin.manifest.json');

const errors = [];
const warnings = [];
const findings = [];

function add(severity, rule, message, line) {
  const item = { severity, rule, message, line: line || null };
  findings.push(item);
  if (severity === 'error') errors.push(item);
  else warnings.push(item);
}

function lineOf(source, index) {
  return source.slice(0, index).split('\n').length;
}

function scanRegex(source, rule, re) {
  re.lastIndex = 0;
  let match;
  while ((match = re.exec(source)) !== null) {
    add(rule.severity || 'error', rule.id, rule.message, lineOf(source, match.index));
    if (match[0] === '') re.lastIndex += 1;
  }
}

function readJson(file, label) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (err) {
    add('error', 'manifest-json', `${label} 不是合法 JSON：${err.message}`);
    return null;
  }
}

const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
const ID = /^[a-z0-9][a-z0-9-]*$/;
const TAG = /^[A-Za-z0-9\u4e00-\u9fa5][A-Za-z0-9\u4e00-\u9fa5 ._+#-]{0,15}$/;
const MAX_TAGS = 8;
const APIS = new Set(['http', 'storage', 'media', 'openExternal', 'clipboard', 'notify', '*']);
const COMPANION = new Set([
  'health', 'sysinfo', 'shortcuts', 'wallpapers', 'lyrics', 'media', 'clipboard',
  'open-url', 'launch', 'convert', 'convert-status', 'convert-file', 'media-file',
  'wallpaper-cover', 'wallpaper-media', 'wallpaper-convert', 'arknights', 'http', '*',
]);
const WEAPI = new Set(['host', 'props', 'fps', 'paused', 'media', 'audio', 'isWallpaper', '*']);

// 直接出现在插件源码里的危险 API。宁可误报，也不要放过。
const BANNED_PATTERNS = [
  { id: 'eval', re: /\beval\s*\(/g, message: '禁止 eval()' },
  { id: 'function-constructor', re: /\bnew\s+Function\s*\(/g, message: '禁止 new Function()' },
  { id: 'function-call', re: /(?:^|[^.\w])Function\s*\(/g, message: '禁止 Function() 构造器' },
  { id: 'string-timer', re: /\b(?:setTimeout|setInterval)\s*\(\s*['"`]/g, message: '禁止字符串形式的 setTimeout/setInterval' },
  { id: 'wasm', re: /\bWebAssembly\b/g, message: '禁止 WebAssembly' },
  { id: 'dynamic-import', re: /\bimport\s*\(\s*(?!['"`])/g, message: '禁止非字面量动态 import()' },
  { id: 'remote-import', re: /\bimport\s*\(\s*['"`](?:https?:)?\/\//g, message: '禁止 import() 远程模块' },
  { id: 'remote-static-import', re: /\bfrom\s*['"](?:https?:)?\/\//g, message: '禁止从远程 URL 静态 import' },
  { id: 'require', re: /\brequire\s*\(/g, message: '禁止 CommonJS require()' },
  { id: 'node-builtin', re: /\bnode:(?:fs|net|tls|dns|http|https|child_process|worker_threads|vm|os|process)\b/g, message: '禁止 Node 内置模块' },
  { id: 'child-process', re: /\bchild_process\b/g, message: '禁止 child_process' },
  { id: 'process', re: /\b(?:process\s*\.|globalThis\.process|Deno\b|Bun\b)/g, message: '禁止访问运行时进程对象' },
  { id: 'dom-document', re: /\b(?:document\s*\.|globalThis\.document|self\.document)/g, message: '插件不能直接操作 DOM：document' },
  { id: 'dom-window', re: /\b(?:window\s*\.|globalThis\.window|self\.window)/g, message: '插件不能直接操作 DOM：window' },
  { id: 'storage-local', re: /\blocalStorage\b/g, message: '禁止直接访问 localStorage，请用 ctx.storage' },
  { id: 'storage-session', re: /\bsessionStorage\b/g, message: '禁止直接访问 sessionStorage，请用 ctx.storage' },
  { id: 'indexeddb', re: /\bindexedDB\b/g, message: '禁止直接访问 indexedDB，请用 ctx.storage' },
  { id: 'cookie', re: /\bdocument\.cookie\b/g, message: '禁止读取 document.cookie' },
  { id: 'xhr', re: /\bXMLHttpRequest\b/g, message: '禁止 XMLHttpRequest，请用 ctx.fetchJson/ctx.fetchText' },
  { id: 'websocket', re: /\bWebSocket\b/g, message: '禁止 WebSocket' },
  { id: 'eventsource', re: /\bEventSource\b/g, message: '禁止 EventSource' },
  { id: 'sendbeacon', re: /\bsendBeacon\s*\(/g, message: '禁止 sendBeacon' },
  { id: 'fetch-direct', re: /(?<![.\w$])fetch\s*\(/g, message: '禁止直接 fetch()，请用 ctx.fetchJson/ctx.fetchText' },
  { id: 'clipboard-direct', re: /\bnavigator\.clipboard\b/g, message: '禁止直接访问剪贴板，请用 ctx.clipboard' },
  { id: 'geolocation', re: /\bnavigator\.geolocation\b/g, message: '禁止读取地理位置' },
  { id: 'getusermedia', re: /\bgetUserMedia\s*\(/g, message: '禁止调用摄像头/麦克风' },
  { id: 'rtc', re: /\bRTCPeerConnection\b/g, message: '禁止 WebRTC' },
  { id: 'notification', re: /\bnew\s+Notification\s*\(/g, message: '禁止直接创建系统通知，请用 ctx.ui.notify' },
  { id: 'service-worker', re: /\bserviceWorker\b/g, message: '禁止 Service Worker' },
  { id: 'worker', re: /\bnew\s+(?:Worker|SharedWorker)\s*\(/g, message: '禁止再创建 Worker' },
  { id: 'importscripts', re: /\bimportScripts\s*\(/g, message: '禁止 importScripts' },
  { id: 'window-open', re: /\bwindow\.open\s*\(/g, message: '禁止 window.open，请用 ctx.ui.openExternal' },
  { id: 'location-write', re: /\b(?:top|parent|self)?\.?location\s*(?:=|\.assign\s*\(|\.replace\s*\()/g, message: '禁止修改页面地址' },
  { id: 'postmessage', re: /\bpostMessage\s*\(/g, message: '禁止 postMessage 跨窗口通信' },
  { id: 'parent-access', re: /\b(?:window\.)?(?:parent|top|opener)\s*\./g, message: '禁止访问父窗口/打开者' },
  { id: 'document-write', re: /\bdocument\.write\s*\(/g, message: '禁止 document.write' },
  { id: 'innerhtml', re: /\binnerHTML\b/g, message: '禁止 innerHTML' },
  { id: 'outerhtml', re: /\bouterHTML\b/g, message: '禁止 outerHTML' },
  { id: 'insertadjacent', re: /\binsertAdjacentHTML\s*\(/g, message: '禁止 insertAdjacentHTML' },
  { id: 'script-element', re: /\bcreateElement\s*\(\s*['"]script['"]/g, message: '禁止动态创建 script 标签' },
  { id: 'iframe', re: /<iframe\b/gi, message: '禁止 iframe' },
  { id: 'srcdoc', re: /\bsrcdoc\b/g, message: '禁止 iframe srcdoc' },
  { id: 'javascript-url', re: /javascript\s*:/gi, message: '禁止 javascript: URL' },
  { id: 'data-html', re: /data:text\/html/gi, message: '禁止 data:text/html' },
  { id: 'chrome-api', re: /\bchrome\s*\./g, message: '禁止 chrome.* 扩展 API' },
  { id: 'browser-api', re: /\bbrowser\s*\.\s*(?:runtime|tabs|storage|scripting)\b/g, message: '禁止 browser.* 扩展 API' },
  { id: 'credentials', re: /\bnavigator\.credentials\b/g, message: '禁止访问凭据管理 API' },
  { id: 'broadcast', re: /\bBroadcastChannel\b/g, message: '禁止 BroadcastChannel' },
  { id: 'sharedarraybuffer', re: /\bSharedArrayBuffer\b/g, message: '禁止 SharedArrayBuffer' },
];

const SECRET_PATTERNS = [
  { id: 'private-key', re: /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/g, message: '疑似私钥' },
  { id: 'github-token', re: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9_]{20,}\b/g, message: '疑似 GitHub Token' },
  { id: 'github-pat', re: /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g, message: '疑似 GitHub fine-grained PAT' },
  { id: 'aws-key', re: /\bAKIA[0-9A-Z]{16}\b/g, message: '疑似 AWS Access Key' },
  { id: 'stripe-key', re: /\b(?:sk|pk)_(?:live|test)_[A-Za-z0-9]{10,}\b/g, message: '疑似 Stripe 密钥' },
  { id: 'slack-token', re: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g, message: '疑似 Slack Token' },
  { id: 'google-api-key', re: /\bAIza[0-9A-Za-z_-]{35}\b/g, message: '疑似 Google API Key' },
  { id: 'netease-cookie', re: /\bMUSIC_U=[A-Za-z0-9%._-]{20,}/g, message: '疑似网易云 Cookie' },
];

function scanSource(source, label) {
  const bytes = Buffer.byteLength(source, 'utf8');
  if (bytes > 300 * 1024) add('error', 'size', `${label} 超过 300KB（${bytes} bytes）`);

  for (const rule of BANNED_PATTERNS) scanRegex(source, rule, rule.re);
  for (const rule of SECRET_PATTERNS) scanRegex(source, rule, rule.re);

  if (/\batob\s*\(/.test(source) && (/\beval\s*\(/.test(source) || /\bnew\s+Function\s*\(/.test(source))) {
    add('error', 'obfuscation-atob-eval', 'atob() 与 eval/Function 组合，疑似混淆载荷');
  }
  if (/\bString\.fromCharCode\s*\(/.test(source) && (/\beval\s*\(/.test(source) || /\bnew\s+Function\s*\(/.test(source))) {
    add('error', 'obfuscation-charcode-eval', 'String.fromCharCode 与 eval/Function 组合，疑似混淆载荷');
  }
  if (/\bunescape\s*\(/.test(source) && (/\beval\s*\(/.test(source) || /\bnew\s+Function\s*\(/.test(source))) {
    add('error', 'obfuscation-unescape-eval', 'unescape 与 eval/Function 组合，疑似混淆载荷');
  }

  const hexEscapes = (source.match(/\\x[0-9a-fA-F]{2}/g) || []).length;
  if (hexEscapes > 200) add('warning', 'obfuscation-hex', `十六进制转义过多（${hexEscapes} 处），请确认不是混淆代码`);

  const base64 = source.match(/['"`]([A-Za-z0-9+/=]{2048,})['"`]/g) || [];
  for (const blob of base64) {
    add(blob.length > 8192 ? 'error' : 'warning', 'obfuscation-base64', `发现超长 Base64 字符串（${blob.length} 字符）`);
  }

  const longLines = source.split('\n').filter((line) => line.length > 2000).length;
  if (longLines) add('warning', 'obfuscation-longline', `有 ${longLines} 行超过 2000 字符，请确认不是压缩/混淆代码`);

  if (/\bview\s*:\s*['"]html['"]/.test(source)) {
    add('warning', 'html-view', '返回 html 视图；宿主会清洗，但仍需人工审查输出内容');
  }
  if (/\bview\s*:\s*['"](?:upload|converter)['"]/.test(source)) {
    add('warning', 'upload-view', '返回 upload/converter 视图；确认 companion 权限与文件处理逻辑');
  }
}

function normalizeOrigin(value) {
  const text = String(value || '').trim();
  if (text === '*' || text === 'self') return text;
  try {
    const u = new URL(text);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return '';
    if (u.username || u.password) return '';
    return u.origin;
  } catch (_) { return ''; }
}

function checkManifest(manifest, manifestFile) {
  if (!manifest || typeof manifest !== 'object') {
    add('error', 'manifest-shape', 'manifest 必须是对象');
    return;
  }
  if (Number(manifest.schema) !== 1) add('error', 'manifest-schema', 'manifest.schema 必须是 1');
  if (!ID.test(String(manifest.id || ''))) add('error', 'manifest-id', 'manifest.id 必须是 kebab-case');
  if (!SEMVER.test(String(manifest.version || ''))) add('error', 'manifest-version', 'manifest.version 必须是语义化版本');
  if (!manifest.name) add('error', 'manifest-name', 'manifest.name 不能为空');
  if (!manifest.author) add('error', 'manifest-author', 'manifest.author 不能为空');
  if (!Array.isArray(manifest.tags) || manifest.tags.length > MAX_TAGS) add('error', 'manifest-tags', `manifest.tags 必须是数组且最多 ${MAX_TAGS} 个`);
  for (const tag of manifest.tags || []) {
    if (!TAG.test(String(tag))) add('error', 'manifest-tag', `非法 tag：${tag}`);
  }
  if (!manifest.entry || path.isAbsolute(String(manifest.entry)) || String(manifest.entry).includes('..')) {
    add('error', 'manifest-entry', 'manifest.entry 必须是仓库内相对路径');
  }
  if (manifest.entry && !/\.js$/i.test(String(manifest.entry))) add('error', 'manifest-entry-ext', 'manifest.entry 必须是 .js');

  const cors = Array.isArray(manifest.cors) ? manifest.cors : [];
  for (const origin of cors) {
    if (origin === '*' || origin === 'self') continue;
    const normalized = normalizeOrigin(origin);
    if (!normalized || normalized !== origin) add('error', 'manifest-cors', `非法 CORS origin：${origin}`);
    if (String(origin).startsWith('http://')) add('warning', 'manifest-cors-http', `CORS 含明文 HTTP：${origin}`);
  }
  for (const key of ['apis', 'companion', 'weapi']) {
    if (manifest[key] != null && !Array.isArray(manifest[key])) add('error', `manifest-${key}`, `manifest.${key} 必须是数组`);
  }
  for (const api of manifest.apis || []) if (!APIS.has(api)) add('error', 'manifest-apis', `未知 API：${api}`);
  for (const op of manifest.companion || []) if (!COMPANION.has(op)) add('error', 'manifest-companion', `未知 companion 操作：${op}`);
  for (const key of manifest.weapi || []) if (!WEAPI.has(key)) add('error', 'manifest-weapi', `未知 WE API：${key}`);

  const wildcard = ['cors', 'apis', 'companion', 'weapi'].some((key) => (manifest[key] || []).includes('*'));
  const riskyApi = (manifest.apis || []).some((x) => ['openExternal', 'clipboard', 'notify'].includes(x));
  const riskyCompanion = (manifest.companion || []).some((x) => ['open-url', 'launch', 'clipboard', 'convert', 'convert-file', 'media-file', 'arknights', 'http'].includes(x));
  const risk = manifest.sidecar ? 'high' : (wildcard ? 'high' : (riskyApi || riskyCompanion) ? 'medium' : 'low');
  if (manifest.risk !== risk) add('error', 'manifest-risk', `manifest.risk=${manifest.risk}，按权限应为 ${risk}`);
  if (manifest.sidecar != null) {
    const sidecar = manifest.sidecar;
    if (typeof sidecar !== 'object' || Array.isArray(sidecar)) {
      add('error', 'manifest-sidecar', 'manifest.sidecar 必须是对象');
    } else {
      const script = String(sidecar.entry || '').trim();
      if (!script) add('error', 'manifest-sidecar-entry', 'manifest.sidecar.entry 不能为空');
      else if (/^[\\/]/.test(script) || /^[A-Za-z]:[\\/]/.test(script) || script.split(/[\\/]/).includes('..')) {
        add('error', 'manifest-sidecar-entry', 'manifest.sidecar.entry 必须是插件目录内的相对路径');
      } else if (!/\.py$/i.test(script)) {
        add('error', 'manifest-sidecar-entry', 'manifest.sidecar.entry 必须是 .py 脚本');
      } else if (manifestFile) {
        const scriptPath = path.resolve(path.dirname(manifestFile), script);
        const rootDir = path.resolve(path.dirname(manifestFile));
        if (!scriptPath.startsWith(rootDir + path.sep)) {
          add('error', 'manifest-sidecar-entry', 'manifest.sidecar.entry 越出了插件目录');
        } else if (!fs.existsSync(scriptPath)) {
          add('error', 'manifest-sidecar-entry', `sidecar 脚本不存在：${script}`);
        }
      }
      if (sidecar.timeoutMs != null) {
        const timeout = Number(sidecar.timeoutMs);
        if (!Number.isFinite(timeout) || timeout < 1000 || timeout > 120000) {
          add('error', 'manifest-sidecar-timeout', 'sidecar.timeoutMs 必须在 1000-120000 之间');
        }
      }
      add('warning', 'manifest-sidecar-risk', '声明了 Python sidecar：以当前用户权限运行，安装前必须让用户确认高危风险');
    }
  }

  if (typeof manifest.settingsHtml === 'string') {
    for (const [re, label] of [
      [/<script\b/i, 'script 标签'],
      [/<iframe\b/i, 'iframe 标签'],
      [/<object\b/i, 'object 标签'],
      [/<embed\b/i, 'embed 标签'],
      [/\son[a-z]+\s*=/i, '内联事件属性'],
      [/javascript\s*:/i, 'javascript: URL'],
    ]) {
      if (re.test(manifest.settingsHtml)) add('error', 'manifest-settings-html', `settingsHtml 含高风险 ${label}`);
    }
  }
}

function scanPermissions(source, manifest) {
  const api = (name) => (manifest.apis || []).includes('*') || (manifest.apis || []).includes(name);

  if (/\bctx\.fetch(?:Json|Text)\s*\(/.test(source) && !api('http')) {
    add('error', 'permission-http', '调用 ctx.fetchJson/ctx.fetchText，但 manifest.apis 未声明 http');
  }
  if (/\bctx\.storage(?:Estimate)?\b/.test(source) && !api('storage')) {
    add('error', 'permission-storage', '调用 ctx.storage，但 manifest.apis 未声明 storage');
  }
  if (/\bctx\.ui\.openExternal\s*\(/.test(source) && !api('openExternal')) {
    add('error', 'permission-open-external', '调用 ctx.ui.openExternal，但 manifest.apis 未声明 openExternal');
  }
  if (/\bctx\.ui\.notify\s*\(/.test(source) && !api('notify')) {
    add('error', 'permission-notify', '调用 ctx.ui.notify，但 manifest.apis 未声明 notify');
  }
  if (/\bctx\.clipboard\b/.test(source) && !api('clipboard')) {
    add('error', 'permission-clipboard', '调用 ctx.clipboard，但 manifest.apis 未声明 clipboard');
  }
  if (/\bctx\.companion\b/.test(source) && !(manifest.companion || []).length) {
    add('error', 'permission-companion', '调用 ctx.companion，但 manifest.companion 为空');
  }
  if (/\bctx\.we\b/.test(source) && !(manifest.weapi || []).length) {
    add('error', 'permission-weapi', '调用 ctx.we，但 manifest.weapi 为空');
  }
  if (/\bctx\.sidecar\b/.test(source) && !manifest.sidecar) {
    add('error', 'permission-sidecar', '调用 ctx.sidecar，但 manifest.sidecar 未声明');
  }
  if (/\bview\s*:\s*['"]audio['"]/.test(source) && !api('media')) {
    add('error', 'permission-media', '返回 audio 视图，但 manifest.apis 未声明 media');
  }
  if (/\bview\s*:\s*['"](?:upload|converter)['"]/.test(source) && !(manifest.companion || []).length) {
    add('error', 'permission-upload', '返回 upload/converter 视图，但 manifest.companion 为空');
  }

  // 字面量 URL 必须落在 cors 白名单里；动态 URL 只能由宿主在运行时校验。
  const cors = manifest.cors || [];
  const allowAll = cors.includes('*');
  const allowSelf = cors.includes('self');
  const originAllowed = (urlText) => {
    if (allowAll) return true;
    let u;
    try { u = new URL(urlText, 'https://plugin.invalid/'); } catch (_) { return false; }
    if (!/^https?:$/.test(u.protocol)) return false;
    if (u.origin === 'https://plugin.invalid') return allowSelf;
    if (String(urlText).startsWith('http://')) {
      const local = u.hostname === '127.0.0.1' || u.hostname === 'localhost';
      if (!local) return false;
    }
    return cors.some((origin) => {
      if (origin === 'self') return false;
      try { return new URL(origin).origin === u.origin; } catch (_) { return false; }
    });
  };

  for (const re of [/\bctx\.fetch(?:Json|Text)\s*\(\s*(['"])([^'"]+)\1/g]) {
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(source)) !== null) {
      if (!originAllowed(m[2])) {
        add('error', 'cors-runtime', `请求 URL 未在 manifest.cors 声明：${m[2]}`, lineOf(source, m.index));
      }
    }
  }

  for (const kind of ['get', 'post']) {
    const re = new RegExp(`\\bctx\\.companion\\.${kind}\\s*\\(\\s*(['"])([^'"]+)\\1`, 'g');
    let m;
    while ((m = re.exec(source)) !== null) {
      if (!(manifest.companion || []).includes('*') && !(manifest.companion || []).includes(m[2])) {
        add('error', 'companion-runtime', `companion 操作未声明：${m[2]}`, lineOf(source, m.index));
      }
    }
  }

  const weRe = /\bctx\.we\.get\s*\(\s*(['"])([^'"]+)\1/g;
  let we;
  while ((we = weRe.exec(source)) !== null) {
    if (!(manifest.weapi || []).includes('*') && !(manifest.weapi || []).includes(we[2])) {
      add('error', 'weapi-runtime', `WE API 未声明：${we[2]}`, lineOf(source, we.index));
    }
  }
}

function scanHtmlStrings(source) {
  // 源码里直接写出的 HTML 片段也要过一遍基础检查；真正的输出由宿主清洗。
  const htmlLike = source.match(/['"`]([^'"`]*<(?:script|iframe|object|embed)\b[^'"`]*)['"`]/gi) || [];
  for (const chunk of htmlLike) {
    add('error', 'source-html-tag', '源码字符串包含 script/iframe/object/embed 标签');
  }
}

const source = fs.readFileSync(entryFile, 'utf8');
scanSource(source, path.relative(root, entryFile) || entryFile);
scanHtmlStrings(source);

let manifest = null;
if (fs.existsSync(manifestFile)) {
  manifest = readJson(manifestFile, path.relative(root, manifestFile));
  if (manifest) {
    checkManifest(manifest, manifestFile);
    scanPermissions(source, manifest);
    if (manifest.id && !source.includes(`id: '${manifest.id}'`) && !source.includes(`id: "${manifest.id}"`)) {
      add('warning', 'manifest-id-source', `源码里没有找到 id: '${manifest.id}'；如果使用变量导出可忽略`);
    }
  }
} else {
  add('error', 'manifest-missing', `找不到 manifest：${path.relative(root, manifestFile)}`);
}

const result = {
  entry: path.relative(root, entryFile),
  manifest: path.relative(root, manifestFile),
  bytes: Buffer.byteLength(source, 'utf8'),
  errors: errors.length,
  warnings: warnings.length,
  findings,
};

if (jsonMode) {
  console.log(JSON.stringify(result, null, 2));
} else {
  console.log(`扫描 ${result.entry}（${result.bytes} bytes）`);
  for (const f of findings) {
    const loc = f.line ? `:${f.line}` : '';
    console.log(`${f.severity === 'error' ? 'ERROR' : 'WARN '} [${f.rule}]${loc} ${f.message}`);
  }
  console.log(`\n${errors.length} error(s), ${warnings.length} warning(s)`);
}

if (errors.length) process.exit(1);
