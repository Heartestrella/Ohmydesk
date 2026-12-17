#!/usr/bin/env node
/*
 * 插件运行时契约测试。
 *
 * 在无网络、无 DOM、无 companion 的 mock 环境里 import 插件并执行 run(ctx)：
 * - 校验默认导出、id/name/run；
 * - 校验返回 view 和字段类型；
 * - 网络不可用时，允许插件抛出 ContractNetworkDisabled（说明它没有静默吞错）；
 * - 其他异常一律失败。
 *
 * 用法：
 *   node scripts/contract-test.mjs
 *   node scripts/contract-test.mjs plugin.js plugin.manifest.json
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2).filter((arg) => !arg.startsWith('--'));
const entryFile = path.resolve(root, args[0] || 'plugin.js');
const manifestFile = path.resolve(root, args[1] || 'plugin.manifest.json');
const errors = [];
const passes = [];
const warnings = [];
const fail = (msg) => errors.push(msg);
const pass = (msg) => passes.push(msg);
const warn = (msg) => warnings.push(msg);

const VIEWS = new Set(['kv', 'chart', 'table', 'list', 'text', 'audio', 'html', 'raw', 'upload', 'converter']);

function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); }
  catch (err) { fail(`${path.relative(root, file)} 不是合法 JSON：${err.message}`); return null; }
}

class ContractNetworkDisabled extends Error {
  constructor(url) {
    super(`contract test 禁网：${url || '(dynamic)'}`);
    this.name = 'ContractNetworkDisabled';
    this.code = 'CONTRACT_NETWORK_DISABLED';
  }
}

function createMockCtx(options) {
  const store = new Map();
  const calls = [];
  const ctx = {
    env: {
      worker: true,
      timezone: 'Asia/Shanghai',
      language: 'zh-CN',
      pageUrl: 'https://wallpaper.test/',
    },
    options: options || {},
    fetchJson: async (url) => { calls.push(['fetchJson', url]); throw new ContractNetworkDisabled(url); },
    fetchText: async (url) => { calls.push(['fetchText', url]); throw new ContractNetworkDisabled(url); },
    companion: {
      get: async (op) => { calls.push(['companion.get', op]); throw new ContractNetworkDisabled(`companion:${op}`); },
      post: async (op) => { calls.push(['companion.post', op]); throw new ContractNetworkDisabled(`companion:${op}`); },
    },
    we: {
      get: async (key) => { calls.push(['we.get', key]); return undefined; },
    },
    ui: {
      openExternal: async (url) => { calls.push(['ui.openExternal', url]); },
      notify: async (message, level) => { calls.push(['ui.notify', message, level]); },
    },
    clipboard: {
      readText: async () => '',
    },
    storage: {
      get: async (key, fallback) => (store.has(key) ? store.get(key) : fallback),
      set: async (key, value) => { store.set(key, value); },
      remove: async (key) => { store.delete(key); },
      keys: async (prefix) => [...store.keys()].filter((key) => !prefix || key.startsWith(prefix)),
    },
    storageEstimate: async () => ({ usage: 0, quota: 0 }),
    pickPath: (obj, dotted) => {
      return String(dotted || '').split('.').reduce((value, key) => {
        if (value == null) return undefined;
        if (key === '#') return Array.isArray(value) || typeof value === 'object' ? Object.keys(value).length : 0;
        return value[key];
      }, obj);
    },
    fmtBytes: (n) => `${Number(n) || 0} B`,
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, Math.min(Number(ms) || 0, 50))),
  };
  return { ctx, calls };
}

function checkView(result) {
  if (!result || typeof result !== 'object' || Array.isArray(result)) {
    fail('run(ctx) 必须返回对象');
    return;
  }
  const view = result.view || (result.values ? 'kv' : result.series ? 'chart' : result.rows ? 'table' : result.items ? 'list' : result.tracks ? 'audio' : result.html ? 'html' : result.text ? 'text' : 'raw');
  if (!VIEWS.has(view)) { fail(`未知 view：${view}`); return; }
  pass(`view=${view}`);
  if (view === 'kv') {
    if (!Array.isArray(result.values)) fail('kv 视图必须有 values 数组');
    for (const item of result.values || []) {
      if (!item || typeof item !== 'object') fail('values 条目必须是对象');
      else if (!('label' in item) || !('value' in item)) fail('values 条目必须有 label/value');
    }
  }
  if (view === 'chart') {
    if (!Array.isArray(result.series)) fail('chart 视图必须有 series 数组');
    if (result.labels != null && !Array.isArray(result.labels)) fail('chart.labels 必须是数组');
  }
  if (view === 'table') {
    if (!Array.isArray(result.columns) || !Array.isArray(result.rows)) fail('table 视图必须有 columns/rows 数组');
  }
  if (view === 'list') {
    if (!Array.isArray(result.items)) fail('list 视图必须有 items 数组');
    for (const item of result.items || []) {
      if (!item || typeof item !== 'object' || typeof item.title !== 'string') fail('items 条目必须有 title');
    }
  }
  if (view === 'audio') {
    if (!Array.isArray(result.tracks) || !result.tracks.length) fail('audio 视图必须有非空 tracks 数组');
  }
  if (view === 'text' && typeof result.text !== 'string') fail('text 视图必须有 text 字符串');
  if (view === 'html' && typeof result.html !== 'string') fail('html 视图必须有 html 字符串');
}

const manifest = fs.existsSync(manifestFile) ? readJson(manifestFile) : null;
if (!manifest) {
  console.error(errors.join('\n'));
  process.exit(1);
}

let plugin;
try {
  const mod = await import(`${pathToFileURL(entryFile).href}?contract=${Date.now()}`);
  plugin = mod.default || mod.plugin || mod;
} catch (err) {
  fail(`ES module 加载失败：${err.message}`);
}

if (plugin) {
  if (!plugin || typeof plugin !== 'object') fail('默认导出必须是对象');
  if (plugin.id !== manifest.id) fail(`默认导出 id=${plugin.id} 与 manifest.id=${manifest.id} 不一致`);
  if (plugin.name !== manifest.name) fail(`默认导出 name=${plugin.name} 与 manifest.name=${manifest.name} 不一致`);
  if (typeof plugin.run !== 'function') fail('默认导出缺少 run(ctx)');

  if (typeof plugin.run === 'function') {
    const options = {};
    for (const item of manifest.settings || []) {
      if (item && item.key && item.default !== undefined) options[item.key] = item.default;
    }
    const { ctx, calls } = createMockCtx(options);
    const timeout = new Promise((_, reject) => setTimeout(() => reject(new Error('run(ctx) 超时（5s）')), 5000));
    try {
      const result = await Promise.race([plugin.run(ctx), timeout]);
      checkView(result);
      pass(`run(ctx) 返回 ${calls.length ? `${calls.length} 次宿主调用` : '未调用宿主 API'}`);
    } catch (err) {
      if (err && (err.code === 'CONTRACT_NETWORK_DISABLED' || err.name === 'ContractNetworkDisabled')) {
        warn(`run(ctx) 需要网络，已在禁网环境跳过：${err.message}`);
        pass('run(ctx) 在禁网环境下正确失败（未静默吞错）');
      } else {
        fail(`run(ctx) 抛出异常：${err?.message || err}`);
      }
    }
  }
}

console.log(`契约测试 ${path.relative(root, entryFile)}`);
for (const line of passes) console.log(`  ✓ ${line}`);
if (warnings.length) {
  console.log(`\n警告 ${warnings.length} 条：`);
  for (const line of warnings) console.log(`  ⚠ ${line}`);
}
if (errors.length) {
  console.error(`\n错误 ${errors.length} 条：`);
  for (const line of errors) console.error(`  ✗ ${line}`);
  process.exit(1);
}
console.log('\n✓ 运行时契约测试通过');
