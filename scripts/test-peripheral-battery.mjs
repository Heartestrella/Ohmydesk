#!/usr/bin/env node
/*
 * 外设电量插件的真实运行时测试。
 *
 * - 启动 bridge（Mock 模式，真实 HTTP）
 * - 启动静态服务器：/ 指向 static，/plugins 指向仓库 plugins
 * - Edge headless 打开真实 index.html，用 window.MypageRunPlugin 加载插件
 * - 断言表格内容、排序、未连接状态、桥接离线降级
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const staticDir = path.join(root, 'static');
const pluginsDir = path.join(root, 'plugins');
const edgePath = process.env.EDGE_PATH || 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const BRIDGE_PORT = 17890;
const OFFLINE_PORT = 17891;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.woff2': 'font/woff2',
};

const failures = [];
const passes = [];
const fail = (m) => failures.push(m);
const pass = (m) => passes.push(m);

function startStaticServer() {
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    const pathname = decodeURIComponent(url.pathname);
    const baseDir = pathname.startsWith('/plugins/') ? root : staticDir;
    let file = path.join(baseDir, pathname);
    if (pathname === '/') file = path.join(staticDir, 'index.html');
    if (!file.startsWith(staticDir) && !file.startsWith(pluginsDir)) {
      res.writeHead(403); res.end('forbidden'); return;
    }
    fs.readFile(file, (err, data) => {
      if (err) { res.writeHead(404); res.end('not found'); return; }
      res.writeHead(200, {
        'content-type': MIME[path.extname(file)] || 'application/octet-stream',
        'cache-control': 'no-store',
      });
      res.end(data);
    });
  });
  return server;
}

function startBridge(mock = true) {
  const args = [
    '-NoProfile', '-ExecutionPolicy', 'Bypass',
    '-File', path.join(pluginsDir, 'peripheral-battery', 'bridge', 'battery-bridge.ps1'),
    '-Port', String(BRIDGE_PORT),
  ];
  if (mock) args.push('-Mock');
  const child = spawn('powershell', args, { windowsHide: true, stdio: 'ignore' });
  return child;
}

function waitForPort(port, timeoutMs = 15000) {
  const started = Date.now();
  return new Promise((resolve, reject) => {
    const tick = () => {
      const req = http.get({ host: '127.0.0.1', port, path: '/health', timeout: 800 }, (res) => {
        res.resume();
        if (res.statusCode === 200) resolve();
        else retry();
      });
      req.on('error', retry);
      req.on('timeout', () => { req.destroy(); retry(); });
    };
    const retry = () => {
      if (Date.now() - started > timeoutMs) reject(new Error(`bridge ${port} 未启动`));
      else setTimeout(tick, 300);
    };
    tick();
  });
}

async function runPlugin(page, pluginUrl, options = {}) {
  return page.evaluate(async ({ url, opts }) => {
    try {
      return { ok: true, data: await window.MypageRunPlugin(url, opts) };
    } catch (err) {
      return { ok: false, error: String((err && err.message) || err) };
    }
  }, { url: pluginUrl, opts: options });
}

const PLUGIN = './plugins/peripheral-battery/plugin.js';

async function main() {
  const server = startStaticServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const pageUrl = `http://127.0.0.1:${server.address().port}/`;

  const bridge = startBridge(true);
  let browser;
  try {
    await waitForPort(BRIDGE_PORT);

    browser = await chromium.launch({
      headless: true,
      executablePath: edgePath,
      args: ['--no-sandbox', '--disable-gpu'],
    });
    const page = await browser.newPage();
    await page.goto(pageUrl, { waitUntil: 'domcontentloaded', timeout: 30000 });
    await page.waitForFunction(
      () => typeof window.MypageRunPlugin === 'function',
      null,
      { timeout: 20000 },
    );

    // 1. 正常渲染
    const result = await runPlugin(page, PLUGIN, {
      port: BRIDGE_PORT,
      threshold: 20,
      notifyLow: false,
      showSystem: true,
    });
    if (!result.ok) {
      fail(`正常渲染: 插件执行失败 ${result.error}`);
    } else {
      const data = result.data || {};
      if (data.view !== 'table') fail(`正常渲染: view=${data.view}`);
      const rows = data.rows || [];
      if (rows.length !== 4) fail(`正常渲染: rows=${rows.length}`);
      const first = rows[0] || {};
      if (first.name !== 'MX Master 3S') fail(`正常渲染: 首行应为最低电量，实际 ${first.name}`);
      if (first.battery !== '12') fail(`正常渲染: 12% 设备电量字段=${first.battery}`);
      if (first.level !== 'alert') fail(`正常渲染: 12% 应标记 alert，实际 ${first.level}`);
      const offline = rows.find((r) => r.name === 'Keychron K3') || {};
      if (offline.connection !== '未连接') fail(`正常渲染: 未连接设备显示 ${offline.connection}`);
      if (offline.battery !== '—') fail('正常渲染: 未连接设备不应有电量');
      const high = rows.find((r) => r.name === 'WH-1000XM5') || {};
      if (high.level !== 'ok') fail(`正常渲染: 88% 应标记 ok，实际 ${high.level}`);
      if (!/桥接服务/.test(data.hint || '')) fail(`正常渲染: hint=${data.hint}`);
      if (!Array.isArray(data.actions) || !data.actions.length) fail('正常渲染: 缺少刷新动作');
      if (!failures.some((m) => m.startsWith('正常渲染'))) pass('正常渲染: 4 个设备，按电量升序，状态与未连接正确');
    }

    // 2. 隐藏本机电量不会影响 mock（无 system），但阈值应改变状态
    const strict = await runPlugin(page, PLUGIN, {
      port: BRIDGE_PORT,
      threshold: 15,
      notifyLow: false,
      showSystem: false,
    });
    if (!strict.ok) fail(`阈值: 插件执行失败 ${strict.error}`);
    else {
      const mouse = (strict.data.rows || []).find((r) => r.name === 'MX Master 3S') || {};
      if (mouse.level !== 'alert') fail(`阈值: 12% 在 15 阈值下应为 alert，实际 ${mouse.level}`);
      const pad = (strict.data.rows || []).find((r) => r.name === 'Xbox Wireless Controller') || {};
      if (pad.level !== 'ok') fail(`阈值: 62% 应为 ok，实际 ${pad.level}`);
      if (!failures.some((m) => m.startsWith('阈值'))) pass('阈值: 状态随设置变化');
    }

    // 3. 开启低电量提醒不应报错
    const notified = await runPlugin(page, PLUGIN, {
      port: BRIDGE_PORT,
      threshold: 20,
      notifyLow: true,
    });
    if (!notified.ok) fail(`低电量提醒: 插件执行失败 ${notified.error}`);
    else if (notified.data.view !== 'table') fail(`低电量提醒: view=${notified.data.view}`);
    else if (!failures.some((m) => m.startsWith('低电量提醒'))) pass('低电量提醒: notify 路径不抛错');

    // 4. 桥接离线降级
    const offlineResult = await runPlugin(page, PLUGIN, {
      port: OFFLINE_PORT,
      threshold: 20,
      notifyLow: false,
    });
    if (!offlineResult.ok) {
      fail(`离线降级: 插件抛错 ${offlineResult.error}`);
    } else {
      const data = offlineResult.data || {};
      if (data.view !== 'text') fail(`离线降级: view=${data.view}`);
      if (!/桥接服务没有响应/.test(data.text || '')) fail('离线降级: 缺少说明文案');
      if (!/start-bridge\.cmd/.test(data.text || '')) fail('离线降级: 缺少启动指引');
      if (!failures.some((m) => m.startsWith('离线降级'))) pass('离线降级: 返回说明与重试按钮');
    }
  } finally {
    if (browser) await browser.close();
    server.close();
    bridge.kill();
  }

  console.log(`\n通过 ${passes.length} 组`);
  for (const line of passes) console.log(`  ✓ ${line}`);
  if (failures.length) {
    console.log(`\n失败 ${failures.length} 条：`);
    for (const line of failures) console.log(`  ✗ ${line}`);
    process.exit(1);
  }
  console.log('\n外设电量插件测试通过');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});