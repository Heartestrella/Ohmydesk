/* 快捷链接：每行「名称 | 地址 | 说明」，由卡片统一渲染成可点击列表。 */
/* @ohmydesk-manifest */
export const manifest = {
  "schema": 1,
  "id": "bookmarks",
  "name": "快捷链接",
  "version": "1.0.0",
  "author": "wallpaper_ohmydesk",
  "description": "自定义快捷入口 每行「名称 | 地址 | 说明」 点击直达",
  "tags": [
    "桌面与组件",
    "快捷链接"
  ],
  "entry": "./plugins/bookmarks.js",
  "cors": [],
  "apis": [],
  "companion": [],
  "weapi": [],
  "settings": [
    {
      "key": "links",
      "label": "链接列表",
      "type": "textarea",
      "default": "GitHub | https://github.com | 代码托管\nBilibili | https://www.bilibili.com | 视频\n知乎 | https://www.zhihu.com | 问答\nYouTube | https://www.youtube.com | 视频",
      "hint": "每行一条：名称 | 地址 | 说明（说明可省略）"
    }
  ],
  "settingsHtml": "",
  "risk": "low"
};

export default {
  id: 'bookmarks',
  name: '快捷链接',
  settings: [
    { key: 'links', label: '链接列表', type: 'textarea', default: 'GitHub | https://github.com | 代码托管\nBilibili | https://www.bilibili.com | 视频\n知乎 | https://www.zhihu.com | 问答\nYouTube | https://www.youtube.com | 视频', hint: '每行一条：名称 | 地址 | 说明（说明可省略）' },
  ],
  async run(ctx) {
    const started = performance.now();
    const defaults = 'GitHub | https://github.com | 代码托管\nBilibili | https://www.bilibili.com | 视频\n知乎 | https://www.zhihu.com | 问答\nYouTube | https://www.youtube.com | 视频';
    const lines = String(ctx.options.links || defaults).split(/\r?\n/).map((x) => x.trim()).filter(Boolean);
    const items = [];
    for (const line of lines.slice(0, 30)) {
      const [nameRaw, urlRaw, ...desc] = line.split('|').map((x) => x.trim());
      let url = urlRaw || nameRaw;
      if (!/^https?:\/\//i.test(url)) url = `https://${url.replace(/^\/+/, '')}`;
      try { new URL(url); } catch (_) { continue; }
      items.push({ title: nameRaw || url, meta: desc.join(' | ') || url, url });
    }
    return {
      view: 'list',
      items,
      hint: items.length ? '' : '在组件设置里填写链接 每行「名称 | 地址 | 说明」',
      latencyMs: Math.round(performance.now() - started),
      updatedAt: Math.floor(Date.now() / 1000),
    };
  },
};
