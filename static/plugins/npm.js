/* npm 包信息：registry.npmjs.org 支持 CORS，不需要 token。 */
/* @ohmydesk-manifest */
export const manifest = {
  "schema": 1,
  "id": "npm",
  "name": "npm 包",
  "version": "1.0.0",
  "author": "wallpaper_ohmydesk",
  "description": "读取 npm registry 的版本、许可证、依赖数和包体积 免密钥",
  "tags": [
    "工具与效率",
    "npm"
  ],
  "entry": "./plugins/npm.js",
  "cors": [
    "https://registry.npmjs.org"
  ],
  "apis": [
    "http"
  ],
  "companion": [],
  "weapi": [],
  "settings": [
    {
      "key": "package",
      "label": "包名",
      "type": "text",
      "default": "echarts",
      "placeholder": "echarts",
      "hint": "支持 scoped 包 例如 @vitejs/plugin-vue"
    }
  ],
  "settingsHtml": "",
  "risk": "low"
};

export default {
  id: 'npm',
  name: 'npm 包',
  settings: [
    { key: 'package', label: '包名', type: 'text', default: 'echarts', placeholder: 'echarts', hint: '支持 scoped 包 例如 @vitejs/plugin-vue' },
  ],

  async run(ctx) {
    const started = performance.now();
    const name = String(ctx.options?.package || 'echarts').trim();
    if (!name) return { view: 'kv', values: [{ label: 'npm 包', value: '在设置里填包名' }] };
    let data;
    try {
      data = await ctx.fetchJson(`https://registry.npmjs.org/${encodeURIComponent(name)}/latest`, { timeout: 12000 });
    } catch (err) {
      return { view: 'kv', values: [{ label: name, value: '读取失败' }], hint: err.message || String(err) };
    }
    const values = [
      { label: '包', value: name },
      { label: '版本', value: data.version || '—' },
      { label: '许可证', value: data.license || '—' },
      { label: '依赖', value: `${Object.keys(data.dependencies || {}).length} 个` },
    ];
    if (data.dist?.unpackedSize) values.push({ label: '体积', value: ctx.fmtBytes?.(data.dist.unpackedSize) || `${data.dist.unpackedSize} B` });
    return {
      view: 'kv',
      values,
      latencyMs: Math.round(performance.now() - started),
      updatedAt: Math.floor(Date.now() / 1000),
      hint: data.description || '',
    };
  },
};
