/* 颜色转换：HEX / RGB / HSL，附色阶与黑白对比度，纯本地计算。 */
function clamp(n, min, max) {
  return Math.max(min, Math.min(max, n));
}

function parseColor(input) {
  const raw = String(input || '').trim();
  let hex = raw.replace(/^#/, '');
  if (/^[0-9a-f]{3}$/i.test(hex)) hex = hex.split('').map((c) => c + c).join('');
  if (/^[0-9a-f]{6}$/i.test(hex)) {
    return { r: parseInt(hex.slice(0, 2), 16), g: parseInt(hex.slice(2, 4), 16), b: parseInt(hex.slice(4, 6), 16) };
  }
  const rgb = raw.match(/^rgba?\(\s*(\d{1,3})\s*[, ]\s*(\d{1,3})\s*[, ]\s*(\d{1,3})/i);
  if (rgb) {
    return { r: clamp(Number(rgb[1]), 0, 255), g: clamp(Number(rgb[2]), 0, 255), b: clamp(Number(rgb[3]), 0, 255) };
  }
  return null;
}

function toHex({ r, g, b }) {
  return `#${[r, g, b].map((n) => Math.round(n).toString(16).padStart(2, '0')).join('')}`.toUpperCase();
}

function toHsl({ r, g, b }) {
  const rn = r / 255; const gn = g / 255; const bn = b / 255;
  const max = Math.max(rn, gn, bn); const min = Math.min(rn, gn, bn);
  const l = (max + min) / 2;
  let h = 0; let s = 0;
  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    if (max === rn) h = (gn - bn) / d + (gn < bn ? 6 : 0);
    else if (max === gn) h = (bn - rn) / d + 2;
    else h = (rn - gn) / d + 4;
    h *= 60;
  }
  return { h: Math.round(h), s: Math.round(s * 100), l: Math.round(l * 100) };
}

function luminance({ r, g, b }) {
  const channel = (v) => {
    const n = v / 255;
    return n <= 0.03928 ? n / 12.92 : ((n + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

function mix({ r, g, b }, target, amount) {
  return {
    r: r + (target - r) * amount,
    g: g + (target - g) * amount,
    b: b + (target - b) * amount,
  };
}

/* @ohmydesk-manifest */
export const manifest = {
  "schema": 1,
  "id": "color",
  "name": "颜色转换",
  "version": "1.0.0",
  "author": "wallpaper_ohmydesk",
  "description": "HEX / RGB / HSL 互转 附同色系与对比度",
  "tags": [
    "工具与效率",
    "设计"
  ],
  "entry": "./plugins/color.js",
  "cors": [],
  "apis": [],
  "companion": [],
  "weapi": [],
  "settings": [
    {
      "key": "color",
      "label": "颜色",
      "type": "text",
      "default": "#7AA2F7",
      "hint": "支持 #RGB、#RRGGBB、rgb(122, 162, 247)"
    }
  ],
  "settingsHtml": "",
  "risk": "low"
};

export default {
  id: 'color',
  name: '颜色转换',
  settings: [
    { key: 'color', label: '颜色', type: 'text', default: '#7AA2F7', hint: '支持 #RGB、#RRGGBB、rgb(122, 162, 247)' },
  ],
  async run(ctx) {
    const started = performance.now();
    const input = String(ctx.options.color || '#7AA2F7');
    const rgb = parseColor(input);
    if (!rgb) {
      return {
        view: 'text',
        text: `无法识别颜色：${input}\n支持 #RGB、#RRGGBB 或 rgb(122, 162, 247)。`,
        latencyMs: Math.round(performance.now() - started),
        updatedAt: Math.floor(Date.now() / 1000),
      };
    }
    const hex = toHex(rgb);
    const hsl = toHsl(rgb);
    const lum = luminance(rgb);
    const contrastBlack = (lum + 0.05) / 0.05;
    const contrastWhite = 1.05 / (lum + 0.05);
    const shades = [0.2, 0.4, 0.6, 0.8].map((amount) => toHex(mix(rgb, 0, amount)));
    const tints = [0.2, 0.4, 0.6, 0.8].map((amount) => toHex(mix(rgb, 255, amount)));
    const palette = [shades[2], shades[3], hex, tints[1], tints[2]];
    const swatch = (color) => `<span style="display:block;height:24px;border-radius:6px;background:${color};border:1px solid color-mix(in srgb, var(--color-border) 70%, transparent)"></span>`;
    return {
      view: 'html',
      html: `
        <div style="display:flex;gap:14px;align-items:center;margin-bottom:12px">
          <span style="flex:none;width:64px;height:64px;border-radius:15px;background:${hex};box-shadow:inset 0 0 0 1px rgba(0,0,0,.08)"></span>
          <div style="min-width:0">
            <div style="font-size:20px;font-weight:650;letter-spacing:.02em">${hex}</div>
            <div style="margin-top:4px;color:var(--color-foreground-subtle);font-size:12px">rgb(${rgb.r}, ${rgb.g}, ${rgb.b})</div>
          </div>
        </div>
        <div class="kv-list" style="margin-bottom:12px">
          <div class="kv"><div class="kv-label">HSL</div><div class="kv-value">${hsl.h}°, ${hsl.s}%, ${hsl.l}%</div></div>
          <div class="kv"><div class="kv-label">黑字对比</div><div class="kv-value">${contrastBlack.toFixed(2)} : 1</div></div>
          <div class="kv"><div class="kv-label">白字对比</div><div class="kv-value">${contrastWhite.toFixed(2)} : 1</div></div>
        </div>
        <div style="font-size:11px;color:var(--color-foreground-subtlest);margin-bottom:6px">同色系</div>
        <div style="display:grid;grid-template-columns:repeat(5,minmax(0,1fr));gap:5px">${palette.map(swatch).join('')}</div>
      `,
      latencyMs: Math.round(performance.now() - started),
      updatedAt: Math.floor(Date.now() / 1000),
    };
  },
};
