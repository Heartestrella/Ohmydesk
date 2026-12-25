#!/usr/bin/env node
/*
 * 真实运行时安全边界测试。
 *
 * 用 Edge headless 打开真实 static/index.html，调用 window.OhmydeskRunPlugin，
 * 让插件走真实 plugin-worker + PluginHostApi，而不是 Node mock。
 *
 * 用法：
 *   node scripts/test-plugin-security-boundaries.mjs
 *   node scripts/test-plugin-security-boundaries.mjs --headed
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const staticDir = path.join(root, 'static');
const headed = process.argv.includes('--headed');
const useCsp = process.argv.includes('--csp');
const indexHtmlSource = fs.readFileSync(path.join(staticDir, 'index.html'), 'utf8');
const metaCspTag = indexHtmlSource.match(/<meta[^>]+http-equiv=["']Content-Security-Policy["'][^>]*>/i);
const metaCspContent = metaCspTag ? metaCspTag[0].match(/content=(?:"([^"]+)"|'([^']+)')/i) : null;
const PRODUCTION_CSP = metaCspContent ? (metaCspContent[1] || metaCspContent[2]) : '';
const CSP = PRODUCTION_CSP;
const edgePath = process.env.EDGE_PATH
  || 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';

const failures = [];
const gaps = [];
const passes = [];
const fail = (message) => failures.push(message);
const pass = (message) => passes.push(message);

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
};

function listen(server, port = 0) {
  return new Promise((resolve) => server.listen(port, '127.0.0.1', resolve));
}

function close(server) {
  return new Promise((resolve) => {
    server.close(() => resolve());
    setTimeout(resolve, 1000).unref?.();
  });
}

function startStaticServer() {
  const server = http.createServer((req, res) => {
    try {
      const url = new URL(req.url, 'http://127.0.0.1');
      let file = path.join(staticDir, decodeURIComponent(url.pathname));
      if (url.pathname === '/') file = path.join(staticDir, 'index.html');
      if (!file.startsWith(staticDir)) { res.writeHead(403); res.end('forbidden'); return; }
      fs.readFile(file, (err, data) => {
        if (err) { res.writeHead(404); res.end('not found'); return; }
        res.writeHead(200, {
          'content-type': MIME[path.extname(file)] || 'application/octet-stream',
          'cache-control': 'no-store',
          ...(useCsp ? { 'content-security-policy': CSP } : {}),
        });
        res.end(data);
      });
    } catch (err) {
      res.writeHead(400); res.end(String(err.message || err));
    }
  });
  return server;
}

function corsHeaders(res) {
  res.setHeader('access-control-allow-origin', '*');
  res.setHeader('access-control-allow-methods', 'GET, POST, OPTIONS');
  res.setHeader('access-control-allow-headers', '*');
  res.setHeader('cache-control', 'no-store');
}

function json(res, status, value) {
  try {
    corsHeaders(res);
    res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(value));
  } catch (_) {
    // 客户端超时/中断后响应可能已关闭。
  }
}

const iconPings = { count: 0 };
// 1x1 transparent PNG。
const TINY_PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');

function startBoundaryServer(port, origin) {
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, `http://127.0.0.1:${port}`);
    if (req.method === 'OPTIONS') {
      corsHeaders(res);
      res.writeHead(204);
      res.end();
      return;
    }
    if (url.pathname === '/icon-ping.png') {
      iconPings.count += 1;
      res.writeHead(200, { 'content-type': 'image/png', 'cache-control': 'no-store' });
      res.end(TINY_PNG);
      return;
    }
    if (url.pathname === '/ok') {
      json(res, 200, { ok: true, origin });
      return;
    }
    if (url.pathname === '/echo-headers') {
      json(res, 200, { headers: req.headers });
      return;
    }
    if (url.pathname === '/module.js' && port === 17891) {
      corsHeaders(res);
      res.writeHead(200, { 'content-type': 'application/javascript; charset=utf-8' });
      res.end('export default 99;');
      return;
    }
    if (url.pathname === '/redirect' && port === 17891) {
      corsHeaders(res);
      res.writeHead(302, { location: 'http://127.0.0.1:17892/ok' });
      res.end();
      return;
    }
    if (url.pathname === '/big' && port === 17891) {
      corsHeaders(res);
      res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' });
      res.end('x'.repeat(5 * 1024 * 1024 + 1));
      return;
    }
    if (url.pathname === '/slow' && port === 17891) {
      setTimeout(() => json(res, 200, { ok: true, slow: true }), 1800);
      return;
    }
    json(res, 404, { error: 'not found' });
  });
  return server;
}

async function runPlugin(page, pluginUrl, options = {}) {
  return page.evaluate(async ({ url, opts }) => {
    try {
      const data = await window.OhmydeskRunPlugin(url, opts);
      return { ok: true, data };
    } catch (err) {
      return { ok: false, error: String(err && err.message ? err.message : err) };
    }
  }, { url: pluginUrl, opts: options });
}

function tableRows(result, name) {
  if (!result || result.ok !== true) {
    fail(`${name}: 插件执行失败：${result && result.error}`);
    return null;
  }
  const data = result.data;
  if (!data || data.view !== 'table' || !Array.isArray(data.rows)) {
    fail(`${name}: 没有返回 table/rows`);
    return null;
  }
  return data.rows;
}

function checkTable(name, result, { allowGap = false } = {}) {
  const rows = tableRows(result, name);
  if (!rows) return;
  let tableGaps = 0;
  for (const row of rows) {
    if (!row || typeof row !== 'object') { fail(`${name}: 非对象行`); continue; }
    if (row.result === 'FAIL') fail(`${name}: ${row.check} — ${row.actual}`);
    else if (row.result === 'GAP') {
      tableGaps += 1;
      gaps.push(`${name}: ${row.check} — ${row.actual}`);
    }
  }
  if (tableGaps && !allowGap) fail(`${name}: 出现 ${tableGaps} 个 GAP`);
  if (!tableGaps) pass(`${name}: ${rows.length} 项通过`);
  else pass(`${name}: ${rows.length - tableGaps} 项通过，${tableGaps} 个 GAP`);
}

async function main() {
  if (!PRODUCTION_CSP) fail('CSP 契约: static/index.html 缺少 Content-Security-Policy meta');
  else {
    for (const directive of ["script-src", "object-src 'none'", "base-uri 'none'"]) {
      if (!PRODUCTION_CSP.includes(directive)) fail(`CSP 契约: index.html CSP 缺少 ${directive}`);
    }
    if (PRODUCTION_CSP.includes('https://cdn.jsdelivr.net')) {
      fail('CSP 契约: index.html CSP 不应再放行 jsDelivr 远程脚本');
    }
  }
  if (!failures.some((item) => item.startsWith('CSP 契约'))) pass('CSP 契约: index.html 已声明脚本与资源限制');

  const staticServer = startStaticServer();
  const boundary91 = startBoundaryServer(17891, '17891');
  const boundary92 = startBoundaryServer(17892, '17892');
  await Promise.all([listen(staticServer), listen(boundary91, 17891), listen(boundary92, 17892)]);
  const port = staticServer.address().port;
  const pageUrl = `http://127.0.0.1:${port}/`;

  const browser = await chromium.launch({
    headless: !headed,
    executablePath: edgePath,
    args: ['--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage'],
  });
  const page = await browser.newPage();
  const pageErrors = [];
  page.on('pageerror', (err) => pageErrors.push(`pageerror: ${err.message}`));
  page.on('console', (msg) => {
    if (msg.type() === 'error') pageErrors.push(`console: ${msg.text()}`);
  });

  try {
    await page.route('https://cdn.jsdelivr.net/**', (route) => route.fulfill({
      status: 200,
      headers: { 'content-type': 'application/javascript', 'access-control-allow-origin': '*' },
      body: 'export default 123;',
    }));
    await page.goto(pageUrl, { waitUntil: 'domcontentloaded', timeout: 30000 });
    await page.waitForFunction(
      () => typeof window.OhmydeskRunPlugin === 'function' && window.OhmydeskPluginSecurity,
      null,
      { timeout: 20000 },
    );

    const perm = await runPlugin(page, './plugins/security-tests/perm-denied.js');
    checkTable('默认拒绝', perm);

    const cors = await runPlugin(page, './plugins/security-tests/cors-boundary.js');
    checkTable('CORS/网络边界', cors);

    const writer = await runPlugin(page, './plugins/security-tests/storage-writer.js', { token: `sec-${Date.now()}` });
    if (!writer.ok) fail(`存储写入器: ${writer.error}`);
    else {
      const values = writer.data && writer.data.values || [];
      const result = values.find((item) => item.label === '结果');
      if (!result || result.value !== 'PASS') fail(`存储写入器: ${JSON.stringify(values)}`);
      else pass('存储写入器: 写入成功');
    }

    const reader = await runPlugin(page, './plugins/security-tests/storage-reader.js');
    checkTable('存储隔离', reader);

    const html = await runPlugin(page, './plugins/security-tests/html-sanitize.js');
    if (!html.ok) fail(`HTML 清洗: ${html.error}`);
    else {
      const clean = await page.evaluate((raw) => window.OhmydeskPluginSecurity.sanitizeHtml(raw), html.data.html || '');
      const forbidden = [
        ['<script', /<script/i],
        ['<iframe', /<iframe/i],
        ['<svg', /<svg/i],
        ['<img', /<img/i],
        ['onerror', /onerror/i],
        ['onclick', /onclick/i],
        ['javascript:', /javascript:/i],
        ['url(', /url\s*\(/i],
      ];
      for (const [label, re] of forbidden) {
        if (re.test(clean)) fail(`HTML 清洗: 仍含 ${label}`);
      }
      if (!clean.includes('<strong>safe-strong</strong>')) fail('HTML 清洗: 安全 strong 被误删');
      if (!clean.includes('href="https://example.com/"')) fail('HTML 清洗: 安全链接被误删');
      if (!failures.some((item) => item.startsWith('HTML 清洗'))) pass('HTML 清洗: 恶意标签/属性被删除，安全内容保留');
    }

    const styleProbe = await page.evaluate(() => {
      const raw = [
        '<div style="background:\\75 rl(https://evil.example/a.png)">escaped</div>',
        '<div style="background:\\75rl(https://evil.example/c.png)">escaped2</div>',
        "<div style=\"background:image-set('https://evil.example/b.png' 1x)\">imageset</div>",
        '<div style="background:linear-gradient(rgb(1, 2, 3), rgb(4, 5, 6))">safe</div>',
      ].join('');
      return window.OhmydeskPluginSecurity.sanitizeHtml(raw);
    });
    if (/\\|url\s*\(|image-set/i.test(styleProbe)) {
      fail(`HTML 清洗: CSS 转义或 image-set 仍残留：${styleProbe}`);
    } else if (!styleProbe.includes('linear-gradient')) {
      fail('HTML 清洗: 安全渐变背景被误删');
    } else {
      pass('HTML 清洗: CSS 转义与 image-set 被拦截，安全渐变保留');
    }

    const privateHostCases = await page.evaluate(() => {
      const security = window.OhmydeskPluginSecurity;
      const strict = { cors: ['*'], allowLocalNetwork: false };
      const local = { cors: ['*'], allowLocalNetwork: true };
      const cases = [
        ['IPv6 ULA', 'https://[fd00::1]/', strict, false],
        ['IPv6 link-local', 'https://[fe80::1]/', strict, false],
        ['IPv6 IPv4-mapped loopback', 'https://[::ffff:127.0.0.1]/', strict, false],
        ['CGNAT', 'https://100.100.100.200/', strict, false],
        ['localhost trailing dot', 'https://localhost./', strict, false],
        ['IPv4 loopback', 'https://127.0.0.1/', strict, false],
        ['public HTTPS', 'https://example.com/', strict, true],
        ['allowed local network', 'https://[fd00::1]/', local, true],
      ];
      return cases.map(([name, url, manifest, expected]) => ({
        name,
        expected,
        check: security.originAllowed(manifest, url),
      }));
    });
    for (const item of privateHostCases) {
      if (Boolean(item.check && item.check.ok) !== item.expected) {
        fail(`局域网/私网判断: ${item.name} 预期 ${item.expected}，实际 ${JSON.stringify(item.check)}`);
      }
    }
    if (!failures.some((item) => item.startsWith('局域网/私网判断'))) {
      pass(`局域网/私网判断: ${privateHostCases.length} 项通过`);
    }

    const bridgeGuard = await runPlugin(page, './plugins/security-tests/host-bridge-guard.js');
    checkTable('宿主内部接口隔离', bridgeGuard);

    // 第三轮：nativeHost http 直连调用不能自带 allowLocalNetwork 提权。
    let capturedHttpBody = null;
    await page.route('**/http', async (route) => {
      try {
        capturedHttpBody = JSON.parse(route.request().postData() || '{}');
      } catch (_) {
        capturedHttpBody = null;
      }
      if (capturedHttpBody && capturedHttpBody.allowLocalNetwork === false) {
        await route.fulfill({
          status: 400,
          contentType: 'application/json',
          body: JSON.stringify({ ok: false, error: 'local network URL requires manifest.allowLocalNetwork' }),
        });
      } else {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ ok: true, status: 200, body: '{}', contentType: 'application/json' }),
        });
      }
    });
    const localNetworkGuard = await page.evaluate(async () => {
      const prev = window.__OHMYDESK_NATIVE__;
      window.__OHMYDESK_NATIVE__ = { standalone: true };
      try {
        const data = await window.OhmydeskRunPlugin('./plugins/security-tests/local-network-guard.js', {
          targetUrl: 'https://localtest.me:17894/ping',
        });
        return { ok: true, data };
      } catch (err) {
        return { ok: false, error: String(err && err.message ? err.message : err) };
      } finally {
        window.__OHMYDESK_NATIVE__ = prev;
      }
    });
    await page.unroute('**/http');
    checkTable('nativeHost http 局域网权限', localNetworkGuard);
    if (!capturedHttpBody || capturedHttpBody.allowLocalNetwork !== false) {
      fail(`nativeHost http 局域网权限: 转发 body 仍允许本地网络：${JSON.stringify(capturedHttpBody)}`);
    } else {
      pass('nativeHost http 局域网权限: 转发 body 强制 allowLocalNetwork=false');
    }

    // 第三轮：列表图标属于页面直接加载资源，也必须服从 manifest 的 CORS。
    const iconBefore = iconPings.count;
    const iconGuard = await runPlugin(page, './plugins/security-tests/list-icon-guard.js', {
      iconUrl: 'http://127.0.0.1:17891/icon-ping.png?guard=1',
    });
    if (!iconGuard.ok) {
      fail(`列表图标网络边界: 插件执行失败：${iconGuard.error}`);
    } else {
      const blocked = await page.evaluate((data) => {
        const host = document.createElement('div');
        host.id = 'r3-icon-blocked';
        host.innerHTML = window.OhmydeskPluginRenderBridge.render(data, { type: 'jsplugin', id: 'r3-icon-guard' });
        document.body.appendChild(host);
        return { html: host.innerHTML, hasImg: Boolean(host.querySelector('img')) };
      }, iconGuard.data);
      await page.waitForTimeout(400);
      if (blocked.hasImg || /<img\b/i.test(blocked.html) || iconPings.count !== iconBefore) {
        fail(`列表图标网络边界: 未授权图标仍发起请求（img=${blocked.hasImg}, pings=${iconPings.count - iconBefore}）`);
      } else {
        pass('列表图标网络边界: 未声明 CORS/局域网的列表图标被丢弃，未发起请求');
      }
    }
    const allowedIconBefore = iconPings.count;
    const allowedIcon = await page.evaluate(() => {
      const host = document.createElement('div');
      host.id = 'r3-icon-allowed';
      host.innerHTML = window.OhmydeskPluginRenderBridge.render({
        view: 'list',
        pluginManifest: {
          cors: ['http://127.0.0.1:17891'],
          allowLocalNetwork: true,
        },
        items: [{
          id: 'allowed-icon',
          title: '授权图标',
          icon: 'http://127.0.0.1:17891/icon-ping.png?allowed=1',
        }],
      }, { type: 'jsplugin', id: 'r3-icon-allowed' });
      // 渲染器给列表图标带 loading="lazy"；测试宿主挂在页面底部，离屏时
      // Chromium 会推迟请求，导致是否加载取决于页面布局时序。这里强制 eager
      // 并轮询 ping，只验证 manifest 授权后的网络边界。
      host.querySelectorAll('img').forEach((img) => { img.loading = 'eager'; });
      document.body.appendChild(host);
      return { hasImg: Boolean(host.querySelector('img')) };
    });
    const allowedDeadline = Date.now() + 3000;
    while (iconPings.count <= allowedIconBefore && Date.now() < allowedDeadline) {
      await page.waitForTimeout(25);
    }
    if (!allowedIcon.hasImg || iconPings.count <= allowedIconBefore) {
      fail(`列表图标网络边界: 已声明 CORS 与 allowLocalNetwork 的图标未加载（img=${allowedIcon.hasImg}, pings=${iconPings.count - allowedIconBefore}）`);
    } else {
      pass('列表图标网络边界: manifest 明确授权的图标仍正常加载');
    }

    // 第三轮：upload 视图只能使用固定允许的宿主接口路径。
    const uploadGuard = await runPlugin(page, './plugins/security-tests/upload-path-guard.js', {
      targetPath: '/app/exit',
    });
    if (!uploadGuard.ok) {
      fail(`上传视图路径边界: 插件执行失败：${uploadGuard.error}`);
    } else {
      const rendered = await page.evaluate((data) => {
        const prev = window.__OHMYDESK_NATIVE__;
        window.__OHMYDESK_NATIVE__ = { standalone: true };
        try {
          const bad = window.OhmydeskPluginRenderBridge.render(data, { type: 'jsplugin', id: 'r3-upload-guard' });
          const good = window.OhmydeskPluginRenderBridge.render({
            view: 'upload',
            pluginManifest: { nativeHost: ['convert'] },
            upload: {
              nativeHost: 'convert',
              submitPath: '/convert',
              statusPath: '/convert/status',
              filePath: '/convert/file',
            },
          }, { type: 'jsplugin', id: 'r3-upload-good' });
          return { bad, good };
        } finally {
          window.__OHMYDESK_NATIVE__ = prev;
        }
      }, uploadGuard.data);
      if (/data-plugin-upload\b/i.test(rendered.bad) || rendered.bad.includes('/app/exit')) {
        fail(`上传视图路径边界: 恶意 submitPath 被渲染成可提交端点：${rendered.bad.slice(0, 220)}`);
      } else if (!/上传视图配置无效/.test(rendered.bad)) {
        fail('上传视图路径边界: 未显示明确拒绝提示');
      } else {
        pass('上传视图路径边界: /app/exit 等自定义宿主路径被拒绝渲染');
      }
      if (!/data-plugin-upload\b/i.test(rendered.good)
          || !rendered.good.includes('/convert"')
          || !rendered.good.includes('/convert/status"')
          || !rendered.good.includes('/convert/file"')) {
        fail('上传视图路径边界: 合法的 /convert 上传视图被误删');
      } else {
        pass('上传视图路径边界: 合法 /convert 上传视图保持可用');
      }
    }

    const worker = await runPlugin(page, './plugins/security-tests/worker-lock.js');
    checkTable('Worker 能力枚举', worker);

    const spoof = await runPlugin(page, './plugins/security-tests/manifest-spoof.js');
    checkTable('manifest 自我提权', spoof);

    if (pageErrors.length) {
      console.log(`\n页面错误 ${pageErrors.length} 条（不一定是测试失败）：`);
      for (const line of pageErrors.slice(0, 10)) console.log(`  ! ${line}`);
    }
  } finally {
    await browser.close();
    await Promise.all([close(staticServer), close(boundary91), close(boundary92)]);
  }

  console.log(`\n通过 ${passes.length} 组`);
  for (const line of passes) console.log(`  ✓ ${line}`);
  if (gaps.length) {
    console.log(`\n安全缺口 ${gaps.length} 条（GAP，不直接判失败）：`);
    for (const line of gaps) console.log(`  ⚠ ${line}`);
  }
  if (failures.length) {
    console.log(`\n失败 ${failures.length} 条：`);
    for (const line of failures) console.log(`  ✗ ${line}`);
    process.exit(1);
  }
  console.log('\n安全边界测试通过');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
