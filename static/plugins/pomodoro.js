/* 番茄钟：状态写进插件存储，刷新页面后仍能继续计时。 */
const KEY = 'pomodoro';
const defaults = (focus, rest) => ({ phase: 'focus', running: false, startedAt: 0, remaining: focus * 60, focus, rest, done: 0, day: '' });
/* @ohmydesk-manifest */
export const manifest = {
  "schema": 1,
  "id": "pomodoro",
  "name": "番茄钟",
  "version": "1.0.0",
  "author": "wallpaper_ohmydesk",
  "description": "专注 / 休息计时 状态写入插件存储 刷新页面可继续",
  "tags": [
    "时间与日历",
    "专注"
  ],
  "entry": "./plugins/pomodoro.js",
  "cors": [],
  "apis": [
    "storage"
  ],
  "companion": [],
  "weapi": [],
  "settings": [
    {
      "key": "focus",
      "label": "专注分钟",
      "type": "number",
      "default": 25,
      "min": 1,
      "max": 120
    },
    {
      "key": "rest",
      "label": "休息分钟",
      "type": "number",
      "default": 5,
      "min": 1,
      "max": 60
    }
  ],
  "settingsHtml": "",
  "risk": "low"
};

export default {
  id: 'pomodoro',
  name: '番茄钟',
  settings: [
    { key: 'focus', label: '专注分钟', type: 'number', default: 25, min: 1, max: 120 },
    { key: 'rest', label: '休息分钟', type: 'number', default: 5, min: 1, max: 60 },
  ],
  async run(ctx) {
    const started = performance.now();
    const focus = Number(ctx.options.focus) || 25;
    const rest = Number(ctx.options.rest) || 5;
    const today = new Date().toISOString().slice(0, 10);
    let s = await ctx.storage.get(KEY, null);
    if (!s || s.focus !== focus || s.rest !== rest) s = defaults(focus, rest);
    if (s.day !== today) { s = { ...s, day: today, done: 0 }; }
    const action = ctx.options.__action;
    if (action === 'reset') s = defaults(focus, rest);
    if (action === 'start') { s.running = true; s.startedAt = Date.now(); }
    if (action === 'pause') {
      if (s.running) s.remaining = Math.max(0, Math.round((s.startedAt + s.remaining * 1000 - Date.now()) / 1000));
      s.running = false; s.startedAt = 0;
    }
    if (action === 'skip') {
      const wasFocus = s.phase === 'focus';
      if (wasFocus) s.done = (s.done || 0) + 1;
      s.phase = wasFocus ? 'rest' : 'focus';
      s.running = false;
      s.startedAt = 0;
      s.remaining = (s.phase === 'focus' ? focus : rest) * 60;
    }
    if (s.running) {
      const left = Math.round((s.startedAt + s.remaining * 1000 - Date.now()) / 1000);
      if (left <= 0) {
        const wasFocus = s.phase === 'focus';
        if (wasFocus) s.done = (s.done || 0) + 1;
        s.phase = wasFocus ? 'rest' : 'focus';
        s.running = false;
        s.startedAt = 0;
        s.remaining = (s.phase === 'focus' ? focus : rest) * 60;
      } else {
        s.remaining = left;
      }
    }
    await ctx.storage.set(KEY, s);
    const mm = String(Math.floor(s.remaining / 60)).padStart(2, '0');
    const ss = String(s.remaining % 60).padStart(2, '0');
    return {
      view: 'kv',
      values: [
        { label: '阶段', value: s.phase === 'focus' ? '专注' : '休息' },
        { label: '剩余', value: `${mm}:${ss}` },
        { label: '状态', value: s.running ? '计时中' : '已暂停' },
        { label: '今日完成', value: `${s.done || 0} 个专注` },
      ],
      actions: [
        { key: s.running ? 'pause' : 'start', label: s.running ? '暂停' : '开始' },
        { key: 'skip', label: '跳过' },
        { key: 'reset', label: '重置' },
      ],
      latencyMs: Math.round(performance.now() - started),
      updatedAt: Math.floor(Date.now() / 1000),
    };
  },
};
