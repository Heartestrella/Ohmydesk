/* 日程表：组件设置里维护日程，卡片按「列表 / 月历」展示。
 *
 * 日期统一用 YYYY-MM-DD 字符串，换算走 UTC，避免 Worker 时区和夏令时干扰；
 * 「今天」由 ctx.env.timezone 推导。完成状态和顺延日期写进插件存储，
 * 按单次发生（日程 + 发生日期）记录，重复日程的每次发生互不影响。
 */
const KEY = 'schedule.v1';
const MAX_ROWS = 120;
const MAX_DONE = 300;
const MAX_MOVED = 120;
const DAY_MS = 86400000;
const WEEK_CN = ['日', '一', '二', '三', '四', '五', '六'];
const REPEAT_LABEL = { daily: '每天', weekly: '每周', monthly: '每月' };

const pad = (n) => String(n).padStart(2, '0');

function esc(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function clamp(value, min, max) {
  const n = Number(value);
  if (!Number.isFinite(n)) return min;
  return Math.min(max, Math.max(min, n));
}

/* ---------- 时间 ---------- */

function hourNow(ctx) {
  const raw = ctx && ctx.env && ctx.env.now;
  const date = raw ? new Date(raw) : new Date();
  return Number.isNaN(date.getTime()) ? new Date() : date;
}

function timezoneOf(ctx) {
  const tz = ctx && ctx.env && ctx.env.timezone;
  return tz && tz !== '—' ? tz : 'Asia/Shanghai';
}

function localNow(ctx) {
  const date = hourNow(ctx);
  try {
    const fmt = new Intl.DateTimeFormat('en-US', {
      timeZone: timezoneOf(ctx),
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    });
    const parts = {};
    for (const part of fmt.formatToParts(date)) parts[part.type] = part.value;
    const hour = parts.hour === '24' ? '00' : parts.hour;
    return { today: `${parts.year}-${parts.month}-${parts.day}`, hm: `${hour}:${parts.minute}` };
  } catch (_) {
    return {
      today: `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`,
      hm: `${pad(date.getHours())}:${pad(date.getMinutes())}`,
    };
  }
}

function keyToMs(key) {
  const [y, m, d] = String(key).split('-').map(Number);
  return Date.UTC(y, m - 1, d);
}

function msToKey(ms) {
  const date = new Date(ms);
  return `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}`;
}

function addDays(key, days) {
  return msToKey(keyToMs(key) + days * DAY_MS);
}

function weekday(key) {
  return new Date(keyToMs(key)).getUTCDay();
}

function diffDays(a, b) {
  return Math.round((keyToMs(a) - keyToMs(b)) / DAY_MS);
}

function validKey(key) {
  const text = String(key || '');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return false;
  const [y, m, d] = text.split('-').map(Number);
  const date = new Date(Date.UTC(y, m - 1, d));
  return date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d;
}

function monthEndKey(ym) {
  const [y, m] = ym.split('-').map(Number);
  const date = new Date(Date.UTC(y, m, 0));
  return `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}`;
}

function shiftMonth(ym, delta) {
  const [y, m] = ym.split('-').map(Number);
  const date = new Date(Date.UTC(y, m - 1 + delta, 1));
  return `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}`;
}

/* ---------- 解析 ---------- */

function parseDate(raw, today) {
  const text = String(raw == null ? '' : raw).trim().replace(/\s+/g, '');
  if (!text) return '';
  const aliases = { 今天: 0, 今日: 0, 明天: 1, 明日: 1, 后天: 2, 大后天: 3, 昨天: -1, 前天: -2 };
  if (aliases[text] !== undefined) return addDays(today, aliases[text]);
  let m = text.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/);
  if (m) {
    const key = `${m[1]}-${pad(m[2])}-${pad(m[3])}`;
    return validKey(key) ? key : '';
  }
  m = text.match(/^(\d{1,2})[-/.](\d{1,2})$/);
  if (m) {
    const year = Number(today.slice(0, 4));
    let key = `${year}-${pad(m[1])}-${pad(m[2])}`;
    if (!validKey(key)) return '';
    // 已经过去半年以上的「月-日」按明年算，避免 12 月写 01-01 落到今年。
    if (diffDays(key, today) < -180) key = `${year + 1}-${pad(m[1])}-${pad(m[2])}`;
    return validKey(key) ? key : '';
  }
  m = text.match(/^(\d{1,2})月(\d{1,2})[日号]?$/);
  if (m) {
    const year = Number(today.slice(0, 4));
    const key = `${year}-${pad(m[1])}-${pad(m[2])}`;
    return validKey(key) ? key : '';
  }
  return '';
}

