#!/usr/bin/env node
/*
 * 天气组件无头浏览器回归：
 * 1. 确认请求包含逐小时字段并解析出 24 小时预报；
 * 2. 窄卡片显示 5 日预报，宽卡片自动切换为逐小时预报；
 * 3. 逐小时条目数量随容器宽度分级增加，且不会横向溢出。
 *
 * 用法：node scripts/test-weather.mjs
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
const fixture = JSON.parse(fs.readFileSync(path.join(staticDir, 'fixtures', 'weather.json'), 'utf8'));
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
const weatherRequests = [];
let geoRequests = 0;
const GEO = { success: true, city: '测试城', region: '测试省', latitude: 30.1234, longitude: 120.5678, country: '中国' };
page.on('pageerror', (err) => pageErrors.push(err.message));

await page.route('https://api.open-meteo.com/**', async (route) => {
  weatherRequests.push(route.request().url());
  await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(fixture) });
});
// 其余外网请求（插件注册表等）直接失败，避免测试依赖网络；只放行 IP 定位以便验证自动定位。
await page.route('https://**', async (route) => {
  const url = route.request().url();
  if (url.startsWith('https://ipwho.is/')) {
    geoRequests += 1;
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      headers: { 'access-control-allow-origin': '*' },
      body: JSON.stringify(GEO),
    });
    return;
  }
  await route.abort();
});

const layout = async () => page.evaluate(() => {
  const rootEl = document.querySelector('.card[data-type="weather"] .weather');
  const daily = rootEl?.querySelector('.weather-daily');
  const hourly = rootEl?.querySelector('.weather-hourly');
  if (!rootEl || !daily || !hourly) return null;
  const visible = (el) => getComputedStyle(el).display !== 'none';
  const hourlyItems = [...hourly.querySelectorAll('.fc')];
  return {
    width: rootEl.getBoundingClientRect().width,
    dailyDisplay: getComputedStyle(daily).display,
    hourlyDisplay: getComputedStyle(hourly).display,
    dailyVisible: visible(daily),
    hourlyVisible: visible(hourly),
    dailyCount: daily.querySelectorAll('.fc').length,
    hourlyTotal: hourlyItems.length,
    hourlyVisibleCount: hourlyItems.filter(visible).length,
    hourlyOverflow: hourly.scrollWidth > hourly.clientWidth + 1,
    firstLabel: hourlyItems[0]?.querySelector('.fc-day')?.textContent?.trim(),
    labels: hourlyItems.slice(0, 4).map((el) => el.querySelector('.fc-day')?.textContent?.trim()),
    temps: hourlyItems.slice(0, 4).map((el) => el.querySelector('.fc-temp')?.textContent?.trim()),
  };
});

const expectedVisibleHours = (width) => {
  if (width >= 1160) return 24;
  if (width >= 960) return 20;
  if (width >= 760) return 16;
  if (width >= 580) return 12;
  if (width >= 460) return 8;
  return 0;
};

let failed = 0;
const check = (ok, name, detail = '') => {
  console.log(`  ${ok ? '✓' : '✗'} ${name}${ok ? '' : ` — ${detail}`}`);
  if (!ok) failed += 1;
};

try {
  await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: 'domcontentloaded', timeout: 30000 });
  await page.waitForSelector('.card[data-type="weather"] .weather', { timeout: 20000 });
  await page.waitForTimeout(300);

  const weatherUrl = weatherRequests.find((u) => u.includes('hourly=temperature_2m,weather_code')) || weatherRequests[0] || '';
  const request = new URL(weatherUrl || 'https://api.open-meteo.com/');
  check(
    request.searchParams.get('hourly') === 'temperature_2m,weather_code,precipitation_probability',
    '请求天气接口时包含逐小时数据字段',
    weatherUrl,
  );
  check(
    geoRequests > 0 && request.searchParams.get('latitude') === '30.1234' && request.searchParams.get('longitude') === '120.5678',
    '天气默认按当前地区自动定位并请求对应坐标',
    `geo=${geoRequests} url=${weatherUrl}`,
  );
  const weatherDesc = await page.locator('.card[data-type="weather"] .weather-desc').first().textContent();
  check(String(weatherDesc || '').includes('测试城'), '天气卡片显示自动定位到的地名', String(weatherDesc || ''));

  const narrow = await layout();
  console.log(`  窄卡片: weather=${narrow?.width.toFixed(0)}px daily=${narrow?.dailyDisplay} hourly=${narrow?.hourlyDisplay}`);
  check(Boolean(narrow), '天气组件成功渲染');
  check(narrow.width < 460 && narrow.dailyVisible && !narrow.hourlyVisible, '窄卡片默认显示 5 日预报');
  check(narrow.dailyCount === 5, '5 日预报包含 5 天');

  await page.setViewportSize({ width: 2560, height: 1200 });
  await page.waitForTimeout(400);
  const wide = await layout();
  const expectedWide = expectedVisibleHours(wide?.width || 0);
  console.log(`  宽卡片: weather=${wide?.width.toFixed(0)}px daily=${wide?.dailyDisplay} hourly=${wide?.hourlyDisplay} visible=${wide?.hourlyVisibleCount}/${wide?.hourlyTotal}`);
  check(wide.width >= 460 && wide.hourlyVisible && !wide.dailyVisible, '宽卡片自动切换为逐小时预报');
  check(wide.hourlyTotal === 24, '逐小时预报解析出 24 小时', `实际 ${wide.hourlyTotal}`);
  check(wide.hourlyVisibleCount === expectedWide && expectedWide >= 8, `按宽度显示 ${expectedWide} 个小时`, `实际 ${wide.hourlyVisibleCount}`);
  check(wide.firstLabel === '现在' && wide.labels[1] === '10:00', '首项标记“现在”，后续显示具体小时', JSON.stringify(wide.labels));
  check(wide.temps.every((t) => /^-?\d+°$/.test(t || '')), '小时预报显示温度', JSON.stringify(wide.temps));
  check(!wide.hourlyOverflow, '逐小时行没有横向溢出');

  await page.setViewportSize({ width: 3200, height: 1200 });
  await page.waitForTimeout(400);
  const wider = await layout();
  const expectedWider = expectedVisibleHours(wider?.width || 0);
  console.log(`  超宽卡片: weather=${wider?.width.toFixed(0)}px visible=${wider?.hourlyVisibleCount}/${wider?.hourlyTotal}`);
  check(wider.hourlyVisibleCount === expectedWider && expectedWider > 8, `更宽时增加小时条目到 ${expectedWider}`, `实际 ${wider.hourlyVisibleCount}`);

  await page.setViewportSize({ width: 1280, height: 900 });
  await page.waitForTimeout(400);
  const back = await layout();
  console.log(`  缩窄恢复: weather=${back?.width.toFixed(0)}px daily=${back?.dailyDisplay} hourly=${back?.hourlyDisplay}`);
  check(back.dailyVisible && !back.hourlyVisible, '缩窄后自动恢复 5 日预报');
  check(pageErrors.length === 0, '页面无未捕获脚本错误', pageErrors.join('; '));
} finally {
  await browser.close();
  server.close();
}

if (failed) {
  console.error(`\n${failed} 项失败`);
  process.exit(1);
}
console.log('\n天气组件测试通过');