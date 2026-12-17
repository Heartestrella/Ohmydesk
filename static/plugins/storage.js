/* 浏览器存储配额示例；这是页面级存储，不是系统磁盘。 */
/* @ohmydesk-manifest */
export const manifest = {
  "schema": 1,
  "id": "storage",
  "name": "浏览器存储",
  "version": "1.0.0",
  "author": "wallpaper_ohmydesk",
  "description": "navigator.storage.estimate() 的配额占用",
  "tags": [
    "工具与效率",
    "存储"
  ],
  "entry": "./plugins/storage.js",
  "cors": [],
  "apis": [
    "storage"
  ],
  "companion": [],
  "weapi": [],
  "settings": [],
  "settingsHtml": "",
  "risk": "low"
};

export default {
  id: 'storage',
  name: '浏览器存储',

  async run(ctx) {
    const started = performance.now();
    const estimate = await ctx.storageEstimate();
    const used = Number(estimate?.usage) || 0;
    const quota = Number(estimate?.quota) || 0;
    const percent = quota > 0 ? (used / quota) * 100 : 0;
    return {
      view: 'kv',
      values: [
        { label: '已用', value: ctx.fmtBytes(used) },
        { label: '配额', value: quota ? ctx.fmtBytes(quota) : '浏览器未提供' },
        { label: '占用率', value: quota ? `${percent.toFixed(1)}%` : '—' },
        { label: '说明', value: '浏览器配额 非系统磁盘' },
      ],
      latencyMs: Math.round(performance.now() - started),
      updatedAt: Math.floor(Date.now() / 1000),
    };
  },
};