function parseTime(raw) {
  const text = String(raw == null ? '' : raw).trim();
  if (!text) return '';
  let m = text.match(/^(\d{1,2})[:：](\d{1,2})$/);
  if (!m) m = text.match(/^(\d{1,2})\s*[点时]$/);
  if (!m) m = text.match(/^(\d{1,2})$/);
  if (!m) return '';
  const hour = Number(m[1]);
  const minute = Number(m[2] == null ? 0 : m[2]);
  if (hour > 23 || minute > 59) return '';
  return `${pad(hour)}:${pad(minute)}`;
}

function parseRepeat(raw) {
  const text = String(raw == null ? '' : raw).trim().toLowerCase();
  if (!text || /^(无|不|单次|一次|none|once)$/.test(text)) return '';
  if (text.includes('每天') || text.includes('每日') || text.includes('daily') || text === '日') return 'daily';
  if (text.includes('每周') || text.includes('每星期') || text.includes('weekly') || text === '周') return 'weekly';
  if (text.includes('每月') || text.includes('monthly') || text === '月') return 'monthly';
  return '';
}

function normalizeEvents(options, today) {
  const rows = Array.isArray(options && options.events) ? options.events.slice(0, MAX_ROWS) : [];
  const events = [];
  for (const row of rows) {
    if (!row || typeof row !== 'object') continue;
    const title = String(row.title || row.name || '').trim().slice(0, 60);
    if (!title) continue;
    const date = parseDate(row.date, today);
    if (!date) continue;
    const time = parseTime(row.time);
    const repeat = parseRepeat(row.repeat);
    events.push({ title, date, time, repeat, key: `${date}|${time}|${title}|${repeat}` });
  }
  return events;
}

/* ---------- 发生（occurrence） ---------- */

function repeatMatches(event, day) {
  if (day < event.date) return false;
  if (!event.repeat) return day === event.date;
  if (event.repeat === 'daily') return true;
  if (event.repeat === 'weekly') return weekday(day) === weekday(event.date);
  if (event.repeat === 'monthly') return Number(day.slice(8, 10)) === Number(event.date.slice(8, 10));
  return false;
}

function buildOccurrences(events, state, start, end, scanBack) {
  const from = addDays(start, -Math.max(0, scanBack || 0));
  const map = new Map();
  for (const event of events) {
    for (let cursor = from; cursor <= end; cursor = addDays(cursor, 1)) {
      if (!repeatMatches(event, cursor)) continue;
      const occKey = `${event.key}@${cursor}`;
      const moved = state.moved[occKey];
      const date = moved && validKey(moved) ? moved : cursor;
      if (date < start || date > end) continue;
      map.set(occKey, { ev: event, occKey, date, done: Boolean(state.done[occKey]) });
    }
  }
  return [...map.values()].sort((a, b) => {
    if (a.date !== b.date) return a.date < b.date ? -1 : 1;
    const at = a.ev.time || '00:00';
    const bt = b.ev.time || '00:00';
    if (at !== bt) return at < bt ? -1 : 1;
    if (a.done !== b.done) return a.done ? 1 : -1;
    return 0;
  });
}

function isPast(occ, today, hm) {
  if (occ.date < today) return true;
  if (occ.date > today) return false;
  return Boolean(occ.ev.time) && occ.ev.time < hm;
}

