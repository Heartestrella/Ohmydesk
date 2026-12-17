/* 编解码工具箱：Base64 / URL / HTML 实体，纯本地处理。 */
const HTML_ENTITIES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const HTML_REVERSE = { amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'", apos: "'" };

function encodeBase64(text) {
  const bytes = new TextEncoder().encode(text);
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function decodeBase64(text) {
  const binary = atob(text.replace(/\s+/g, ''));
  const bytes = Uint8Array.from(binary, (ch) => ch.charCodeAt(0));
  return new TextDecoder().decode(bytes);
}

function decodeHtml(text) {
  return text.replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (all, key) => {
    const lower = String(key).toLowerCase();
    if (lower.startsWith('#x')) return String.fromCodePoint(parseInt(lower.slice(2), 16) || 0);
    if (lower.startsWith('#')) return String.fromCodePoint(parseInt(lower.slice(1), 10) || 0);
    return Object.prototype.hasOwnProperty.call(HTML_REVERSE, lower) ? HTML_REVERSE[lower] : all;
  });
}

/* @ohmydesk-manifest */
export const manifest = {
  "schema": 1,
  "id": "codec",
  "name": "编解码工具箱",
  "version": "1.0.0",
  "author": "wallpaper_ohmydesk",
  "description": "Base64 / URL / HTML 实体编解码 纯本地处理",
  "tags": [
    "工具与效率",
    "编码"
  ],
  "entry": "./plugins/codec.js",
  "cors": [],
  "apis": [],
  "companion": [],
  "weapi": [],
  "settings": [
    {
      "key": "mode",
      "label": "模式",
      "type": "select",
      "default": "base64-encode",
      "options": [
        {
          "value": "base64-encode",
          "label": "Base64 编码"
        },
        {
          "value": "base64-decode",
          "label": "Base64 解码"
        },
        {
          "value": "url-encode",
          "label": "URL 编码"
        },
        {
          "value": "url-decode",
          "label": "URL 解码"
        },
        {
          "value": "html-encode",
          "label": "HTML 实体编码"
        },
        {
          "value": "html-decode",
          "label": "HTML 实体解码"
        }
      ]
    },
    {
      "key": "text",
      "label": "输入文本",
      "type": "textarea",
      "default": "hello, wallpaper_ohmydesk",
      "hint": "只在本机计算，不会上传"
    }
  ],
  "settingsHtml": "",
  "risk": "low"
};

export default {
  id: 'codec',
  name: '编解码工具箱',
  settings: [
    { key: 'mode', label: '模式', type: 'select', default: 'base64-encode', options: [
      { value: 'base64-encode', label: 'Base64 编码' },
      { value: 'base64-decode', label: 'Base64 解码' },
      { value: 'url-encode', label: 'URL 编码' },
      { value: 'url-decode', label: 'URL 解码' },
      { value: 'html-encode', label: 'HTML 实体编码' },
      { value: 'html-decode', label: 'HTML 实体解码' },
    ] },
    { key: 'text', label: '输入文本', type: 'textarea', default: 'hello, wallpaper_ohmydesk', hint: '只在本机计算，不会上传' },
  ],
  async run(ctx) {
    const started = performance.now();
    const mode = String(ctx.options.mode || 'base64-encode');
    const text = String(ctx.options.text ?? '');
    let output = '';
    try {
      if (mode === 'base64-encode') output = encodeBase64(text);
      else if (mode === 'base64-decode') output = decodeBase64(text);
      else if (mode === 'url-encode') output = encodeURIComponent(text);
      else if (mode === 'url-decode') output = decodeURIComponent(text.replace(/\+/g, ' '));
      else if (mode === 'html-encode') output = text.replace(/[&<>"']/g, (c) => HTML_ENTITIES[c]);
      else if (mode === 'html-decode') output = decodeHtml(text);
      else output = '未知模式';
    } catch (err) {
      output = `处理失败：${err.message || err}`;
    }
    return {
      view: 'text',
      text: output.length > 20000 ? `${output.slice(0, 20000)}\n…（已截断）` : output,
      latencyMs: Math.round(performance.now() - started),
      updatedAt: Math.floor(Date.now() / 1000),
    };
  },
};
