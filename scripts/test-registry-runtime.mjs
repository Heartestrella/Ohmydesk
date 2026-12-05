#!/usr/bin/env node
/*
 * 无头浏览器冒烟：验证 plugins.json 能被应用读取，且 repo 条目被解析成
 * jsDelivr 的固定 commit 地址。不访问外网、不依赖 companion。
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
  await page.waitForFunction(() => window.MypageRegistry && typeof window.MypageRegistry.entryToStore === 'function', null, { timeout: 15000 });

  const result = await page.evaluate(async () => {
    const repoEntry = window.MypageRegistry.entryToStore({
      id: 'demo',
      source: 'repo',
      repo: 'owner/repo',
      commit: '0123456789abcdef0123456789abcdef01234567',
      path: '',
      entry: 'plugin.js',
      manifest: 'plugin.manifest.json',
      name: 'Demo',
      version: '1.0.0',
    });
    const repoWithDir = window.MypageRegistry.entryToStore({
      id: 'demo2',
      source: 'repo',
      repo: 'owner/repo',
      commit: '0123456789abcdef0123456789abcdef01234567',
      path: 'dist',
      entry: 'plugin.js',
      manifest: 'plugin.manifest.json',
      name: 'Demo2',
      version: '1.0.0',
    });
    const bundled = window.MypageRegistry.entryToStore({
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
      repoWithDir,
      bundled,
      count: Array.isArray(registry.plugins) ? registry.plugins.length : 0,
      schema: registry.schema,
      bundledMissing: registry.plugins
        .filter((p) => (p.source || 'bundled') === 'bundled')
        .filter((p) => !p.entry || !p.manifest),
    };
  });

  const expected = 'https://cdn.jsdelivr.net/gh/owner/repo@0123456789abcdef0123456789abcdef01234567/plugin.js';
  const expectedDir = 'https://cdn.jsdelivr.net/gh/owner/repo@0123456789abcdef0123456789abcdef01234567/dist/plugin.js';
  if (result.repoEntry?.url !== expected) throw new Error(`repo URL 解析错误：${result.repoEntry?.url}`);
  if (result.repoEntry?.manifestUrl !== expected.replace('plugin.js', 'plugin.manifest.json')) throw new Error('repo manifest URL 解析错误');
  if (result.repoWithDir?.url !== expectedDir) throw new Error(`repo path URL 解析错误：${result.repoWithDir?.url}`);
  if (result.bundled?.url !== './plugins/github.js') throw new Error(`bundled URL 解析错误：${result.bundled?.url}`);
  if (result.count !== 31) throw new Error(`plugins.json 条目数异常：${result.count}`);
  if (result.schema !== 1) throw new Error(`plugins.json schema 异常：${result.schema}`);
  if (result.bundledMissing.length) throw new Error(`内置条目缺少 entry/manifest：${JSON.stringify(result.bundledMissing)}`);

  console.log('✓ plugins.json 可读取，31 个条目');
  console.log('✓ repo 条目解析为固定 commit 的 jsDelivr 地址');
  console.log('✓ repo path 子目录解析正确');
  console.log('✓ bundled 条目保持相对路径');
  if (errors.length) throw new Error(errors.join('\n'));
} finally {
  await browser.close();
  server.close();
}
