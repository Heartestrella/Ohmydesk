import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const appJs = fs.readFileSync(path.join(root, 'static', 'js', 'app.js'), 'utf8');
const html = fs.readFileSync(path.join(root, 'static', 'index.html'), 'utf8');

const bootStart = appJs.indexOf('async function boot()');
const bootEnd = appJs.indexOf('function onVisibility()', bootStart);
assert.ok(bootStart >= 0 && bootEnd > bootStart, '应能定位 boot()');
const bootBody = appJs.slice(bootStart, bootEnd);

assert.ok(
  !/await\s+ensureStore\s*\(/.test(bootBody),
  'boot() 不应同步等待在线插件注册表，否则断网时会拖过 5 秒启动兜底',
);
assert.ok(
  /void\s+ensureStore\s*\(\s*\)\.catch\s*\(/.test(bootBody),
  'boot() 应在后台预取插件目录并捕获异常',
);
assert.ok(
  /document\.getElementById\(['"]bootFallback['"]\)\?\.remove\(\)/.test(bootBody),
  '真实启动完成后应移除可能已出现的启动兜底提示',
);
assert.ok(
  html.includes('bootFallback') && html.includes('5 秒内未完成启动'),
  'index.html 的启动兜底提示仍应保留用于真实启动失败',
);
assert.ok(
  bootBody.indexOf('dataset.ohmydeskBooted') < bootBody.indexOf("getElementById('bootFallback')"),
  '应先标记启动完成，再清理兜底提示',
);

console.log('test-boot-startup: 6 项通过');