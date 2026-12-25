/* 小组件网络/sidecar 瞬时失败分类与重试策略回归测试。
 *
 * 覆盖：
 * 1. 启动/唤醒阶段常见的网络、TLS、本机代理、Worker 与 sidecar 超时判定为可重试；
 * 2. CORS/权限/manifest/404 等确定性错误不重试；
 * 3. 插件把网络错误包装成 kv 失败视图时可以被识别；
 * 4. sidecar 的 manifest.timeoutMs 会抬高 Worker 外层超时，避免被默认 8 秒提前掐断。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const source = fs.readFileSync(path.join(root, 'static/js/widget-retry.js'), 'utf8');
const sandbox = { window: {} };
vm.runInNewContext(source, sandbox, { filename: 'widget-retry.js' });
const Retry = sandbox.window.OhmydeskWidgetRetry;
assert.ok(Retry, 'widget-retry.js 没挂到 window 上');

let passed = 0;
const check = (name, fn) => {
  try {
    fn();
    passed += 1;
    console.log(`  ✓ ${name}`);
  } catch (err) {
    console.error(`  ✗ ${name}\n    ${err.message}`);
    process.exitCode = 1;
  }
};

console.log('瞬时失败分类');
for (const [label, message] of [
  ['网络或 CORS 拒绝 + 本机代理失败', '网络或 CORS 拒绝：Failed to fetch；本机代理也失败：fetch failed'],
  ['本机服务 502 SSL', '查询失败：本机服务 HTTP 502: The SSL connection could not be established, see inner exception.'],
  ['Worker 超时', '插件执行超时'],
  ['sidecar 超时', 'sidecar 调用失败：sidecar 调用 battery.scan 超时（15s），进程已强制结束'],
]) {
  check(label, () => assert.equal(Retry.isTransientError(new Error(message)), true));
}

for (const [label, message] of [
  ['CORS 权限拒绝', 'CORS 拒绝：目标域名未在 manifest.cors 中声明'],
  ['HTTP 404', '读取插件脚本失败：HTTP 404'],
  ['manifest 格式错误', 'manifest 不是合法 JSON：Unexpected token'],
  ['凭证格式错误', '凭证 JSON 格式无效'],
  ['缺少 manifest', '插件缺少 manifest'],
]) {
  check(`${label}不重试`, () => assert.equal(Retry.isTransientError(new Error(message)), false));
}

console.log('\n插件软错误视图');
const transientView = {
  view: 'kv',
  values: [
    { label: '状态', value: '查询失败' },
    { label: '原因', value: '本机服务 HTTP 502: The SSL connection could not be established' },
  ],
};
check('kv 查询失败 + SSL 可重试', () => assert.notEqual(Retry.transientDataMessage(transientView), ''));
check('kv 凭证失效不重试', () => {
  const authView = {
    view: 'kv',
    values: [
      { label: '状态', value: '查询失败' },
      { label: '原因', value: '凭证已过期，请重新登录' },
    ],
  };
  assert.equal(Retry.transientDataMessage(authView), '');
});
check('普通数据不误判', () => assert.equal(Retry.transientDataMessage({ view: 'text', text: '9°C 晴' }), ''));

console.log('\nsidecar Worker 外层超时');
check('默认 8s 覆盖 15s sidecar 与 10s 启动', () => {
  assert.equal(Retry.effectiveWorkerTimeout(8000, { sidecar: { timeoutMs: 15000 } }), 26500);
});
check('无 sidecar 保持原配置', () => {
  assert.equal(Retry.effectiveWorkerTimeout(8000, { apis: ['http'] }), 8000);
});
check('配置值更大时保留配置值', () => {
  assert.equal(Retry.effectiveWorkerTimeout(30000, { sidecar: { timeoutMs: 15000 } }), 30000);
});
check('120s sidecar 上限保留启动与 IPC 余量', () => {
  assert.equal(Retry.effectiveWorkerTimeout(8000, { sidecar: { timeoutMs: 120000 } }), 131500);
});

check('index.html 在 app.js 前加载 widget-retry.js', () => {
  const html = fs.readFileSync(path.join(root, 'static/index.html'), 'utf8');
  const retryAt = html.indexOf('./js/widget-retry.js');
  const appAt = html.indexOf('./js/app.js');
  assert.ok(retryAt > 0 && appAt > retryAt, 'widget-retry.js 必须先于 app.js 加载');
});

if (!process.exitCode) console.log(`\n通过 ${passed} 项`);