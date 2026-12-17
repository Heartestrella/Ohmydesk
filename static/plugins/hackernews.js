/* Hacker News 首页：Algolia 搜索 API，单请求拿标题 / 分数 / 评论数。 */
/* @ohmydesk-manifest */
export const manifest = {
  "schema": 1,
  "id": "hackernews",
  "name": "Hacker News",
  "version": "1.0.0",
  "author": "wallpaper_ohmydesk",
  "description": "HN 首页头条、分数和评论数 点标题跳原文",
  "tags": [
    "数据与行情",
    "资讯"
  ],
  "entry": "./plugins/hackernews.js",
  "cors": [
    "https://hn.algolia.com"
  ],
  "apis": [
    "http"
  ],
  "companion": [],
  "weapi": [],
  "settings": [
    {
      "key": "limit",
      "label": "条数",
      "type": "number",
      "default": 8
    },
    {
      "key": "minPoints",
      "label": "最低分数",
      "type": "number",
      "default": 0,
      "hint": "0 表示不过滤"
    }
  ],
  "settingsHtml": "",
  "risk": "low"
};

export default {
  id: 'hackernews',
  name: 'Hacker News',
  settings: [
    { key: 'limit', label: '条数', type: 'number', default: 8 },
    { key: 'minPoints', label: '最低分数', type: 'number', default: 0, hint: '0 表示不过滤' },
  ],

  async run(ctx) {
    const opt = ctx.options || {};
    const limit = Math.max(1, Math.min(20, Number(opt.limit) || 8));
    const minPoints = Math.max(0, Number(opt.minPoints) || 0);
    let data;
    try {
      data = await ctx.fetchJson(
        `https://hn.algolia.com/api/v1/search?tags=front_page&hitsPerPage=${Math.min(30, limit + 8)}`,
        { timeout: 12000 },
      );
    } catch (err) {
      return { view: 'kv', values: [{ label: 'Hacker News', value: '读取失败' }], hint: err.message || String(err) };
    }
    const items = ((data && data.hits) || [])
      .filter((h) => Number(h.points || 0) >= minPoints)
      .slice(0, limit)
      .map((h) => ({
        title: h.title || h.story_title || '无标题',
        meta: `${Number(h.points || 0)} 分 · ${Number(h.num_comments || 0)} 评论 · ${h.author || ''}`,
        url: h.url || (h.objectID ? `https://news.ycombinator.com/item?id=${h.objectID}` : ''),
      }));
    if (!items.length) return { view: 'list', items: [], hint: '没有符合条件的 HN 条目' };
    return { view: 'list', items, hint: 'Hacker News 首页 · via Algolia' };
  },
};
