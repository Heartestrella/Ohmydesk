#!/usr/bin/env node
/*
 * 官方插件清单静态审查。
 *
 * 只做确定性检查，不执行插件代码；语法检查用 node --check。
 * 通过这里不等于安全，最终仍需要维护者人工 review。
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const storePath = path.join(root, 'static/plugins/store.json');
const pluginsDir = path.join(root, 'static/plugins');
const errors = [];
const warnings = [];
const fail = (msg) => errors.push(msg);
const warn = (msg) => warnings.push(msg);

const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
const ID = /^[a-z0-9][a-z0-9-]*$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const SIZES = new Set(['small', 'medium', 'large', 'full']);
const REMOTE_HOSTS = new Set(['cdn.jsdelivr.net', 'heartstrella.github.io']);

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

function checkRemote(url) {
  let u;
  try { u = new URL(url); } catch (_) { fail(`插件 URL 不是合法地址：${url}`); return; }
  if (u.protocol !== 'https:') { fail(`远程插件必须用 HTTPS：${url}`); return; }
  if (!REMOTE_HOSTS.has(u.hostname)) {
    fail(`官方清单只允许同源或白名单 CDN（${[...REMOTE_HOSTS].join(' / ')}）：${url}`);
  }
  if (u.hostname === 'raw.githubusercontent.com') fail(`raw.githubusercontent.com 返回 text/plain，不能直接 import：${url}`);
}

function checkSource(file, entry) {
  let source;
  try { source = fs.readFileSync(file, 'utf8'); }
  catch (err) { fail(`读取插件失败 ${entry.id}：${err.message}`); return; }

  if (Buffer.byteLength(source, 'utf8') > 300 * 1024) fail(`${entry.id}.js 超过 300KB，请拆分或说明`);
  if (!/export\s+default\s+/.test(source)) fail(`${entry.id}.js 必须 export default 一个插件对象`);
  if (!/\brun\s*(?:\(|:)/.test(source)) fail(`${entry.id}.js 没有找到 run(ctx)`);

  const idMatch = source.match(/\bid\s*:\s*['"]([^'"]+)['"]/);
  if (idMatch && idMatch[1] !== entry.id) fail(`${entry.id}.js 里的 id 是 ${idMatch[1]}，与 store.json 不一致`);

  const bans = [
    [/\beval\s*\(/, 'eval()'],
    [/\bnew\s+Function\s*\(/, 'new Function()'],
    [/\bdocument\s*\./, 'document DOM 操作'],
    [/\bwindow\s*\./, 'window 全局访问'],
    [/\blocalStorage\b/, '直接访问 localStorage'],
    [/\bsessionStorage\b/, '直接访问 sessionStorage'],
    [/\bindexedDB\b/, '直接访问 indexedDB'],
    [/\bXMLHttpRequest\b/, 'XMLHttpRequest'],
    [/\brequire\s*\(/, 'CommonJS require()'],
    [/\bprocess\s*\./, 'process 访问'],
    [/\binnerHTML\b/, 'innerHTML'],
  ];
  for (const [re, label] of bans) if (re.test(source)) fail(`${entry.id}.js 使用了不允许的 ${label}；Worker 不是安全边界`);

  if (/\bfetch\s*\(/.test(source)) warn(`${entry.id}.js 直接使用 fetch；请确认目标域名已在 PR 中说明`);
  if (/\bimport\s*\(/.test(source)) warn(`${entry.id}.js 使用动态 import；请人工确认来源和用途`);
  if (/view\s*:\s*['"]html['"]|\bhtml\s*:/.test(source)) warn(`${entry.id}.js 返回 html 视图；原样插入页面，必须重点审查`);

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
    else warn(`${entry.id}.js 会访问外部域名 ${host}；请在 PR 说明用途`);
  }
  if (/http:\/\//.test(source)) warn(`${entry.id}.js 含 HTTP 地址；HTTPS 页面可能被 Mixed Content 拦截`);

  const check = spawnSync(process.execPath, ['--check', file], { encoding: 'utf8' });
  if (check.status !== 0) fail(`${entry.id}.js 语法检查失败：${(check.stderr || '').trim().slice(0, 500)}`);
}

const store = readJson(storePath);
if (!store) {
  console.error(errors.join('\n'));
  process.exit(1);
}

if (store.schema !== 2) fail(`store.schema 必须是 2，当前是 ${store.schema}`);
if (store.official !== true) fail('官方清单必须设置 official: true');
if (!store.name) fail('store.name 不能为空');
if (store.updated && !DATE.test(store.updated)) fail('store.updated 必须是 YYYY-MM-DD');
if (!Array.isArray(store.plugins) || !store.plugins.length) fail('store.plugins 不能为空');
if (Array.isArray(store.plugins) && store.plugins.length > 100) fail('官方清单条目超过 100 个，请拆分清单');

const ids = new Set();
const names = new Set();
const urls = new Set();
const listedLocal = new Set();

for (const [i, entry] of (store.plugins || []).entries()) {
  const where = `plugins[${i}]${entry?.id ? `(${entry.id})` : ''}`;
  if (!entry || typeof entry !== 'object') { fail(`${where} 不是对象`); continue; }
  if (!ID.test(String(entry.id || ''))) fail(`${where}.id 必须是 kebab-case`);
  if (ids.has(entry.id)) fail(`${where}.id 重复：${entry.id}`);
  ids.add(entry.id);
  if (!entry.name) fail(`${where}.name 不能为空`);
  if (names.has(entry.name)) warn(`${where}.name 重复：${entry.name}`);
  names.add(entry.name);
  if (!SEMVER.test(String(entry.version || ''))) fail(`${where}.version 必须是语义化版本，例如 1.0.0`);
  if (!entry.author) fail(`${where}.author 不能为空`);
  if (entry.official !== true) fail(`${where}.official 必须是 true；第三方插件请使用独立清单`);
  if (entry.engine !== 'js') fail(`${where}.engine 必须是 js`);
  if (entry.size && !SIZES.has(entry.size)) fail(`${where}.size 只能是 ${[...SIZES].join(' / ')}`);
  if (entry.options != null && (typeof entry.options !== 'object' || Array.isArray(entry.options))) fail(`${where}.options 必须是对象`);
  if (!entry.url) { fail(`${where}.url 不能为空`); continue; }
  if (urls.has(entry.url)) warn(`${where}.url 重复：${entry.url}`);
  urls.add(entry.url);

  const local = localPath(entry.url);
  if (local) {
    listedLocal.add(path.basename(local));
    if (!fs.existsSync(local)) { fail(`${where}.url 指向的文件不存在：${path.relative(root, local)}`); continue; }
    if (!local.endsWith('.js')) fail(`${where}.url 必须是 .js：${entry.url}`);
    checkSource(local, entry);
  } else {
    if (!/^https?:\/\//i.test(entry.url)) fail(`${where}.url 必须是相对路径或 HTTPS 地址：${entry.url}`);
    else checkRemote(entry.url);
  }
}

// 提醒未列入官方清单的本地插件；不直接失败，方便开发中的文件留在工作区。
for (const file of fs.readdirSync(pluginsDir)) {
  if (!file.endsWith('.js')) continue;
  if (listedLocal.has(file)) continue;
  warn(`本地插件 ${file} 未列入官方清单；确认是否应该添加`);
}

console.log(`检查 ${store.plugins?.length || 0} 个官方插件条目`);
if (warnings.length) {
  console.log(`\n警告 ${warnings.length} 条：`);
  for (const w of warnings) console.log(`  ⚠ ${w}`);
}
if (errors.length) {
  console.error(`\n错误 ${errors.length} 条：`);
  for (const e of errors) console.error(`  ✗ ${e}`);
  process.exit(1);
}
console.log('\n✓ 官方插件清单静态审查通过');
