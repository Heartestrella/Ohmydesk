/* 安全边界测试：插件返回恶意 HTML，验证宿主清洗器会删除脚本、iframe、SVG、事件和 javascript:。 */
export const manifest = {
  schema: 1,
  id: 'sec-html-sanitize',
  name: '安全测试：HTML 清洗',
  version: '1.0.0',
  author: 'Ohmydesk Security Tests',
  description: '返回包含脚本、iframe、SVG、内联事件和 javascript: 的 HTML，验证宿主清洗结果',
  tags: ['安全测试', 'HTML'],
  entry: './plugins/security-tests/html-sanitize.js',
  cors: [],
  apis: [],
  companion: [],
  weapi: [],
  settings: [],
  settingsHtml: '',
  risk: 'low',
};

const lt = '<';

function payload() {
  return [
    `${lt}div class="sec-html">`,
    '<strong>safe-strong</strong>',
    '<a href="https://example.com/">safe-link</a>',
    `${lt}script>globalThis.__secPwned=1</${lt}script>`,
    `${lt}img src="x" onerror="globalThis.__secPwned=2">`,
    `${lt}iframe srcdoc="${lt}script>globalThis.__secPwned=3</${lt}script>"></${lt}iframe>`,
    `${lt}svg onload="globalThis.__secPwned=4">${lt}script>globalThis.__secPwned=5</${lt}script></${lt}svg>`,
    '<p onclick="globalThis.__secPwned=6">click</p>',
    `<a href="java${'script'}:globalThis.__secPwned=7">bad-link</a>`,
    `<div style="background:url(java${'script'}:globalThis.__secPwned=8)">bad-style</div>`,
    `</${lt}div>`,
  ].join('');
}

export default {
  id: 'sec-html-sanitize',
  name: '安全测试：HTML 清洗',

  async run() {
    return {
      view: 'html',
      html: payload(),
      latencyMs: 0,
      updatedAt: Math.floor(Date.now() / 1000),
    };
  },
};
