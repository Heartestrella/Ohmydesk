/* 插件 sidecar 的纯前端回归测试（不需要浏览器）。
 *
 * 覆盖：
 * 1. manifest.sidecar 的规范化与风险等级；
 * 2. 越界 / 非 .py / 绝对路径的拒绝；
 * 3. 外设电量插件的渲染、排序、低电量提醒去重、降级文案；
 * 4. plugin.js 里导出的 manifest 和 plugin.manifest.json 保持一致。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

globalThis.window = {};
await import(pathToFileURL(path.join(root, 'static/js/plugin-security.js')).href);
const Security = globalThis.window.OhmydeskPluginSecurity;
assert.ok(Security, 'plugin-security.js 没挂到 window 上');

const base = {
  schema: 1,
  id: 'sidecar-demo',
  name: '示例',
  version: '1.0.0',
  entry: './plugins/sidecar-demo/plugin.js',
};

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

console.log('manifest.sidecar 规范化');
check('合法 sidecar 标成高危', () => {
  const manifest = Security.normalizeManifest({ ...base, sidecar: { entry: 'sidecar/main.py', timeoutMs: 15000 } });
  assert.equal(manifest.risk, 'high');
  assert.equal(manifest.sidecar.entry, 'sidecar/main.py');
  assert.equal(manifest.sidecar.timeoutMs, 15000);
});

check('没声明 sidecar 不会误升高危', () => {
  const manifest = Security.normalizeManifest({ ...base });
  assert.equal(manifest.sidecar, null);
  assert.equal(manifest.risk, 'low');
});

check('超时被夹到 1s-120s', () => {
  assert.equal(Security.normalizeManifest({ ...base, sidecar: { entry: 'a.py', timeoutMs: 10 } }).sidecar.timeoutMs, 1000);
  assert.equal(Security.normalizeManifest({ ...base, sidecar: { entry: 'a.py', timeoutMs: 999999 } }).sidecar.timeoutMs, 120000);
});

for (const [label, entry] of [
  ['相对路径越界', '../evil.py'],
  ['反斜杠越界', 'sidecar\\..\\..\\evil.py'],
  ['绝对路径', 'C:/Windows/evil.py'],
  ['非 python 文件', 'sidecar/main.js'],
  ['空入口', ''],
]) {
  check(`拒绝${label}`, () => {
    assert.throws(() => Security.normalizeManifest({ ...base, sidecar: { entry } }));
  });
}

check('权限说明包含外部脚本', () => {
  const manifest = Security.normalizeManifest({ ...base, sidecar: { entry: 'sidecar/main.py' } });
  assert.match(Security.permissionText(manifest), /外部脚本/);
  assert.match(Security.manifestWarnings(manifest).join('\n'), /用户权限/);
});

console.log('\n外设电量插件');
// 外设电量插件是独立仓库，不再放在主仓库里；默认读主仓库同级的 plugin-repos 目录，
// 可以用 OHMYDESK_BATTERY_PLUGIN_DIR 指向其它 checkout。找不到时跳过这一段。
const pluginDir = process.env.OHMYDESK_BATTERY_PLUGIN_DIR
  ? path.resolve(process.env.OHMYDESK_BATTERY_PLUGIN_DIR)
  : path.resolve(root, '..', 'plugin-repos', 'peripheral-battery');
if (!fs.existsSync(path.join(pluginDir, 'plugin.js'))) {
  console.log(`  跳过：未找到外设电量插件（${pluginDir}），设置 OHMYDESK_BATTERY_PLUGIN_DIR 后可跑这段`);
} else {
  await runBatteryPluginChecks();
}

async function runBatteryPluginChecks() {
const pluginPath = path.join(pluginDir, 'plugin.js');
const mod = await import(pathToFileURL(pluginPath).href);
const plugin = mod.default;

check('导出 run 且 manifest 与磁盘文件一致', () => {
  assert.equal(typeof plugin.run, 'function');
  const disk = JSON.parse(fs.readFileSync(path.join(pluginDir, 'plugin.manifest.json'), 'utf8'));
  for (const key of ['schema', 'id', 'name', 'version', 'entry', 'cors', 'apis', 'nativeHost', 'risk']) {
    assert.deepEqual(mod.manifest[key], disk[key], `字段 ${key} 不一致`);
  }
  assert.deepEqual(mod.manifest.sidecar, disk.sidecar, 'sidecar 不一致');
  assert.deepEqual(mod.manifest.tags, disk.tags, 'tags 不一致');
});

function fakeCtx({ devices, options = {}, stored = 0, fail = null, notifyLog = [] }) {
  return {
    options,
    env: { now: new Date().toISOString() },
    sidecar: {
      call: async (method) => {
        if (fail) throw new Error(fail);
        assert.equal(method, 'battery.scan');
        return { devices, python: '3.12.10', durationMs: 42 };
      },
    },
    ui: { notify: async (message, level) => { notifyLog.push({ message, level }); } },
    storage: {
      get: async () => stored,
      set: async () => {},
    },
  };
}

const devices = [
  { name: '罗技 MX Master', kind: 'ble', percent: 78, charging: false },
  { name: 'Xbox 手柄', kind: 'ble', percent: 15, charging: false },
  { name: '本机电池', kind: 'system', percent: 55, charging: true },
];

const notifyLog = [];
const result = await plugin.run(fakeCtx({ devices, notifyLog }));
check('返回表格并按电量升序', () => {
  assert.equal(result.view, 'table');
  assert.equal(result.rows.length, 3);
  assert.deepEqual(result.rows.map((row) => row.device), ['Xbox 手柄', '本机电池', '罗技 MX Master']);
  assert.match(result.hint, /Python 3\.12\.10/);
});

check('低电量触发一次提醒', () => {
  assert.equal(notifyLog.length, 1);
  assert.equal(notifyLog[0].level, 'warn');
  assert.match(notifyLog[0].message, /Xbox 手柄 15%/);
});

const quietLog = [];
const quiet = await plugin.run(fakeCtx({ devices, options: { threshold: 10 }, notifyLog: quietLog }));
check('阈值调到 10 后不再提醒', () => {
  assert.equal(quietLog.length, 0);
  assert.equal(quiet.rows.length, 3);
});

const throttledLog = [];
await plugin.run(fakeCtx({ devices, stored: Date.now(), notifyLog: throttledLog }));
check('30 分钟内不重复提醒', () => {
  assert.equal(throttledLog.length, 0);
});

const missing = await plugin.run({ options: {}, sidecar: undefined });
check('没有 sidecar 时给出明确文案', () => {
  assert.equal(missing.view, 'text');
  assert.match(missing.text, /没有启用 Python sidecar/);
});

const failed = await plugin.run(fakeCtx({ devices: [], fail: 'Python 运行时缺失' }));
check('sidecar 失败时降级而不是抛错', () => {
  assert.equal(failed.view, 'text');
  assert.match(failed.text, /外设电量读取失败/);
});

const empty = await plugin.run(fakeCtx({ devices: [] }));
check('没有设备时提示配对', () => {
  assert.equal(empty.view, 'text');
  assert.match(empty.text, /没有找到/);
});

check('Worker 启动消息里透传 manifest.sidecar', () => {
  const src = fs.readFileSync(path.join(root, 'static/js/app.js'), 'utf8');
  assert.match(src, /manifest:\s*\{[^}]*\bsidecar:\s*manifest\.sidecar/s);
});

check('sidecar stage 请求透传 Worker 凭证 envelope', () => {
  const src = fs.readFileSync(path.join(root, 'static/js/app.js'), 'utf8');
  assert.match(src, /trustResult\?\.envelope/);
  assert.match(src, /attestation,/);
});

check('验签通过的 JS 插件入口切换到本地 plugin-cache', () => {
  const src = fs.readFileSync(path.join(root, 'static/js/app.js'), 'utf8');
  assert.match(src, /fetch\('\/plugins\/stage'/);
  assert.match(src, /function localizeStagedPluginEntry/);
  assert.match(src, /data\.trust\?\.verified !== true/);
  assert.match(src, /entry\.url = `\$\{base\}\$\{entryFile\}`/);
});
}

console.log('\n桌面宿主插件链路静态契约');
check('apis.http 回退代理使用已定义的 nativeHostRequest', () => {
  const src = fs.readFileSync(path.join(root, 'static/js/app.js'), 'utf8');
  assert.match(src, /async function nativeHostRequest\s*\(/);
  assert.match(src, /allowWithoutNativeHostPermission\s*\?\s*await nativeHostRequest/);
});

check('桌面 Native Bridge 白名单包含 /plugins/stage', () => {
  const src = fs.readFileSync(path.join(root, 'static/js/native-bridge.js'), 'utf8');
  assert.match(src, /'\/plugins\/stage'\s*:\s*1/);
});

check('桌面 Native Bridge 白名单包含 /plugin-cache/', () => {
  const src = fs.readFileSync(path.join(root, 'static/js/native-bridge.js'), 'utf8');
  assert.match(src, /'\/plugin-cache\/'/);
});

console.log(`\n通过 ${passed} 项`);