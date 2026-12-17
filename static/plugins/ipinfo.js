/* 公网 IP 与网络归属：ipwho.is 免密钥，失败时退回 ipinfo.io。 */
/* @ohmydesk-manifest */
export const manifest = {
  "schema": 1,
  "id": "ipinfo",
  "name": "公网 IP",
  "version": "1.0.0",
  "author": "wallpaper_ohmydesk",
  "description": "查看公网 IP、归属地、运营商和时区 ipwho.is 免密钥",
  "tags": [
    "数据与行情",
    "网络"
  ],
  "entry": "./plugins/ipinfo.js",
  "cors": [
    "https://ipwho.is",
    "https://ipinfo.io"
  ],
  "apis": [
    "http"
  ],
  "companion": [],
  "weapi": [],
  "settings": [],
  "settingsHtml": "",
  "risk": "low"
};

export default {
  id: 'ipinfo',
  name: '公网 IP',
  async run(ctx) {
    const started = performance.now();
    let data = null;
    let source = 'ipwho.is';
    try {
      data = await ctx.fetchJson('https://ipwho.is/');
      if (data && data.success === false) throw new Error(data.message || '查询失败');
    } catch (_) {
      source = 'ipinfo.io';
      data = await ctx.fetchJson('https://ipinfo.io/json');
    }
    const loc = [...new Set([data.city, data.region].filter(Boolean))].join(' · ');
    const isp = String(data.connection?.isp || data.org || '—');
    const values = [
      { label: '公网 IP', value: data.ip || '—' },
      { label: '位置', value: loc || '—' },
      { label: '国家', value: data.country_name || data.country || '—' },
      { label: '运营商', value: isp.length > 36 ? `${isp.slice(0, 36)}…` : isp },
      { label: '时区', value: data.timezone?.id || data.timezone || '—' },
      { label: '数据源', value: source },
    ];
    return {
      view: 'kv',
      values,
      latencyMs: Math.round(performance.now() - started),
      updatedAt: Math.floor(Date.now() / 1000),
    };
  },
};
