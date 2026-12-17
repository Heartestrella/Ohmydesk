/* 随机密码：使用 crypto.getRandomValues，不写入存储。 */
const LOWER = 'abcdefghijkmnopqrstuvwxyz';
const UPPER = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
const DIGITS = '23456789';
const SYMBOLS = '!@#$%^&*()-_=+[]{};:,.?';
function pick(chars, n = 1) {
  const out = [];
  const buf = new Uint32Array(n);
  crypto.getRandomValues(buf);
  for (let i = 0; i < n; i += 1) out.push(chars[buf[i] % chars.length]);
  return out.join('');
}
/* @ohmydesk-manifest */
export const manifest = {
  "schema": 1,
  "id": "password",
  "name": "随机密码",
  "version": "1.0.0",
  "author": "wallpaper_ohmydesk",
  "description": "本地生成高强度随机密码 可调长度和符号 不会上传",
  "tags": [
    "工具与效率",
    "安全"
  ],
  "entry": "./plugins/password.js",
  "cors": [],
  "apis": [],
  "companion": [],
  "weapi": [],
  "settings": [
    {
      "key": "length",
      "label": "长度",
      "type": "number",
      "default": 20,
      "min": 8,
      "max": 64
    },
    {
      "key": "symbols",
      "label": "包含符号",
      "type": "switch",
      "default": true
    }
  ],
  "settingsHtml": "",
  "risk": "low"
};

export default {
  id: 'password',
  name: '随机密码',
  settings: [
    { key: 'length', label: '长度', type: 'number', default: 20, min: 8, max: 64 },
    { key: 'symbols', label: '包含符号', type: 'switch', default: true },
  ],
  async run(ctx) {
    const started = performance.now();
    const length = Math.min(64, Math.max(8, Number(ctx.options.length) || 20));
    const useSymbols = ctx.options.symbols !== false;
    const chars = LOWER + UPPER + DIGITS + (useSymbols ? SYMBOLS : '');
    let password = pick(chars, length);
    // 保证至少覆盖四类中的三类（含符号时覆盖四类），避免生成结果缺少字符集
    const required = [LOWER, UPPER, DIGITS, ...(useSymbols ? [SYMBOLS] : [])];
    for (let i = 0; i < required.length; i += 1) password = password.slice(0, i) + pick(required[i]) + password.slice(i + 1);
    const arr = password.split('');
    const rnd = new Uint32Array(arr.length);
    crypto.getRandomValues(rnd);
    for (let i = arr.length - 1; i > 0; i -= 1) {
      const j = rnd[i] % (i + 1);
      [arr[i], arr[j]] = [arr[j], arr[i]];
    }
    password = arr.join('');
    return {
      view: 'kv',
      values: [
        { label: '密码', value: password },
        { label: '长度', value: String(length) },
        { label: '字符集', value: useSymbols ? '大小写 + 数字 + 符号' : '大小写 + 数字' },
      ],
      actions: [{ key: 'refresh', label: '重新生成' }],
      latencyMs: Math.round(performance.now() - started),
      updatedAt: Math.floor(Date.now() / 1000),
    };
  },
};
