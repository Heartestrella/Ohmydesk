#!/usr/bin/env node
/*
 * 卡片拖动范围 + 桌面应用拖入反馈 + 快捷方式选择器回归：
 * 1. 只有标题栏（.card-head）能拖动卡片；正文空白处、链接、图标列表按下拖动都不能移动卡片；
 * 2. 网格布局下拖正文不会切到自由布局，只有拖标题栏才会进入自由布局并移动；
 * 3. 桌面应用卡片收到宿主 ohmydesk.files-drag 时高亮最近的卡片并显示“松开即可添加”，
 *    ohmydesk.files-drag-leave / ohmydesk.files-dropped 后撤掉高亮；
 * 4. 快捷方式选择器不再渲染裸文本排序条（[data-shortcut-selected] / [data-shortcut-move] / ↑↓），
 *    勾选顺序角标仍然正常。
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

const SHORTCUT_ITEMS = [
  { id: 'sc-a', name: 'Adobe Photoshop 2025', kind: 'lnk', target: 'C:\\Program Files\\Adobe\\Photoshop.exe', source: 'desktop' },
  { id: 'sc-b', name: 'QQ', kind: 'lnk', target: 'C:\\Program Files\\Tencent\\QQ.exe', source: 'desktop' },
  { id: 'sc-c', name: '微信', kind: 'lnk', target: 'C:\\Program Files\\Tencent\\WeChat.exe', source: 'desktop' },
  { id: 'sc-d', name: '项目资料', kind: 'folder', target: 'D:\\项目资料', source: 'desktop' },
];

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

const bookmarks = (id, fx, fy, title) => ({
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
const shortcutsWidget = (id, fx, fy, title, selected) => ({
  id,
  type: 'jsplugin',
  title,
  size: 'medium',
  pinned: false,
  fx,
  fy,
  fw: 320,
  fh: 240,
  options: {
    pluginId: 'shortcuts',
    pluginVersion: '1.3.3',
    pluginUrl: './plugins/shortcuts.js',
    pluginSource: 'bundled',
    pluginEnabled: true,
    selection: selected,
    limit: 0,
    refresh: 300,
  },
});
const makeConfig = (layoutMode) => ({
  schemaVersion: 2,
  layoutMode,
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
      bookmarks('a', 40, 40, 'A'),
      shortcutsWidget('s1', 360, 40, '桌面应用', ['sc-b', 'sc-a']),
      shortcutsWidget('s2', 720, 40, '常用工具', []),
    ],
  }],
});

await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const port = server.address().port;
const origin = `http://127.0.0.1:${port}`;
const executablePath = findBrowser();
if (!executablePath) {
  console.error('未找到可用浏览器，可用 CHROMIUM_PATH 指定');
  server.close();
  process.exit(1);
}
const browser = await chromium.launch({ headless: true, executablePath });

let failed = 0;
const check = (ok, name, detail = '') => {
  console.log(`  ${ok ? '✓' : '✗'} ${name}${ok ? '' : ` — ${detail}`}`);
  if (!ok) failed += 1;
};

const pageErrors = [];
const IGNORED_CONSOLE = [
  /Failed to load resource.*404/,
  /Failed to load resource.*(ERR_FAILED|net::ERR)/,
  // 静态测试服务没有 nativeHost 后端，插件自身拉不到数据不算页面脚本错误。
  /shortcuts/i,
];

async function newPage(config, { stubWebview = true } = {}) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  page.on('pageerror', (err) => {
    if (!/shortcuts/i.test(err.message)) pageErrors.push(err.message);
  });
  page.on('console', (msg) => {
    if (msg.type() !== 'error') return;
    const text = msg.text();
    if (IGNORED_CONSOLE.some((re) => re.test(text))) return;
    pageErrors.push(`console: ${text}`);
  });
  await page.addInitScript((cfg) => {
    localStorage.setItem('ohmydesk-config-v1', JSON.stringify(cfg));
  }, config);
  if (stubWebview) {
    await page.addInitScript(() => {
      const listeners = [];
      window.__emitHostMessage = (data) => listeners.forEach((fn) => fn({ data }));
      window.chrome = window.chrome || {};
      window.chrome.webview = {
        addEventListener(type, fn) { if (type === 'message') listeners.push(fn); },
        postMessage() {},
      };
    });
  }
  await page.route('https://**', (route) => route.abort());
  await page.route(`${origin}/plugins/shortcuts.js*`, (route) => route.fulfill({
    status: 200,
    contentType: 'application/javascript; charset=utf-8',
    body: '/* 测试桩：不执行真实插件逻辑 */',
  }));
  await page.goto(`${origin}/`, { waitUntil: 'domcontentloaded', timeout: 30000 });
  await page.waitForFunction(() => document.documentElement.dataset.ohmydeskBooted === '1', null, { timeout: 15000 });
  await page.waitForSelector('.card[data-id="a"] .card-head');
  await page.waitForTimeout(400);
  return page;
}

