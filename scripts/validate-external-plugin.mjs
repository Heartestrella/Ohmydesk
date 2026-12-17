#!/usr/bin/env node
/*
 * 审查一个 repo-only 外部插件仓库的最新 tag。
 *
 * 只在主仓库 CI 里运行；不会 import 插件到宿主进程：
 *   - manifest 与 tag/仓库路径一致性；
 *   - 文件路径、大小、sha256；
 *   - 后门 / 危险 API 静态扫描；
 *   - Docker --network none 里跑禁网契约测试。
 *
 * 用法：
 *   node scripts/validate-external-plugin.mjs \
 *     --entry-file /tmp/registry-entry.json \
 *     --dir /tmp/plugin-src \
 *     --repo owner/name --ref v1.2.3 --commit <sha> \
 *     --summary /tmp/plugin-review.md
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
const expectedRef = String(arg('--ref') || '').trim();
const expectedCommit = String(arg('--commit') || '').trim();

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
const repo = String(arg('--repo') || entry.repo || '').trim();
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

function run(command, argv, options = {}) {
  return spawnSync(command, argv, {
    encoding: 'utf8',
    timeout: options.timeout || 120000,
    cwd: options.cwd || root,
    env: { ...process.env, ...(options.env || {}) },
  });
}

function gitOutput(argv) {
  const res = run('git', argv, { cwd: pluginDir, timeout: 15000 });
  return res.status === 0 ? String(res.stdout || '').trim() : '';
}

function riskOf(manifest) {
  if (manifest.sidecar) return 'high';
  if (['cors', 'apis', 'companion', 'weapi'].some((key) => (manifest[key] || []).includes('*'))) return 'high';
  if ((manifest.apis || []).some((item) => ['openExternal', 'clipboard', 'notify'].includes(item))) return 'medium';
  if ((manifest.companion || []).some((item) => ['open-url', 'launch', 'clipboard', 'convert', 'convert-file', 'media-file', 'http'].includes(item))) return 'medium';
  return 'low';
}

const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
const ID = /^[a-z0-9][a-z0-9-]*$/;

if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo)) fail(`repo 非法：${repo || '空'}`);
const ref = expectedRef || gitOutput(['describe', '--tags', '--exact-match']);
const commit = expectedCommit || gitOutput(['rev-parse', 'HEAD']);
if (!ref) fail('无法确认插件 tag；请传入 --ref vX.Y.Z');
if (!/^v?\d+\.\d+\.\d+$/.test(ref)) fail(`ref 必须是稳定 vX.Y.Z tag：${ref}`);
if (!/^[0-9a-f]{40}$/i.test(commit)) fail(`commit 非法：${commit || '空'}`);
const head = gitOutput(['rev-parse', 'HEAD']);
if (expectedCommit && head && expectedCommit.toLowerCase() !== head.toLowerCase()) {
  fail(`检出的 HEAD=${head} 与解析出的 commit=${expectedCommit} 不一致`);
}

const registryEntry = String(entry.entry || 'plugin.js').replace(/^\.\//, '');
const registryManifest = String(entry.manifest || 'plugin.manifest.json').replace(/^\.\//, '');
const relDir = String(entry.path || '').replace(/^\/+|\/+$/g, '');
const entryRel = path.posix.join(relDir, registryEntry);
const manifestRel = path.posix.join(relDir, registryManifest);

let manifestPath = '';
let entryPath = '';
try {
  manifestPath = safeJoin(pluginDir, manifestRel);
  entryPath = safeJoin(pluginDir, entryRel);
} catch (err) {
  fail(err.message);
}
if (manifestPath && !fs.existsSync(manifestPath)) fail(`manifest 不存在：${manifestRel}`);
if (entryPath && !fs.existsSync(entryPath)) fail(`入口文件不存在：${entryRel}`);

let manifest = null;
if (manifestPath && fs.existsSync(manifestPath)) {
  manifest = readJson(manifestPath, registryManifest);
}

if (manifest) {
  if (Number(manifest.schema) !== 1) fail('manifest.schema 必须是 1');
  if (!ID.test(String(manifest.id || ''))) fail(`manifest.id 不是 kebab-case：${manifest.id}`);
  if (manifest.id === 'example') fail('manifest.id 还是模板默认值 example');
  if (!SEMVER.test(String(manifest.version || ''))) fail(`manifest.version 不是语义化版本：${manifest.version}`);
  if (ref && manifest.version !== ref.replace(/^v/i, '')) {
    fail(`manifest.version=${manifest.version} 与 tag ${ref} 不一致`);
  }
  if (!manifest.name) fail('manifest.name 不能为空');
  if (!manifest.author) fail('manifest.author 不能为空');
  if (manifest.author === 'your-github-name') fail('manifest.author 还是模板默认值');
  if (entry.id && entry.id !== manifest.id) fail(`manifest.id=${manifest.id} 与注册表 id=${entry.id} 不一致`);
  if (String(manifest.entry || '').replace(/^\.\//, '') !== registryEntry) {
    fail(`manifest.entry=${manifest.entry} 与注册表 entry=${registryEntry} 不一致`);
  }
  if (!Array.isArray(manifest.tags) || !manifest.tags.length) fail('manifest.tags 至少一个');
  if ((manifest.tags || []).length > 8) fail('manifest.tags 最多 8 个');
  for (const key of ['cors', 'apis', 'companion', 'weapi']) {
    if (manifest[key] != null && !Array.isArray(manifest[key])) fail(`manifest.${key} 必须是数组`);
  }
  if ((manifest.weapi || []).length) {
    fail('桌面独立分支不接受 weapi；请改用 C# Native Host 提供的 apis 能力');
  }
  const computedRisk = riskOf(manifest);
  if (manifest.risk && manifest.risk !== computedRisk) {
    warn(`manifest.risk=${manifest.risk}，按运行时规则计算为 ${computedRisk}`);
  }
  manifest.risk = computedRisk;
  if (computedRisk === 'high') warn(manifest.sidecar ? 'manifest 声明了 Python sidecar，属于高危' : 'manifest 含 * 通配权限，属于高危');
  if (manifest.sidecar != null) {
    const sidecar = manifest.sidecar;
    if (typeof sidecar !== 'object' || Array.isArray(sidecar)) {
      fail('manifest.sidecar 必须是对象');
    } else {
      const script = String(sidecar.entry || '').trim();
      if (!script) fail('manifest.sidecar.entry 不能为空');
      else if (/^[\\/]/.test(script) || /^[A-Za-z]:[\\/]/.test(script) || script.split(/[\\/]/).includes('..')) {
        fail('manifest.sidecar.entry 必须是插件目录内的相对路径');
      } else if (!/\.py$/i.test(script)) {
        fail('manifest.sidecar.entry 必须是 .py 脚本');
      } else if (manifestPath) {
        const base = path.dirname(manifestPath);
        const scriptPath = path.resolve(base, script);
        if (!scriptPath.startsWith(base + path.sep)) fail('manifest.sidecar.entry 越出了插件目录');
        else if (!fs.existsSync(scriptPath)) fail(`manifest.sidecar.entry 指向的脚本不存在：${script}`);
      }
      if (sidecar.timeoutMs != null) {
        const timeout = Number(sidecar.timeoutMs);
        if (!Number.isFinite(timeout) || timeout < 1000 || timeout > 120000) {
          fail('sidecar.timeoutMs 必须在 1000-120000 之间');
        }
      }
    }
  }
  pass(`manifest 与 tag ${ref} 一致`);
}

if (entryPath && fs.existsSync(entryPath)) {
  const bytes = fs.statSync(entryPath).size;
  if (bytes > 300 * 1024) fail(`入口文件超过 300KB：${bytes} bytes`);
  pass(`入口文件 ${bytes} bytes，sha256=${sha256(entryPath).slice(0, 16)}…`);
}

const pkgPath = path.join(pluginDir, 'package.json');
if (fs.existsSync(pkgPath)) {
  const pkg = readJson(pkgPath, 'package.json');
  if (pkg?.dependencies && Object.keys(pkg.dependencies).length) {
    fail('插件不能有 runtime dependencies；请把依赖打包进入口文件');
  }
  if (pkg && pkg.version && manifest && pkg.version !== manifest.version) {
    fail(`package.json version=${pkg.version} 与 manifest.version=${manifest.version} 不一致`);
  }
}

// 静态扫描直接复用主仓库的扫描器；它只读文件，不执行插件代码。
if (manifest && entryPath && fs.existsSync(entryPath)) {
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
if (manifest && entryPath && fs.existsSync(entryPath) && skipDocker) {
  warn('已跳过 Docker 禁网契约测试（--skip-docker）');
}
if (manifest && entryPath && fs.existsSync(entryPath) && !skipDocker) {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'ohmydesk-plugin-'));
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
      `/plugin/${entryRel}`,
      `/plugin/${manifestRel}`,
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

const perms = manifest
  ? {
      cors: manifest.cors || [],
      apis: manifest.apis || [],
      companion: manifest.companion || [],
      weapi: manifest.weapi || [],
      risk: manifest.risk || 'low',
    }
  : { cors: [], apis: [], companion: [], weapi: [], risk: 'unknown' };
const permLines = [];
for (const key of ['cors', 'apis', 'companion', 'weapi']) {
  const list = perms[key] || [];
  permLines.push(`| ${key} | ${list.length ? list.map((x) => `\`${x}\``).join(', ') : '—'} |`);
}
const summary = [
  '## 插件注册表审查',
  '',
  `- **插件**：${manifest?.name || entry.name || repo}${manifest ? ` (\`${manifest.id}\`)` : ''}${manifest ? ` v${manifest.version}` : ''}`,
  `- **仓库**：\`${repo}\``,
  `- **tag**：\`${ref || 'unknown'}\``,
  `- **commit**：\`${commit || 'unknown'}\``,
  `- **作者**：${manifest?.author || 'unknown'}`,
  `- **风险**：${perms.risk}`,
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
  '> repo-only 条目：注册表只收录仓库地址；本次审查的是该仓库最新稳定 tag。',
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
