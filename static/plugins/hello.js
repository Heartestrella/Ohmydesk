/* 最小 JS 插件示例：不访问网络，返回键值卡片。 */
/* @ohmydesk-manifest */
export const manifest = {
  "schema": 1,
  "id": "hello",
  "name": "Hello 插件",
  "version": "1.0.0",
  "author": "wallpaper_ohmydesk",
  "description": "最小插件示例 返回键值数据 用来验证 Worker 和插件协议",
  "tags": [
    "示例",
    "入门"
  ],
  "entry": "./plugins/hello.js",
  "cors": [],
  "apis": [],
  "companion": [],
  "weapi": [],
  "settings": [],
  "settingsHtml": "",
  "risk": "low"
};

export default {
  id: 'hello',
  name: 'Hello 插件',

  async run(ctx) {
    const started = performance.now();
    return {
      view: 'kv',
      values: [
        { label: '消息', value: '来自 JS 插件' },
        { label: '运行位置', value: ctx.env.worker ? 'Web Worker' : '页面主线程' },
        { label: '时区', value: ctx.env.timezone },
        { label: '语言', value: ctx.env.language },
      ],
      latencyMs: Math.round(performance.now() - started),
      updatedAt: Math.floor(Date.now() / 1000),
    };
  },
};
