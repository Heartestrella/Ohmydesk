/* 农历 / 节气 / 倒计时：纯前端计算，不依赖任何接口。 */

const TERM_NAMES = ['小寒', '大寒', '立春', '雨水', '惊蛰', '春分', '清明', '谷雨', '立夏', '小满', '芒种', '夏至', '小暑', '大暑', '立秋', '处暑', '白露', '秋分', '寒露', '霜降', '立冬', '小雪', '大雪', '冬至'];
// 21 世纪各节气系数（Y = 年份后两位）
const TERM_C = [5.4055, 20.12, 3.87, 18.73, 5.63, 20.646, 4.81, 20.1, 5.52, 21.04, 5.678, 21.37, 7.108, 22.83, 7.5, 23.13, 7.646, 23.042, 8.318, 23.438, 7.438, 22.36, 7.18, 21.94];

function termDate(year, i) {
  const y = year % 100;
  let day = Math.floor(y * 0.2422 + TERM_C[i]) - Math.floor(y / 4);
  // 少数年份的修正
  if (year === 2026 && i === 0) day = 5;
  const month = Math.floor(i / 2);
  return new Date(year, month, day);
}

function nextTerm(now) {
  for (let y = now.getFullYear(); y <= now.getFullYear() + 1; y += 1) {
    for (let i = 0; i < 24; i += 1) {
      const d = termDate(y, i);
      if (d.getTime() > now.getTime()) return { name: TERM_NAMES[i], date: d };
    }
  }
  return null;
}

const CN_DAY = ['初一', '初二', '初三', '初四', '初五', '初六', '初七', '初八', '初九', '初十', '十一', '十二', '十三', '十四', '十五', '十六', '十七', '十八', '十九', '二十', '廿一', '廿二', '廿三', '廿四', '廿五', '廿六', '廿七', '廿八', '廿九', '三十'];
const CN_MONTH = ['正月', '二月', '三月', '四月', '五月', '六月', '七月', '八月', '九月', '十月', '冬月', '腊月'];

function lunarText(now) {
  try {
    const parts = new Intl.DateTimeFormat('zh-CN-u-ca-chinese', { year: 'numeric', month: 'long', day: 'numeric' }).formatToParts(now);
    const get = (t) => (parts.find((p) => p.type === t) || {}).value || '';
    const yearRaw = get('year'); // 2026丙午年
    const ganzhi = (yearRaw.match(/([甲乙丙丁戊己庚辛壬癸][子丑寅卯辰巳午未申酉戌亥])/) || [])[1] || '';
    const monthRaw = get('month');
    const leap = monthRaw.includes('闰');
    const monthNum = CN_MONTH.findIndex((m) => monthRaw.includes(m)) + 1;
    const month = (leap ? '闰' : '') + (CN_MONTH[monthNum - 1] || monthRaw);
    const day = CN_DAY[Number(get('day')) - 1] || `${get('day')}日`;
    return `${ganzhi ? `${ganzhi}年 ` : ''}${month}${day}`;
  } catch (_) {
    return '';
  }
}

const DAY = 86400000;

function diffDays(target, now) {
  const a = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const b = new Date(target.getFullYear(), target.getMonth(), target.getDate()).getTime();
  return Math.round((b - a) / DAY);
}

function nextOccurrence(raw, now) {
  const text = String(raw || '').trim();
  if (!text) return null;
  const full = text.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if (full) return new Date(Number(full[1]), Number(full[2]) - 1, Number(full[3]));
  const md = text.match(/^(\d{1,2})-(\d{1,2})$/);
  if (md) {
    const d = new Date(now.getFullYear(), Number(md[1]) - 1, Number(md[2]));
    if (d.getTime() < new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()) d.setFullYear(d.getFullYear() + 1);
    return d;
  }
  return null;
}

/* @ohmydesk-manifest */
export const manifest = {
  "schema": 1,
  "id": "lunar",
  "name": "农历 · 节气 · 倒计时",
  "version": "1.0.0",
  "author": "wallpaper_ohmydesk",
  "description": "农历、二十四节气、自定义倒计时 纯前端计算",
  "tags": [
    "时间与日历",
    "农历"
  ],
  "entry": "./plugins/lunar.js",
  "cors": [],
  "apis": [],
  "companion": [],
  "weapi": [],
  "settings": [
    {
      "key": "countdowns",
      "label": "倒计时",
      "type": "list",
      "columns": [
        {
          "key": "name",
          "label": "名称",
          "placeholder": "发版"
        },
        {
          "key": "date",
          "label": "日期",
          "placeholder": "12-31 或 2027-01-01"
        }
      ]
    }
  ],
  "settingsHtml": "",
  "risk": "low"
};

export default {
  id: 'lunar',
  name: '农历 · 节气 · 倒计时',
  settings: [
    { key: 'countdowns', label: '倒计时', type: 'list', columns: [{ key: 'name', label: '名称', placeholder: '发版' }, { key: 'date', label: '日期', placeholder: '12-31 或 2027-01-01' }] },
  ],

  async run(ctx) {
    const now = new Date();
    const term = nextTerm(now);
    const values = [];
    const lunar = lunarText(now);
    if (lunar) values.push({ label: '农历', value: lunar });
    values.push({ label: '今天', value: `${now.getMonth() + 1} 月 ${now.getDate()} 日` });
    if (term) values.push({ label: '下一个节气', value: `${term.name} · ${term.date.getMonth() + 1}/${term.date.getDate()}（${diffDays(term.date, now)} 天后）` });

    const items = [];
    for (const row of Array.isArray(ctx.options?.countdowns) ? ctx.options.countdowns : []) {
      const d = nextOccurrence(row && row.date, now);
      if (!d) continue;
      const days = diffDays(d, now);
      items.push({
        title: (row.name || '倒计时'),
        meta: days === 0 ? '就是今天' : `还有 ${days} 天 · ${d.getMonth() + 1}/${d.getDate()}`,
      });
    }
    return { view: items.length ? 'list' : 'kv', values, items };
  },
};