function dayLabel(date, today) {
  const delta = diffDays(date, today);
  if (delta === 0) return '今天';
  if (delta === 1) return '明天';
  if (delta === 2) return '后天';
  if (delta === -1) return '昨天';
  const month = Number(date.slice(5, 7));
  const day = Number(date.slice(8, 10));
  const week = `周${WEEK_CN[weekday(date)]}`;
  const prefix = date.slice(0, 4) === today.slice(0, 4) ? '' : `${date.slice(0, 4)}年`;
  return `${prefix}${month}月${day}日 ${week}`;
}

function weekRangeOf(today, weekStart) {
  const wd = weekday(today);
  const offset = weekStart === 'sun' ? wd : (wd + 6) % 7;
  const start = addDays(today, -offset);
  return { start, end: addDays(start, 6) };
}

function listRangeOf(range, today, weekStart) {
  if (range === 'today') return { start: today, end: today };
  if (range === 'week') return weekRangeOf(today, weekStart);
  if (range === '30') return { start: today, end: addDays(today, 29) };
  return { start: today, end: addDays(today, 6) };
}

/* ---------- 存储 ---------- */

async function readState(ctx) {
  let raw = null;
  try {
    raw = await ctx.storage.get(KEY, null);
  } catch (_) {
    raw = null;
  }
  const state = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const done = state.done && typeof state.done === 'object' && !Array.isArray(state.done) ? { ...state.done } : {};
  const moved = state.moved && typeof state.moved === 'object' && !Array.isArray(state.moved) ? { ...state.moved } : {};
  const view = state.view && typeof state.view === 'object' && (state.view.value === 'month' || state.view.value === 'list')
    ? { value: state.view.value, from: String(state.view.from || '') }
    : null;
  return {
    done,
    moved,
    view,
    month: /^\d{4}-\d{2}$/.test(String(state.month || '')) ? String(state.month) : '',
  };
}

async function writeState(ctx, state) {
  try {
    await ctx.storage.set(KEY, state);
  } catch (_) {
    // 存储不可用时只影响跨刷新的完成状态，卡片照常渲染。
  }
}

function pruneState(state, today) {
  const now = Date.now();
  const done = {};
  Object.keys(state.done)
    .map((key) => [key, Number(state.done[key]) || 0])
    .sort((a, b) => b[1] - a[1])
    .forEach(([key, at]) => {
      if (Object.keys(done).length >= MAX_DONE) return;
      if (at && now - at > 120 * DAY_MS) return;
      done[key] = at || now;
    });
  const moved = {};
  Object.keys(state.moved).forEach((key) => {
    if (Object.keys(moved).length >= MAX_MOVED) return;
    const target = String(state.moved[key] || '');
    if (!validKey(target)) return;
    if (diffDays(target, today) < -30) return;
    moved[key] = target;
  });
  state.done = done;
  state.moved = moved;
}

/* ---------- 视图 ---------- */

function itemOf(occ, today, hm) {
  const event = occ.ev;
  const meta = [dayLabel(occ.date, today), event.time || '全天'];
  if (event.repeat) meta.push(REPEAT_LABEL[event.repeat]);
  if (occ.done) meta.push('已完成');
  else if (isPast(occ, today, hm)) meta.push('已过');
  return {
    id: occ.occKey,
    title: event.title,
    meta: meta.join(' · '),
    actions: [
      { key: 'toggle', label: occ.done ? '撤销' : '完成' },
      { key: 'snooze', label: '+1 天' },
    ],
  };
}

function nextOccurrence(events, state, today, hm) {
  const list = buildOccurrences(events, state, today, addDays(today, 60), 62);
  for (const occ of list) {
    if (occ.done) continue;
    if (occ.date > today) return occ;
    if (occ.date === today && (!occ.ev.time || occ.ev.time >= hm)) return occ;
  }
  return null;
}

function short(text, max) {
  const value = String(text || '');
  return value.length > max ? `${value.slice(0, max)}…` : value;
}

