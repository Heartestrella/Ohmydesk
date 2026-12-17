#!/usr/bin/env node
/*
 * 主仓库 plugins.json 的 PR 门禁（repo-only 模式）。
 *
 * 规则：
 *   - PR 只能改 static/plugins/plugins.json；
 *   - 一次只能新增或删除 1 条；
 *   - 外部插件只登记仓库地址（可选 entry/manifest/path），不写版本、commit、
 *     sha256、permissions；这些都在运行时从插件仓库最新 tag 的 manifest 读取；
 *   - 更新插件不需要改注册表：插件仓库发新 tag 后客户端自动发现；
 *   - 删除需要 allow-remove 标签。
 *
 * 用法：
 *   node scripts/check-registry-pr.mjs --base <base-sha> [--head <head-sha>]
 *   node scripts/check-registry-pr.mjs --base <base-sha> --github-output
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
function arg(name) {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : '';
}
const base = arg('--base') || process.env.BASE_SHA || '';
const head = arg('--head') || process.env.HEAD_SHA || 'HEAD';
const githubOutput = args.includes('--github-output');
const entryFile = arg('--entry-file') || (process.env.RUNNER_TEMP ? path.join(process.env.RUNNER_TEMP, 'registry-entry.json') : '');
const labels = new Set(String(process.env.PR_LABELS || '').split(',').map((x) => x.trim()).filter(Boolean));

if (!base) {
  console.error('缺少 --base <sha>');
  process.exit(1);
}

function git(...argv) {
  return execFileSync('git', argv, { cwd: root, encoding: 'utf8' });
}

function fail(msg) {
  console.error(msg);
  process.exit(1);
}

function stable(value) {
  if (Array.isArray(value)) return value.map(stable);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort().map((key) => [key, stable(value[key])]));
  }
  return value;
}

function same(a, b) {
  return JSON.stringify(stable(a)) === JSON.stringify(stable(b));
}

function readRegistryFromGit(ref) {
  try {
    const raw = git('show', `${ref}:static/plugins/plugins.json`);
    return JSON.parse(raw);
  } catch (_) {
    return { schema: 2, plugins: [] };
  }
}

function readRegistryFile() {
  return JSON.parse(fs.readFileSync(path.join(root, 'static/plugins/plugins.json'), 'utf8'));
}

function sourceOf(entry) {
  return entry?.source || (entry?.repo ? 'repo' : 'bundled');
}

// bundled 用 id 做身份；repo-only 没有 id 时用 repo 地址做身份。
function keyOf(entry) {
  if (!entry || typeof entry !== 'object') return '';
  if (sourceOf(entry) === 'repo') return `repo:${String(entry.repo || '').trim().toLowerCase()}`;
  return `id:${String(entry.id || '').trim()}`;
}

function relativeFile(value, field) {
  const text = String(value || '').trim();
  if (!text) fail(`${field} 不能为空`);
  if (text.startsWith('/') || text.includes('\\') || text.split('/').includes('..')) {
    fail(`${field} 必须是仓库内相对路径：${text}`);
  }
  return text;
}

const mergeBase = (() => { try { return git('merge-base', base, head).trim(); } catch (_) { return base; } })();
const changedFiles = git('diff', '--name-only', mergeBase, head).split('\n').map((x) => x.trim()).filter(Boolean);
const unexpected = changedFiles.filter((file) => file !== 'static/plugins/plugins.json');
if (unexpected.length) {
  fail(`PR 只能修改 static/plugins/plugins.json，检测到其他文件：\n${unexpected.map((x) => `  - ${x}`).join('\n')}`);
}
if (!changedFiles.includes('static/plugins/plugins.json')) {
  fail('PR 没有修改 static/plugins/plugins.json');
}

const before = readRegistryFromGit(mergeBase);
const after = readRegistryFile();
const beforePlugins = Array.isArray(before.plugins) ? before.plugins : [];
const afterPlugins = Array.isArray(after.plugins) ? after.plugins : [];
const beforeByKey = new Map(beforePlugins.map((entry) => [keyOf(entry), entry]).filter(([key]) => key));
const afterByKey = new Map(afterPlugins.map((entry) => [keyOf(entry), entry]).filter(([key]) => key));

const added = afterPlugins.filter((entry) => !beforeByKey.has(keyOf(entry)));
const removed = beforePlugins.filter((entry) => !afterByKey.has(keyOf(entry)));
const changed = afterPlugins.filter((entry) => beforeByKey.has(keyOf(entry)) && !same(entry, beforeByKey.get(keyOf(entry))));

const total = added.length + removed.length + changed.length;
if (total !== 1) {
  fail(`一次 PR 只能新增/删除 1 条插件，当前新增 ${added.length}、更新 ${changed.length}、删除 ${removed.length}`);
}

if (changed.length === 1) {
  fail('repo-only 注册表没有版本字段。更新插件请在插件仓库打新 tag，不需要改 plugins.json；如果只是修正 entry/manifest 路径，请拆成一次单独 PR 并说明原因。');
}

let mode = '';
let entry = null;
let previous = null;
if (added.length === 1) {
  mode = 'add';
  entry = added[0];
} else {
  mode = 'remove';
  entry = removed[0];
  previous = entry;
  if (!labels.has('allow-remove')) fail('删除插件需要 allow-remove 标签');
}

if (mode === 'add') {
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) fail('条目录不是对象');
  if (sourceOf(entry) !== 'repo') fail('PR 只能提交 source: repo 的外部插件；内置插件由维护者直接维护');
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(String(entry.repo || ''))) fail(`非法 repo：${entry.repo}`);
  if (String(entry.repo).toLowerCase() === 'heartstrella/wallpaper-ohmydesk') fail('不能把主仓库作为外部插件仓库');
  for (const key of ['commit', 'sha256', 'version', 'permissions']) {
    if (entry[key] != null) fail(`repo-only 条目不要写 ${key}；版本和权限从插件仓库最新 tag 读取`);
  }
  if (entry.official === true) fail('外部插件不能标记 official: true');
  if (entry.id != null && !/^[a-z0-9][a-z0-9-]*$/.test(String(entry.id))) fail(`非法 id：${entry.id}`);
  if (entry.name != null && !String(entry.name).trim()) fail('name 不能为空字符串');
  if (entry.ref != null && !/^[A-Za-z0-9._-]+$/.test(String(entry.ref))) fail(`ref 只能是 tag 名或 latest：${entry.ref}`);
  relativeFile(entry.entry || 'plugin.js', 'entry');
  relativeFile(entry.manifest || 'plugin.manifest.json', 'manifest');
  if (entry.entry != null && !/\.js$/i.test(String(entry.entry))) fail(`entry 必须是 .js：${entry.entry}`);
  if (entry.manifest != null && !/\.json$/i.test(String(entry.manifest))) fail(`manifest 必须是 .json：${entry.manifest}`);
  if (entry.path != null && entry.path !== '') relativeFile(entry.path, 'path');
}

const resolved = mode === 'remove'
  ? { repo: entry.repo || '', id: entry.id || '' }
  : {
      repo: entry.repo,
      id: entry.id || '',
      entry: entry.entry || 'plugin.js',
      manifest: entry.manifest || 'plugin.manifest.json',
    };

if (githubOutput) {
  const out = process.env.GITHUB_OUTPUT;
  if (out) {
    fs.appendFileSync(out, `mode=${mode}\n`);
    fs.appendFileSync(out, `repo=${resolved.repo}\n`);
    fs.appendFileSync(out, `id=${resolved.id}\n`);
    if (mode !== 'remove') {
      fs.appendFileSync(out, `entry=${resolved.entry}\n`);
      fs.appendFileSync(out, `manifest=${resolved.manifest}\n`);
    }
    if (entryFile) fs.appendFileSync(out, `entry_file=${entryFile}\n`);
  }
}

if (entryFile && mode !== 'remove') {
  fs.mkdirSync(path.dirname(entryFile), { recursive: true });
  fs.writeFileSync(entryFile, JSON.stringify({ mode, entry, previous }, null, 2) + '\n', 'utf8');
  console.log(`entry 写入 ${entryFile}`);
}

console.log(`PR 检查通过：${mode} ${resolved.repo}${resolved.id ? ` (${resolved.id})` : ''}`);
console.log('版本、权限和插件代码由插件仓库最新 tag 决定；注册表 PR 只负责收录仓库地址。');
