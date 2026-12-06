#!/usr/bin/env node
/*
 * 解析插件仓库的最新稳定 semver tag，并输出 tag + commit。
 *
 * plugins.json 的 repo-only 条目只登记仓库地址；注册表 CI 在合并前需要把
 * “最新 tag”解析成一个具体 commit，才能检出代码跑扫描和契约测试。
 *
 * 用法：
 *   node scripts/resolve-plugin-ref.mjs --repo owner/name
 *   node scripts/resolve-plugin-ref.mjs --repo owner/name --github-output
 */
import { execFileSync } from 'node:child_process';

const args = process.argv.slice(2);
function arg(name) {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : '';
}
const repo = String(arg('--repo') || args.find((item) => !item.startsWith('--')) || '').trim();
if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo)) {
  console.error(`用法：node scripts/resolve-plugin-ref.mjs --repo owner/name（当前：${repo || '空'}）`);
  process.exit(1);
}

const SEMVER_TAG = /^v?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

function parseTag(tag) {
  const m = String(tag).match(SEMVER_TAG);
  if (!m) return null;
  return { major: Number(m[1]), minor: Number(m[2]), patch: Number(m[3]) };
}

function compare(a, b) {
  return a.major - b.major || a.minor - b.minor || a.patch - b.patch;
}

let output = '';
try {
  output = execFileSync('git', ['ls-remote', '--tags', `https://github.com/${repo}.git`], {
    encoding: 'utf8',
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
    timeout: 30000,
  });
} catch (err) {
  console.error(`读取 ${repo} 的 tag 失败：${(err.stderr || err.message || '').toString().trim().slice(0, 500)}`);
  process.exit(1);
}

const tags = new Map();
for (const line of output.split('\n')) {
  const match = line.match(/^([0-9a-f]{40})\s+refs\/tags\/(.+?)(\^\{\})?$/);
  if (!match) continue;
  const [, sha, tag, peeled] = match;
  if (!SEMVER_TAG.test(tag)) continue;
  const item = tags.get(tag) || { tag, commit: '' };
  // annotated tag 的 ^{} 指向 commit；优先使用 peeled commit。
  if (peeled || !item.commit) item.commit = sha;
  tags.set(tag, item);
}

const candidates = [...tags.values()]
  .map((item) => ({ ...item, version: parseTag(item.tag) }))
  .filter((item) => item.version && item.commit)
  .sort((a, b) => compare(b.version, a.version));

if (!candidates.length) {
  console.error(`${repo} 没有稳定的 vX.Y.Z tag；插件仓库必须先发布一个版本 tag。`);
  process.exit(1);
}

const latest = candidates[0];
const out = process.env.GITHUB_OUTPUT;
if (args.includes('--github-output') && out) {
  const fs = await import('node:fs');
  fs.appendFileSync(out, `repo=${repo}\n`);
  fs.appendFileSync(out, `ref=${latest.tag}\n`);
  fs.appendFileSync(out, `commit=${latest.commit}\n`);
}

console.log(`repo=${repo}`);
console.log(`ref=${latest.tag}`);
console.log(`commit=${latest.commit}`);
