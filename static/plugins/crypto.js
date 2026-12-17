/* 加密货币：Coinlore 公共接口，免密钥、支持 CORS。 */
const DEFAULT_IDS = '90,80,48543,2751';

function money(n) {
  if (!Number.isFinite(n)) return '—';
  if (n >= 1000) return n.toLocaleString('en-US', { maximumFractionDigits: 0 });
  if (n >= 1) return n.toFixed(2);
  return n.toFixed(6);
}

/* @ohmydesk-manifest */
export const manifest = {
  "schema": 1,
  "id": "crypto",
  "name": "加密货币",
  "version": "1.0.0",
  "author": "wallpaper_ohmydesk",
  "description": "BTC / ETH / SOL / LINK 价格、24h 涨跌和市值 Coinlore 免密钥",
  "tags": [
    "数据与行情",
    "加密货币"
  ],
  "entry": "./plugins/crypto.js",
  "cors": [
    "https://api.coinlore.net"
  ],
  "apis": [
    "http"
  ],
  "companion": [],
  "weapi": [],
  "settings": [
    {
      "key": "ids",
      "label": "币种 ID",
      "type": "text",
      "default": "90,80,48543,2751",
      "hint": "Coinlore ID 逗号分隔；默认 BTC / ETH / SOL / LINK"
    },
    {
      "key": "limit",
      "label": "最多显示",
      "type": "number",
      "default": 3
    }
  ],
  "settingsHtml": "",
  "risk": "low"
};

export default {
  id: 'crypto',
  name: '加密货币',
  settings: [
    { key: 'ids', label: '币种 ID', type: 'text', default: DEFAULT_IDS, hint: 'Coinlore ID 逗号分隔；默认 BTC / ETH / SOL / LINK' },
    { key: 'limit', label: '最多显示', type: 'number', default: 3 },
  ],

  async run(ctx) {
    const opt = ctx.options || {};
    const ids = String(opt.ids || DEFAULT_IDS)
      .split(/[,，\s]+/)
      .map((s) => s.trim())
      .filter((s) => /^\d+$/.test(s))
      .slice(0, 12);
    const limit = Math.max(1, Math.min(12, Number(opt.limit) || 4));
    if (!ids.length) {
      return { view: 'kv', values: [{ label: '加密货币', value: '在设置里填 Coinlore 币种 ID' }] };
    }
    let data;
    try {
      data = await ctx.fetchJson(`https://api.coinlore.net/api/ticker/?id=${ids.join(',')}`, { timeout: 12000 });
    } catch (err) {
      return { view: 'kv', values: [{ label: '加密货币', value: '读取失败' }], hint: err.message || String(err) };
    }
    const rows = (Array.isArray(data) ? data : []).slice(0, limit).map((coin) => {
      const change = Number(coin.percent_change_24h);
      return {
        symbol: `${coin.symbol || '—'} · ${coin.name || ''}`,
        price: `$${money(Number(coin.price_usd))}`,
        change: Number.isFinite(change) ? `${change >= 0 ? '+' : ''}${change.toFixed(2)}%` : '—',
        cap: `$${money(Number(coin.market_cap_usd))}`,
      };
    });
    if (!rows.length) return { view: 'table', columns: [], rows: [], hint: '接口没有返回币种数据' };
    return {
      view: 'table',
      columns: [
        { key: 'symbol', label: '币种' },
        { key: 'price', label: '价格 USD' },
        { key: 'change', label: '24h' },
        { key: 'cap', label: '市值' },
      ],
      rows,
      hint: 'Coinlore · 价格与 24h 涨跌',
    };
  },
};
