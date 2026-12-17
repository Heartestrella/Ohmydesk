// Native Host 权限展示与更新 diff 回归（纯 Node，无浏览器）。
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const source = fs.readFileSync(path.join(root, 'static/js/plugin-security.js'), 'utf8');
const sandbox = {
  window: {},
  location: { href: 'http://127.0.0.1:5566/settings.html' },
  URL,
};
vm.createContext(sandbox);
vm.runInContext(source, sandbox);
const security = sandbox.window.OhmydeskPluginSecurity;
let passed = 0;

function ok(condition, name) {
  if (!condition) throw new Error(`FAILED: ${name}`);
  passed += 1;
  console.log(`  ✓ ${name}`);
}

console.log('Native Host 权限展示');
const shortcuts = JSON.parse(fs.readFileSync(path.join(root, 'static/plugins/shortcuts.manifest.json'), 'utf8'));
const shortcutsManifest = security.normalizeManifest(shortcuts);
const shortcutsText = security.permissionText(shortcutsManifest);
ok(shortcutsText.includes('Native Host：shortcuts、launch'), 'permissionText 展示 shortcuts/launch Native Host 能力');
const shortcutsWarnings = security.manifestWarnings(shortcutsManifest);
ok(shortcutsWarnings.some((line) => line.includes('Native Host shortcuts')), 'warnings 说明 shortcuts 可读取桌面快捷方式');
ok(shortcutsWarnings.some((line) => line.includes('Native Host launch')), 'warnings 说明 launch 可启动本机应用');

const wildcardManifest = security.normalizeManifest({
  schema: 1, id: 'wildcard-test', name: '通配测试', version: '1.0.0', entry: 'plugin.js',
  cors: [], apis: [], companion: ['*'], settings: [],
});
ok(security.permissionText(wildcardManifest).includes('Native Host：*'), 'permissionText 展示通配 Native Host');
ok(security.manifestWarnings(wildcardManifest).some((line) => line.includes('companion 声明为 *')), 'warnings 提示通配 companion');

const sidecarManifest = security.normalizeManifest({
  schema: 1, id: 'sidecar-test', name: '脚本测试', version: '1.0.0', entry: 'plugin.js',
  cors: ['https://example.com'], apis: ['http'], companion: ['sysinfo'], allowLocalNetwork: true,
  sidecar: { entry: 'sidecar/main.py' }, settings: [],
});
const sidecarText = security.permissionText(sidecarManifest);
ok(sidecarText.includes('Native Host：sysinfo'), 'permissionText 展示 sysinfo');
ok(sidecarText.includes('局域网：允许访问 localhost / 局域网'), 'permissionText 展示局域网访问');
ok(sidecarText.includes('外部脚本：sidecar/main.py'), 'permissionText 保留 sidecar 说明');

console.log('权限快照与更新 diff');
const before = security.permissionsOf({
  cors: ['https://a.example'], apis: ['storage'], companion: ['health'], weapi: [], risk: 'low',
});
const after = security.permissionsOf({
  cors: ['https://a.example', 'https://b.example'],
  apis: ['storage', 'http'],
  companion: ['health', 'shortcuts', 'launch'],
  weapi: [],
  allowLocalNetwork: true,
  sidecar: { entry: 'sidecar/main.py' },
  risk: 'medium',
});
const delta = security.permissionDelta(before, after);
ok(delta.some((line) => line === 'CORS 新增 https://b.example'), 'diff 记录新增 CORS 域');
ok(delta.some((line) => line === 'API 新增 http'), 'diff 记录新增 API');
ok(delta.some((line) => line === 'Native Host 新增 shortcuts、launch'), 'diff 记录新增 Native Host 能力');
ok(delta.some((line) => line.startsWith('新增局域网访问')), 'diff 记录允许局域网访问');
ok(delta.some((line) => line.includes('新增外部脚本 sidecar：sidecar/main.py')), 'diff 记录新增 sidecar');
ok(delta.some((line) => line === '风险等级 low → medium'), 'diff 记录风险等级上升');

const removedDelta = security.permissionDelta(
  security.permissionsOf({ cors: [], apis: [], companion: ['launch', 'sysinfo'], allowLocalNetwork: true, sidecar: { entry: 'a.py' }, risk: 'medium' }),
  security.permissionsOf({ cors: [], apis: [], companion: ['sysinfo'], allowLocalNetwork: false, sidecar: { entry: 'b.py' }, risk: 'low' }),
);
ok(removedDelta.includes('Native Host 移除 launch'), 'diff 记录移除 Native Host 能力');
ok(removedDelta.some((line) => line.startsWith('移除局域网访问')), 'diff 记录移除局域网访问');
ok(removedDelta.some((line) => line.includes('入口变更：a.py → b.py')), 'diff 记录 sidecar 入口变更');

ok(security.permissionDelta(null, after).length === 0, '首次安装不显示权限变化');
ok(security.permissionDelta(before, security.permissionsOf({
  cors: ['https://a.example'], apis: ['storage'], companion: ['health'], risk: 'low',
})).length === 0, '权限未变化时 diff 为空');

console.log(`通过 ${passed} 项`);