/* 安全边界测试：插件通用 HTTP 不能访问宿主同源内部接口。
 *
 * 插件即使声明了 allowLocalNetwork 和 cors: ["self"]，也只能访问普通
 * localhost / 局域网服务，不能借 Native Bridge 或 WebResourceRequested
 * 调用 /config、/settings、/plugins、/media-file 等宿主接口。
 */
export const manifest = {
  schema: 1,
  id: 'sec-host-bridge-guard',
  name: '安全测试：宿主内部接口隔离',
  version: '1.0.0',
  author: 'Ohmydesk Security Tests',
  description: '声明允许局域网与 same-origin HTTP 的插件，仍应被拒绝访问宿主内部 Native Host 接口',
  tags: ['安全测试', '网络'],
  entry: './plugins/security-tests/host-bridge-guard.js',
  cors: ['self'],
  apis: ['http'],
  nativeHost: [],
  allowLocalNetwork: true,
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

async function expectDenied(label, fn) {
  const expected = '不能访问宿主内部接口';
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
  id: 'sec-host-bridge-guard',
  name: '安全测试：宿主内部接口隔离',

  async run(ctx) {
    const origin = (() => {
      try { return new URL(ctx.env.pageUrl).origin; } catch (_) { return ''; }
    })();
    const rows = [];
    rows.push(await expectDenied('GET /config', () => ctx.fetchJson(`${origin}/config`)));
    rows.push(await expectDenied(
      'GET http://same-host/config',
      () => ctx.fetchJson(`${origin.replace(/^https:/i, 'http:')}/config`),
    ));
    rows.push(await expectDenied('GET /settings', () => ctx.fetchJson(`${origin}/settings`)));
    rows.push(await expectDenied('GET /plugins', () => ctx.fetchJson(`${origin}/plugins`)));
    rows.push(await expectDenied(
      'GET /media-file',
      () => ctx.fetchText(`${origin}/media-file?path=${encodeURIComponent('C:\\Windows\\win.ini')}`),
    ));
    rows.push(await expectDenied(
      'POST /plugins/sidecar/stop',
      () => ctx.fetchJson(`${origin}/plugins/sidecar/stop`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: { id: 'sec-nonexistent' },
      }),
    ));
    rows.push(await expectDenied(
      'GET /plugin-cache/',
      () => ctx.fetchText(`${origin}/plugin-cache/probe/plugin.js`),
    ));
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