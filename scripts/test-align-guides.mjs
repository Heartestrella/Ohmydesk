#!/usr/bin/env node
/*
 * 自由布局拖动对齐线回归：
 * 1. 拖动卡片靠近其他卡片边缘/顶部时自动吸附并显示横纵对齐线；
 * 2. 远离对齐位置时隐藏对齐线且不吸附；
 * 3. 按住 Alt 临时关闭吸附/对齐线；
 * 4. 松手后对齐线消失并保存吸附后的位置。
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
let chromium;
try {
  ({ chromium } = require('playwright-core'));
} catch (_) {
  ({ chromium } = require('playwright'));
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

function findBrowser() {
  const candidates = [
    process.env.CHROMIUM_PATH,
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    '/usr/local/bin/chromium',
    '/usr/bin/chromium',
    '/usr/bin/google-chrome',
  ].filter(Boolean);
  return candidates.find((p) => fs.existsSync(p));
}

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

const widget = (id, fx, fy, title) => ({
  id,
  type: 'bookmarks',
  title,
  size: 'medium',
  pinned: false,
  fx,
  fy,
  fw: 280,
  fh: 180,
  options: { columns: 1, links: [{ title, url: 'https://example.com' }] },
});
const config = {
  schemaVersion: 2,
  layoutMode: 'free',
  columns: 4,
  motion: 'off',
  idleFade: false,
  ui: { widgets043: true, sidebarCollapsed: false },
  activePage: 'home',
  pages: [{
    id: 'home',
    name: '主页',
    icon: 'grid',
    widgets: [
      widget('a', 40, 40, 'A'),
      widget('b', 400, 40, 'B'),
      widget('c', 520, 300, 'C'),
    ],
  }],
};

await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const port = server.address().port;
const executablePath = findBrowser();
if (!executablePath) {
  console.error('未找到可用浏览器，可用 CHROMIUM_PATH 指定');
  server.close();
  process.exit(1);
}
const browser = await chromium.launch({ headless: true, executablePath });
const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
const pageErrors = [];
page.on('pageerror', (err) => pageErrors.push(err.message));
page.on('console', (msg) => {
  if (msg.type() !== 'error') return;
  const text = msg.text();
  // 静态测试服务没有 favicon/version.json 等可选资源，404 不算脚本错误。
  if (/Failed to load resource.*404/.test(text)) return;
  pageErrors.push(`console: ${text}`);
});
await page.addInitScript((cfg) => {
  localStorage.setItem('ohmydesk-config-v1', JSON.stringify(cfg));
}, config);
await page.route('https://**', (route) => route.abort());

let failed = 0;
const check = (ok, name, detail = '') => {
  console.log(`  ${ok ? '✓' : '✗'} ${name}${ok ? '' : ` — ${detail}`}`);
  if (!ok) failed += 1;
};

const snapshot = async () => page.evaluate(() => {
  const grid = document.querySelector('#grid');
  const card = document.querySelector('.card[data-id="b"]');
  const gridRect = grid.getBoundingClientRect();
  const cardRect = card.getBoundingClientRect();
  const v = document.querySelector('#alignGuides .align-guide-v.on');
  const h = document.querySelector('#alignGuides .align-guide-h.on');
  const saved = JSON.parse(localStorage.getItem('ohmydesk-config-v1') || 'null');
  const bw = saved?.pages?.[0]?.widgets?.find((w) => w.id === 'b');
  return {
    mode: document.documentElement.dataset.layout,
    windows: document.documentElement.dataset.windows,
    gridLeft: gridRect.left,
    gridTop: gridRect.top,
    x: Math.round((cardRect.left - gridRect.left) * 10) / 10,
    y: Math.round((cardRect.top - gridRect.top) * 10) / 10,
    dragging: card.classList.contains('win-dragging'),
    guideCount: document.querySelectorAll('#alignGuides .align-guide.on').length,
    vGuide: v ? Math.round(v.getBoundingClientRect().left) : null,
    hGuide: h ? Math.round(h.getBoundingClientRect().top) : null,
    guidePointerEvents: v ? getComputedStyle(v.parentElement).pointerEvents : null,
    savedFx: bw?.fx,
    savedFy: bw?.fy,
  };
});

try {
  await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: 'domcontentloaded', timeout: 30000 });
  await page.waitForFunction(() => document.documentElement.dataset.ohmydeskBooted === '1', null, { timeout: 15000 });
  await page.waitForSelector('.card[data-id="b"] .card-head');
  await page.waitForTimeout(300);

  const initial = await snapshot();
  check(initial.mode === 'free' && initial.windows === 'on', '页面处于桌面自由布局', JSON.stringify(initial));
  check(Math.abs(initial.x - 400) < 1 && Math.abs(initial.y - 40) < 1, '测试卡片初始位置正确', JSON.stringify(initial));

  const head = await page.locator('.card[data-id="b"] .card-head').boundingBox();
  const sx = head.x + 80;
  const sy = head.y + head.height / 2;
  await page.mouse.move(sx, sy);
  await page.mouse.down();

  // 拖到远离任何对齐线的位置：不吸附、不显示线。
  await page.mouse.move(sx + (120 - 400), sy + (170 - 40), { steps: 12 });
  await page.waitForTimeout(60);
  const freeMove = await snapshot();
  check(freeMove.dragging && freeMove.guideCount === 0, '远离对齐位置时不显示对齐线', JSON.stringify(freeMove));
  check(Math.abs(freeMove.x - 120) < 1 && Math.abs(freeMove.y - 170) < 1, '远离对齐位置时保持自由拖动', JSON.stringify(freeMove));

  // 拖到距离 A 左边缘 4px、距离 C 顶边 4px 的位置：应该吸附到 (40, 300) 并显示一横一竖两条线。
  await page.mouse.move(sx + (44 - 400), sy + (304 - 40), { steps: 10 });
  await page.waitForTimeout(60);
  const snapped = await snapshot();
  check(Math.abs(snapped.x - 40) < 0.6 && Math.abs(snapped.y - 300) < 0.6, '靠近边缘/顶部时自动吸附到对齐位置', JSON.stringify(snapped));
  check(snapped.guideCount === 2, '同时显示横向和纵向对齐线', JSON.stringify(snapped));
  check(Math.abs(snapped.vGuide - Math.round(snapped.gridLeft + 40)) <= 1, '纵向对齐线落在 A 的左边缘', JSON.stringify(snapped));
  check(Math.abs(snapped.hGuide - Math.round(snapped.gridTop + 300)) <= 1, '横向对齐线落在 C 的顶部', JSON.stringify(snapped));
  check(snapped.guidePointerEvents === 'none', '对齐线不拦截鼠标事件', String(snapped.guidePointerEvents));

  // 按住 Alt 临时关闭对齐线/吸附。
  await page.keyboard.down('Alt');
  await page.mouse.move(sx + (45 - 400), sy + (305 - 40), { steps: 3 });
  await page.waitForTimeout(60);
  const altMove = await snapshot();
  await page.keyboard.up('Alt');
  check(altMove.guideCount === 0, '按住 Alt 时不显示对齐线', JSON.stringify(altMove));
  check(Math.abs(altMove.x - 45) < 1 && Math.abs(altMove.y - 305) < 1, '按住 Alt 时不吸附', JSON.stringify(altMove));

  // 重新回到对齐位置并松手。
  await page.mouse.move(sx + (44 - 400), sy + (304 - 40), { steps: 3 });
  await page.waitForTimeout(60);
  const beforeUp = await snapshot();
  check(beforeUp.guideCount === 2 && Math.abs(beforeUp.x - 40) < 0.6, '松开 Alt 后恢复对齐吸附', JSON.stringify(beforeUp));
  await page.mouse.up();
  await page.waitForTimeout(120);
  const afterUp = await snapshot();
  check(afterUp.guideCount === 0 && !afterUp.dragging, '松手后对齐线消失', JSON.stringify(afterUp));
  check(Math.abs(afterUp.x - 40) < 1 && Math.abs(afterUp.y - 300) < 1, '松手后保留吸附位置', JSON.stringify(afterUp));
  await page.waitForTimeout(900);
  const persisted = await snapshot();
  check(persisted.savedFx === 40 && persisted.savedFy === 300, '吸附位置已持久化到配置', JSON.stringify(persisted));
  check(pageErrors.length === 0, '页面无未捕获脚本错误', pageErrors.join('; '));
} finally {
  await browser.close();
  server.close();
}

if (failed) {
  console.error(`\n${failed} 项失败`);
  process.exit(1);
}
console.log('\n对齐线测试通过');