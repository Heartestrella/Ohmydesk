/* 汇率：用 jsDelivr 上的 currency-api，免密钥、支持 CORS。 */
const API = 'https://cdn.jsdelivr.net/npm/@fawazahmed0/currency-api@latest/v1/currencies/';

function fmt(n) {
  if (!Number.isFinite(n)) return '—';
  if (Math.abs(n) >= 100) return n.toFixed(2);
  if (Math.abs(n) >= 1) return n.toFixed(3);
  return n.toFixed(6);
}

/* @ohmydesk-manifest */
export const manifest = {
  "schema": 1,
  "id": "exchange",
  "name": "汇率",
  "version": "1.0.0",
  "author": "wallpaper_ohmydesk",
  "description": "USD / CNY / EUR 等主要货币换算 currency-api 免密钥",
  "tags": [
    "数据与行情",
    "汇率"
  ],
  "entry": "./plugins/exchange.js",
  "cors": [
    "https://cdn.jsdelivr.net"
  ],
  "apis": [
    "http"
  ],
  "companion": [],
  "weapi": [],
  "settings": [
    {
      "key": "base",
      "label": "基准货币",
      "type": "text",
      "default": "USD",
      "placeholder": "USD",
      "hint": "ISO 代码 例如 USD / CNY / EUR"
    },
    {
      "key": "targets",
      "label": "目标货币",
      "type": "text",
      "default": "CNY,JPY,EUR,GBP,HKD",
      "hint": "逗号分隔的 ISO 代码"
    },
    {
      "key": "amount",
      "label": "金额",
      "type": "number",
      "default": 1,
      "hint": "按这个金额换算"
    }
  ],
  "settingsHtml": "",
  "risk": "low"
};

export default {
  id: 'exchange',
  name: '汇率',
  settings: [
    { key: 'base', label: '基准货币', type: 'text', default: 'USD', placeholder: 'USD', hint: 'ISO 代码 例如 USD / CNY / EUR' },
    { key: 'targets', label: '目标货币', type: 'text', default: 'CNY,JPY,EUR,GBP,HKD', hint: '逗号分隔的 ISO 代码' },
    { key: 'amount', label: '金额', type: 'number', default: 1, hint: '按这个金额换算' },
  ],

  async run(ctx) {
    const opt = ctx.options || {};
    const base = String(opt.base || 'USD').trim().toLowerCase();
    const amount = Number(opt.amount) || 1;
    const targets = String(opt.targets || 'CNY,JPY,EUR')
      .split(/[,，\s]+/)
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean)
      .slice(0, 12);
    if (!base || !targets.length) {
      return { view: 'kv', values: [{ label: '汇率', value: '在设置里填基准和目标货币' }] };
    }
    let data;
    try {
      data = await ctx.fetchJson(`${API}${encodeURIComponent(base)}.json`, { timeout: 12000 });
    } catch (err) {
      return { view: 'kv', values: [{ label: base.toUpperCase(), value: '读取失败' }], hint: err.message || String(err) };
    }
    const rates = (data && data[base]) || {};
    const values = targets.map((code) => {
      const rate = Number(rates[code]);
      return {
        label: `${fmt(amount)} ${base.toUpperCase()} → ${code.toUpperCase()}`,
        value: fmt(rate * amount),
        unit: code.toUpperCase(),
      };
    });
    return {
      view: 'kv',
      values,
      hint: `数据日期 ${data?.date || '—'} · 数据源 currency-api`,
    };
  },
};
