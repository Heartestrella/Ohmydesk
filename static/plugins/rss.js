/* RSS / Atom 订阅 —— 通过 rss2json 免密钥读取，浏览器直连 */
const CACHE = new Map();
const CACHE_MS = 5 * 60 * 1000;

function fmtDate(value) {
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}

/* @ohmydesk-manifest */
export const manifest = {
  "schema": 1,
  "id": "rss",
  "name": "RSS 订阅",
  "version": "1.0.0",
  "author": "wallpaper_ohmydesk",
  "description": "读取 RSS / Atom 订阅 列出最新文章 rss2json 免密钥",
  "tags": [
    "数据与行情",
    "资讯"
  ],
  "entry": "./plugins/rss.js",
  "cors": [
    "https://api.rss2json.com"
  ],
  "apis": [
    "http"
  ],
  "companion": [],
  "weapi": [],
  "settings": [],
  "settingsHtml": "\n    <label class=\"field\"><span>订阅地址</span><input type=\"text\" data-field=\"url\" placeholder=\"https://sspai.com/feed\"></label>\n    <label class=\"field\"><span>最多条数</span><input type=\"number\" data-field=\"limit\" min=\"1\" max=\"20\" step=\"1\"></label>\n    <label class=\"field\"><span>刷新间隔（秒）</span><input type=\"number\" data-field=\"refresh\" min=\"300\" step=\"300\"></label>\n    <p class=\"muted small\">通过 rss2json 读取；私有 feed 或需要登录的源不支持</p>",
  "risk": "low"
};

export default {
  id: 'rss',
  name: 'RSS 订阅',
  icon: '◫',
  description: '读取 RSS / Atom 订阅 列出最新文章 rss2json 免密钥',
  defaultOptions: { url: 'https://sspai.com/feed', limit: 6, refresh: 600 },
  settingsHtml: `
    <label class="field"><span>订阅地址</span><input type="text" data-field="url" placeholder="https://sspai.com/feed"></label>
    <label class="field"><span>最多条数</span><input type="number" data-field="limit" min="1" max="20" step="1"></label>
    <label class="field"><span>刷新间隔（秒）</span><input type="number" data-field="refresh" min="300" step="300"></label>
    <p class="muted small">通过 rss2json 读取；私有 feed 或需要登录的源不支持</p>`,

  async run(ctx) {
    const o = ctx.options || {};
    const url = String(o.url || '').trim();
    if (!url) throw new Error('请填写 RSS / Atom 地址');
    const limit = Math.max(1, Math.min(20, Number(o.limit) || 6));
    const key = `${url}#${limit}`;
    const now = Date.now();
    const hit = CACHE.get(key);
    if (hit && now - hit.at < CACHE_MS) return hit.data;
    const api = `https://api.rss2json.com/v1/api.json?rss_url=${encodeURIComponent(url)}&count=${limit}`;
    const d = await ctx.fetchJson(api, { timeout: 15000 });
    if (!d || d.status !== 'ok') throw new Error((d && d.message) || '订阅读取失败');
    const items = (d.items || []).slice(0, limit).map((it) => ({
      title: it.title || '无标题',
      url: it.link || '',
      meta: fmtDate(it.pubDate),
    }));
    const data = {
      view: 'list',
      items,
      hint: `${d.feed?.title || url} · ${items.length} 条 · rss2json`,
    };
    CACHE.set(key, { at: now, data });
    return data;
  },
};
