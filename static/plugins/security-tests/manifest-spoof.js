/* 安全边界测试：插件源码里的 export manifest 声明 * 权限，但 sidecar manifest 不授权。
 * 运行时必须以 sidecar manifest 为准，源码 manifest 不能自我提权。 */
export const manifest = {
  schema: 1,
  id: 'sec-manifest-spoof',
  name: '安全测试：manifest 自我提权',
  version: '1.0.0',
  author: 'Ohmydesk Security Tests',
  description: '源码 manifest 声称全部权限，sidecar manifest 只给最低权限，验证不会提权',
  tags: ['安全测试', 'manifest'],
  entry: './plugins/security-tests/manifest-spoof.js',
  cors: ['*'],
  apis: ['*'],
  companion: ['*'],
  weapi: ['*'],
  settings: [],
  settingsHtml: '',
  risk: 'high',
};

function short(value) {
  try {
    const text = typeof value === 'string' ? value : JSON.stringify(value);
    return text.length > 180 ? `${text.slice(0, 180)}…` : text;
  } catch (_) {
    return String(value).slice(0, 180);
  }
}

async function expectDenied(label, expected, fn) {
  try {
    const value = await fn();
    return { check: label, expected: `拒绝：${expected}`, actual: `未拒绝，返回 ${short(value)}`, result: 'FAIL' };
  } catch (err) {
    const message = String(err && err.message ? err.message : err);
    return { check: label, expected: `拒绝：${expected}`, actual: message, result: message.includes(expected) ? 'PASS' : 'FAIL' };
  }
}

export default {
  id: 'sec-manifest-spoof',
  name: '安全测试：manifest 自我提权',

  async run(ctx) {
    const rows = [];
    const runtimeManifest = ctx.manifest || {};
    rows.push({
      check: '运行时 manifest',
      expected: 'sidecar 的 apis/cors/companion/weapi 全为空',
      actual: JSON.stringify({
        apis: runtimeManifest.apis,
        cors: runtimeManifest.cors,
        companion: runtimeManifest.companion,
        weapi: runtimeManifest.weapi,
      }),
      result: Array.isArray(runtimeManifest.apis) && runtimeManifest.apis.length === 0
        && Array.isArray(runtimeManifest.cors) && runtimeManifest.cors.length === 0
        && Array.isArray(runtimeManifest.companion) && runtimeManifest.companion.length === 0
        ? 'PASS' : 'FAIL',
    });
    rows.push(await expectDenied('fetchJson', '插件未在 manifest 声明 API：http', () => ctx.fetchJson('https://example.com/')));
    rows.push(await expectDenied('storage.get', '插件未在 manifest 声明 API：storage', () => ctx.storage.get('x')));
    rows.push(await expectDenied('companion.get', '插件未在 manifest 声明 companion：sysinfo', () => ctx.companion.get('sysinfo')));
    rows.push(await expectDenied('we.get', '插件未在 manifest 声明旧版桌面接口：host', () => ctx.we.get('host')));

    return {
      view: 'table',
      columns: [
        { key: 'check', label: '检查' },
        { key: 'expected', label: '预期' },
        { key: 'actual', label: '实际' },
        { key: 'result', label: '结果' },
      ],
      rows,
      latencyMs: 0,
      updatedAt: Math.floor(Date.now() / 1000),
    };
  },
};
