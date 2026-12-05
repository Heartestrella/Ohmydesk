#!/usr/bin/env node
/**
 * 插件契约 / 设置安全 / 运行时冒烟测试。
 *
 * 用法：
 *   node scripts/test-plugins.mjs               # 全部本地插件
 *   node scripts/test-plugins.mjs --no-runtime  # 只做静态与设置检查
 *   node scripts/test-plugins.mjs --strict      # 警告也算失败
 *   node scripts/test-plugins.mjs --filter=github
 *
 * 这个脚本能覆盖：
 * - ES module 能否加载、默认导出、id/name/run、settings 结构；
 * - settings 类型是否被 app.js 的 renderField / 安全代理支持；
 * - settingsHtml / html 视图里是否出现 CEF 高风险原生控件或脚本；
 * - 用 mock ctx 执行 run()，检查返回视图和字段类型；
 * - 网络失败时是否有降级结果。
 *
 * 它不能覆盖：
 * - 真实 Wallpaper Engine CEF/GPU 驱动的原生崩溃（只能在 Windows 实机验证）；
 * - 外部 API 的字段变化和网络策略；
 * - 数据内容是否符合你的预期（只能验证结构）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { performance } from 'node:perf_hooks';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pluginsDir = path.join(root, 'static/plugins');
const registryPath = path.join(pluginsDir, 'plugins.json');
const args = new Set(process.argv.slice(2));
const filterArg = [...args].find((arg) => arg.startsWith('--filter='));
const filter = filterArg ? filterArg.slice('--filter='.length).toLowerCase() : '';
const runRuntime = !args.has('--no-runtime');
const strict = args.has('--strict');

const errors = [];
const warnings = [];
const passes = [];
const fail = (id, msg) => errors.push(`[${id}] ${msg}`);
const warn = (id, msg) => warnings.push(`[${id}] ${msg}`);
const pass = (id, msg) => passes.push(`[${id}] ${msg}`);

const ID_RE = /^[a-z0-9][a-z0-9-]*$/;
const FIELD_KEY_RE = /^[A-Za-z][A-Za-z0-9_-]*$/;
const SETTING_TYPES = new Set(['text', 'number', 'textarea', 'select', 'switch', 'list', 'shortcuts']);
const VIEWS = new Set(['kv', 'chart', 'table', 'list', 'text', 'audio', 'html', 'raw', 'upload', 'converter']);
const UNSAFE_HTML = [
  [/<script\b/i, 'script 标签'],
  [/<iframe\b/i, 'iframe 标签'],
  [/<object\b/i, 'object 标签'],
  [/<embed\b/i, 'embed 标签'],
  [/<style\b/i, 'style 标签'],
  [/\son[a-z]+\s*=/i, '内联事件属性'],
  [/javascript\s*:/i, 'javascript: URL'],
];
const NATIVE_FORM_CONTROL = /<(input|select|textarea|form)\b/i;

function readJson(file, fallback = null) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); }
  catch (err) {
    fail(path.basename(file), `JSON 解析失败：${err.message}`);
    return fallback;
  }
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function short(value, max = 160) {
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

function sourceRisks(id, source) {
  const bans = [
    [/\beval\s*\(/, 'eval()'],
    [/\bnew\s+Function\s*\(/, 'new Function()'],
    [/\bdocument\s*\./, 'document DOM 操作'],
    [/\bwindow\s*\./, 'window 全局访问'],
    [/\blocalStorage\b/, 'localStorage'],
    [/\bsessionStorage\b/, 'sessionStorage'],
    [/\bindexedDB\b/, 'indexedDB'],
    [/\bXMLHttpRequest\b/, 'XMLHttpRequest'],
    [/\brequire\s*\(/, 'CommonJS require()'],
    [/\bprocess\s*\./, 'process'],
    [/\binnerHTML\b/, 'innerHTML'],
  ];
  for (const [re, label] of bans) {
    if (re.test(source)) fail(id, `源码包含不允许的 ${label}；Worker 中不可用或有安全风险`);
  }
  if (/\bimport\s*\(/.test(source)) warn(id, '源码使用动态 import；请确认来源固定且可信');
  if (/\bfetch\s*\(/.test(source)) warn(id, '源码直接使用 fetch；请确认目标域名支持 CORS');
  if (/\bview\s*:\s*['"]html['"]|\bhtml\s*:/.test(source)) {
    warn(id, '返回 html 视图；会原样插入页面，必须检查是否含原生表单控件和脚本');
  }
}

function collectDefaults(plugin) {
  const opts = isPlainObject(plugin.defaultOptions) ? { ...plugin.defaultOptions } : {};
  for (const field of plugin.settings || []) {
    if (!field || typeof field.key !== 'string') continue;
    if (opts[field.key] === undefined && field.default !== undefined) opts[field.key] = field.default;
  }
  return opts;
}

function checkSettings(id, plugin) {
  if (plugin.settings == null) return;
  if (!Array.isArray(plugin.settings)) {
    fail(id, 'settings 必须是数组');
    return;
  }
  const keys = new Set();
  for (const [i, field] of plugin.settings.entries()) {
    const where = `settings[${i}]${field?.key ? `(${field.key})` : ''}`;
    if (!isPlainObject(field)) { fail(id, `${where} 不是对象`); continue; }
    if (!FIELD_KEY_RE.test(String(field.key || ''))) fail(id, `${where}.key 不合法`);
    if (keys.has(field.key)) fail(id, `${where}.key 重复`);
    keys.add(field.key);
    if (!field.label) fail(id, `${where}.label 不能为空`);
    if (!SETTING_TYPES.has(field.type)) {
      fail(id, `${where}.type=${JSON.stringify(field.type)} 不受 renderField 支持（${[...SETTING_TYPES].join(' / ')}）`);
      continue;
    }
    if (field.type === 'select') {
      if (!Array.isArray(field.options) || !field.options.length) fail(id, `${where}.options 必须是非空数组`);
      const values = new Set();
      for (const [j, option] of (field.options || []).entries()) {
        if (!isPlainObject(option)) { fail(id, `${where}.options[${j}] 不是对象`); continue; }
        if (option.value === undefined) fail(id, `${where}.options[${j}].value 不能为空`);
        if (values.has(String(option.value))) fail(id, `${where}.options 的 value 重复：${option.value}`);
        values.add(String(option.value));
        if (!option.label) fail(id, `${where}.options[${j}].label 不能为空`);
      }
      if (field.default !== undefined && !values.has(String(field.default))) {
        fail(id, `${where}.default=${field.default} 不在 options 中`);
      }
    }
    if (field.type === 'switch' && field.default !== undefined && typeof field.default !== 'boolean') {
      fail(id, `${where}.default 必须是布尔值`);
    }
    if (field.type === 'number' && field.default !== undefined && !Number.isFinite(Number(field.default))) {
      fail(id, `${where}.default 必须是数字`);
    }
    if (field.type === 'list') {
      if (!Array.isArray(field.columns) || !field.columns.length) fail(id, `${where}.columns 必须是非空数组`);
      const cols = new Set();
      for (const [j, col] of (field.columns || []).entries()) {
        if (!isPlainObject(col) || !col.key || !col.label) fail(id, `${where}.columns[${j}] 需要 key/label`);
        else if (cols.has(col.key)) fail(id, `${where}.columns 的 key 重复：${col.key}`);
        else cols.add(col.key);
      }
      if (field.default !== undefined && !Array.isArray(field.default)) fail(id, `${where}.default 必须是数组`);
    }
    if (field.type === 'text' || field.type === 'textarea') {
      if (field.default !== undefined && typeof field.default !== 'string') fail(id, `${where}.default 必须是字符串`);
    }
  }
}

function checkSettingsHtml(id, plugin) {
  const html = plugin.settingsHtml;
  if (html == null) return;
  if (typeof html !== 'string') { fail(id, 'settingsHtml 必须是字符串'); return; }
  for (const [re, label] of UNSAFE_HTML) {
    if (re.test(html)) fail(id, `settingsHtml 包含高风险 ${label}`);
  }
  if (NATIVE_FORM_CONTROL.test(html)) {
    warn(id, 'settingsHtml 含原生表单控件；依赖 mountFormHtml 的同步代理，新增渲染路径时必须一起检查');
  }
}

function checkSourceText(id, source) {
  if (Buffer.byteLength(source, 'utf8') > 300 * 1024) fail(id, '插件源码超过 300KB');
  if (!/export\s+default\s+/.test(source)) fail(id, '必须 export default 一个插件对象');
  if (!/\brun\s*(?:\(|:)/.test(source)) fail(id, '没有找到 run(ctx)');
  const idMatch = source.match(/\bid\s*:\s*['"]([^'"]+)['"]/);
  if (idMatch && idMatch[1] !== id) fail(id, `源码 id=${idMatch[1]} 与文件名/清单 id 不一致`);
  if (/http:\/\//.test(source)) warn(id, '源码包含 http:// 地址；HTTPS 页面可能被 Mixed Content 拦截');
}

function makeStorage() {
  const map = new Map();
  return {
    async get(key, fallback = null) { return map.has(key) ? map.get(key) : fallback; },
    async set(key, value) { map.set(key, value); return true; },
    async remove(key) { map.delete(key); return true; },
    async keys(prefix = '') { return [...map.keys()].filter((key) => key.startsWith(prefix)); },
  };
}

function pickPath(rootValue, rawPath) {
  const parts = String(rawPath || '').replace(/\[(\d+)\]/g, '.$1').split('.').filter(Boolean);
  let current = rootValue;
  for (const part of parts) {
    if (part === '#') return Array.isArray(current) ? current.length : (current && typeof current === 'object' ? Object.keys(current).length : 0);
    if (current == null) return undefined;
    current = current[part];
  }
  return current;
}

function fmtBytes(n) {
  const value = Number(n);
  if (!Number.isFinite(value) || value <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let index = 0;
  let current = value;
  while (current >= 1024 && index < units.length - 1) { current /= 1024; index += 1; }
  return `${current.toFixed(index === 0 ? 0 : current >= 100 ? 0 : 1)} ${units[index]}`;
}

function mockResponse(pluginId, url) {
  if (pluginId === 'github-trending' && url.includes('/search/repositories')) {
    return { items: [{ full_name: 'test/plugin', stargazers_count: 1, language: 'JavaScript', description: 'fixture', html_url: 'https://example.com/plugin' }] };
  }
  if (pluginId === 'holidays' && url.includes('/PublicHolidays/')) {
    return [{ date: '2026-12-25', localName: '圣诞节', name: 'Christmas' }];
  }
  if (pluginId === 'ipinfo' && url.includes('ipwho.is')) {
    return { success: true, ip: '203.0.113.7', city: '南平', region: '福建', country_name: '中国', connection: { isp: 'Test ISP' }, timezone: { id: 'Asia/Shanghai' } };
  }
  if (pluginId === 'rss' && url.includes('rss2json.com')) {
    return { status: 'ok', feed: { title: 'Test Feed' }, items: [{ title: 'Test item', link: 'https://example.com/post', pubDate: '2026-12-02 08:00:00' }] };
  }
  if (pluginId === 'market' && url.includes('twelvedata.com')) {
    return { values: [
      { datetime: '2026-11-28', close: '100' },
      { datetime: '2026-11-29', close: '102' },
      { datetime: '2026-11-30', close: '101' },
      { datetime: '2026-12-01', close: '103' },
    ] };
  }
  if (pluginId === 'market' && url.includes('frankfurter.dev')) {
    return { rates: {
      '2026-11-28': { CNY: 7.10 },
      '2026-11-29': { CNY: 7.12 },
      '2026-11-30': { CNY: 7.11 },
      '2026-12-01': { CNY: 7.13 },
    } };
  }
  return undefined;
}

function makeCtx(plugin, options) {
  const storage = makeStorage();
  return {
    env: {
      worker: true,
      timezone: 'Asia/Shanghai',
      language: 'zh-CN',
      pageUrl: 'http://localhost/',
      now: new Date().toISOString(),
    },
    options,
    fetchJson: async (url) => {
      const fixture = mockResponse(plugin.id, url);
      if (fixture !== undefined) return structuredClone(fixture);
      throw new Error(`TEST_NETWORK_OFF: ${url}`);
    },
    pickPath,
    fmtBytes,
    storageEstimate: async () => null,
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, Math.min(10, Math.max(0, Number(ms) || 0)))),
    storage,
  };
}

function assertArray(id, label, value) {
  if (!Array.isArray(value)) { fail(id, `${label} 必须是数组`); return false; }
  return true;
}

function checkActions(id, actions, where) {
  if (actions == null) return;
  if (!assertArray(id, `${where}.actions`, actions)) return;
  for (const [i, action] of actions.entries()) {
    if (!isPlainObject(action) || !action.key) fail(id, `${where}.actions[${i}].key 不能为空`);
    if (action && action.label != null && typeof action.label !== 'string') fail(id, `${where}.actions[${i}].label 必须是字符串`);
  }
}

function validateResult(id, data) {
  if (!isPlainObject(data)) { fail(id, `run() 返回的不是对象：${short(data)}`); return; }
  let view = data.view;
  if (view == null) {
    view = data.values ? 'kv' : data.series ? 'chart' : data.rows ? 'table' : data.items ? 'list'
      : data.tracks ? 'audio' : data.html ? 'html' : data.text ? 'text' : 'raw';
  }
  if (!VIEWS.has(view)) { fail(id, `未知视图 view=${JSON.stringify(view)}`); return; }
  if (data.latencyMs != null && !Number.isFinite(Number(data.latencyMs))) fail(id, 'latencyMs 必须是数字');
  if (data.updatedAt != null && !Number.isFinite(Number(data.updatedAt))) fail(id, 'updatedAt 必须是数字');

  if (view === 'kv') {
    if (data.values != null && !assertArray(id, 'values', data.values)) return;
    for (const [i, item] of (data.values || []).entries()) {
      if (!isPlainObject(item)) fail(id, `values[${i}] 不是对象`);
      else if (item.label == null) fail(id, `values[${i}].label 不能为空`);
    }
  } else if (view === 'chart') {
    if (!assertArray(id, 'series', data.series) || !data.series.length) {
      if (Array.isArray(data.series) && !data.series.length) fail(id, 'chart.series 不能为空');
      return;
    }
    for (const [i, series] of data.series.entries()) {
      if (!isPlainObject(series)) { fail(id, `series[${i}] 不是对象`); continue; }
      if (!series.name) fail(id, `series[${i}].name 不能为空`);
      if (!assertArray(id, `series[${i}].values`, series.values)) continue;
      if (series.values.some((value) => value != null && !Number.isFinite(Number(value)))) {
        fail(id, `series[${i}].values 含非数字`);
      }
    }
    if (data.labels != null) assertArray(id, 'labels', data.labels);
    if (data.kind != null && !['area', 'line', 'bar'].includes(data.kind)) fail(id, `chart.kind=${data.kind} 不支持`);
  } else if (view === 'table') {
    if (data.columns != null && !assertArray(id, 'columns', data.columns)) return;
    if (!assertArray(id, 'rows', data.rows)) return;
    for (const [i, row] of data.rows.slice(0, 200).entries()) {
      if (row == null || typeof row !== 'object') fail(id, `rows[${i}] 必须是对象或数组`);
    }
  } else if (view === 'list') {
    if (!assertArray(id, 'items', data.items)) return;
    for (const [i, item] of data.items.entries()) {
      if (typeof item === 'string') continue;
      if (!isPlainObject(item)) { fail(id, `items[${i}] 必须是字符串或对象`); continue; }
      if (item.title != null && typeof item.title !== 'string') fail(id, `items[${i}].title 必须是字符串`);
      if (item.url != null && typeof item.url !== 'string') fail(id, `items[${i}].url 必须是字符串`);
      checkActions(id, item.actions, `items[${i}]`);
    }
  } else if (view === 'audio') {
    if (!assertArray(id, 'tracks', data.tracks)) return;
    if (!data.tracks.length) {
      if (!data.hint) warn(id, 'audio.tracks 为空且没有 hint，用户会看到空白卡片');
      return;
    }
    for (const [i, track] of data.tracks.entries()) {
      if (!isPlainObject(track)) fail(id, `tracks[${i}] 不是对象`);
      else if (!track.name && !track.title) fail(id, `tracks[${i}].name/title 不能为空`);
    }
    if (data.list != null && typeof data.list !== 'boolean') fail(id, 'audio.list 必须是布尔值');
  } else if (view === 'text') {
    if (typeof data.text !== 'string') fail(id, 'text 视图的 text 必须是字符串');
  } else if (view === 'html') {
    if (typeof data.html !== 'string') { fail(id, 'html 视图的 html 必须是字符串'); return; }
    if (UNSAFE_HTML.some(([re]) => re.test(data.html))) fail(id, 'html 视图包含脚本/iframe/内联事件等高风险内容');
    if (NATIVE_FORM_CONTROL.test(data.html)) {
      fail(id, 'html 视图含原生 input/select/textarea/form；卡片区域不在安全代理范围内，WE CEF 可能崩溃');
    }
  } else if (view === 'upload' || view === 'converter') {
    const upload = view === 'upload' ? data.upload : data;
    if (!isPlainObject(upload)) { fail(id, 'upload 视图缺少 upload 描述'); return; }
    if (!upload.companion) fail(id, 'upload.companion 不能为空');
    for (const key of ['submitPath', 'statusPath', 'filePath']) {
      if (upload[key] != null && typeof upload[key] !== 'string') fail(id, `upload.${key} 必须是字符串`);
    }
    if (upload.maxBytes != null && (!Number.isFinite(Number(upload.maxBytes)) || Number(upload.maxBytes) <= 0)) {
      fail(id, 'upload.maxBytes 必须是正数');
    }
    if (upload.formats != null) {
      if (!assertArray(id, 'upload.formats', upload.formats)) return;
      for (const [i, format] of upload.formats.entries()) {
        if (!isPlainObject(format) || !format.value) fail(id, `upload.formats[${i}] 需要 value`);
      }
    }
  }
  checkActions(id, data.actions, 'result');
}

async function runPlugin(id, plugin, options) {
  const started = performance.now();
  let timer;
  try {
    const ctx = makeCtx(plugin, options);
    const data = await Promise.race([
      Promise.resolve().then(() => plugin.run(ctx)),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('TEST_TIMEOUT: run() 超过 8 秒')), 8000);
      }),
    ]);
    validateResult(id, data);
    pass(id, `run() 返回 ${data?.view || '自动推断视图'}（${Math.round(performance.now() - started)}ms）`);
  } catch (err) {
    const message = String(err?.message || err || '未知错误');
    if (message.startsWith('TEST_NETWORK_OFF:')) {
      warn(id, `网络失败时未返回降级视图：${message}`);
    } else {
      fail(id, `run() 失败：${message}`);
    }
  } finally {
    clearTimeout(timer);
  }
}

const registry = readJson(registryPath, { plugins: [] });
const entries = (Array.isArray(registry?.plugins) ? registry.plugins : []).filter((entry) => (entry.source || (entry.repo ? 'repo' : 'bundled')) === 'bundled');
const entryById = new Map(entries.map((entry) => [entry.id, entry]));
const files = fs.readdirSync(pluginsDir).filter((file) => file.endsWith('.js')).sort();
const ids = new Set();
let matched = 0;

console.log(`发现 ${files.length} 个本地插件`);
for (const file of files) {
  const id = path.basename(file, '.js');
  if (filter && !id.includes(filter)) continue;
  matched += 1;
  const filePath = path.join(pluginsDir, file);
  const source = fs.readFileSync(filePath, 'utf8');
  const entry = entryById.get(id);

  if (!ID_RE.test(id)) fail(id, '文件名必须是 kebab-case');
  if (ids.has(id)) fail(id, '插件 id 重复');
  ids.add(id);
  checkSourceText(id, source);

  let plugin;
  try {
    const mod = await import(`${pathToFileURL(filePath)}?t=${Date.now()}`);
    plugin = mod.default || mod.plugin || mod;
  } catch (err) {
    fail(id, `ES module 加载失败：${err.message}`);
    continue;
  }
  if (!isPlainObject(plugin)) { fail(id, '默认导出不是对象'); continue; }
  if (plugin.id !== id) fail(id, `插件 id=${JSON.stringify(plugin.id)} 与文件名不一致`);
  if (!plugin.name || typeof plugin.name !== 'string') fail(id, 'name 不能为空');
  if (typeof plugin.run !== 'function') fail(id, '缺少 run(ctx)');
  if (plugin.defaultOptions != null && !isPlainObject(plugin.defaultOptions)) fail(id, 'defaultOptions 必须是对象');
  checkSettings(id, plugin);
  checkSettingsHtml(id, plugin);
  if (entry) {
    if (plugin.name !== entry.name) warn(id, `name 与 plugins.json 不一致：${plugin.name} / ${entry.name}`);
    if (entry.entry && !entry.entry.includes(`/${file}`) && entry.entry !== `./plugins/${file}`) {
      warn(id, `plugins.json url=${entry.entry} 可能不是本文件`);
    }
  } else {
    warn(id, '未列入 static/plugins/plugins.json；开发中可忽略，发布前请补齐');
  }

  if (runRuntime && typeof plugin.run === 'function') {
    await runPlugin(id, plugin, collectDefaults(plugin));
  }
}

if (filter && !matched) fail('filter', `没有匹配的本地插件：${filter}`);

for (const entry of entries) {
  if (!entry || filter && !String(entry.id || '').includes(filter)) continue;
  if (!ids.has(entry.id)) warn(entry.id || 'store', 'plugins.json 条目在本地没有对应插件文件');
}

console.log(`\n通过 ${passes.length} 项`);
for (const line of passes) console.log(`  ✓ ${line}`);

if (warnings.length) {
  console.log(`\n警告 ${warnings.length} 条`);
  for (const line of warnings) console.log(`  ⚠ ${line}`);
}
if (errors.length) {
  console.error(`\n错误 ${errors.length} 条`);
  for (const line of errors) console.error(`  ✗ ${line}`);
  process.exit(1);
}
if (strict && warnings.length) {
  console.error('\n--strict：警告按错误处理');
  process.exit(1);
}
console.log('\n插件测试通过');
