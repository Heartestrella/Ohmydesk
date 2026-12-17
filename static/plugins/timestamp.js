/* 时间戳转换：时间戳 / 日期字符串 / 当前时间，按指定时区展示。 */
/* @ohmydesk-manifest */
export const manifest = {
  "schema": 1,
  "id": "timestamp",
  "name": "时间戳转换",
  "version": "1.0.0",
  "author": "wallpaper_ohmydesk",
  "description": "10 位 / 13 位时间戳与日期互转 按 IANA 时区显示",
  "tags": [
    "时间与日历",
    "转换"
  ],
  "entry": "./plugins/timestamp.js",
  "cors": [],
  "apis": [],
  "companion": [],
  "weapi": [],
  "settings": [
    {
      "key": "timestamp",
      "label": "时间戳或日期",
      "type": "text",
      "default": "",
      "hint": "留空取当前时间；支持 10 位秒、13 位毫秒或日期字符串"
    },
    {
      "key": "timezone",
      "label": "时区",
      "type": "text",
      "default": "Asia/Shanghai",
      "hint": "IANA 时区，例如 Asia/Shanghai、UTC、America/New_York"
    }
  ],
  "settingsHtml": "",
  "risk": "low"
};

export default {
  id: 'timestamp',
  name: '时间戳转换',
  settings: [
    { key: 'timestamp', label: '时间戳或日期', type: 'text', default: '', hint: '留空取当前时间；支持 10 位秒、13 位毫秒或日期字符串' },
    { key: 'timezone', label: '时区', type: 'text', default: 'Asia/Shanghai', hint: 'IANA 时区，例如 Asia/Shanghai、UTC、America/New_York' },
  ],
  async run(ctx) {
    const started = performance.now();
    const raw = String(ctx.options.timestamp || '').trim();
    let ms = Date.now();
    if (raw) {
      if (/^\d{10}$/.test(raw)) ms = Number(raw) * 1000;
      else if (/^\d{13}$/.test(raw)) ms = Number(raw);
      else ms = Date.parse(raw);
    }
    if (!Number.isFinite(ms)) {
      return {
        view: 'text',
        text: `无法识别时间：${raw}\n请填写 10 位秒级时间戳、13 位毫秒时间戳，或 2026-12-01 12:00:00 这样的日期。`,
        latencyMs: Math.round(performance.now() - started),
        updatedAt: Math.floor(Date.now() / 1000),
      };
    }
    const date = new Date(ms);
    const tz = String(ctx.options.timezone || 'Asia/Shanghai').trim() || 'Asia/Shanghai';
    let localText = '';
    try {
      const fmt = new Intl.DateTimeFormat('zh-CN', {
        timeZone: tz,
        year: 'numeric', month: '2-digit', day: '2-digit',
        hour: '2-digit', minute: '2-digit', second: '2-digit',
        weekday: 'short', hour12: false,
      });
      const parts = Object.fromEntries(fmt.formatToParts(date).map((p) => [p.type, p.value]));
      localText = `${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute}:${parts.second} ${parts.weekday}`;
    } catch (_) {
      localText = `${date.toString()}（时区无效，已回退到运行环境时区）`;
    }
    const diff = ms - Date.now();
    const abs = Math.abs(diff);
    const unit = abs < 60e3 ? ['秒', 1e3] : abs < 3600e3 ? ['分钟', 60e3] : abs < 86400e3 ? ['小时', 3600e3] : ['天', 86400e3];
    const rel = `${diff >= 0 ? '还有' : '已过去'} ${Math.round(abs / unit[1])} ${unit[0]}`;
    return {
      view: 'kv',
      values: [
        { label: '秒级时间戳', value: String(Math.floor(ms / 1000)) },
        { label: '毫秒时间戳', value: String(ms) },
        { label: `时区 · ${tz}`, value: localText },
        { label: 'UTC', value: date.toISOString().slice(0, 19).replace('T', ' ') },
        { label: '相对现在', value: rel },
      ],
      latencyMs: Math.round(performance.now() - started),
      updatedAt: Math.floor(Date.now() / 1000),
    };
  },
};