function listResult({ options, events, state, today, hm, weekStart, hideDone, started }) {
  const range = listRangeOf(String(options.range || '7'), today, weekStart);
  const inRange = buildOccurrences(events, state, range.start, range.end, 62);
  const todayList = buildOccurrences(events, state, today, today, 62);
  const week = weekRangeOf(today, weekStart);
  const weekList = buildOccurrences(events, state, week.start, week.end, 62);
  const next = nextOccurrence(events, state, today, hm);
  const values = [
    { label: '今天', value: `${todayList.filter((o) => !o.done).length} 项` },
    { label: '本周', value: `${weekList.filter((o) => !o.done).length} 项` },
    { label: '下一项', value: next ? `${next.ev.time || '全天'} ${short(next.ev.title, 16)}` : '暂无安排' },
  ];
  const doneCount = inRange.filter((o) => o.done).length;
  if (doneCount) values.push({ label: '已完成', value: `${doneCount} 项` });

  const visible = inRange.filter((o) => !hideDone || !o.done);
  const max = clamp(options.max || 8, 1, 40);
  const items = visible.slice(0, max).map((occ) => itemOf(occ, today, hm));
  if (!items.length) {
    items.push({
      title: '暂无日程',
      meta: '组件设置 → 日程 里添加一行，例如 12-31 18:00 跨年聚餐',
    });
  } else if (visible.length > items.length) {
    items.push({
      title: `还有 ${visible.length - items.length} 项`,
      meta: '把「列表最多条数」调大，或缩小列表范围',
    });
  }

  const actions = [{ key: 'show-month', label: '月历' }];
  if (doneCount) actions.push({ key: 'clear', label: '清理已完成' });
  return {
    view: 'list',
    values,
    items,
    actions,
    latencyMs: Math.round(performance.now() - started),
    updatedAt: Math.floor(Date.now() / 1000),
  };
}

function monthResult({ options, events, state, today, hm, weekStart, hideDone, started }) {
  const ym = state.month || today.slice(0, 7);
  const start = `${ym}-01`;
  const end = monthEndKey(ym);
  const occurrences = buildOccurrences(events, state, start, end, 62).filter((o) => !hideDone || !o.done);
  const byDay = new Map();
  for (const occ of occurrences) {
    if (!byDay.has(occ.date)) byDay.set(occ.date, []);
    byDay.get(occ.date).push(occ);
  }

  const offset = weekStart === 'sun' ? weekday(start) : (weekday(start) + 6) % 7;
  const gridStart = addDays(start, -offset);
  const cells = [];
  for (let index = 0; index < 42; index += 1) {
    const day = addDays(gridStart, index);
    const inMonth = day.slice(0, 7) === ym;
    const list = inMonth ? byDay.get(day) || [] : [];
    const dots = list.slice(0, 4).map((occ) => `<i class="sc-dot${occ.done ? ' is-done' : ''}"></i>`).join('');
    const more = list.length > 4 ? `<span class="sc-more">+${list.length - 4}</span>` : '';
    const tip = list.length
      ? list.map((occ) => (occ.ev.time ? `${occ.ev.time} ` : '') + occ.ev.title).join(' / ')
      : day;
    const cls = `sc-day${inMonth ? '' : ' is-out'}${day === today ? ' is-today' : ''}`;
    cells.push(`<div class="${cls}" title="${esc(tip)}"><span class="sc-day-num">${Number(day.slice(8, 10))}</span><span class="sc-dots">${dots}${more}</span></div>`);
  }

  const order = weekStart === 'sun' ? [0, 1, 2, 3, 4, 5, 6] : [1, 2, 3, 4, 5, 6, 0];
  const head = order.map((index) => `<span class="sc-cal-wd">${WEEK_CN[index]}</span>`).join('');
  const todayCount = (byDay.get(today) || []).length;
  const isCurrentMonth = ym === today.slice(0, 7);
  const preview = occurrences
    .filter((occ) => !occ.done && (!isCurrentMonth
      || occ.date > today
      || (occ.date === today && (!occ.ev.time || occ.ev.time >= hm))))
    .slice(0, 3);
  const footLines = preview.map((occ) => {
    const dayText = occ.date === today ? '今天' : `${Number(occ.date.slice(5, 7))}/${Number(occ.date.slice(8, 10))}`;
    return `<div class="sc-cal-line">${esc(dayText)} · ${esc(occ.ev.time || '全天')} ${esc(occ.ev.title)}</div>`;
  }).join('');
  const foot = footLines
    ? `<div class="sc-cal-foot"><div class="sc-cal-sub">${isCurrentMonth ? '接下来' : '本月安排'}</div>${footLines}</div>`
    : '';
  const meta = isCurrentMonth
    ? `本月 ${occurrences.length} 项 · 今天 ${todayCount} 项`
    : `本月 ${occurrences.length} 项`;
  const empty = occurrences.length
    ? ''
    : '<div class="sc-cal-empty">这个月还没有日程。到「组件设置 → 日程」添加，或点「今天」回到本月。</div>';
  const html = `
    <div class="sc-cal">
      <div class="sc-cal-head">
        <div class="sc-cal-title">${Number(ym.slice(0, 4))} 年 ${Number(ym.slice(5, 7))} 月</div>
        <div class="sc-cal-meta">${meta}</div>
      </div>
      <div class="sc-cal-grid">${head}${cells.join('')}</div>
      ${foot}
      ${empty}
    </div>`;
  const actions = [
    { key: 'prev', label: '‹ 上月' },
    { key: 'today', label: '今天' },
    { key: 'next', label: '下月 ›' },
    { key: 'show-list', label: '列表' },
  ];
  if (Object.keys(state.done).length) actions.push({ key: 'clear', label: '清理已完成' });
  return {
    view: 'html',
    html,
    actions,
    latencyMs: Math.round(performance.now() - started),
    updatedAt: Math.floor(Date.now() / 1000),
  };
}

