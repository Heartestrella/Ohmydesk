/* JSON 格式化：纯本地解析，不上传内容；可切换压缩和美化。 */
/* @ohmydesk-manifest */
export const manifest = {
  "schema": 1,
  "id": "json",
  "name": "JSON 格式化",
  "version": "1.0.0",
  "author": "wallpaper_ohmydesk",
  "description": "本地美化 / 压缩 JSON 适合调试接口返回",
  "tags": [
    "工具与效率",
    "格式化"
  ],
  "entry": "./plugins/json.js",
  "cors": [],
  "apis": [],
  "companion": [],
  "weapi": [],
  "settings": [
    {
      "key": "text",
      "label": "JSON 文本",
      "type": "textarea",
      "default": "{\"hello\":\"world\",\"items\":[1,2,3]}",
      "hint": "只在本机解析，不会上传"
    }
  ],
  "settingsHtml": "",
  "risk": "low"
};

export default {
  id: 'json',
  name: 'JSON 格式化',
  settings: [
    { key: 'text', label: 'JSON 文本', type: 'textarea', default: '{"hello":"world","items":[1,2,3]}', hint: '只在本机解析，不会上传' },
  ],
  async run(ctx) {
    const started = performance.now();
    const raw = String(ctx.options.text || '').trim();
    const compact = ctx.options.__action === 'minify';
    if (!raw) {
      return { view: 'text', text: '在设置里粘贴 JSON 保存后这里会显示格式化结果', latencyMs: 0, updatedAt: Math.floor(Date.now() / 1000) };
    }
    try {
      const value = JSON.parse(raw);
      const text = JSON.stringify(value, null, compact ? 0 : 2);
      return {
        view: 'text',
        text: text.length > 20000 ? `${text.slice(0, 20000)}\n…（已截断）` : text,
        actions: [
          { key: compact ? 'pretty' : 'minify', label: compact ? '美化' : '压缩' },
        ],
        latencyMs: Math.round(performance.now() - started),
        updatedAt: Math.floor(Date.now() / 1000),
      };
    } catch (err) {
      return {
        view: 'text',
        text: `JSON 解析失败：${err.message || err}`,
        latencyMs: Math.round(performance.now() - started),
        updatedAt: Math.floor(Date.now() / 1000),
      };
    }
  },
};
