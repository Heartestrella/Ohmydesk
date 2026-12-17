#!/usr/bin/env node
/*
 * 无头浏览器冒烟：验证 plugins.json 能被应用读取，且 repo 条目被解析成
 * jsDelivr 的 @latest / 固定 tag 地址。不访问外网、不依赖 nativeHost。
 *
 * 用法：node scripts/test-registry-runtime.mjs
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
let chromium;
try {
  ({ chromium } = require('playwright'));
} catch (_) {
  ({ chromium } = require('/opt/vm/preinstall/npm-global/lib/node_modules/playwright'));
}

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const staticDir = path.join(root, 'static');
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
};

const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1');
  let file = path.join(staticDir, decodeURIComponent(url.pathname));
  if (url.pathname === '/') file = path.join(staticDir, 'index.html');
  if (!file.startsWith(staticDir)) { res.writeHead(403); res.end(); return; }
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404); res.end('not found'); return; }
    res.writeHead(200, { 'content-type': MIME[path.extname(file)] || 'application/octet-stream' });
    res.end(data);
  });
});

await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const port = server.address().port;
const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROMIUM_PATH || '/usr/local/bin/chromium' });
const page = await browser.newPage();
const errors = [];
page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`));

try {
  await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: 'domcontentloaded', timeout: 30000 });
  await page.waitForFunction(() => window.OhmydeskRegistry && typeof window.OhmydeskRegistry.entryToStore === 'function', null, { timeout: 15000 });

  const result = await page.evaluate(async () => {
    const repoEntry = window.OhmydeskRegistry.entryToStore({
      source: 'repo',
      repo: 'owner/repo',
      path: '',
      entry: 'plugin.js',
      manifest: 'plugin.manifest.json',
    });
    const repoPinned = window.OhmydeskRegistry.entryToStore({
      source: 'repo',
      repo: 'owner/repo',
      commit: '0123456789abcdef0123456789abcdef01234567',
      path: '',
      entry: 'plugin.js',
      manifest: 'plugin.manifest.json',
    });
    const repoWithDir = window.OhmydeskRegistry.entryToStore({
      source: 'repo',
      repo: 'owner/repo',
      path: 'dist',
      entry: 'plugin.js',
      manifest: 'plugin.manifest.json',
    });
    const bundled = window.OhmydeskRegistry.entryToStore({
      id: 'github',
      source: 'bundled',
      entry: './plugins/github.js',
      manifest: './plugins/github.manifest.json',
      name: 'GitHub',
      version: '1.0.0',
    });
    const res = await fetch('./plugins/plugins.json');
    const registry = await res.json();
    return {
      repoEntry,
      repoPinned,
      repoWithDir,
      bundled,
      count: Array.isArray(registry.plugins) ? registry.plugins.length : 0,
      schema: registry.schema,
      bundledMissing: registry.plugins
        .filter((p) => (p.source || 'bundled') === 'bundled')
        .filter((p) => !p.entry || !p.manifest),
    };
  });

  const expectedLatest = 'https://cdn.jsdelivr.net/gh/owner/repo@latest/plugin.js';
  const expectedPinned = 'https://cdn.jsdelivr.net/gh/owner/repo@0123456789abcdef0123456789abcdef01234567/plugin.js';
  const expectedDir = 'https://cdn.jsdelivr.net/gh/owner/repo@latest/dist/plugin.js';
  if (result.repoEntry?.url !== expectedLatest) throw new Error(`repo @latest URL 解析错误：${result.repoEntry?.url}`);
  if (result.repoEntry?.manifestUrl !== expectedLatest.replace('plugin.js', 'plugin.manifest.json')) throw new Error('repo @latest manifest URL 解析错误');
  if (result.repoEntry?.tracking !== true) throw new Error('repo-only 条目应标记 tracking');
  if (result.repoPinned?.url !== expectedPinned) throw new Error(`repo pinned URL 解析错误：${result.repoPinned?.url}`);
  if (result.repoPinned?.tracking !== false) throw new Error('commit 条目不应标记 tracking');
  if (result.repoWithDir?.url !== expectedDir) throw new Error(`repo path URL 解析错误：${result.repoWithDir?.url}`);
  if (result.bundled?.url !== './plugins/github.js') throw new Error(`bundled URL 解析错误：${result.bundled?.url}`);
  if (result.count !== 31) throw new Error(`plugins.json 条目数异常：${result.count}`);
  if (result.schema !== 2) throw new Error(`plugins.json schema 异常：${result.schema}`);
  if (result.bundledMissing.length) throw new Error(`内置条目缺少 entry/manifest：${JSON.stringify(result.bundledMissing)}`);

  console.log('✓ plugins.json 可读取，31 个条目');
  console.log('✓ repo-only 条目解析为 @latest 地址');
  console.log('✓ repo + commit 仍兼容固定地址');
  console.log('✓ repo path 子目录解析正确');
  console.log('✓ bundled 条目保持相对路径');
  if (errors.length) throw new Error(errors.join('\n'));
} finally {
  await browser.close();
  server.close();
}
