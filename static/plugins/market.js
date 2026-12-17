/* 市场走势：股票（Twelve Data / Alpha Vantage）+ 外汇（Frankfurter），统一归一化为涨跌幅曲线。 */
const AV_API = 'https://www.alphavantage.co/query';
const TD_API = 'https://api.twelvedata.com/time_series';
const FX_API = 'https://api.frankfurter.dev/v1';

function isoDay(offsetDays) {
  const d = new Date(Date.now() + offsetDays * 86400000);
  return d.toISOString().slice(0, 10);
}

function shortDay(day) {
  return String(day || '').slice(5);
}

function pctSeries(values) {
  const base = values.find((v) => Number.isFinite(v) && v !== 0);
  if (!Number.isFinite(base)) return values.map(() => null);
  return values.map((v) => (Number.isFinite(v) ? Number(((v / base - 1) * 100).toFixed(3)) : null));
}

function lastValue(values) {
  for (let i = values.length - 1; i >= 0; i -= 1) {
    if (Number.isFinite(values[i])) return values[i];
  }
  return null;
}

function fmt(n, digits = 4) {
  return Number.isFinite(n) ? n.toFixed(digits) : '—';
}

async function loadStock(ctx, provider, symbol, key, days) {
  if (provider === 'alphavantage') {
    const url = `${AV_API}?function=TIME_SERIES_DAILY&symbol=${encodeURIComponent(symbol)}&outputsize=compact&apikey=${encodeURIComponent(key || 'demo')}`;
    const data = await ctx.fetchJson(url, { timeout: 15000 });
    const series = data && data['Time Series (Daily)'];
    if (!series) {
      const note = data?.Note || data?.Information || data?.['Error Message'] || 'Alpha Vantage 没有返回日线数据';
      throw new Error(note);
    }
    const rows = Object.keys(series).sort().map((day) => ({
      day,
      close: Number(series[day]?.['4. close']),
    })).filter((row) => Number.isFinite(row.close));
    if (!rows.length) throw new Error('Alpha Vantage 日线为空');
    return { rows, label: String(symbol || 'AAPL').toUpperCase(), kind: 'stock' };
  }
  const url = `${TD_API}?symbol=${encodeURIComponent(symbol)}&interval=1day&outputsize=${Math.max(30, days + 10)}&apikey=${encodeURIComponent(key || 'demo')}`;
  const data = await ctx.fetchJson(url, { timeout: 15000 });
  if (data?.status === 'error' || data?.code) {
    throw new Error(data?.message || `Twelve Data 错误 ${data?.code || ''}`.trim());
  }
  const rows = (Array.isArray(data?.values) ? data.values : []).map((row) => ({
    day: String(row.datetime || '').slice(0, 10),
    close: Number(row.close),
  })).filter((row) => row.day && Number.isFinite(row.close)).sort((a, b) => a.day.localeCompare(b.day));
  if (!rows.length) throw new Error('Twelve Data 日线为空');
  return { rows, label: String(symbol || 'AAPL').toUpperCase(), kind: 'stock' };
}

async function loadFx(ctx, base, quote, days = 45) {
  const start = isoDay(-(Math.max(30, days) * 2 + 10));
  const url = `${FX_API}/${start}..?base=${encodeURIComponent(base)}&symbols=${encodeURIComponent(quote)}`;
  const data = await ctx.fetchJson(url, { timeout: 15000 });
  const rates = data && data.rates;
  if (!rates) throw new Error('Frankfurter 没有返回汇率');
  const rows = Object.keys(rates).sort().map((day) => ({
    day,
    close: Number(rates[day]?.[quote]),
  })).filter((row) => Number.isFinite(row.close));
  if (!rows.length) throw new Error('Frankfurter 汇率区间为空');
  return { rows, label: `${base}/${quote}`, kind: 'fx' };
}

function alignSeries(items) {
  const days = Array.from(new Set(items.flatMap((item) => item.rows.map((row) => row.day)))).sort();
  return days.map((day) => {
    const values = items.map((item) => {
      const hit = item.rows.find((row) => row.day === day);
      return hit ? hit.close : null;
    });
    return { day, values };
  });
}

function latestChange(item, values) {
  const base = values.find((v) => Number.isFinite(v) && v !== 0);
  const last = lastValue(values);
  if (!Number.isFinite(base) || !Number.isFinite(last)) return null;
  return { last, change: (last / base - 1) * 100 };
}

