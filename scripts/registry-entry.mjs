#!/usr/bin/env node
/**
 * 第三方插件注册表条目生成器。
 *
 * 在插件仓库根目录运行：
 *   npm run registry:entry
 *   npm run registry:entry -- --repo owner/repo
 *
 * 只输出 source: repo 的最小条目；版本、权限和入口仍以插件仓库里的
 * plugin.manifest.json 为准，避免主仓库注册表与插件仓库漂移。
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const args = process.argv.slice(2);
function option(name, fallback = '') {
  const index = args.indexOf(name);
  if (index >= 0 && args[index + 1] && !args[index + 1].startsWith('--')) return args[index + 1];
  const inline = args.find((item) => item.startsWith(name + '='));
  return inline ? inline.slice(name.length + 1) : fallback;
}

function fail(message) {
  console.error(`registry:entry: ${message}`);
  process.exit(1);
}

function normalizeRepo(raw) {
  let value = String(raw || '').trim();
  if (!value) return '';
  value = value.replace(/^git@github\.com:/i, '').replace(/^https?:\/\/github\.com\//i, '');
  value = value.replace(/\.git$/i, '').replace(/\/+$/, '');
  const parts = value.split('/').filter(Boolean);
  if (parts.length < 2) return '';
  return `${parts[0]}/${parts[1]}`;
}

function remoteRepo() {
  try {
    return normalizeRepo(execFileSync('git', ['config', '--get', 'remote.origin.url'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }));
  } catch {
    return '';
  }
}

const repo = normalizeRepo(option('--repo', remoteRepo()));
if (!repo) {
  fail('找不到公开 GitHub 仓库。请在插件仓库根目录运行，或传入 --repo owner/repo');
}

const manifestPath = path.resolve(option('--manifest', 'plugin.manifest.json'));
let manifest = null;
if (fs.existsSync(manifestPath)) {
  try {
    manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  } catch (error) {
    fail(`manifest 不是合法 JSON：${error.message}`);
  }
} else {
  console.error(`registry:entry: 未找到 ${path.basename(manifestPath)}，仍会生成仓库条目；请确认仓库根目录有 manifest。`);
}

if (manifest) {
  const problems = [];
  if (!String(manifest.id || '').trim()) problems.push('id');
  if (!String(manifest.name || '').trim()) problems.push('name');
  if (!String(manifest.version || '').trim()) problems.push('version');
  if (!String(manifest.entry || '').trim()) problems.push('entry');
  if (problems.length) {
    console.error(`registry:entry: manifest 缺少字段：${problems.join(', ')}`);
  }
  if (manifest.companion?.length || manifest.weapi?.length) {
    console.error('registry:entry: 当前桌面分支已移除 Wallpaper Engine/companion 能力，发布前请从 manifest 删除 companion / weapi。');
  }
}

const entry = { source: 'repo', repo };
console.log(JSON.stringify(entry, null, 2));
