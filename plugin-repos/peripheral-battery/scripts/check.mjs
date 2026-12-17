#!/usr/bin/env node
/*
 * 插件包结构检查：manifest、入口文件、默认导出、设置项、依赖。
 * 不执行插件代码；运行时契约在 contract-test.mjs。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const manifestPath = path.join(root, 'plugin.manifest.json');
const errors = [];
const warnings = [];
const fail = (msg) => errors.push(msg);
const warn = (msg) => warnings.push(msg);

const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
const ID = /^[a-z0-9][a-z0-9-]*$/;
const TAG = /^[A-Za-z0-9\u4e00-\u9fa5][A-Za-z0-9\u4e00-\u9fa5 ._+#-]{0,15}$/;
const SETTING_TYPES = new Set(['text', 'number', 'textarea', 'select', 'switch', 'list', 'shortcuts']);

function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); }
  catch (err) { fail(`${path.relative(root, file)} 不是合法 JSON：${err.message}`); return null; }
}

const manifest = readJson(manifestPath);
if (!manifest) {
  console.error(errors.join('\n'));
  process.exit(1);
}

if (Number(manifest.schema) !== 1) fail('manifest.schema 必须是 1');
if (!ID.test(String(manifest.id || ''))) fail('manifest.id 必须是 kebab-case');
if (manifest.id === 'example') warn('manifest.id 还是模板默认值 example；发布前请改成你的插件 id');
if (!SEMVER.test(String(manifest.version || ''))) fail('manifest.version 必须是语义化版本');
const gitRef = String(process.env.GITHUB_REF || '').trim();
if (gitRef.startsWith('refs/tags/')) {
  const tag = gitRef.slice('refs/tags/'.length);
  if (tag !== `v${manifest.version}`) fail(`tag ${tag} 与 manifest.version=${manifest.version} 不一致；发布 tag 必须是 v${manifest.version}`);
}
if (!manifest.name) fail('manifest.name 不能为空');
if (!manifest.author) fail('manifest.author 不能为空');
if (manifest.author === 'your-github-name') warn('manifest.author 还是模板默认值；发布前请改成你的 GitHub 用户名');
if (!Array.isArray(manifest.tags) || !manifest.tags.length) fail('manifest.tags 至少一个');
if ((manifest.tags || []).length > 8) fail('manifest.tags 最多 8 个');
for (const tag of manifest.tags || []) if (!TAG.test(String(tag))) fail(`非法 tag：${tag}`);
if (!manifest.entry) fail('manifest.entry 不能为空');
if (manifest.entry && (path.isAbsolute(manifest.entry) || String(manifest.entry).includes('..'))) fail('manifest.entry 必须是仓库内相对路径');
if (manifest.entry && !/\.js$/i.test(manifest.entry)) fail('manifest.entry 必须是 .js');

const entryPath = path.resolve(root, String(manifest.entry || 'plugin.js'));
if (!entryPath.startsWith(root + path.sep)) fail('manifest.entry 越出仓库目录');
if (!fs.existsSync(entryPath)) fail(`入口文件不存在：${path.relative(root, entryPath)}`);

if (manifest.settings != null && !Array.isArray(manifest.settings)) fail('manifest.settings 必须是数组');
if ((manifest.settings || []).length > 48) fail('manifest.settings 条目过多');
const keys = new Set();
for (const item of manifest.settings || []) {
  if (!item || typeof item !== 'object') { fail('settings 条目必须是对象'); continue; }
  if (!/^[A-Za-z][A-Za-z0-9_-]*$/.test(String(item.key || ''))) fail(`settings.key 非法：${item.key}`);
  if (keys.has(item.key)) fail(`settings.key 重复：${item.key}`);
  keys.add(item.key);
  if (!SETTING_TYPES.has(item.type)) fail(`settings.type 不支持：${item.type}`);
  if (item.type === 'select' && (!Array.isArray(item.options) || !item.options.length)) fail(`settings.${item.key}.options 不能为空`);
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
    if (re.test(manifest.settingsHtml)) fail(`settingsHtml 含高风险 ${label}`);
  }
}

const pkgPath = path.join(root, 'package.json');
if (fs.existsSync(pkgPath)) {
  const pkg = readJson(pkgPath);
  if (pkg) {
    if (pkg.version && pkg.version !== manifest.version) fail(`package.json version=${pkg.version} 与 manifest.version=${manifest.version} 不一致`);
    if (pkg.dependencies && Object.keys(pkg.dependencies).length) {
      fail('插件必须是自包含 ES module，不能有 runtime dependencies；请把依赖打包进 plugin.js');
    }
  }
}

// 只检查结构，不把插件代码执行在宿主进程里。
const source = fs.existsSync(entryPath) ? fs.readFileSync(entryPath, 'utf8') : '';
if (source && !/export\s+default\s+/.test(source)) fail('plugin.js 必须 export default 一个插件对象');
if (source && !/\brun\s*(?:\(|:)/.test(source)) fail('plugin.js 没有找到 run(ctx)');
if (source && /\bmodule\.exports\b/.test(source)) fail('plugin.js 不能使用 CommonJS module.exports');
if (source && !/export\s+const\s+manifest\s*=/.test(source)) warn('plugin.js 没有 export const manifest；sidecar manifest 仍然是必需的');

const mod = source ? await import(`${pathToFileURL(entryPath).href}?check=${Date.now()}`).catch((err) => { fail(`ES module 加载失败：${err.message}`); return null; }) : null;
const plugin = mod?.default || mod?.plugin || null;
if (plugin) {
  if (plugin.id !== manifest.id) fail(`plugin.id=${plugin.id} 与 manifest.id=${manifest.id} 不一致`);
  if (plugin.name !== manifest.name) fail(`plugin.name=${plugin.name} 与 manifest.name=${manifest.name} 不一致`);
  if (typeof plugin.run !== 'function') fail('默认导出缺少 run(ctx)');
}

console.log(`检查 ${manifest.id} v${manifest.version}（${path.relative(root, entryPath)}）`);
if (warnings.length) {
  console.log(`\n警告 ${warnings.length} 条：`);
  for (const w of warnings) console.log(`  ⚠ ${w}`);
}
if (errors.length) {
  console.error(`\n错误 ${errors.length} 条：`);
  for (const e of errors) console.error(`  ✗ ${e}`);
  process.exit(1);
}
console.log('\n✓ 插件包结构检查通过');