/* @ohmydesk-manifest */
export const manifest = {
  "schema": 1,
  "id": "market",
  "name": "FX · 股票走势",
  "version": "1.0.0",
  "author": "wallpaper_ohmydesk",
  "description": "外汇与股票日线归一化涨跌幅；Twelve Data 股票 + Frankfurter 外汇，可填 API key",
  "tags": [
    "数据与行情",
    "行情"
  ],
  "entry": "./plugins/market.js",
  "cors": [
    "https://www.alphavantage.co",
    "https://api.twelvedata.com",
    "https://api.frankfurter.dev"
  ],
  "apis": [
    "http"
  ],
  "companion": [],
  "weapi": [],
  "settings": [
    {
      "key": "mode",
      "label": "显示市场",
      "type": "select",
      "default": "both",
      "options": [
        {
          "value": "both",
          "label": "外汇 + 股票"
        },
        {
          "value": "fx",
          "label": "只看外汇"
        },
        {
          "value": "stock",
          "label": "只看股票"
        }
      ]
    },
    {
      "key": "base",
      "label": "外汇基准",
      "type": "text",
      "default": "USD",
      "hint": "ISO 代码，例如 USD / EUR / CNY"
    },
    {
      "key": "quote",
      "label": "外汇目标",
      "type": "text",
      "default": "CNY",
      "hint": "ISO 代码，例如 CNY / JPY / HKD"
    },
    {
      "key": "provider",
      "label": "股票数据源",
      "type": "select",
      "default": "twelvedata",
      "options": [
        {
          "value": "twelvedata",
          "label": "Twelve Data（推荐）"
        },
        {
          "value": "alphavantage",
          "label": "Alpha Vantage"
        }
      ]
    },
    {
      "key": "symbol",
      "label": "股票代码",
      "type": "text",
      "default": "AAPL",
      "hint": "Twelve Data 可填 AAPL / 0700.HK；demo key 仅 AAPL"
    },
    {
      "key": "apikey",
      "label": "股票 API Key",
      "type": "text",
      "default": "demo",
      "hint": "twelvedata.com 或 alphavantage.co 的免费 key；demo 仅试跑"
    },
    {
      "key": "days",
      "label": "显示天数",
      "type": "number",
      "default": 30,
      "hint": "取最近 N 个交易日"
    }
  ],
  "settingsHtml": "",
  "risk": "low"
};

export default {
  id: 'market',
  name: 'FX · 股票走势',
  settings: [
    {
      key: 'mode', label: '显示市场', type: 'select', default: 'both',
      options: [
        { value: 'both', label: '外汇 + 股票' },
        { value: 'fx', label: '只看外汇' },
        { value: 'stock', label: '只看股票' },
      ],
    },
    { key: 'base', label: '外汇基准', type: 'text', default: 'USD', hint: 'ISO 代码，例如 USD / EUR / CNY' },
    { key: 'quote', label: '外汇目标', type: 'text', default: 'CNY', hint: 'ISO 代码，例如 CNY / JPY / HKD' },
    { key: 'provider', label: '股票数据源', type: 'select', default: 'twelvedata',
      options: [
        { value: 'twelvedata', label: 'Twelve Data（推荐）' },
        { value: 'alphavantage', label: 'Alpha Vantage' },
      ] },
    { key: 'symbol', label: '股票代码', type: 'text', default: 'AAPL', hint: 'Twelve Data 可填 AAPL / 0700.HK；demo key 仅 AAPL' },
    { key: 'apikey', label: '股票 API Key', type: 'text', default: 'demo', hint: 'twelvedata.com 或 alphavantage.co 的免费 key；demo 仅试跑' },
    { key: 'days', label: '显示天数', type: 'number', default: 30, hint: '取最近 N 个交易日' },
  ],

  async run(ctx) {
    const opt = ctx.options || {};
    const mode = ['both', 'fx', 'stock'].includes(opt.mode) ? opt.mode : 'both';
    const base = String(opt.base || 'USD').trim().toUpperCase();
    const quote = String(opt.quote || 'CNY').trim().toUpperCase();
    const provider = opt.provider === 'alphavantage' ? 'alphavantage' : 'twelvedata';
    const symbol = String(opt.symbol || 'AAPL').trim().toUpperCase();
    const apikey = String(opt.apikey || 'demo').trim() || 'demo';
    const days = Math.max(7, Math.min(120, Number(opt.days) || 30));
    const errors = [];
    const items = [];

    if (mode !== 'stock') {
      try {
        items.push(await loadFx(ctx, base, quote, days));
      } catch (err) {
        errors.push(`外汇：${err.message || err}`);
      }
    }
    if (mode !== 'fx') {
      try {
        items.push(await loadStock(ctx, provider, symbol, apikey, days));
      } catch (err) {
        errors.push(`股票：${err.message || err}`);
      }
    }
    if (!items.length) {
      return {
        view: 'kv',
        values: [{ label: '市场走势', value: '数据读取失败' }],
        hint: errors.join('；') || '检查网络、代码或股票 API key',
      };
    }

    let aligned = alignSeries(items).map((row, index, all) => {
      // 周末与停牌日向前补最后一个有效值，保证多条曲线共享日期轴。
      const values = row.values.map((value, i) => {
        if (Number.isFinite(value)) return value;
        for (let j = index - 1; j >= 0; j -= 1) {
          const prev = all[j].values[i];
          if (Number.isFinite(prev)) return prev;
        }
        return null;
      });
      return { day: row.day, values };
    });
    // 丢掉开头还没形成完整曲线的日期，避免图表把不同长度的序列压到一起。
    const firstComplete = aligned.findIndex((row) => row.values.every((value) => Number.isFinite(value)));
    if (firstComplete > 0) aligned = aligned.slice(firstComplete);
    aligned = aligned.slice(-days);

    const series = items.map((item, i) => {
      const raw = aligned.map((row) => row.values[i]);
      const values = pctSeries(raw);
      return { name: item.label, values, color: i === 0 ? '#7AA2F7' : '#4ADE80' };
    });

    const summary = items.map((item, i) => {
      const raw = aligned.map((row) => row.values[i]);
      const last = lastValue(raw);
      const change = latestChange(item, raw);
      return `${item.label} ${fmt(last, item.kind === 'fx' ? 4 : 2)}${change ? ` (${change.change >= 0 ? '+' : ''}${change.change.toFixed(2)}%)` : ''}`;
    }).join(' · ');

    return {
      view: 'chart',
      kind: 'line',
      series,
      labels: aligned.map((row) => shortDay(row.day)),
      unit: '%',
      hint: `${summary}${errors.length ? ` · ${errors.join('；')}` : ''} · 区间归一化涨跌幅`,
    };
  },
};
