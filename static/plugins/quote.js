/* 每日一言：hitokoto 随机一句话，接口失败时使用本地句子。 */
const FALLBACK = [
  ['保持好奇，保持笨拙。', '本地句子'],
  ['慢慢来，比较快。', '本地句子'],
  ['把今天过好，就是对明天最好的准备。', '本地句子'],
  ['真正的自由，是有能力选择自己的注意力。', '本地句子'],
];
/* @ohmydesk-manifest */
export const manifest = {
  "schema": 1,
  "id": "quote",
  "name": "每日一言",
  "version": "1.0.0",
  "author": "wallpaper_ohmydesk",
  "description": "hitokoto 随机句子 适合放在首页当一句轻量提醒",
  "tags": [
    "桌面与组件",
    "一言"
  ],
  "entry": "./plugins/quote.js",
  "cors": [
    "https://v1.hitokoto.cn"
  ],
  "apis": [
    "http"
  ],
  "companion": [],
  "weapi": [],
  "settings": [
    {
      "key": "category",
      "label": "分类",
      "type": "select",
      "default": "d",
      "options": [
        {
          "value": "d",
          "label": "文学"
        },
        {
          "value": "i",
          "label": "诗词"
        },
        {
          "value": "k",
          "label": "哲学"
        },
        {
          "value": "a",
          "label": "动画"
        }
      ]
    }
  ],
  "settingsHtml": "",
  "risk": "low"
};

export default {
  id: 'quote',
  name: '每日一言',
  settings: [
    { key: 'category', label: '分类', type: 'select', default: 'd', options: [
      { value: 'd', label: '文学' }, { value: 'i', label: '诗词' }, { value: 'k', label: '哲学' }, { value: 'a', label: '动画' },
    ] },
  ],
  async run(ctx) {
    const started = performance.now();
    let quote = '';
    let from = '';
    try {
      const data = await ctx.fetchJson(`https://v1.hitokoto.cn/?encode=json&c=${encodeURIComponent(ctx.options.category || 'd')}`);
      quote = String(data.hitokoto || '').trim();
      from = [data.from, data.from_who].filter(Boolean).join(' · ');
    } catch (_) {
      const pick = FALLBACK[Math.floor(Math.random() * FALLBACK.length)];
      quote = pick[0]; from = pick[1];
    }
    if (!quote) { quote = FALLBACK[0][0]; from = FALLBACK[0][1]; }
    return {
      view: 'kv',
      values: [
        { label: '句子', value: quote },
        { label: '出处', value: from || '—' },
      ],
      actions: [{ key: 'refresh', label: '换一句' }],
      latencyMs: Math.round(performance.now() - started),
      updatedAt: Math.floor(Date.now() / 1000),
    };
  },
};
