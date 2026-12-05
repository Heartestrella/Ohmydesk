#!/usr/bin/env node
/*
 * 审查一个外部插件仓库的指定 commit。
 *
 * 只在主仓库 CI 里运行；不会 import 插件到宿主进程：
 *   - manifest / 注册表元数据一致性；
 *   - 文件路径、大小、sha256；
 *   - 后门 / 危险 API 静态扫描；
 *   - Docker --network none 里跑禁网契约测试。
 *
 * 用法：
 *   node scripts/validate-external-plugin.mjs --entry-file /tmp/registry-entry.json --dir /tmp/plugin-src
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
function arg(name) {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : '';
}
const entryFile = arg('--entry-file');
const pluginDir = path.resolve(arg('--dir') || '');
const summaryFile = arg('--summary') || '';
const skipDocker = args.includes('--skip-docker');

if (!entryFile || !fs.existsSync(entryFile)) {
  console.error('缺少 --entry-file 或文件不存在');
  process.exit(1);
}
if (!pluginDir || !fs.existsSync(pluginDir)) {
  console.error('缺少 --dir 或目录不存在');
  process.exit(1);
}

const payload = JSON.parse(fs.readFileSync(entryFile, 'utf8'));
const entry = payload.entry || payload;
const previous = payload.previous || null;
const errors = [];
const warnings = [];
const checks = [];
const fail = (msg) => errors.push(msg);
const warn = (msg) => warnings.push(msg);
const pass = (msg) => checks.push(msg);

function readJson(file, label) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); }
  catch (err) { fail(`${label} 不是合法 JSON：${err.message}`); return null; }
}

function safeJoin(base, rel) {
  const text = String(rel || '').replace(/^\.\//, '');
  const abs = path.resolve(base, text);
  if (!abs.startsWith(base + path.sep)) throw new Error(`路径越出仓库：${rel}`);
  return abs;
}

function sha256(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

function sameList(a, b) {
  return JSON.stringify(a || []) === JSON.stringify(b || []);
}

function run(command, argv, options = {}) {
  return spawnSync(command, argv, {
    encoding: 'utf8',
    timeout: options.timeout || 120000,
    cwd: options.cwd || root,
    env: { ...process.env, ...(options.env || {}) },
  });
}

const manifestPath = safeJoin(pluginDir, entry.manifest);
const entryPath = safeJoin(pluginDir, path.posix.join(entry.path || '', entry.entry));
if (!fs.existsSync(manifestPath)) fail(`manifest 不存在：${entry.manifest}`);
if (!fs.existsSync(entryPath)) fail(`入口文件不存在：${path.posix.join(entry.path || '', entry.entry)}`);

let manifest = null;
if (fs.existsSync(manifestPath)) {
  manifest = readJson(manifestPath, entry.manifest);
}

if (manifest) {
  if (manifest.schema !== 1) fail('manifest.schema 必须是 1');
  if (manifest.id !== entry.id) fail(`manifest.id=${manifest.id} 与注册表 ${entry.id} 不一致`);
  if (manifest.version !== entry.version) fail(`manifest.version=${manifest.version} 与注册表 ${entry.version} 不一致`);
  if (manifest.name !== entry.name) fail(`manifest.name=${manifest.name} 与注册表 ${entry.name} 不一致`);
  if (manifest.author !== entry.author) fail(`manifest.author=${manifest.author} 与注册表 ${entry.author} 不一致`);
  if (!sameList(manifest.tags, entry.tags)) fail('manifest.tags 与注册表 tags 不一致（顺序也必须一致）');
  if (String(manifest.entry || '').replace(/^\.\//, '') !== String(entry.entry || '').replace(/^\.\//, '')) {
    fail(`manifest.entry=${manifest.entry} 与注册表 entry=${entry.entry} 不一致`);
  }
  for (const key of ['cors', 'apis', 'companion', 'weapi']) {
    if (!sameList(manifest[key], entry.permissions?.[key])) {
      fail(`manifest.${key} 与注册表 permissions.${key} 不一致`);
    }
  }
  if (manifest.risk !== entry.permissions?.risk) fail(`manifest.risk=${manifest.risk} 与注册表 risk=${entry.permissions?.risk} 不一致`);
  if (manifest.description !== entry.description) fail('manifest.description 与注册表 description 不一致');
  if (manifest.icon != null && entry.icon != null && manifest.icon !== entry.icon) fail('manifest.icon 与注册表 icon 不一致');
  if (manifest.size != null && entry.size != null && manifest.size !== entry.size) fail('manifest.size 与注册表 size 不一致');
}

if (fs.existsSync(entryPath)) {
  const bytes = fs.statSync(entryPath).size;
  if (bytes > 300 * 1024) fail(`入口文件超过 300KB：${bytes} bytes`);
  if (entry.sha256 && sha256(entryPath) !== String(entry.sha256).toLowerCase()) {
    fail('入口文件 sha256 与注册表不一致；请重新运行 registry:entry');
  }
  pass(`入口文件 ${bytes} bytes${entry.sha256 ? '，sha256 已校验' : ''}`);
}

const pkgPath = path.join(pluginDir, 'package.json');
if (fs.existsSync(pkgPath)) {
  const pkg = readJson(pkgPath, 'package.json');
  if (pkg?.dependencies && Object.keys(pkg.dependencies).length) {
    fail('插件不能有 runtime dependencies；请把依赖打包进入口文件');
  }
}

// 静态扫描直接复用主仓库的扫描器；它只读文件，不执行插件代码。
if (manifest && fs.existsSync(entryPath)) {
  const scan = run(process.execPath, [path.join(root, 'scripts/plugin-security-scan.mjs'), entryPath, manifestPath], { timeout: 60000 });
  const output = `${scan.stdout || ''}${scan.stderr || ''}`.trim();
  if (scan.status !== 0) {
    fail('后门 / 危险 API 扫描未通过');
    console.log(output);
  } else {
    pass('后门 / 危险 API 扫描通过');
    if (output) console.log(output);
  }
}

// 在 Docker 里跑契约测试：禁网、只读挂载、无 secrets。
// 本地没有 Docker 时才允许跳过；CI 默认必须跑容器。
if (manifest && fs.existsSync(entryPath) && skipDocker) {
  warn('已跳过 Docker 禁网契约测试（--skip-docker）');
}
if (manifest && fs.existsSync(entryPath) && !skipDocker) {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'mypage-plugin-'));
  const sandbox = path.join(temp, 'plugin');
  try {
    fs.cpSync(pluginDir, sandbox, { recursive: true });
    const pkgFile = path.join(sandbox, 'package.json');
    if (!fs.existsSync(pkgFile)) {
      fs.writeFileSync(pkgFile, JSON.stringify({ type: 'module', private: true }, null, 2) + '\n');
    } else {
      const pkg = readJson(pkgFile, 'package.json') || {};
      if (pkg.type !== 'module') {
        pkg.type = 'module';
        fs.writeFileSync(pkgFile, JSON.stringify(pkg, null, 2) + '\n');
      }
    }
    const contract = path.join(root, 'scripts/plugin-contract-test.mjs');
    const docker = run('docker', [
      'run', '--rm', '--network', 'none',
      '-v', `${sandbox}:/plugin:ro`,
      '-v', `${contract}:/contract.mjs:ro`,
      '-w', '/plugin',
      'node:22-alpine',
      'node', '/contract.mjs',
      `/plugin/${path.posix.join(entry.path || '', entry.entry)}`,
      `/plugin/${entry.manifest}`,
    ], { timeout: 180000 });
    const output = `${docker.stdout || ''}${docker.stderr || ''}`.trim();
    if (docker.error) {
      fail(`Docker 契约测试无法启动：${docker.error.message}`);
    } else if (docker.status !== 0) {
      fail('Docker 禁网契约测试未通过');
      console.log(output);
    } else {
      pass('Docker 禁网契约测试通过');
      if (output) console.log(output);
    }
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
}

const permLines = [];
for (const key of ['cors', 'apis', 'companion', 'weapi']) {
  const list = entry.permissions?.[key] || [];
  permLines.push(`| ${key} | ${list.length ? list.map((x) => `\`${x}\``).join(', ') : '—'} |`);
}
const summary = [
  '## 插件注册表审查',
  '',
  `- **插件**：${entry.name || entry.id} (\`${entry.id}\`) v${entry.version}`,
  `- **仓库**：\`${entry.repo}\``,
  `- **commit**：\`${entry.commit}\``,
  `- **作者**：${entry.author}`,
  `- **风险**：${entry.permissions?.risk || 'unknown'}`,
  '',
  '| 权限 | 值 |',
  '| --- | --- |',
  ...permLines,
  '',
  '### 检查结果',
  '',
  ...checks.map((x) => `- ✅ ${x}`),
  ...errors.map((x) => `- ❌ ${x}`),
  ...warnings.map((x) => `- ⚠️ ${x}`),
  '',
  previous ? `> 更新：权限变化需要 \`allow-permission-expansion\` 标签；当前标签：${process.env.PR_LABELS || '无'}` : '> 新增插件：请维护者确认权限与功能匹配。',
  '',
].join('\n');

if (summaryFile) {
  fs.writeFileSync(summaryFile, summary, 'utf8');
  console.log(`summary 写入 ${summaryFile}`);
}
console.log(summary);

if (errors.length) {
  console.error(`\n${errors.length} 项未通过`);
  process.exit(1);
}
console.log('\n✓ 外部插件审查通过');