const snapshot = (page) => page.evaluate(() => {
  const grid = document.querySelector('#grid');
  const gridRect = grid.getBoundingClientRect();
  const read = (id) => {
    const card = document.querySelector(`.card[data-id="${id}"]`);
    if (!card) return null;
    const r = card.getBoundingClientRect();
    return {
      x: Math.round((r.left - gridRect.left) * 10) / 10,
      y: Math.round((r.top - gridRect.top) * 10) / 10,
      dragging: card.classList.contains('win-dragging'),
      dropTarget: card.classList.contains('is-drop-target'),
      dropHint: card.getAttribute('data-drop-hint'),
    };
  };
  const saved = JSON.parse(localStorage.getItem('ohmydesk-config-v1') || 'null');
  const savedById = (id) => saved?.pages?.[0]?.widgets?.find((w) => w.id === id);
  return {
    layout: document.documentElement.dataset.layout,
    windows: document.documentElement.dataset.windows,
    a: read('a'),
    s1: read('s1'),
    s2: read('s2'),
    savedA: savedById('a') ? { fx: savedById('a').fx, fy: savedById('a').fy } : null,
    savedS1Selection: savedById('s1')?.options?.selection || null,
  };
});

// 在卡片某个子区域内找一个命中的就是该元素（或其内部非交互空白）的点。
const findPoint = (page, id, selector) => page.evaluate(({ id, selector }) => {
  const card = document.querySelector(`.card[data-id="${id}"]`);
  const el = selector === ':card' ? card : card.querySelector(selector);
  const r = el.getBoundingClientRect();
  const interactive = 'button, input, select, textarea, a, [data-win-grip], .card-tools, .card-title, iframe, video, audio';
  const isBlank = (node) => node && node.closest(`.card[data-id="${id}"]`) && !node.closest(interactive);
  if (selector === ':card') {
    // 正文区域：优先命中 .card-body 本身（空白处），没有就退到正文内任意非交互区域。
    for (let fy = 0.92; fy >= 0.08; fy -= 0.06) {
      for (let fx = 0.92; fx >= 0.08; fx -= 0.06) {
        const x = r.left + r.width * fx;
        const y = r.top + r.height * fy;
        const hit = document.elementFromPoint(x, y);
        const body = card.querySelector('.card-body');
        if (hit === body || (hit && body.contains(hit) && !hit.closest(interactive) && !hit.closest('[data-plugin-action], .plugin-list-item, .plugin-upload-drop, .plugin-upload-select-btn'))) {
          return { x, y, hit: hit.className || hit.tagName };
        }
      }
    }
    return null;
  }
  for (let fy = 0.5; fy <= 0.9; fy += 0.1) {
    for (let fx = 0.2; fx <= 0.8; fx += 0.1) {
      const x = r.left + r.width * fx;
      const y = r.top + r.height * fy;
      const hit = document.elementFromPoint(x, y);
      if (hit && isBlank(hit) && hit.closest(selector)) return { x, y, hit: hit.className || hit.tagName };
    }
  }
  // 标题栏上空白很多时候就是 .card-head 自己，兜底取几何中心偏左。
  return { x: r.left + r.width * 0.3, y: r.top + r.height / 2, hit: 'fallback' };
}, { id, selector });

async function dragBy(page, point, dx, dy) {
  await page.mouse.move(point.x, point.y);
  await page.mouse.down();
  await page.mouse.move(point.x + dx / 2, point.y + dy / 2, { steps: 6 });
  await page.mouse.move(point.x + dx, point.y + dy, { steps: 6 });
  await page.waitForTimeout(80);
  const mid = await snapshot(page);
  await page.mouse.up();
  await page.waitForTimeout(120);
  return mid;
}

