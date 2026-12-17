/* 节假日：Nager.Date 公共假日，按当前年份显示接下来的节日。 */
function dateOf(s) { return new Date(`${s}T00:00:00`); }
/* @ohmydesk-manifest */
export const manifest = {
  "schema": 1,
  "id": "holidays",
  "name": "公共假期",
  "version": "1.0.0",
  "author": "wallpaper_ohmydesk",
  "description": "Nager.Date 公共假日 显示接下来的节日和倒计时",
  "tags": [
    "时间与日历",
    "假期"
  ],
  "entry": "./plugins/holidays.js",
  "cors": [
    "https://date.nager.at"
  ],
  "apis": [
    "http"
  ],
  "companion": [],
  "weapi": [],
  "settings": [
    {
      "key": "country",
      "label": "国家代码",
      "type": "text",
      "default": "CN",
      "hint": "ISO 两位代码 例如 CN / JP / US"
    },
    {
      "key": "limit",
      "label": "条数",
      "type": "number",
      "default": 6,
      "min": 1,
      "max": 12
    }
  ],
  "settingsHtml": "",
  "risk": "low"
};

export default {
  id: 'holidays',
  name: '公共假期',
  settings: [
    { key: 'country', label: '国家代码', type: 'text', default: 'CN', hint: 'ISO 两位代码 例如 CN / JP / US' },
    { key: 'limit', label: '条数', type: 'number', default: 6, min: 1, max: 12 },
  ],
  async run(ctx) {
    const started = performance.now();
    const country = String(ctx.options.country || 'CN').toUpperCase().slice(0, 2);
    const limit = Math.min(12, Math.max(1, Number(ctx.options.limit) || 6));
    const now = new Date(ctx.env.now || Date.now());
    const year = now.getFullYear();
    const years = [year, year + 1];
    const all = [];
    for (const y of years) {
      const rows = await ctx.fetchJson(`https://date.nager.at/api/v3/PublicHolidays/${y}/${encodeURIComponent(country)}`);
      if (Array.isArray(rows)) all.push(...rows);
    }
    const upcoming = all
      .filter((h) => h && h.date && dateOf(h.date) >= new Date(now.getFullYear(), now.getMonth(), now.getDate()))
      .sort((a, b) => a.date.localeCompare(b.date))
      .slice(0, limit)
      .map((h) => {
        const d = dateOf(h.date);
        const days = Math.ceil((d - new Date(now.getFullYear(), now.getMonth(), now.getDate())) / 86400000);
        return {
          title: h.localName || h.name,
          meta: `${h.date} · ${days === 0 ? '今天' : days > 0 ? `${days} 天后` : ''}${h.name && h.name !== h.localName ? ` · ${h.name}` : ''}`,
        };
      });
    return {
      view: 'list',
      items: upcoming,
      hint: upcoming.length ? '' : '没有找到接下来的公共假期',
      latencyMs: Math.round(performance.now() - started),
      updatedAt: Math.floor(Date.now() / 1000),
    };
  },
};