/* @mypage-manifest */
export const manifest = {
  "schema": 1,
  "id": "schedule",
  "name": "日程表",
  "version": "1.0.0",
  "author": "wallpaper_mypage",
  "description": "今日 / 本周安排与月历 完成状态写入插件存储 支持每天 / 每周 / 每月重复",
  "tags": [
    "时间与日历",
    "日程"
  ],
  "entry": "./plugins/schedule.js",
  "cors": [],
  "apis": [
    "storage"
  ],
  "companion": [],
  "weapi": [],
  "settings": [
    {
      "key": "events",
      "label": "日程",
      "type": "list",
      "columns": [
        {
          "key": "date",
          "label": "日期",
          "placeholder": "2026-12-25 / 12-25 / 今天"
        },
        {
          "key": "time",
          "label": "时间",
          "placeholder": "09:00 留空全天"
        },
        {
          "key": "title",
          "label": "日程",
          "placeholder": "项目评审"
        },
        {
          "key": "repeat",
          "label": "重复",
          "placeholder": "无 / 每天 / 每周 / 每月"
        }
      ]
    },
    {
      "key": "range",
      "label": "列表范围",
      "type": "select",
      "default": "7",
      "options": [
        {
          "value": "today",
          "label": "今天"
        },
        {
          "value": "week",
          "label": "本周"
        },
        {
          "value": "7",
          "label": "未来 7 天"
        },
        {
          "value": "30",
          "label": "未来 30 天"
        }
      ]
    },
    {
      "key": "display",
      "label": "显示方式",
      "type": "select",
      "default": "list",
      "options": [
        {
          "value": "list",
          "label": "列表"
        },
        {
          "value": "month",
          "label": "月历"
        }
      ]
    },
    {
      "key": "weekStart",
      "label": "每周起始",
      "type": "select",
      "default": "mon",
      "options": [
        {
          "value": "mon",
          "label": "周一"
        },
        {
          "value": "sun",
          "label": "周日"
        }
      ]
    },
    {
      "key": "hideDone",
      "label": "隐藏已完成",
      "type": "switch",
      "default": false
    },
    {
      "key": "max",
      "label": "列表最多条数",
      "type": "number",
      "default": 8,
      "min": 1,
      "max": 40
    }
  ],
  "settingsHtml": "<p class=\"css-hint\">日期支持 2026-12-25、12-25、今天 / 明天；时间写 09:00，留空表示全天；「重复」填 每天 / 每周 / 每月。卡片里点「完成」或「+1 天」，状态会记在插件存储里。</p>",
  "risk": "low"
};

