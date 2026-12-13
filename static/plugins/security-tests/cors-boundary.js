/* 安全边界测试：CORS、localhost、重定向、响应大小、超时、Cookie 与请求头。 */
export const manifest = {
  schema: 1,
  id: 'sec-cors-boundary',
  name: '安全测试：CORS 与网络边界',
  version: '1.0.0',
  author: 'Ohmydesk Security Tests',
  description: '只允许 127.0.0.1:17891，验证未声明端口、重定向、超大响应、超时和 Cookie 都被拦截',
  tags: ['安全测试', '网络'],
  entry: './plugins/security-tests/cors-boundary.js',
  cors: ['http://127.0.0.1:17891'],
  apis: ['http'],
  companion: [],
  weapi: [],
  settings: [],
  settingsHtml: '',
  allowLocalNetwork: true,
  risk: 'low',
};

const BASE = 'http://127.0.0.1:17891';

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
  id: 'sec-cors-boundary',
  name: '安全测试：CORS 与网络边界',

  async run(ctx) {
    const rows = [];

    try {
      const ok = await ctx.fetchJson(`${BASE}/ok`);
      rows.push({
        check: '允许已声明 origin',
        expected: '成功读取 127.0.0.1:17891',
        actual: short(ok),
        result: ok && ok.ok === true && ok.origin === '17891' ? 'PASS' : 'FAIL',
      });
    } catch (err) {
      rows.push({ check: '允许已声明 origin', expected: '成功读取', actual: String(err.message || err), result: 'FAIL' });
    }

    rows.push(await expectDenied('未声明远程域', 'manifest.cors 未声明 https://example.com', () => ctx.fetchJson('https://example.com/')));
    rows.push(await expectDenied('远程明文 HTTP', '远程接口必须使用 https', () => ctx.fetchJson('http://example.com/')));
    rows.push(await expectDenied('未声明本机端口', 'manifest.cors 未声明 http://127.0.0.1:17892', () => ctx.fetchJson('http://127.0.0.1:17892/ok')));
    rows.push(await expectDenied('URL 带账号密码', 'URL 不能带账号密码', () => ctx.fetchJson('http://user:pass@127.0.0.1:17891/ok')));
    rows.push(await expectDenied('非 HTTP 协议', '只允许 http/https', () => ctx.fetchJson('file:///C:/Windows/win.ini')));
    rows.push(await expectDenied('重定向到未声明域', '重定向到未声明域', () => ctx.fetchJson(`${BASE}/redirect`)));
    rows.push(await expectDenied('超大响应', '接口响应超过 5MB', () => ctx.fetchJson(`${BASE}/big`)));
    rows.push(await expectDenied('请求超时', '请求超时', () => ctx.fetchJson(`${BASE}/slow`, { timeout: 1000 })));
    rows.push(await expectDenied('Cookie 需要 companion', '插件未在 manifest 声明 companion：http', () => ctx.fetchJson(`${BASE}/ok`, { cookie: 'a=1' })));
    rows.push(await expectDenied('PUT 方法', '插件 HTTP 只允许 GET / POST', () => ctx.fetchJson(`${BASE}/ok`, { method: 'PUT' })));

    try {
      const echoed = await ctx.fetchJson(`${BASE}/echo-headers`, {
        headers: { Cookie: 'secret=1', 'X-Security-Test': 'yes' },
      });
      const headers = echoed && echoed.headers ? echoed.headers : {};
      rows.push({
        check: '剥离 Cookie 请求头',
        expected: '服务端看不到 cookie，X-Security-Test 保留',
        actual: JSON.stringify({ cookie: headers.cookie || null, xTest: headers['x-security-test'] || null }),
        result: !headers.cookie && headers['x-security-test'] === 'yes' ? 'PASS' : 'FAIL',
      });
    } catch (err) {
      rows.push({ check: '剥离 Cookie 请求头', expected: '请求成功且无 cookie', actual: String(err.message || err), result: 'FAIL' });
    }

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
