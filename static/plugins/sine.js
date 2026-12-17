/* 在插件里生成一组合成数据，交给首页 chart 渲染器。 */
/* @ohmydesk-manifest */
export const manifest = {
  "schema": 1,
  "id": "sine",
  "name": "正弦波",
  "version": "1.0.0",
  "author": "wallpaper_ohmydesk",
  "description": "本地生成正弦 / 余弦曲线 演示 chart 视图",
  "tags": [
    "示例",
    "图表"
  ],
  "entry": "./plugins/sine.js",
  "cors": [],
  "apis": [],
  "companion": [],
  "weapi": [],
  "settings": [],
  "settingsHtml": "",
  "risk": "low"
};

export default {
  id: 'sine',
  name: '正弦波',

  async run() {
    const started = performance.now();
    const points = 64;
    const values = [];
    const labels = [];
    for (let i = 0; i < points; i += 1) {
      const hour = Math.floor((i / points) * 24);
      const minute = Math.floor(((i / points) * 24 * 60) % 60);
      labels.push(`${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`);
      values.push(Number((Math.sin((i / points) * Math.PI * 4) * 2.4 + 0.2).toFixed(3)));
    }
    return {
      view: 'chart',
      kind: 'line',
      series: [{ name: 'sin(x)', values, color: '#42c8c8' }],
      labels,
      unit: '',
      latencyMs: Math.round(performance.now() - started),
      updatedAt: Math.floor(Date.now() / 1000),
    };
  },
};
