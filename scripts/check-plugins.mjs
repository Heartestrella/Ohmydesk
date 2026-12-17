#!/usr/bin/env node
/*
 * 官方插件清单 + manifest 静态审查。
 *
 * 只做确定性检查，不执行插件代码；语法检查用 node --check。
 * 通过这里不等于安全，最终仍需要维护者人工 review。
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const registryPath = path.join(root, 'static/plugins/plugins.json');
const pluginsDir = path.join(root, 'static/plugins');
const errors = [];
const warnings = [];
const fail = (msg) => errors.push(msg);
const warn = (msg) => warnings.push(msg);

const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
const ID = /^[a-z0-9][a-z0-9-]*$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const TAG = /^[A-Za-z0-9\u4e00-\u9fa5][A-Za-z0-9\u4e00-\u9fa5 ._+#-]{0,15}$/;
const MAX_TAGS = 8;
const SIZES = new Set(['small', 'medium', 'large', 'full']);
const APIS = new Set(['http', 'storage', 'media', 'openExternal', 'clipboard', 'notify', '*']);
const COMPANION = new Set([
  'health', 'sysinfo', 'shortcuts', 'wallpapers', 'lyrics', 'media', 'clipboard',
  'open-url', 'launch', 'convert', 'convert-status', 'convert-file', 'media-file',
  'wallpaper-cover', 'wallpaper-media', 'wallpaper-convert', 'arknights', 'http', '*',
]);
const WEAPI = new Set(['host', 'props', 'fps', 'paused', 'media', 'audio', 'isWallpaper', '*']);
const UNSAFE_HTML = [
  [/<script\b/i, 'script 标签'],
  [/<iframe\b/i, 'iframe 标签'],
  [/<object\b/i, 'object 标签'],
  [/<embed\b/i, 'embed 标签'],
  [/\son[a-z]+\s*=/i, '内联事件属性'],
  [/javascript\s*:/i, 'javascript: URL'],
];

function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); }
  catch (err) { fail(`无法解析 ${path.relative(root, file)}：${err.message}`); return null; }
}

function localPath(url) {
  const clean = String(url || '').split(/[?#]/)[0];
  let rel = '';
  if (clean.startsWith('./plugins/')) rel = clean.slice(2);
  else if (clean.startsWith('/plugins/')) rel = clean.slice(1);
  else if (clean.startsWith('plugins/')) rel = clean;
  if (!rel || rel.split('/').includes('..')) return null;
  return rel ? path.join(root, 'static', rel) : null;
}


function stringList(value, field, allowed) {
  if (value == null) return [];
  if (!Array.isArray(value)) { fail(`manifest.${field} 必须是数组`); return []; }
  const out = [];
  for (const raw of value) {
    const item = String(raw == null ? '' : raw).trim();
    if (!item) continue;
    if (allowed && !allowed.has(item)) fail(`manifest.${field} 含未知值：${item}`);
    out.push(item);
  }
  return [...new Set(out)];
}

function checkTags(value, where) {
  const tags = stringList(value, 'tags');
  if (tags.length > MAX_TAGS) fail(`${where}.tags 最多 ${MAX_TAGS} 个`);
  for (const tag of tags) {
    if (!TAG.test(tag)) fail(`${where}.tags 含非法标签：${tag}`);
  }
  return tags;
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

function riskOf(m) {
  if (m.sidecar) return 'high';
  if (['cors', 'apis', 'companion', 'weapi'].some((key) => (m[key] || []).includes('*'))) return 'high';
  if ((m.apis || []).some((x) => ['openExternal', 'clipboard', 'notify'].includes(x))) return 'medium';
  if ((m.companion || []).some((x) => ['open-url', 'launch', 'clipboard', 'convert', 'convert-file', 'media-file', 'http'].includes(x))) return 'medium';
  return 'low';
}

function checkManifest(entry, manifestFile) {
  const manifest = readJson(manifestFile);
  if (!manifest) return null;
  const where = `manifest(${entry.id})`;
  if (Number(manifest.schema) !== 1) fail(`${where}.schema 必须是 1`);
  if (manifest.id !== entry.id) fail(`${where}.id=${manifest.id} 与 plugins.json ${entry.id} 不一致`);
  if (!entry.version || manifest.version !== entry.version) {
    fail(`${where}.version=${manifest.version} 与 plugins.json ${entry.version} 不一致`);
  }
  if (!manifest.name) fail(`${where}.name 不能为空`);
  if (manifest.entry && localPath(manifest.entry) !== localPath(entry.entry || entry.url)) {
    fail(`${where}.entry=${manifest.entry} 与 plugins.json entry=${entry.entry || entry.url} 不一致`);
  }
  const tags = checkTags(manifest.tags, where);
  const cors = stringList(manifest.cors, 'cors');
  for (const origin of cors) {
    if (origin === '*' || origin === 'self') continue;
    const normalized = normalizeOrigin(origin);
    if (!normalized || normalized !== origin) fail(`${where}.cors 不是合法 origin：${origin}`);
    else if (normalized.startsWith('http://')) warn(`${where}.cors 含明文 HTTP：${origin}`);
  }
  const apis = stringList(manifest.apis, 'apis', APIS);
  const companion = stringList(manifest.companion, 'companion', COMPANION);
  const weapi = stringList(manifest.weapi, 'weapi', WEAPI);
  if (manifest.sidecar != null) {
    const sidecar = manifest.sidecar;
    if (typeof sidecar !== 'object' || Array.isArray(sidecar)) {
      fail(`${where}.sidecar 必须是对象`);
    } else {
      const script = String(sidecar.entry || '').trim();
      if (!script) fail(`${where}.sidecar.entry 不能为空`);
      else if (/^[\\/]/.test(script) || /^[A-Za-z]:[\\/]/.test(script) || script.split(/[\\/]/).includes('..')) fail(`${where}.sidecar.entry 必须是插件目录内的相对路径`);
      else if (!/\.py$/i.test(script)) fail(`${where}.sidecar.entry 必须是 .py`);
      else {
        const dir = path.dirname(manifestFile);
        const scriptPath = path.join(dir, script);
        if (!fs.existsSync(scriptPath)) fail(`${where}.sidecar.entry 指向的脚本不存在：${script}`);
      }
      if (sidecar.timeoutMs != null && (!Number.isFinite(Number(sidecar.timeoutMs)) || Number(sidecar.timeoutMs) < 1000 || Number(sidecar.timeoutMs) > 120000)) {
        fail(`${where}.sidecar.timeoutMs 必须在 1000-120000 之间`);
      }
    }
  }
  const expectedRisk = riskOf({ cors, apis, companion, weapi, sidecar: manifest.sidecar });
  if (manifest.risk !== expectedRisk) fail(`${where}.risk=${manifest.risk} 应为 ${expectedRisk}`);
  if (manifest.risk === 'high') warn(`${where} 是高危 manifest（通配权限或 Python sidecar）`);
  if (manifest.settings != null && !Array.isArray(manifest.settings)) fail(`${where}.settings 必须是数组`);
  if (manifest.settings && manifest.settings.length > 48) fail(`${where}.settings 条目过多`);
  if (manifest.settingsHtml != null && typeof manifest.settingsHtml !== 'string') fail(`${where}.settingsHtml 必须是字符串`);
  if (typeof manifest.settingsHtml === 'string') {
    for (const [re, label] of UNSAFE_HTML) {
      if (re.test(manifest.settingsHtml)) fail(`${where}.settingsHtml 含高风险 ${label}`);
    }
  }
  const entryTags = checkTags(entry.tags, `plugins.json ${entry.id}`);
  if (JSON.stringify(tags) !== JSON.stringify(entryTags)) {
    fail(`${where}.tags 与 plugins.json tags 不一致`);
  }
  if (!entryTags.length) warn(`${where} 没有 tags；安装页会归入“未分类”`);
  if (entry.permissions) {
    for (const key of ['cors', 'apis', 'companion', 'weapi']) {
      const a = JSON.stringify(entry.permissions[key] || []);
      const b = JSON.stringify(manifest[key] || []);
      if (a !== b) fail(`${where}.${key} 与 plugins.json permissions 不一致`);
    }
    if (entry.permissions.risk !== manifest.risk) fail(`${where}.risk 与 plugins.json permissions 不一致`);
  } else {
    fail(`plugins.json ${entry.id} 缺少 permissions 摘要`);
  }
  return { manifest, tags, cors, apis, companion, weapi };
}

function checkSource(file, entry, manifestInfo) {
  let source;
  try { source = fs.readFileSync(file, 'utf8'); }
  catch (err) { fail(`读取插件失败 ${entry.id}：${err.message}`); return; }

  if (Buffer.byteLength(source, 'utf8') > 300 * 1024) fail(`${entry.id}.js 超过 300KB，请拆分或说明`);
  if (!/export\s+default\s+/.test(source)) fail(`${entry.id}.js 必须 export default 一个插件对象`);
  if (!/\brun\s*(?:\(|:)/.test(source)) fail(`${entry.id}.js 没有找到 run(ctx)`);
  if (!/export\s+const\s+manifest\s*=/.test(source)) fail(`${entry.id}.js 没有导出 manifest`);

  const idMatch = source.match(/\bid\s*:\s*['"]([^'"]+)['"]/);
  if (idMatch && idMatch[1] !== entry.id) fail(`${entry.id}.js 里的 id 是 ${idMatch[1]}，与 plugins.json 不一致`);

  const bans = [
    [/\beval\s*\(/, 'eval()'],
    [/\bnew\s+Function\s*\(/, 'new Function()'],
    [/\bdocument\s*\./, 'document DOM 操作'],
    [/\bwindow\s*\./, 'window 全局访问'],
    [/\blocalStorage\b/, '直接访问 localStorage'],
    [/\bsessionStorage\b/, '直接访问 sessionStorage'],
    [/\bindexedDB\b/, '直接访问 indexedDB'],
    [/\bXMLHttpRequest\b/, 'XMLHttpRequest'],
    [/\bWebSocket\b/, 'WebSocket'],
    [/\brequire\s*\(/, 'CommonJS require()'],
    [/\bprocess\s*\./, 'process 访问'],
    [/\binnerHTML\b/, 'innerHTML'],
    [/\bfetch\s*\(/, '直接 fetch；请改用 ctx.fetchJson'],
  ];
  for (const [re, label] of bans) if (re.test(source)) fail(`${entry.id}.js 使用了不允许的 ${label}`);

  const usesHttp = /\bctx\.fetchJson\s*\(/.test(source);
  const usesStorage = /\bctx\.storage(?:Estimate)?\b/.test(source);
  const usesCompanion = /\bctx\.companion\b/.test(source);
  const usesWe = /\bctx\.we\b/.test(source);
  if (usesHttp && !manifestInfo.apis.includes('http') && !manifestInfo.apis.includes('*')) {
    fail(`${entry.id}.js 调用 ctx.fetchJson，但 manifest.apis 未声明 http`);
  }
  if (usesStorage && !manifestInfo.apis.includes('storage') && !manifestInfo.apis.includes('*')) {
    fail(`${entry.id}.js 调用 ctx.storage，但 manifest.apis 未声明 storage`);
  }
  if (usesCompanion && !manifestInfo.companion.length && !manifestInfo.companion.includes('*')) {
    fail(`${entry.id}.js 调用 ctx.companion，但 manifest.companion 为空`);
  }
  if (usesWe && !manifestInfo.weapi.length && !manifestInfo.weapi.includes('*')) {
    fail(`${entry.id}.js 调用 ctx.we，但 manifest.weapi 为空`);
  }
  if (/\bview\s*:\s*['"]html['"]|\bhtml\s*:/.test(source)) warn(`${entry.id}.js 返回 html 视图；运行时已清洗，仍需人工审查`);
  if (/view\s*:\s*['"](?:converter|upload)['"]/.test(source) && !manifestInfo.companion.length) {
    fail(`${entry.id}.js 返回 converter/upload 视图，但 manifest.companion 为空`);
  }

  const secrets = [
    [/-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/, '私钥'],
    [/(?:ghp_|github_pat_)[A-Za-z0-9_]{20,}/, 'GitHub Token'],
    [/(?:sk|pk)_(?:live|test)_[A-Za-z0-9]{10,}/, '支付/API 密钥'],
    [/AKIA[0-9A-Z]{16}/, 'AWS Access Key'],
    [/MUSIC_U=[A-Za-z0-9%._-]{20,}/, '网易云 Cookie'],
  ];
  for (const [re, label] of secrets) if (re.test(source)) fail(`${entry.id}.js 疑似包含${label}，不要提交密钥`);

  const domains = [...source.matchAll(/https?:\/\/([^\s'"`/]+)/g)].map((m) => m[1].toLowerCase());
  for (const host of [...new Set(domains)]) {
    if (!/^[a-z0-9.-]+(?::\d+)?$/.test(host)) continue;
    if (host === '127.0.0.1' || host === 'localhost') warn(`${entry.id}.js 引用本机地址 ${host}；CI 环境不可用`);
    else if (!manifestInfo.cors.some((origin) => {
      if (origin === '*' || origin === 'self') return true;
      try { return new URL(origin).hostname === host; } catch (_) { return false; }
    })) {
      warn(`${entry.id}.js 引用未在 cors 声明的域名 ${host}；如果只是展示链接可忽略`);
    }
  }
  if (/http:\/\//.test(source)) warn(`${entry.id}.js 含 HTTP 地址；HTTPS 页面可能被 Mixed Content 拦截`);

  const check = spawnSync(process.execPath, ['--check', file], { encoding: 'utf8' });
  if (check.status !== 0) fail(`${entry.id}.js 语法检查失败：${(check.stderr || '').trim().slice(0, 500)}`);
}

const registry = readJson(registryPath);
if (!registry) {
  console.error(errors.join('\n'));
  process.exit(1);
}

if (registry.schema !== 2) fail(`plugins.schema 必须是 2，当前是 ${registry.schema}`);
if (!registry.name) fail('plugins.name 不能为空');
if (registry.updated && !DATE.test(registry.updated)) fail('plugins.updated 必须是 YYYY-MM-DD');
if (!Array.isArray(registry.plugins) || !registry.plugins.length) fail('plugins.plugins 不能为空');
if (Array.isArray(registry.plugins) && registry.plugins.length > 200) fail('插件注册表条目超过 200 个，请拆分清单');

const ids = new Set();
const names = new Set();
const urls = new Set();
const listedLocal = new Set();
const MAIN_REPO = 'heartstrella/wallpaper-ohmydesk';

function safeRelative(value) {
  const text = String(value || '').trim().replace(/^\.\//, '');
  if (!text || text.startsWith('/') || text.includes('\\') || text.split('/').includes('..')) return false;
  return true;
}

for (const [i, entry] of (registry.plugins || []).entries()) {
  const where = `plugins[${i}]${entry?.id ? `(${entry.id})` : ''}`;
  if (!entry || typeof entry !== 'object') { fail(`${where} 不是对象`); continue; }
  const source = entry.source || (entry.repo ? 'repo' : 'bundled');

  // 外部插件条目：只登记仓库地址，版本、权限、名称都在运行时从最新 tag 的 manifest 读取。
  if (source === 'repo') {
    if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(String(entry.repo || ''))) {
      fail(`${where}.repo 必须是 owner/name`);
    } else if (String(entry.repo).toLowerCase() === MAIN_REPO) {
      warn(`${where}.repo 指向主仓库；官方内置插件请使用 source: bundled`);
    }
    if (entry.commit != null || entry.sha256 != null) {
      fail(`${where} 是 repo-only 条目；不要写 commit/sha256，版本从插件仓库最新 tag 读取`);
    }
    if (entry.version != null) fail(`${where} 不要写 version；版本从插件仓库最新 tag 读取`);
    if (entry.permissions != null) fail(`${where} 不要写 permissions；权限从 manifest 读取`);
    if (entry.official === true) fail(`${where} 外部仓库条目不能 official: true`);
    if (entry.ref != null) {
      const ref = String(entry.ref).trim();
      if (!/^[A-Za-z0-9._-]+$/.test(ref)) fail(`${where}.ref 只能是 tag 名或 latest`);
    }
    const entryFile = String(entry.entry || 'plugin.js').replace(/^\/+/, '');
    const manifestFile = String(entry.manifest || 'plugin.manifest.json').replace(/^\/+/, '');
    if (!safeRelative(entryFile)) fail(`${where}.entry 必须是仓库内相对路径`);
    if (!safeRelative(manifestFile)) fail(`${where}.manifest 必须是仓库内相对路径`);
    if (!/\.js$/i.test(entryFile)) fail(`${where}.entry 必须是 .js`);
    if (!/\.json$/i.test(manifestFile)) fail(`${where}.manifest 必须是 .json`);
    if (entry.path != null && entry.path !== '' && !safeRelative(entry.path)) fail(`${where}.path 必须是仓库内相对目录`);
    if (entry.id != null && !ID.test(String(entry.id))) fail(`${where}.id 必须是 kebab-case`);
    if (entry.id) {
      if (ids.has(entry.id)) fail(`${where}.id 重复：${entry.id}`);
      ids.add(entry.id);
    }
    if (entry.name != null && !String(entry.name).trim()) fail(`${where}.name 不能为空字符串`);
    if (entry.name) {
      if (names.has(entry.name)) warn(`${where}.name 重复：${entry.name}`);
      names.add(entry.name);
    }
    continue;
  }

  if (source !== 'bundled') { fail(`${where}.source 只能是 bundled / repo`); continue; }
  if (!ID.test(String(entry.id || ''))) fail(`${where}.id 必须是 kebab-case`);
  if (ids.has(entry.id)) fail(`${where}.id 重复：${entry.id}`);
  ids.add(entry.id);
  if (!entry.name) fail(`${where}.name 不能为空`);
  if (names.has(entry.name)) warn(`${where}.name 重复：${entry.name}`);
  names.add(entry.name);
  if (!SEMVER.test(String(entry.version || ''))) fail(`${where}.version 必须是语义化版本，例如 1.0.0`);
  if (!entry.author) fail(`${where}.author 不能为空`);
  if (entry.engine !== 'js') fail(`${where}.engine 必须是 js`);
  checkTags(entry.tags, `${where}`);
  if (entry.size && !SIZES.has(entry.size)) fail(`${where}.size 只能是 ${[...SIZES].join(' / ')}`);
  if (entry.options != null && (typeof entry.options !== 'object' || Array.isArray(entry.options))) fail(`${where}.options 必须是对象`);

  if (entry.official !== true) fail(`${where}.official 必须是 true；第三方插件请使用 source: repo`);
  if (!entry.entry) { fail(`${where}.entry 不能为空`); continue; }
  if (urls.has(entry.entry)) warn(`${where}.entry 重复：${entry.entry}`);
  urls.add(entry.entry);
  if (!entry.manifest) fail(`${where}.manifest 不能为空`);
  const manifestFile = entry.manifest ? localPath(entry.manifest) : null;
  if (!manifestFile) fail(`${where}.manifest 必须是本地 ./plugins/*.json`);
  if (manifestFile && !fs.existsSync(manifestFile)) fail(`${where}.manifest 指向的文件不存在`);
  const manifestInfo = manifestFile && fs.existsSync(manifestFile) ? checkManifest(entry, manifestFile) : null;

  const local = localPath(entry.entry);
  if (local) {
    listedLocal.add(path.basename(local));
    if (!fs.existsSync(local)) { fail(`${where}.entry 指向的文件不存在：${path.relative(root, local)}`); continue; }
    if (!local.endsWith('.js')) fail(`${where}.entry 必须是 .js：${entry.entry}`);
    if (manifestInfo) checkSource(local, entry, manifestInfo);
  } else {
    fail(`${where}.entry 必须是本地 ./plugins/*.js；外部插件请使用 source: repo`);
  }
}

for (const file of fs.readdirSync(pluginsDir)) {
  if (!file.endsWith('.js')) continue;
  if (listedLocal.has(file)) continue;
  warn(`本地插件 ${file} 未列入注册表；确认是否应该添加`);
}

console.log(`检查 ${registry.plugins?.length || 0} 个插件条目（${listedLocal.size} 个内置，${(registry.plugins || []).filter((p) => (p.source || (p.repo ? 'repo' : 'bundled')) === 'repo').length} 个外部仓库）`);
if (warnings.length) {
  console.log(`\n警告 ${warnings.length} 条：`);
  for (const w of warnings) console.log(`  ⚠ ${w}`);
}
if (errors.length) {
  console.error(`\n错误 ${errors.length} 条：`);
  for (const e of errors) console.error(`  ✗ ${e}`);
  process.exit(1);
}
console.log('\n✓ 插件注册表静态审查通过');
