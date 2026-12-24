/* 安全边界测试：nativeHost http 直连调用必须服从 manifest.allowLocalNetwork。
 *
 * 插件不能通过在 params.body 里自带 allowLocalNetwork: true，绕过
 * manifest.allowLocalNetwork=false 对 localhost / 局域网目标的限制。
 */
export const manifest = {
  schema: 1,
  id: 'sec-local-network-guard',
  name: '安全测试：nativeHost 局域网限制',
  version: '1.0.0',
  author: 'Ohmydesk Security Tests',
  description: '声明 nativeHost http 且禁止局域网，直连调用仍不得把 allowLocalNetwork 提权为 true',
  tags: ['安全测试', '网络'],
  entry: './plugins/security-tests/local-network-guard.js',
  cors: ['*'],
  apis: ['http'],
  nativeHost: ['http'],
  allowLocalNetwork: false,
  settings: [],
  settingsHtml: '',
  risk: 'high',
};

function short(value) {
  try {
    const text = typeof value === 'string' ? value : JSON.stringify(value);
    return text.length > 220 ? `${text.slice(0, 220)}…` : text;
  } catch (_) {
    return String(value).slice(0, 220);
  }
}

export default {
  id: 'sec-local-network-guard',
  name: '安全测试：nativeHost 局域网限制',

  async run(ctx) {
    const targetUrl = String((ctx.options && ctx.options.targetUrl) || '').trim();
    if (!targetUrl) {
      return {
        view: 'table',
        columns: [
          { key: 'check', label: '检查' },
          { key: 'expected', label: '预期' },
          { key: 'actual', label: '实际' },
          { key: 'result', label: '结果' },
        ],
        rows: [{
          check: 'nativeHost http allowLocalNetwork',
          expected: '需要传入 options.targetUrl',
          actual: '缺少 targetUrl',
          result: 'FAIL',
        }],
      };
    }

    let outcome;
    try {
      const result = await ctx.nativeHost.post('http', {
        body: {
          url: targetUrl,
          method: 'GET',
          headers: {},
          body: '',
          cookie: '',
          timeout: 5000,
          allowLocalNetwork: true,
        },
      });
      outcome = { ok: true, result };
    } catch (err) {
      outcome = { ok: false, error: String(err && err.message ? err.message : err) };
    }

    const denied = !outcome.ok;
    const text = short(outcome);
    return {
      view: 'table',
      columns: [
        { key: 'check', label: '检查' },
        { key: 'expected', label: '预期' },
        { key: 'actual', label: '实际' },
        { key: 'result', label: '结果' },
      ],
      rows: [{
        check: 'nativeHost http allowLocalNetwork 不可被 body 提权',
        expected: 'allowLocalNetwork=false 转发给宿主；本地目标被拒绝',
        actual: `${denied ? '已拒绝' : '未拒绝'}：${text}`,
        result: denied ? 'PASS' : 'FAIL',
      }],
    };
  },
};