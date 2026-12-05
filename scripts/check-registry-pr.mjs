#!/usr/bin/env node
/*
 * 主仓库 plugins.json 的 PR 门禁。
 *
 * 规则：
 *   - PR 只能改 static/plugins/plugins.json；
 *   - 一次只能新增一条 / 更新一条 / 删除一条；
 *   - 新增和更新必须是 source: repo（外部插件仓库）；
 *   - 更新不能换 repo，权限扩大需要 allow-permission-expansion 标签；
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
    return { schema: 1, plugins: [] };
  }
}

function readRegistryFile() {
  return JSON.parse(fs.readFileSync(path.join(root, 'static/plugins/plugins.json'), 'utf8'));
}

const mergeBase = (() => { try { return git('merge-base', base, head).trim(); } catch (_) { return base; } })();
const changedFiles = git('diff', '--name-only', mergeBase, head).split('\n').map((x) => x.trim()).filter(Boolean);
const unexpected = changedFiles.filter((file) => file !== 'static/plugins/plugins.json');
if (unexpected.length) {
  console.error(`PR 只能修改 static/plugins/plugins.json，检测到其他文件：\n${unexpected.map((x) => `  - ${x}`).join('\n')}`);
  process.exit(1);
}
if (!changedFiles.includes('static/plugins/plugins.json')) {
  console.error('PR 没有修改 static/plugins/plugins.json');
  process.exit(1);
}

const before = readRegistryFromGit(mergeBase);
const after = readRegistryFile();
const beforePlugins = Array.isArray(before.plugins) ? before.plugins : [];
const afterPlugins = Array.isArray(after.plugins) ? after.plugins : [];
const beforeById = new Map(beforePlugins.map((p) => [p.id, p]));
const afterById = new Map(afterPlugins.map((p) => [p.id, p]));

const added = afterPlugins.filter((p) => !beforeById.has(p.id));
const removed = beforePlugins.filter((p) => !afterById.has(p.id));
const changed = afterPlugins.filter((p) => beforeById.has(p.id) && !same(p, beforeById.get(p.id)));

const total = added.length + removed.length + changed.length;
if (total !== 1) {
  console.error(`一次 PR 只能新增/更新/删除 1 条插件，当前新增 ${added.length}、更新 ${changed.length}、删除 ${removed.length}`);
  process.exit(1);
}

let mode = '';
let entry = null;
let previous = null;
if (added.length === 1) {
  mode = 'add';
  entry = added[0];
} else if (changed.length === 1) {
  mode = 'update';
  entry = changed[0];
  previous = beforeById.get(entry.id);
} else {
  mode = 'remove';
  entry = removed[0];
  previous = entry;
}

function fail(msg) {
  console.error(msg);
  process.exit(1);
}

if (mode !== 'remove') {
  if (!entry || typeof entry !== 'object') fail('条目录不是对象');
  if (!entry.id || !/^[a-z0-9][a-z0-9-]*$/.test(String(entry.id))) fail(`非法 id：${entry.id}`);
  if ((entry.source || (entry.repo ? 'repo' : 'bundled')) !== 'repo') {
    fail('PR 只能提交 source: repo 的外部插件；内置插件由维护者直接维护');
  }
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(String(entry.repo || ''))) fail(`非法 repo：${entry.repo}`);
  if (String(entry.repo).toLowerCase() === 'heartstrella/wallpaper-mypage') fail('不能把主仓库作为外部插件仓库');
  if (!/^[0-9a-f]{40}$/i.test(String(entry.commit || ''))) fail(`commit 必须是 40 位 SHA：${entry.commit}`);
  if (!entry.entry || String(entry.entry).includes('..') || String(entry.entry).startsWith('/')) fail('entry 必须是仓库内相对路径');
  if (!entry.manifest || String(entry.manifest).includes('..') || String(entry.manifest).startsWith('/')) fail('manifest 必须是仓库内相对路径');
  if (!entry.permissions || typeof entry.permissions !== 'object') fail('缺少 permissions');
  if (!entry.version || !/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)/.test(String(entry.version))) fail(`非法 version：${entry.version}`);
  if (entry.official === true && !labels.has('allow-official')) fail('external plugin 不能标记 official: true（需要 allow-official 标签）');
  if (mode === 'update') {
    if (previous.repo !== entry.repo && !labels.has('allow-repo-change')) {
      fail(`更新插件不允许更换 repo：${previous.repo} -> ${entry.repo}`);
    }
    const expanded = {};
    for (const key of ['cors', 'apis', 'companion', 'weapi']) {
      const oldList = Array.isArray(previous.permissions?.[key]) ? previous.permissions[key] : [];
      const newList = Array.isArray(entry.permissions?.[key]) ? entry.permissions[key] : [];
      const addedItems = newList.filter((x) => !oldList.includes(x));
      if (addedItems.length) expanded[key] = addedItems;
    }
    if (Object.keys(expanded).length && !labels.has('allow-permission-expansion')) {
      fail(`权限扩大需要 allow-permission-expansion 标签：${JSON.stringify(expanded)}`);
    }
    const rank = { low: 0, medium: 1, high: 2 };
    if ((rank[entry.permissions?.risk] ?? 0) > (rank[previous.permissions?.risk] ?? 0) && !labels.has('allow-permission-expansion')) {
      fail(`风险等级从 ${previous.permissions?.risk} 提升到 ${entry.permissions?.risk}，需要 allow-permission-expansion 标签`);
    }
  }
} else {
  if (!labels.has('allow-remove')) fail('删除插件需要 allow-remove 标签');
}

if (githubOutput) {
  const out = process.env.GITHUB_OUTPUT;
  if (out) {
    fs.appendFileSync(out, `mode=${mode}\n`);
    fs.appendFileSync(out, `id=${entry.id}\n`);
    fs.appendFileSync(out, `repo=${entry.repo || ''}\n`);
    fs.appendFileSync(out, `commit=${entry.commit || ''}\n`);
    if (entryFile) fs.appendFileSync(out, `entry_file=${entryFile}\n`);
  }
}

if (entryFile && mode !== 'remove') {
  fs.mkdirSync(path.dirname(entryFile), { recursive: true });
  fs.writeFileSync(entryFile, JSON.stringify({ mode, entry, previous }, null, 2) + '\n', 'utf8');
  console.log(`entry 写入 ${entryFile}`);
}

console.log(`PR 检查通过：${mode} ${entry.id}${entry.repo ? ` (${entry.repo}@${entry.commit.slice(0, 12)})` : ''}`);
console.log(`权限：${JSON.stringify(entry.permissions || {})}`);
