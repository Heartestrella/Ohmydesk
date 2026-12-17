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
const registryPath = path.join(pluginsDir, 'plugins.json');
const registry = JSON.parse(fs.readFileSync(registryPath, 'utf8'));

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
  schedule: { apis: ['storage'] },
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
  arknights: { cors: ['https://zonai.skland.com'], apis: ['http'], companion: ['arknights'] },
};

const RISKY_APIS = new Set(['openExternal', 'clipboard', 'notify']);
const RISKY_COMPANION = new Set([
  'open-url', 'launch', 'clipboard', 'convert', 'convert-file', 'media-file', 'http',
]);

function anyWildcard(list) {
  return Array.isArray(list) && list.includes('*');
}

function riskOf(manifest) {
  if (['cors', 'apis', 'companion', 'weapi'].some((key) => anyWildcard(manifest[key]))) return 'high';
  if (manifest.apis.some((x) => RISKY_APIS.has(x))) return 'medium';
  if (manifest.companion.some((x) => RISKY_COMPANION.has(x))) return 'medium';
  return 'low';
}

function normalizeStringList(value) {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.map((x) => String(x || '').trim()).filter(Boolean))];
}

function manifestBlock(manifest) {
  return `/* @ohmydesk-manifest */\nexport const manifest = ${JSON.stringify(manifest, null, 2)};\n\n`;
}

function extractExisting(source) {
  const marker = '/* @ohmydesk-manifest */';
  const start = source.indexOf(marker);
  if (start < 0) return null;
  const decl = source.indexOf('export const manifest', start);
  if (decl < 0) return null;
  const braceStart = source.indexOf('{', decl);
  if (braceStart < 0) return null;
  // 只替换 manifest 字面量本身。插件可能在 manifest 和 export default 之间
  // 还有辅助函数，按 export default 截断会把这些代码一起删掉。
  let depth = 0;
  let quote = '';
  let escaped = false;
  for (let i = braceStart; i < source.length; i += 1) {
    const ch = source[i];
    if (quote) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === quote) quote = '';
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') { quote = ch; continue; }
    if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) {
        let end = i + 1;
        if (source[end] === ';') end += 1;
        while (end < source.length && (source[end] === '\n' || source[end] === '\r')) end += 1;
        return { start, end };
      }
    }
  }
  return null;
}

function insertManifest(source, block) {
  const existing = extractExisting(source);
  if (existing) return source.slice(0, existing.start) + block + source.slice(existing.end);
  const exportAt = source.indexOf('export default');
  if (exportAt < 0) throw new Error('插件没有 export default');
  return source.slice(0, exportAt) + block + source.slice(exportAt);
}

const entries = Array.isArray(registry.plugins)
  ? registry.plugins.filter((entry) => (entry.source || (entry.repo ? 'repo' : 'bundled')) === 'bundled')
  : [];
const byId = new Map(entries.map((entry) => [entry.id, entry]));
const filterArg = process.argv.slice(2).find((arg) => arg.startsWith('--filter='));
const filter = filterArg ? filterArg.slice('--filter='.length).toLowerCase() : '';
const files = fs
  .readdirSync(pluginsDir)
  .filter((file) => file.endsWith('.js') && (!filter || file.toLowerCase().includes(filter)))
  .sort();
let generated = 0;

for (const file of files) {
  const id = path.basename(file, '.js');
  const entry = byId.get(id);
  if (!entry) {
    console.warn(`跳过未列入 plugins.json 的 ${file}`);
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
    author: entry.author || 'wallpaper_ohmydesk',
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

  entry.entry = `./plugins/${id}.js`;
  entry.manifest = `./plugins/${id}.manifest.json`;
  entry.permissions = {
    cors: manifest.cors,
    apis: manifest.apis,
    companion: manifest.companion,
    weapi: manifest.weapi,
    risk: manifest.risk,
  };
  generated += 1;
}

registry.updated = new Date().toISOString().slice(0, 10);
fs.writeFileSync(registryPath, `${JSON.stringify(registry, null, 2)}\n`, 'utf8');
console.log(`已生成 ${generated} 个插件 manifest，并更新 plugins.json`);