try {
  console.log('\n[1] 自由布局：只有标题栏能拖动');
  {
    const page = await newPage(makeConfig('free'));
    const initial = await snapshot(page);
    check(initial.layout === 'free' && initial.windows === 'on', '页面处于桌面自由布局', JSON.stringify(initial));
    check(Math.abs(initial.a.x - 40) < 1 && Math.abs(initial.a.y - 40) < 1, '卡片 A 初始位置正确', JSON.stringify(initial.a));

    // 正文空白处拖动：不能移动。
    const bodyPoint = await findPoint(page, 'a', ':card');
    check(Boolean(bodyPoint), '找到卡片 A 正文空白落点', JSON.stringify(bodyPoint));
    if (bodyPoint) {
      const mid = await dragBy(page, bodyPoint, 140, 90);
      check(!mid.a.dragging && Math.abs(mid.a.x - 40) < 1 && Math.abs(mid.a.y - 40) < 1,
        '拖正文空白处卡片不移动', JSON.stringify(mid.a));
    }

    // 正文里的链接拖动：同样不能移动。
    const linkPoint = await page.evaluate(() => {
      const link = document.querySelector('.card[data-id="a"] .card-body a');
      if (!link) return null;
      const r = link.getBoundingClientRect();
      return { x: r.left + Math.min(12, r.width / 2), y: r.top + r.height / 2 };
    });
    if (linkPoint) {
      const mid = await dragBy(page, linkPoint, 120, 80);
      check(!mid.a.dragging && Math.abs(mid.a.x - 40) < 1 && Math.abs(mid.a.y - 40) < 1,
        '拖正文里的链接卡片不移动', JSON.stringify(mid.a));
    }

    // 拖动完成后页面不能残留选中/拖动状态，标题栏拖动正常。
    const headPoint = await findPoint(page, 'a', '.card-head');
    const moved = await dragBy(page, headPoint, 140, 90);
    check(moved.a.dragging, '拖标题栏时卡片进入拖动状态', JSON.stringify({ headPoint, a: moved.a }));
    check(Math.abs(moved.a.x - 180) < 1.5 && Math.abs(moved.a.y - 130) < 1.5,
      '拖标题栏卡片跟随移动', JSON.stringify(moved.a));
    await page.waitForTimeout(900);
    const persisted = await snapshot(page);
    check(!persisted.a.dragging && persisted.savedA && Math.abs(persisted.savedA.fx - 180) < 1.5 && Math.abs(persisted.savedA.fy - 130) < 1.5,
      '松手后取消拖动状态并持久化新位置', JSON.stringify({ a: persisted.a, savedA: persisted.savedA }));

    // 桌面应用卡片：正文不移动，标题栏可移动。
    const s1Initial = persisted.s1;
    const sBody = await findPoint(page, 's1', ':card');
    if (sBody) {
      const mid = await dragBy(page, sBody, 90, 70);
      check(!mid.s1.dragging && Math.abs(mid.s1.x - s1Initial.x) < 1 && Math.abs(mid.s1.y - s1Initial.y) < 1,
        '桌面应用卡片拖正文不移动', JSON.stringify({ body: mid.s1, before: s1Initial, point: sBody }));
    } else {
      check(false, '桌面应用卡片找到正文空白落点');
    }
    const sHead = await findPoint(page, 's1', '.card-head');
    const sMoved = await dragBy(page, sHead, 0, 100);
    // 桌面应用卡片标题栏走 8px 拖动阈值：起点在越过阈值那一刻才真正开始移动，位移略小于鼠标总位移。
    const sdx = sMoved.s1.x - s1Initial.x;
    const sdy = sMoved.s1.y - s1Initial.y;
    check(sMoved.s1.dragging && sdx >= -0.5 && sdx <= 1 && sdy >= 78 && sdy <= 101,
      '桌面应用卡片拖标题栏可以移动', JSON.stringify({ head: sMoved.s1, before: s1Initial, point: sHead }));
    await page.waitForTimeout(200);

    console.log('\n[2] 桌面应用卡片拖入反馈');
    const centerOf = (id) => page.evaluate((id) => {
      const r = document.querySelector(`.card[data-id="${id}"]`).getBoundingClientRect();
      return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
    }, id);
    const emit = (data) => page.evaluate((d) => window.__emitHostMessage(d), data);

    const c1 = await centerOf('s1');
    await emit({ type: 'ohmydesk.files-drag', x: c1.x, y: c1.y });
    await page.waitForTimeout(60);
    let snap = await snapshot(page);
    check(snap.s1.dropTarget && snap.s1.dropHint === '松开即可添加', '拖入时最近的桌面应用卡片高亮并显示提示', JSON.stringify(snap.s1));
    check(!snap.s2.dropTarget && !snap.a.dropTarget, '其他卡片不被高亮', JSON.stringify({ s2: snap.s2, a: snap.a }));
    const hint = await page.evaluate(() => {
      const card = document.querySelector('.card[data-id="s1"]');
      const after = getComputedStyle(card, '::after');
      return { content: after.content, position: after.position, pointerEvents: after.pointerEvents };
    });
    check(hint.content.includes('松开即可添加') && hint.position === 'absolute' && hint.pointerEvents === 'none',
      '高亮提示通过卡片 ::after 胶囊显示且不拦截鼠标', JSON.stringify(hint));

    const c2 = await centerOf('s2');
    await emit({ type: 'ohmydesk.files-drag', x: c2.x, y: c2.y });
    await page.waitForTimeout(60);
    snap = await snapshot(page);
    check(snap.s2.dropTarget && snap.s2.dropHint === '松开即可添加' && !snap.s1.dropTarget && !snap.s1.dropHint,
      '光标移到另一张桌面应用卡片时高亮切换', JSON.stringify({ s1: snap.s1, s2: snap.s2 }));

    await emit({ type: 'ohmydesk.files-drag-leave' });
    await page.waitForTimeout(60);
    snap = await snapshot(page);
    check(!snap.s1.dropTarget && !snap.s2.dropTarget, '拖出桌面后撤掉高亮', JSON.stringify({ s1: snap.s1, s2: snap.s2 }));

    // 拖到卡片上后直接松手：高亮撤掉，条目进入显式选择的卡片并持久化。
    await emit({ type: 'ohmydesk.files-drag', x: c1.x, y: c1.y });
    await page.waitForTimeout(60);
    await emit({
      type: 'ohmydesk.files-dropped',
      x: c1.x,
      y: c1.y,
      error: '',
      items: [{ id: 'sc-new', name: '新文件.txt', target: 'D:\\新文件.txt', kind: 'txt', source: 'drop', icon: '' }],
    });
    await page.waitForTimeout(1600);
    snap = await snapshot(page);
    check(!snap.s1.dropTarget && !snap.s1.dropHint, '松手后高亮立即撤掉', JSON.stringify(snap.s1));
    check(Array.isArray(snap.savedS1Selection) && snap.savedS1Selection.includes('sc-new'),
      '松手后条目进入目标卡片的显示列表并持久化', JSON.stringify(snap.savedS1Selection));
    const toastText = await page.evaluate(() => [...document.querySelectorAll('#toastWrap .toast')].map((el) => el.textContent).join(' | '));
    check(/已添加到「桌面应用」/.test(toastText), '松手后给出添加成功提示', toastText);

    console.log('\n[3] 快捷方式选择器不再显示排序文本条');
    await page.evaluate(() => { window.__OHMYDESK_NATIVE__ = { standalone: true, version: '0.8.6' }; });
    await page.route(`${origin}/shortcuts*`, (route) => route.fulfill({
      status: 200,
      contentType: 'application/json; charset=utf-8',
      body: JSON.stringify({ items: SHORTCUT_ITEMS }),
    }));
    await page.click('.card[data-id="s1"] [data-act="edit"]');
    await page.waitForSelector('#modal:not([hidden]) [data-shortcut-picker]');
    await page.waitForFunction(() => document.querySelectorAll('.shortcut-picker-tile').length > 0, null, { timeout: 5000 }).catch(() => {});
    await page.waitForTimeout(150);
    const picker = await page.evaluate(() => {
      const root = document.querySelector('#modalBody [data-shortcut-picker]');
      if (!root) return null;
      const tiles = [...root.querySelectorAll('.shortcut-picker-tile')].map((t) => ({
        id: t.dataset.id,
        order: t.dataset.pickOrder,
        badge: t.querySelector('[data-shortcut-order]')?.textContent || '',
        checked: Boolean(t.querySelector('[data-shortcut-check]')?.checked),
        name: t.querySelector('.shortcut-picker-name')?.textContent || '',
      }));
      return {
        selectedStrip: root.querySelectorAll('[data-shortcut-selected], .shortcut-picker-selected, .shortcut-picker-selected-item').length,
        moveButtons: root.querySelectorAll('[data-shortcut-move]').length,
        text: root.textContent,
        count: root.querySelector('[data-shortcut-count]')?.textContent || '',
        tiles,
      };
    });
    check(Boolean(picker), '快捷方式选择器已渲染');
    if (picker) {
      check(picker.selectedStrip === 0, '选择器里没有已选排序文本条', String(picker.selectedStrip));
      check(picker.moveButtons === 0, '选择器里没有 ↑↓ 移动按钮', String(picker.moveButtons));
      check(!/[↑↓]/.test(picker.text), '选择器里没有 ↑↓ 字符', picker.text.replace(/\s+/g, ' ').slice(0, 200));
      check(picker.tiles.length === SHORTCUT_ITEMS.length, '桌面项目全部列出', JSON.stringify(picker.tiles));
      check(/已选 2 项 · 当前筛选 4 项 · 共 4 项/.test(picker.count), '已选数量统计正确', picker.count);
      const picked = picker.tiles.filter((t) => t.checked);
      check(picked.length === 2 && picked[0].id === 'sc-b' && picked[0].badge === '1' && picked[1].id === 'sc-a' && picked[1].badge === '2',
        '已选项目按保存顺序排前并显示序号角标', JSON.stringify(picked));
      check(picked[0].order === '1' && picked[1].order === '2', '已选项目按顺序写入 pickOrder', JSON.stringify(picked));

      // 勾选新项目：序号角标 + 统计跟着更新，列表重排后仍然没有排序文本条。
      await page.click('.shortcut-picker-tile[data-id="sc-c"]');
      await page.waitForTimeout(80);
      const afterPick = await page.evaluate(() => {
        const root = document.querySelector('#modalBody [data-shortcut-picker]');
        const tile = root.querySelector('.shortcut-picker-tile[data-id="sc-c"]');
        return {
          count: root.querySelector('[data-shortcut-count]')?.textContent || '',
          badge: tile?.querySelector('[data-shortcut-order]')?.textContent || '',
          order: tile?.dataset.pickOrder || '',
          firstThree: [...root.querySelectorAll('.shortcut-picker-tile')].slice(0, 3).map((t) => `${t.dataset.pickOrder}:${t.dataset.id}`),
          selectedStrip: root.querySelectorAll('[data-shortcut-selected], .shortcut-picker-selected, .shortcut-picker-selected-item').length,
          moveButtons: root.querySelectorAll('[data-shortcut-move]').length,
        };
      });
      check(/已选 3 项/.test(afterPick.count) && afterPick.badge === '3' && afterPick.order === '3',
        '新勾选项目获得下一个序号并更新统计', JSON.stringify(afterPick));
      check(afterPick.firstThree.join(',') === '1:sc-b,2:sc-a,3:sc-c', '已选项目按勾选顺序排在最前', JSON.stringify(afterPick.firstThree));
      check(afterPick.selectedStrip === 0 && afterPick.moveButtons === 0, '勾选后依然没有排序文本条', JSON.stringify(afterPick));
    }
    await page.close();
  }

  console.log('\n[4] 网格布局：拖正文不切自由布局，拖标题栏才移动');
  {
    const page = await newPage(makeConfig('grid'));
    const before = await snapshot(page);
    check(before.layout === 'grid', '页面处于网格布局', String(before.layout));
    const bodyPoint = await findPoint(page, 'a', ':card');
    if (bodyPoint) {
      const mid = await dragBy(page, bodyPoint, 140, 90);
      check(mid.layout === 'grid', '网格布局拖正文不会切到自由布局', String(mid.layout));
    } else {
      check(false, '网格布局找到卡片 A 正文落点');
    }
    const headPoint = await findPoint(page, 'a', '.card-head');
    const midHead = await dragBy(page, headPoint, 140, 90);
    check(midHead.layout === 'free' && midHead.a.dragging, '网格布局拖标题栏进入自由布局并拖动', JSON.stringify({ layout: midHead.layout, a: midHead.a }));
    await page.waitForTimeout(200);
    await page.close();
  }

  check(pageErrors.length === 0, '页面无未捕获脚本错误', pageErrors.join('; '));
} finally {
  await browser.close();
  server.close();
}

if (failed) {
  console.error(`\n${failed} 项失败`);
  process.exit(1);
}
console.log('\n卡片拖动与桌面应用拖入测试通过');