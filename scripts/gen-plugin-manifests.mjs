#!/usr/bin/env node
/*
 * 生成 / 刷新内置插件的 manifest。
 *
 * 每个插件都有两份等价声明：
 *   static/plugins/<id>.manifest.json  —— 安装器、审查脚本和远程读取使用
 *   <id>.js 里的 `export const manifest` —— 运行时兜底 / 单文件插件
 *
 * 运行：node scripts/gen-plugin-manifests.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pluginsDir = path.join(root, 'static/plugins');
const storePath = path.join(pluginsDir, 'store.json');
const store = JSON.parse(fs.readFileSync(storePath, 'utf8'));

// 每个插件真正需要的权限；没有列出的插件默认没有任何网络 / 存储权限。
const PERMISSIONS = {
  github: { cors: ['https://api.github.com'], apis: ['http'] },
  lunar: {},
  music: { cors: ['https://api.injahow.cn'], apis: ['http', 'media'] },
  player: { apis: ['media'] },
  npm: { cors: ['https://registry.npmjs.org'], apis: ['http'] },
  sine: {},
  storage: { apis: ['storage'] },
  exchange: { cors: ['https://cdn.jsdelivr.net'], apis: ['http'] },
  crypto: { cors: ['https://api.coinlore.net'], apis: ['http'] },
  hackernews: { cors: ['https://hn.algolia.com'], apis: ['http'] },
  'github-user': { cors: ['https://api.github.com'], apis: ['http'] },
  rss: { cors: ['https://api.rss2json.com'], apis: ['http'] },
  worldclock: {},
  bookmarks: {},
  ipinfo: { cors: ['https://ipwho.is', 'https://ipinfo.io'], apis: ['http'] },
  quote: { cors: ['https://v1.hitokoto.cn'], apis: ['http'] },
  'github-trending': { cors: ['https://api.github.com'], apis: ['http'] },
  pomodoro: { apis: ['storage'] },
  holidays: { cors: ['https://date.nager.at'], apis: ['http'] },
  password: {},
  json: {},
  hello: {},
  timestamp: {},
  codec: {},
  color: {},
  market: {
    cors: ['https://www.alphavantage.co', 'https://api.twelvedata.com', 'https://api.frankfurter.dev'],
    apis: ['http'],
  },
  lyrics: { cors: ['https://lrclib.net'], apis: ['http', 'storage'], companion: ['lyrics'] },
  converter: { companion: ['convert'] },
  shortcuts: { companion: ['shortcuts', 'launch'] },
};

const RISK_HIGH = new Set([
  'openExternal', 'clipboard', 'notify',
  'open-url', 'launch', 'clipboard', 'convert', 'convert-file', 'media-file',
]);

function anyWildcard(list) {
  return Array.isArray(list) && list.includes('*');
}

function riskOf(manifest) {
  if (['cors', 'apis', 'companion', 'weapi'].some((key) => anyWildcard(manifest[key]))) return 'high';
  if (manifest.apis.some((x) => RISK_HIGH.has(x))) return 'medium';
  if (manifest.companion.some((x) => RISK_HIGH.has(x))) return 'medium';
  return 'low';
}

function normalizeStringList(value) {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.map((x) => String(x || '').trim()).filter(Boolean))];
}

function manifestBlock(manifest) {
  return `/* @mypage-manifest */\nexport const manifest = ${JSON.stringify(manifest, null, 2)};\n\n`;
}

function extractExisting(source) {
  const marker = '/* @mypage-manifest */';
  const start = source.indexOf(marker);
  if (start < 0) return null;
  const exportAt = source.indexOf('export default', start);
  if (exportAt < 0) return null;
  return { start, end: exportAt };
}

function insertManifest(source, block) {
  const existing = extractExisting(source);
  if (existing) return source.slice(0, existing.start) + block + source.slice(existing.end);
  const exportAt = source.indexOf('export default');
  if (exportAt < 0) throw new Error('插件没有 export default');
  return source.slice(0, exportAt) + block + source.slice(exportAt);
}

const entries = Array.isArray(store.plugins) ? store.plugins : [];
const byId = new Map(entries.map((entry) => [entry.id, entry]));
const files = fs.readdirSync(pluginsDir).filter((file) => file.endsWith('.js')).sort();
let generated = 0;

for (const file of files) {
  const id = path.basename(file, '.js');
  const entry = byId.get(id);
  if (!entry) {
    console.warn(`跳过未列入 store.json 的 ${file}`);
    continue;
  }
  const filePath = path.join(pluginsDir, file);
  const mod = await import(`${pathToFileURL(filePath).href}?gen=${Date.now()}`);
  const plugin = mod.default || mod.plugin || mod;
  if (!plugin || plugin.id !== id) throw new Error(`${file} 的 id 与文件名不一致`);

  const perms = PERMISSIONS[id] || {};
  const manifest = {
    schema: 1,
    id,
    name: entry.name || plugin.name || id,
    version: String(entry.version || '1.0.0'),
    author: entry.author || 'wallpaper_mypage',
    description: entry.description || '',
    tags: normalizeStringList(entry.tags),
    entry: `./plugins/${file}`,
    cors: normalizeStringList(perms.cors),
    apis: normalizeStringList(perms.apis),
    companion: normalizeStringList(perms.companion),
    weapi: normalizeStringList(perms.weapi),
    settings: Array.isArray(plugin.settings) ? plugin.settings : [],
    settingsHtml: typeof plugin.settingsHtml === 'string' ? plugin.settingsHtml : '',
  };
  manifest.risk = riskOf(manifest);

  const json = `${JSON.stringify(manifest, null, 2)}\n`;
  fs.writeFileSync(path.join(pluginsDir, `${id}.manifest.json`), json, 'utf8');

  const source = fs.readFileSync(filePath, 'utf8');
  const next = insertManifest(source, manifestBlock(manifest));
  if (next !== source) fs.writeFileSync(filePath, next, 'utf8');

  entry.manifestUrl = `./plugins/${id}.manifest.json`;
  entry.permissions = {
    cors: manifest.cors,
    apis: manifest.apis,
    companion: manifest.companion,
    weapi: manifest.weapi,
    risk: manifest.risk,
  };
  generated += 1;
}

store.updated = new Date().toISOString().slice(0, 10);
fs.writeFileSync(storePath, `${JSON.stringify(store, null, 2)}\n`, 'utf8');
console.log(`已生成 ${generated} 个插件 manifest，并更新 store.json`);
