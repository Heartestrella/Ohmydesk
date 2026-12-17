/* 世界时钟：按 IANA 时区列出当地时间，纯 Intl，无网络请求。 */
/* @ohmydesk-manifest */
export const manifest = {
  "schema": 1,
  "id": "worldclock",
  "name": "世界时钟",
  "version": "1.0.0",
  "author": "wallpaper_ohmydesk",
  "description": "按 IANA 时区显示当地时间 支持自定义时区列表",
  "tags": [
    "时间与日历",
    "时钟"
  ],
  "entry": "./plugins/worldclock.js",
  "cors": [],
  "apis": [],
  "companion": [],
  "weapi": [],
  "settings": [
    {
      "key": "zones",
      "label": "时区列表",
      "type": "textarea",
      "default": "Asia/Shanghai,Asia/Tokyo,Europe/London,America/New_York",
      "hint": "用逗号或换行分隔 IANA 时区 例如 Asia/Shanghai"
    }
  ],
  "settingsHtml": "",
  "risk": "low"
};

export default {
  id: 'worldclock',
  name: '世界时钟',
  settings: [
    { key: 'zones', label: '时区列表', type: 'textarea', default: 'Asia/Shanghai,Asia/Tokyo,Europe/London,America/New_York', hint: '用逗号或换行分隔 IANA 时区 例如 Asia/Shanghai' },
  ],
  async run(ctx) {
    const started = performance.now();
    const raw = String(ctx.options.zones || 'Asia/Shanghai,Asia/Tokyo,Europe/London,America/New_York');
    const zones = raw.split(/[\n,，]+/).map((x) => x.trim()).filter(Boolean).slice(0, 8);
    const now = new Date(ctx.env.now || Date.now());
    const items = [];
    for (const zone of zones) {
      try {
        const time = new Intl.DateTimeFormat('zh-CN', {
          timeZone: zone, hour: '2-digit', minute: '2-digit', hour12: false,
        }).format(now);
        const date = new Intl.DateTimeFormat('zh-CN', {
          timeZone: zone, month: '2-digit', day: '2-digit', weekday: 'short',
        }).format(now);
        items.push({ title: `${time}  ${zone.split('/').pop().replace(/_/g, ' ')}`, meta: `${date} · ${zone}` });
      } catch (_) {
        items.push({ title: '无效时区', meta: zone });
      }
    }
    return {
      view: 'list',
      items,
      latencyMs: Math.round(performance.now() - started),
      updatedAt: Math.floor(Date.now() / 1000),
    };
  },
};