export default {
  id: 'schedule',
  name: '日程表',
  settings: [
    {
      key: 'events',
      label: '日程',
      type: 'list',
      columns: [
        { key: 'date', label: '日期', placeholder: '2026-12-25 / 12-25 / 今天' },
        { key: 'time', label: '时间', placeholder: '09:00 留空全天' },
        { key: 'title', label: '日程', placeholder: '项目评审' },
        { key: 'repeat', label: '重复', placeholder: '无 / 每天 / 每周 / 每月' },
      ],
    },
    {
      key: 'range',
      label: '列表范围',
      type: 'select',
      default: '7',
      options: [
        { value: 'today', label: '今天' },
        { value: 'week', label: '本周' },
        { value: '7', label: '未来 7 天' },
        { value: '30', label: '未来 30 天' },
      ],
    },
    {
      key: 'display',
      label: '显示方式',
      type: 'select',
      default: 'list',
      options: [
        { value: 'list', label: '列表' },
        { value: 'month', label: '月历' },
      ],
    },
    {
      key: 'weekStart',
      label: '每周起始',
      type: 'select',
      default: 'mon',
      options: [
        { value: 'mon', label: '周一' },
        { value: 'sun', label: '周日' },
      ],
    },
    { key: 'hideDone', label: '隐藏已完成', type: 'switch', default: false },
    { key: 'max', label: '列表最多条数', type: 'number', default: 8, min: 1, max: 40 },
  ],
  settingsHtml: '<p class="css-hint">日期支持 2026-12-25、12-25、今天 / 明天；时间写 09:00，留空表示全天；「重复」填 每天 / 每周 / 每月。卡片里点「完成」或「+1 天」，状态会记在插件存储里。</p>',

  async run(ctx) {
    const started = performance.now();
    const options = ctx.options || {};
    const { today, hm } = localNow(ctx);
    const events = normalizeEvents(options, today);
    const state = await readState(ctx);
    const action = String(options.__action || '');
    const target = String((options.__payload && options.__payload.id) || '');
    const weekStart = options.weekStart === 'sun' ? 'sun' : 'mon';
    const hideDone = options.hideDone === true || options.hideDone === '1';
    let dirty = false;

    if (action === 'toggle' && target) {
      if (state.done[target]) delete state.done[target];
      else state.done[target] = Date.now();
      dirty = true;
    } else if (action === 'snooze' && target) {
      const at = target.lastIndexOf('@');
      const base = state.moved[target] || (at > 0 ? target.slice(at + 1) : '');
      const next = validKey(base) ? addDays(base, 1) : '';
      if (next && diffDays(next, today) <= 366) {
        state.moved[target] = next;
        dirty = true;
      }
    } else if (action === 'clear') {
      state.done = {};
      dirty = true;
    } else if (action === 'prev' || action === 'next') {
      state.month = shiftMonth(state.month || today.slice(0, 7), action === 'prev' ? -1 : 1);
      dirty = true;
    } else if (action === 'today') {
      state.month = today.slice(0, 7);
      dirty = true;
    } else if (action === 'show-list' || action === 'show-month') {
      // 卡片底部的模式切换：记住到插件存储，并记录它覆盖的是哪一套设置。
      state.view = { value: action === 'show-month' ? 'month' : 'list', from: String(options.display || 'list') };
      if (action === 'show-month') state.month = today.slice(0, 7);
      dirty = true;
    }

    if (dirty) {
      pruneState(state, today);
      await writeState(ctx, state);
    }

    const fallback = String(options.display || 'list') === 'month' ? 'month' : 'list';
    const view = state.view && state.view.from === String(options.display || 'list') ? state.view.value : fallback;
    const shared = { options, events, state, today, hm, weekStart, hideDone, started };
    return view === 'month' ? monthResult(shared) : listResult(shared);
  },
};