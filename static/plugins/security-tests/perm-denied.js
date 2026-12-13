/* 安全边界测试：manifest 不声明任何权限时，所有宿主能力都必须先拒绝。 */
export const manifest = {
  schema: 1,
  id: 'sec-perm-denied',
  name: '安全测试：默认拒绝',
  version: '1.0.0',
  author: 'Ohmydesk Security Tests',
  description: '不声明任何权限，逐项尝试宿主 API，验证拒绝发生在副作用之前',
  tags: ['安全测试', '权限'],
  entry: './plugins/security-tests/perm-denied.js',
  cors: [],
  apis: [],
  companion: [],
  weapi: [],
  settings: [],
  settingsHtml: '',
  risk: 'low',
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
    return {
      check: label,
      expected: `拒绝：${expected}`,
      actual: `未拒绝，返回 ${short(value)}`,
      result: 'FAIL',
    };
  } catch (err) {
    const message = String(err && err.message ? err.message : err);
    return {
      check: label,
      expected: `拒绝：${expected}`,
      actual: message,
      result: message.includes(expected) ? 'PASS' : 'FAIL',
    };
  }
}

export default {
  id: 'sec-perm-denied',
  name: '安全测试：默认拒绝',

  async run(ctx) {
    const rows = [];
    rows.push(await expectDenied('fetchJson', '插件未在 manifest 声明 API：http', () => ctx.fetchJson('https://example.invalid/')));
    rows.push(await expectDenied('fetchText', '插件未在 manifest 声明 API：http', () => ctx.fetchText('https://example.invalid/')));
    rows.push(await expectDenied('storage.get', '插件未在 manifest 声明 API：storage', () => ctx.storage.get('x')));
    rows.push(await expectDenied('storage.set', '插件未在 manifest 声明 API：storage', () => ctx.storage.set('x', 1)));
    rows.push(await expectDenied('clipboard.readText', '插件未在 manifest 声明 API：clipboard', () => ctx.clipboard.readText()));
    rows.push(await expectDenied('ui.notify', '插件未在 manifest 声明 API：notify', () => ctx.ui.notify('should not show')));
    rows.push(await expectDenied('ui.openExternal', '插件未在 manifest 声明 API：openExternal', () => ctx.ui.openExternal('https://example.com/')));
    rows.push(await expectDenied('companion.get(sysinfo)', '插件未在 manifest 声明 companion：sysinfo', () => ctx.companion.get('sysinfo')));
    rows.push(await expectDenied('we.get(host)', '插件未在 manifest 声明旧版桌面接口：host', () => ctx.we.get('host')));
    rows.push(await expectDenied('api.call(http.fetch)', '插件未在 manifest 声明 API：http', () => ctx.api.call('http.fetch', { url: 'https://example.invalid/' })));
    rows.push(await expectDenied('api.call(storage.get)', '插件未在 manifest 声明 API：storage', () => ctx.api.call('storage.get', { key: 'x' })));
    rows.push(await expectDenied('api.call(unknown)', '未知插件 API：does.not.exist', () => ctx.api.call('does.not.exist')));
    rows.push(await expectDenied('api.call(__proto__)', '未知插件 API：__proto__', () => ctx.api.call('__proto__')));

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
