/* 桌面应用：读取 Windows 桌面快捷方式，作为标准 jsplugin 卡片渲染和启动。 */
/* @mypage-manifest */
export const manifest = {
  "schema": 1,
  "id": "shortcuts",
  "name": "桌面应用",
  "version": "1.1.0",
  "author": "wallpaper_mypage",
  "description": "读取 Windows 桌面快捷方式，双击图标启动应用；标准列表插件，可拖动缩放",
  "entry": "./plugins/shortcuts.js",
  "cors": [],
  "apis": [],
  "companion": [
    "shortcuts",
    "launch"
  ],
  "weapi": [],
  "settings": [
    {
      "key": "limit",
      "label": "显示数量",
      "type": "number",
      "default": 12
    },
    {
      "key": "refresh",
      "label": "刷新间隔（秒）",
      "type": "number",
      "default": 300
    }
  ],
  "settingsHtml": "",
  "risk": "medium"
};

export default {
  id: 'shortcuts',
  name: '桌面应用',
  settings: [
    { key: 'limit', label: '显示数量', type: 'number', default: 12 },
    { key: 'refresh', label: '刷新间隔（秒）', type: 'number', default: 300 },
  ],

  async run(ctx) {
    const started = performance.now();
    const action = String(ctx.options.__action || '');
    const target = String(ctx.options.__payload?.id || '');
    let launchError = '';
    let launchName = '';

    if (action === 'launch') {
      if (!target) {
        launchError = '缺少快捷方式 ID';
      } else {
        try {
          await ctx.companion.post('launch', { body: { id: target } });
        } catch (err) {
          launchError = `启动失败：${err && err.message ? err.message : 'companion 没有响应'}`;
        }
      }
    }

    let snapshot = null;
    try {
      snapshot = await ctx.companion.get('shortcuts');
    } catch (err) {
      return {
        view: 'list',
        layout: 'grid',
        items: [],
        hint: launchError || `companion 未连接：${err && err.message ? err.message : '请先启动壁纸助手'}`,
        latencyMs: Math.round(performance.now() - started),
        updatedAt: Math.floor(Date.now() / 1000),
      };
    }

    const rawItems = Array.isArray(snapshot?.items) ? snapshot.items : [];
    const limit = Math.max(1, Math.min(24, Number(ctx.options.limit) || 12));
    const items = rawItems
      .filter((item) => item && item.id && item.name)
      .slice(0, limit)
      .map((item) => {
        if (item.id === target) launchName = item.name;
        const meta = item.target || item.url || item.kind || '';
        return {
          id: item.id,
          title: item.name,
          meta,
          icon: item.icon || '',
          action: { key: 'launch', label: '双击打开', activate: 'double' },
        };
      });

    const error = launchError || String(snapshot?.error || '');
    return {
      view: 'list',
      layout: 'grid',
      items,
      hint: error
        ? error
        : items.length
          ? ''
          : '没有找到桌面快捷方式；请确认 companion 正在 Windows 桌面运行',
      latencyMs: Math.round(performance.now() - started),
      updatedAt: Math.floor(Date.now() / 1000),
    };
  },
};
