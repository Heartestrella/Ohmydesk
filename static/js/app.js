/* Ohmydesk 前端逻辑（无构建、无依赖） */
(() => {
  'use strict';

  // =========================================================
  // 基础工具
  // =========================================================
  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

  const esc = (v) =>
    String(v ?? '').replace(/[&<>"']/g, (c) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
    }[c]));

  // 界面里只显示短标题；完整值放到 title 属性，避免歌曲名/URL 把一行撑爆。
  const shortText = (v, max = 28) => {
    const s = String(v ?? '').replace(/\s+/g, ' ').trim();
    if (!s) return '';
    const n = Math.max(6, Number(max) || 28);
    return s.length > n ? `${s.slice(0, n - 1)}…` : s;
  };

  // 图标全部使用 index.html 里的内联 SVG symbol 避免依赖系统 emoji 字体
  const ICON_NAMES = new Set([
    'terminal', 'menu', 'theme', 'settings', 'chevron-left', 'chevron-right',
    'plus', 'search', 'close', 'keyboard', 'music', 'play', 'pause', 'prev',
    'next', 'refresh', 'edit', 'trash', 'warning', 'sun', 'moon', 'cloud',
    'cloud-sun', 'cloud-rain', 'cloud-snow', 'cloud-fog', 'cloud-lightning',
    'code', 'globe', 'video', 'bookmark', 'cpu', 'memory', 'disk', 'activity',
    'clock', 'timer', 'calendar', 'rss', 'link', 'star', 'grid', 'storage',
    'zap', 'currency', 'bitcoin', 'quote', 'arrow-up-right', 'circle', 'github',
    'grip', 'check',
  ]);
  const GLYPH_ICONS = {
    '☀': 'sun', '☀️': 'sun', '🌤': 'cloud-sun', '🌤️': 'cloud-sun', '⛅': 'cloud-sun',
    '☁': 'cloud', '☁️': 'cloud', '🌫': 'cloud-fog', '🌫️': 'cloud-fog',
    '🌦': 'cloud-rain', '🌦️': 'cloud-rain', '🌧': 'cloud-rain', '🌧️': 'cloud-rain',
    '⛈': 'cloud-lightning', '⛈️': 'cloud-lightning', '🌨': 'cloud-snow', '🌨️': 'cloud-snow',
    '❄': 'cloud-snow', '❄️': 'cloud-snow', '☃': 'cloud-snow', '☃️': 'cloud-snow',
    '◌': 'circle', '∿': 'activity', '▣': 'storage', '↯': 'zap', '⌥': 'settings',
    '☾': 'moon', '♫': 'music', '▶': 'play', '⏸': 'pause', '⏮': 'prev', '⏭': 'next',
    '¤': 'currency', '₿': 'bitcoin', 'Y': 'github', '◉': 'circle', '◫': 'rss',
    '◷': 'clock', '⌘': 'code', '◎': 'globe', '“': 'quote', '↗': 'arrow-up-right',
    '◔': 'timer', '▤': 'calendar', '◈': 'star', '▷': 'video', '⌕': 'search',
    '⌁': 'zap', '❯': 'terminal', '☰': 'menu', '◐': 'theme', '⚙': 'settings',
    '✕': 'close', '«': 'chevron-left', '»': 'chevron-right', '＋': 'plus',
    '⌨': 'keyboard', '↻': 'refresh', '✎': 'edit', '⚠': 'warning', '♪': 'music',
    '{ }': 'code', '⌂': 'grid',
  };

  const PAGE_ICON_CYCLE = ['grid', 'bookmark', 'search', 'star', 'calendar', 'rss', 'globe', 'code'];

  function icon(name, cls = '') {
    const id = ICON_NAMES.has(name) ? name : 'circle';
    return `<svg class="ui-icon${cls ? ` ${cls}` : ''}" aria-hidden="true" focusable="false"><use href="#i-${id}"></use></svg>`;
  }

  function glyphIcon(value) {
    const raw = String(value ?? '').trim();
    if (!raw) return '';
    if (ICON_NAMES.has(raw)) return icon(raw);
    const bare = raw.replace(/\uFE0F/g, '');
    const name = GLYPH_ICONS[raw] || GLYPH_ICONS[bare];
    return name ? icon(name) : esc(raw);
  }

  const playPauseIcon = (playing) => icon(playing ? 'pause' : 'play');

  const clamp = (n, a, b) => Math.min(b, Math.max(a, n));

  const debounce = (fn, wait) => {
    let t;
    return (...args) => {
      clearTimeout(t);
      t = setTimeout(() => fn(...args), wait);
    };
  };

  const FONT_STACKS = {
    sans: 'ui-sans-serif, system-ui, -apple-system, "Segoe UI", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei UI", "Noto Sans CJK SC", sans-serif',
    serif: '"Noto Serif CJK SC", "Source Han Serif SC", "Songti SC", SimSun, "AR PL UMing CN", Georgia, serif',
    kai: '"LXGW WenKai", "LXGW WenKai Screen", "Kaiti SC", STKaiti, "AR PL KaitiM GB", "Noto Serif CJK SC", serif',
    mono: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Sarasa Mono SC", "Noto Sans Mono CJK SC", monospace',
    rounded: 'ui-rounded, "SF Pro Rounded", "HarmonyOS Sans SC", MiSans, "PingFang SC", "Microsoft YaHei UI", sans-serif',
  };

  const cssEscape = (v) => (window.CSS && CSS.escape ? CSS.escape(String(v)) : String(v).replace(/"/g, '\\"'));

  const fmtBytes = (n) => {
    const v = Number(n);
    if (!isFinite(v) || v <= 0) return '0 B';
    const units = ['B', 'KB', 'MB', 'GB', 'TB'];
    let i = 0;
    let x = v;
    while (x >= 1024 && i < units.length - 1) {
      x /= 1024;
      i += 1;
    }
    return `${x.toFixed(i === 0 ? 0 : x >= 100 ? 0 : 1)} ${units[i]}`;
  };

  const fmtUptime = (sec) => {
    const s = Number(sec);
    if (!isFinite(s) || s < 0) return '--';
    const d = Math.floor(s / 86400);
    const h = Math.floor((s % 86400) / 3600);
    const m = Math.floor((s % 3600) / 60);
    if (d > 0) return `${d} 天 ${h} 小时`;
    if (h > 0) return `${h} 小时 ${m} 分`;
    return `${m} 分钟`;
  };

  const fmtRate = (bps) => {
    const v = Number(bps);
    if (!isFinite(v) || v <= 0) return '0 B/s';
    const units = ['B/s', 'KB/s', 'MB/s', 'GB/s'];
    let i = 0;
    let x = v;
    while (x >= 1024 && i < units.length - 1) { x /= 1024; i += 1; }
    return `${x.toFixed(i === 0 || x >= 100 ? 0 : 1)} ${units[i]}`;
  };

  const fmtRateShort = (bps) => {
    const v = Number(bps);
    if (!isFinite(v) || v <= 0) return '0B/s';
    const units = ['B', 'K', 'M', 'G'];
    let i = 0;
    let x = v;
    while (x >= 1024 && i < units.length - 1) { x /= 1024; i += 1; }
    return `${x.toFixed(i === 0 || x >= 100 ? 0 : 1)}${units[i]}/s`;
  };

  const relTime = (v) => {
    if (v === 0 || v === null || v === undefined || v === '') return '';
    let t = 0;
    if (typeof v === 'number') t = v > 1e12 ? Math.floor(v / 1000) : v;
    else if (/^\d+$/.test(String(v))) t = Number(v);
    else {
      const p = Date.parse(v);
      if (!Number.isNaN(p)) t = Math.floor(p / 1000);
    }
    if (!t) return typeof v === 'string' ? v : '';
    const diff = Math.floor(Date.now() / 1000) - t;
    if (diff < 0) return '刚刚';
    if (diff < 60) return '刚刚';
    if (diff < 3600) return `${Math.floor(diff / 60)} 分钟前`;
    if (diff < 86400) return `${Math.floor(diff / 3600)} 小时前`;
    if (diff < 86400 * 7) return `${Math.floor(diff / 86400)} 天前`;
    const d = new Date(t * 1000);
    return `${d.getMonth() + 1}-${String(d.getDate()).padStart(2, '0')}`;
  };

  const WEEK = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
  const SIZES = [
    ['small', '小（1 列）'],
    ['medium', '中（1 列）'],
    ['large', '大（2 列）'],
    ['full', '整行'],
  ];
  const ROW_H = 76;      // 窗口模式行高（px） 与 CSS --row-h 保持一致
  const WIN_MIN_H = 2;   // 窗口最小高度（行）
  const FREE_MIN_W = 200; // 自由布局最小宽度（px）
  const FREE_MIN_H = 96;  // 自由布局最小高度（px）
  const ALIGN_SNAP_PX = 6; // 拖动卡片时的对齐吸附距离（px）

  const state = {
    config: null,
    presets: [],
    timers: new Map(),
    timerDue: new Map(),
    widgetErrors: new Map(),
    editing: false,
    cssLoaded: false,
    modal: null,
    dragId: null,
    cols: 4,
    version: '1.0.0',
    updatedAt: 0,
    storeMeta: null,
    store: [],
    storeLoaded: false,
    storeHydration: null,
    storePromise: null,
    storeSeq: 0,
    bgVideoUrl: '',
    bgVideoWarned: '',
    bgVideoRetryTimer: 0,
    bgVideoRetrySeq: 0,
    bgVideoRetryAttempts: 0,
    idleTimer: 0,
    idleHidden: false,
    idleActivityAt: 0,
    idleBound: false,
    bgAppliedKey: '',
    taskbarAppliedKey: '',
    opacityApplied: '',
    uploadJobs: new Map(),
    pluginTag: '',
    pluginSyncPromise: null,
    pluginSyncTimer: 0,
    pluginStateApplied: false,
    nativeHostOnline: null,
    nativeHostStatusTimer: 0,
    nativeHostProbePromise: null,
    nativeHostProbedAt: 0,
    nativeHostPromptShown: false,
    alarmFired: new Set(),
    alarmAudio: null,
    windowZ: 40,
  };

  // =========================================================
  // 宿主自动暂停：WebView2 控制器保持可见，页面收到消息后
  // 只冻结高频动画、歌词刷新与组件/插件轮询，恢复时不重建渲染表面。
  // =========================================================
  let autoPaused = false;
  let autoPauseReason = '';
  let autoPauseReady = false;
  const autoPauseListeners = new Set();
  window.__ohmydeskAutoPaused = false;

  function isAutoPaused() {
    return autoPaused;
  }

  function subscribeAutoPause(fn) {
    autoPauseListeners.add(fn);
    return () => autoPauseListeners.delete(fn);
  }

  function setAutoPaused(paused, reason) {
    const next = Boolean(paused);
    const nextReason = String(reason || '');
    if (autoPaused === next) {
      autoPauseReason = nextReason;
      return;
    }
    autoPaused = next;
    autoPauseReason = nextReason;
    window.__ohmydeskAutoPaused = next;
    if (document.documentElement) {
      document.documentElement.dataset.ohmydeskPaused = next ? '1' : '';
    }
    autoPauseListeners.forEach((fn) => {
      try { fn(next, nextReason); } catch (_) { /* ignore */ }
    });
    try {
      window.dispatchEvent(new CustomEvent('ohmydesk:autopause', {
        detail: { paused: next, reason: nextReason },
      }));
    } catch (_) { /* ignore */ }
    if (autoPauseReady) applyAutoPauseState();
  }

  const hostWebView = window.chrome && window.chrome.webview;
  if (hostWebView && typeof hostWebView.addEventListener === 'function') {
    hostWebView.addEventListener('message', (event) => {
      const data = event && event.data;
      if (!data || typeof data !== 'object') return;
      if (data.type === 'ohmydesk.files-drag') {
        updateShortcutDropTarget(Number(data.x), Number(data.y));
        return;
      }
      if (data.type === 'ohmydesk.files-drag-leave') {
        clearShortcutDropTarget();
        return;
      }
      if (data.type === 'ohmydesk.files-dropped') {
        clearShortcutDropTarget();
        void handleDroppedShortcutFiles(data);
        return;
      }
      if (data.type === 'ohmydesk.toast') {
        const text = String(data.message || '').trim();
        if (!text) return;
        const level = data.level === 'err' ? 'err' : 'ok';
        const duration = Math.max(0, Number(data.duration) || 3200);
        toast(text, level, duration);
        return;
      }
      if (data.type !== 'ohmydesk.pause') return;
      setAutoPaused(Boolean(data.paused), data.reason || '');
    });
    try {
      hostWebView.postMessage({ type: 'ohmydesk.ready' });
    } catch (_) { /* ignore */ }
  }

  // 首帧真正提交给合成器后再通知宿主，用于结束启动期的 High 优先级。
  function notifyFirstPaint() {
    if (!hostWebView || typeof hostWebView.postMessage !== 'function') return;
    let sent = false;
    const send = () => {
      if (sent) return;
      sent = true;
      try { hostWebView.postMessage({ type: 'ohmydesk.first-paint' }); } catch (_) { /* ignore */ }
    };
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(() => requestAnimationFrame(send));
    } else {
      setTimeout(send, 0);
    }
  }

  // 组件窗口的 z-index 天花板。拖动会把 z 一直往上加并写进配置，历史配置里可能
  // 已经超过标题栏的 9999；一旦越过，Ctrl+K 搜索面板就会被卡片盖住且点不到。
  // 标题栏固定 9999、结果面板 10000，这里必须留出安全距离。
  const CARD_Z_MAX = 9000;

  function clampCardZ(value) {
    const n = Math.round(Number(value) || 0);
    return Math.max(0, Math.min(n, CARD_Z_MAX));
  }

  const desktopSearchState = {
    items: [],
    results: [],
    active: -1,
    bound: false,
    shortcuts: [],
    shortcutsAt: 0,
    shortcutsLoading: false,
  };
  const desktopSearchPinyinCache = new Map();

  let confirmResolver = null;

  // =========================================================
  // 静态版：内置预设与本地配置
  // =========================================================
  // 旧版存储 key 仅用于首启迁移，不再写入新数据。
  const STORE_KEY = 'ohmydesk-config-v1';
  const LEGACY_STORE_KEY = ['go-homepage-static-config-v1', 'wallpaper_' + 'ohmydesk-config-v1'];
  const CSS_KEY = 'ohmydesk-css-v1';
  const LEGACY_CSS_KEY = ['go-homepage-static-css-v1', 'wallpaper_' + 'ohmydesk-css-v1'];
  const PLUGIN_WORKER_URL = './js/plugin-worker.js';
  let pluginWorkerBlobUrlPromise = null;

  // 通过 Blob URL 创建 Worker，让 Worker 继承页面 CSP（script-src）。
  // Chromium 中直接加载同源 Worker 脚本不会继承页面 meta CSP，插件可在 Worker 内
  // 用动态 import() 绕过 manifest.cors；Blob URL 没有独立脚本响应，会继承文档策略。
  function getPluginWorkerUrl() {
    if (!pluginWorkerBlobUrlPromise) {
      pluginWorkerBlobUrlPromise = (async () => {
        const res = await fetch(new URL(PLUGIN_WORKER_URL, location.href).href, { cache: 'no-store' });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const source = await res.text();
        return URL.createObjectURL(new Blob([source], { type: 'text/javascript' }));
      })().catch((err) => {
        pluginWorkerBlobUrlPromise = null;
        throw new Error(`无法加载插件 Worker 脚本：${err && err.message ? err.message : err}`);
      });
    }
    return pluginWorkerBlobUrlPromise;
  }
  const PluginSecurity = window.OhmydeskPluginSecurity;
  if (!PluginSecurity) throw new Error('plugin-security.js 未加载，已拒绝执行 JS 插件');
  const PLUGIN_MANIFEST_CACHE = new Map();

  const BUILTIN_PLUGINS = [
    {
      name: 'Hello 插件',
      description: '最小插件示例 返回一组键值数据 ',
      url: './plugins/hello.js',
      icon: '◌',
    },
    {
      name: '正弦波',
      description: '在 Worker 里计算曲线 交给首页图表渲染器 ',
      url: './plugins/sine.js',
      icon: '∿',
    },
    {
      name: '浏览器存储',
      description: '读取 Storage API 的配额和占用 不是系统磁盘 ',
      url: './plugins/storage.js',
      icon: '▣',
    },
    {
      name: 'npm 实时信息',
      description: '通过 ctx.fetchJson 请求 CORS API 并提取字段 ',
      url: './plugins/npm.js',
      icon: '↯',
    },
    {
      name: 'GitHub 仓库',
      description: 'stars / fork / issue / 最近提交 / 最新 Release 公共 API 免登录 ',
      url: './plugins/github.js',
      icon: '⌥',
    },
    {
      name: '农历 · 节气 · 倒计时',
      description: '农历、二十四节气、自定义倒计时 纯前端计算 ',
      url: './plugins/lunar.js',
      icon: '☾',
    },
    {
      name: '网易云歌单',
      description: '填歌单链接或 ID 就能播放 Meting 免登录；设置项由插件自己声明 ',
      url: './plugins/music.js',
      icon: '♫',
      size: 'large',
      options: { adapter: 'meting', api: 'https://api.injahow.cn/meting/', limit: 50, list: true, refresh: 3600 },
    },
    {
      name: '播放器',
      description: '通用音频播放器：填直链即可播放 支持 LRC 歌词和底部播放条 ',
      url: './plugins/player.js',
      icon: '▶',
      size: 'large',
      options: { list: false, refresh: 3600 },
    },
    {
      name: '汇率',
      description: 'USD / CNY / EUR 等主要货币换算 currency-api 免密钥 ',
      url: './plugins/exchange.js',
      icon: '¤',
      options: { base: 'USD', targets: 'CNY,JPY,EUR,GBP,HKD', amount: 1, refresh: 900 },
    },
    {
      name: '加密货币',
      description: 'BTC / ETH / SOL / LINK 价格、24h 涨跌和市值 ',
      url: './plugins/crypto.js',
      icon: '₿',
      options: { ids: '90,80,48543,2751', limit: 3, refresh: 300 },
    },
    {
      name: 'Hacker News',
      description: 'HN 首页头条、分数和评论数 ',
      url: './plugins/hackernews.js',
      icon: 'Y',
      options: { limit: 8, minPoints: 0, refresh: 600 },
    },
    {
      name: 'GitHub 用户',
      description: '仓库数、关注者、简介和加入时间 ',
      url: './plugins/github-user.js',
      icon: '◉',
      options: { refresh: 1800 },
    },
    {
      name: 'RSS 订阅',
      description: '读取 RSS / Atom 订阅 列出最新文章 ',
      url: './plugins/rss.js',
      icon: '◫',
      options: { url: 'https://sspai.com/feed', limit: 6, refresh: 600 },
    },
    {
      name: '世界时钟',
      description: '按 IANA 时区显示当地时间 支持自定义时区列表 ',
      url: './plugins/worldclock.js',
      icon: '◷',
      options: { zones: 'Asia/Shanghai,Asia/Tokyo,Europe/London,America/New_York', refresh: 300 },
    },
    {
      name: '快捷链接',
      description: '自定义快捷入口 每行「名称 | 地址 | 说明」 点击直达 ',
      url: './plugins/bookmarks.js',
      icon: '⌘',
      options: { refresh: 3600 },
    },
    {
      name: '公网 IP',
      description: '查看公网 IP、归属地、运营商和时区 ipwho.is 免密钥 ',
      url: './plugins/ipinfo.js',
      icon: '◎',
      options: { refresh: 1800 },
    },
    {
      name: '每日一言',
      description: 'hitokoto 随机句子 适合放在首页当一句轻量提醒 ',
      url: './plugins/quote.js',
      icon: '“',
      size: 'small',
      options: { category: 'd', refresh: 1800 },
    },
    {
      name: 'GitHub 趋势',
      description: '最近创建、star 增长快的 GitHub 仓库 ',
      url: './plugins/github-trending.js',
      icon: '↗',
      options: { days: 7, limit: 6, refresh: 1800 },
    },
    {
      name: '番茄钟',
      description: '专注 / 休息计时 状态写入插件存储 刷新页面可继续 ',
      url: './plugins/pomodoro.js',
      icon: '◔',
      size: 'small',
      options: { focus: 25, rest: 5, refresh: 15 },
    },
    {
      name: '公共假期',
      description: 'Nager.Date 公共假日 显示接下来的节日和倒计时 ',
      url: './plugins/holidays.js',
      icon: '▤',
      options: { country: 'CN', limit: 6, refresh: 86400 },
    },
    {
      name: '随机密码',
      description: '本地生成高强度随机密码 可调长度和符号 不会上传 ',
      url: './plugins/password.js',
      icon: '⌘',
      size: 'small',
      options: { length: 20, symbols: true, refresh: 3600 },
    },
    {
      name: 'JSON 格式化',
      description: '本地美化 / 压缩 JSON 适合调试接口返回 ',
      url: './plugins/json.js',
      icon: '{ }',
      options: { text: '{"hello":"world","items":[1,2,3]}', refresh: 3600 },
    },
    {
      name: '时间戳转换',
      description: '10 位 / 13 位时间戳与日期互转 按 IANA 时区显示 ',
      url: './plugins/timestamp.js',
      icon: 'clock',
      options: { timestamp: '', timezone: 'Asia/Shanghai', refresh: 60 },
    },
    {
      name: '编解码工具箱',
      description: 'Base64 / URL / HTML 实体编解码 纯本地处理 ',
      url: './plugins/codec.js',
      icon: 'code',
      options: { mode: 'base64-encode', text: 'hello, ohmydesk', refresh: 3600 },
    },
    {
      name: '颜色转换',
      description: 'HEX / RGB / HSL 互转 附同色系与对比度 ',
      url: './plugins/color.js',
      icon: 'theme',
      options: { color: '#7AA2F7', refresh: 3600 },
    },
    {
      name: 'FX · 股票走势',
      description: '外汇与股票日线归一化涨跌幅 Twelve Data + Frankfurter ',
      url: './plugins/market.js',
      icon: 'activity',
      size: 'large',
      options: { mode: 'both', base: 'USD', quote: 'CNY', provider: 'twelvedata', symbol: 'AAPL', apikey: 'demo', days: 30, refresh: 900 },
    },
  ];

  const STATIC_PRESETS = [
    {
      type: 'weather',
      name: '天气',
      description: 'Open-Meteo 实况 + 小时/5 日自适应预报 默认自动定位当前地区',
      defaultTitle: '天气',
      defaultSize: 'medium',
      defaultTtl: 900,
      fields: [
        { key: 'location', label: '显示地名', type: 'text', default: '', placeholder: '留空自动定位', hint: '留空自动定位当前地区' },
        { key: 'latitude', label: '纬度', type: 'number', default: '', placeholder: '留空自动定位' },
        { key: 'longitude', label: '经度', type: 'number', default: '', placeholder: '留空自动定位' },
        { key: 'unit', label: '温度单位', type: 'select', default: 'celsius', options: [
          { value: 'celsius', label: '摄氏度 °C' },
          { value: 'fahrenheit', label: '华氏度 °F' },
        ] },
        { key: 'fixture', label: '失败兜底 JSON（可选）', type: 'text', hint: '接口不可用时读取本地示例文件', placeholder: './fixtures/weather.json' },
        { key: 'refresh', label: '刷新间隔（秒）', type: 'number', default: 900 },
      ],
      defaultOptions: { location: '', latitude: '', longitude: '', unit: 'celsius', refresh: 900 },
    },
    {
      type: 'custom',
      name: '自定义 API',
      description: '浏览器直接请求 JSON 接口 按点路径取值',
      defaultTitle: '自定义数据',
      defaultSize: 'medium',
      defaultTtl: 60,
      fields: [
        { key: 'url', label: '接口地址', type: 'text', placeholder: 'https://api.github.com/repos/golang/go' },
        { key: 'method', label: '请求方法', type: 'select', default: 'GET', options: [
          { value: 'GET', label: 'GET' }, { value: 'POST', label: 'POST' },
        ] },
        { key: 'headers', label: '请求头（JSON）', type: 'textarea', hint: '仅支持浏览器允许的请求头', placeholder: '{"Authorization":"Bearer xxx"}' },
        { key: 'body', label: '请求体（可选）', type: 'textarea' },
        { key: 'fields', label: '提取字段', type: 'list', hint: '路径示例：data.list.0.name 数组长度用 #', columns: [
          { key: 'label', label: '显示名', placeholder: 'Stars' },
          { key: 'path', label: '路径', placeholder: 'stargazers_count' },
          { key: 'unit', label: '单位', placeholder: '★' },
        ] },
        { key: 'fixture', label: '失败兜底 JSON（可选）', type: 'text', hint: '接口不可用时显示本地示例', placeholder: './fixtures/example.json' },
        { key: 'refresh', label: '刷新间隔（秒）', type: 'number', default: 300 },
      ],
      defaultOptions: { method: 'GET', refresh: 300 },
    },
    {
      type: 'chart',
      name: '图表 API',
      description: '浏览器直连 JSON 接口 多序列面积 / 折线 / 柱状图',
      defaultTitle: '趋势',
      defaultSize: 'medium',
      defaultTtl: 60,
      fields: [
        { key: 'url', label: '接口地址', type: 'text', placeholder: 'https://api.open-meteo.com/v1/forecast?latitude={{lat}}&longitude={{lon}}&hourly=temperature_2m', hint: '{{lat}} / {{lon}} 会替换为当前地区坐标' },
        { key: 'method', label: '请求方法', type: 'select', default: 'GET', options: [
          { value: 'GET', label: 'GET' }, { value: 'POST', label: 'POST' },
        ] },
        { key: 'headers', label: '请求头（JSON）', type: 'textarea', hint: '仅支持浏览器允许的请求头', placeholder: '{"Authorization":"Bearer xxx"}' },
        { key: 'body', label: '请求体（可选）', type: 'textarea' },
        { key: 'series', label: '数据序列', type: 'list', hint: 'path 指向数字数组；留空表示整个响应就是数组', columns: [
          { key: 'name', label: '名称', placeholder: 'CPU' },
          { key: 'path', label: '路径', placeholder: 'hourly.temperature_2m' },
          { key: 'color', label: '颜色', placeholder: '#4099ff' },
        ] },
        { key: 'labelsPath', label: 'X 轴标签路径（可选）', type: 'text', hint: '例如 hourly.time 留空则只显示点数', placeholder: 'hourly.time' },
        { key: 'kind', label: '图表类型', type: 'select', default: 'area', options: [
          { value: 'area', label: '面积图' }, { value: 'line', label: '折线图' }, { value: 'bar', label: '柱状图' },
        ] },
        { key: 'unit', label: '数值单位', type: 'text', placeholder: '°C' },
        { key: 'max', label: 'Y 轴最大值（0 为自动）', type: 'number', default: 0 },
        { key: 'fixture', label: '失败兜底 JSON（可选）', type: 'text', hint: '接口不可用时读取本地示例文件', placeholder: './fixtures/temperature.json' },
        { key: 'refresh', label: '刷新间隔（秒）', type: 'number', default: 300 },
      ],
      defaultOptions: { kind: 'area', method: 'GET', refresh: 300, max: 0 },
    },
    {
      type: 'bookmarks',
      name: '导航书签',
      description: '按分组展示常用网站 纯前端渲染',
      defaultTitle: '常用导航',
      defaultSize: 'large',
      defaultTtl: 0,
      clientOnly: true,
      fields: [
        { key: 'links', label: '链接列表', type: 'list', columns: [
          { key: 'group', label: '分组', placeholder: '开发' },
          { key: 'title', label: '名称', placeholder: 'GitHub' },
          { key: 'url', label: '地址', placeholder: 'https://github.com' },
          { key: 'icon', label: '图标', placeholder: '图片地址或图标名' },
        ] },
        { key: 'columns', label: '每行列数', type: 'number', default: 3 },
      ],
      defaultOptions: { columns: 3, links: [] },
    },
    {
      type: 'alarm',
      name: '闹钟提醒',
      description: '每日/工作日/周末定时提醒，带倒计时与提示音',
      defaultTitle: '闹钟',
      defaultSize: 'small',
      defaultTtl: 0,
      clientOnly: true,
      fields: [
        { key: 'time', label: '时间（HH:MM）', type: 'text', default: '07:30', placeholder: '07:30' },
        { key: 'label', label: '提醒文字', type: 'text', default: '起床', placeholder: '起床 / 喝水 / 开会' },
        { key: 'days', label: '重复', type: 'select', default: 'daily', options: [
          { value: 'daily', label: '每天' },
          { value: 'weekdays', label: '工作日' },
          { value: 'weekends', label: '周末' },
          { value: 'once', label: '仅一次' },
        ] },
        { key: 'enabled', label: '启用', type: 'switch', default: true },
        { key: 'sound', label: '提示音', type: 'switch', default: true },
      ],
      defaultOptions: { time: '07:30', label: '起床', days: 'daily', enabled: true, sound: true },
    },
    {
      type: 'browser',
      name: '浏览器环境',
      description: '当前时区、屏幕、语言与网络信息',
      defaultTitle: '浏览器环境',
      defaultSize: 'medium',
      defaultTtl: 60,
      fields: [
        { key: 'refresh', label: '刷新间隔（秒）', type: 'number', default: 60 },
      ],
      defaultOptions: { refresh: 60 },
    },
    {
      type: 'runtime',
      name: '性能监控',
      description: 'CPU 内存 磁盘 运行时长与渲染帧率',
      defaultTitle: '性能监控',
      defaultSize: 'medium',
      defaultTtl: 2,
      minTtl: 1,
      fields: [
        { key: 'display', label: '显示模式', type: 'select', default: 'bars', options: [
          { value: 'bars', label: '数值条' },
          { value: 'curves', label: '曲线图（Ubuntu 风格）' },
          { value: 'mixed', label: '曲线图-混合（全部指标）' },
        ] },
        { key: 'showCpu', label: '显示 CPU 占用', type: 'switch', default: true },
        { key: 'showMemory', label: '显示内存占用', type: 'switch', default: true },
        { key: 'showDisk', label: '显示系统盘占用', type: 'switch', default: true },
        { key: 'showUptime', label: '显示运行时长', type: 'switch', default: true },
        { key: 'showFps', label: '显示渲染帧率', type: 'switch', default: true },
        { key: 'refresh', label: '探测间隔（秒）', type: 'number', default: 2, hint: 'CPU 内存 磁盘与帧率的采样周期 最小 1 秒；曲线窗口固定 60 个采样格' },
      ],
      defaultOptions: {
        refresh: 2,
        display: 'bars',
        showCpu: true,
        showMemory: true,
        showDisk: true,
        showUptime: true,
        showFps: true,
      },
    },
    {
      type: 'jsplugin',
      name: 'JS 插件',
      description: '加载 ES module 插件 默认在 Web Worker 中执行',
      defaultTitle: 'JS 插件',
      defaultSize: 'medium',
      defaultTtl: 60,
      fields: [
        { key: 'pluginUrl', label: '插件地址', type: 'text', hint: '同源 ES module 例如 ./plugins/sine.js', default: './plugins/sine.js' },
        { key: 'manifestUrl', label: 'Manifest 地址', type: 'text', hint: '默认读取同目录 <插件名>.manifest.json；内联脚本必须填', default: '' },
        { key: 'pluginCode', label: '脚本内容（可选）', type: 'textarea', hint: '填写后优先于地址；必须同时提供 manifest，否则拒绝执行' },
        { key: 'timeout', label: '超时（毫秒）', type: 'number', default: 8000 },
        { key: 'refresh', label: '刷新间隔（秒）', type: 'number', default: 60 },
        { key: 'openUrl', label: '双击打开地址（可选）', type: 'text', hint: '留空时双击卡片会打开卡片内第一个链接', default: '' },
      ],
      defaultOptions: { pluginUrl: './plugins/sine.js', manifestUrl: '', pluginCode: '', runtime: 'worker', timeout: 8000, refresh: 60, openUrl: '' },
    },
  ];

  const DEFAULT_CONFIG = {
    schemaVersion: 2,
    title: 'Ohmydesk（UI）',
    subtitle: 'Ohmydesk Desktop',
    theme: 'auto',
    accent: '',
    font: 'sans',
    fontCustom: '',
    fontSize: 14,
    motion: 'full',
    skin: 'zcode',
    columns: 4,
    layoutMode: 'grid',
    componentOpacity: 1,
    desktopGlass: false,
    idleFade: true,
    idleSeconds: 60,
    pauseOnMaximized: true,
    pauseOnFocus: false,
    lyrics: {
      independent: true,
      ambient: true,
      ambientSeconds: 10,
      bilingual: true,
      mediaSource: {
        mode: 'auto',
        apps: [],
        only: false,
      },
    },
    taskbarInset: 0,
    background: {
      mode: 'theme',
      url: '',
      opacity: 0.72,
      blur: 0,
      dim: 0.28,
    },
    ui: {
      sidebarCollapsed: false,
      widgets043: false,
    },
    search: {
      engine: 'bing',
      engines: [
        { name: '必应', key: 'bing', url: 'https://www.bing.com/search?q={q}' },
        { name: '百度', key: 'baidu', url: 'https://www.baidu.com/s?wd={q}' },
        { name: '谷歌', key: 'google', url: 'https://www.google.com/search?q={q}' },
        { name: 'GitHub', key: 'github', url: 'https://github.com/search?q={q}' },
      ],
    },
    widgets: [
      {
        id: 'bookmarks', type: 'bookmarks', title: '常用导航', size: 'large',
        options: {
          columns: 3,
          links: [
            { group: '开发', icon: '⌘', title: 'GitHub', url: 'https://github.com' },
            { group: '开发', icon: '⌁', title: 'Go', url: 'https://go.dev' },
            { group: '工具', icon: '▤', title: 'Bilibili', url: 'https://www.bilibili.com' },
            { group: '工具', icon: '◈', title: '知乎', url: 'https://www.zhihu.com' },
            { group: '工具', icon: '▷', title: 'YouTube', url: 'https://www.youtube.com' },
            { group: '工具', icon: '⌕', title: '搜索', url: 'https://www.bing.com' },
          ],
        },
      },
      {
        id: 'weather', type: 'weather', title: '天气', size: 'medium',
        options: { location: '', latitude: '', longitude: '', unit: 'celsius', fixture: './fixtures/weather.json', refresh: 900 },
      },
      {
        id: 'runtime', type: 'runtime', title: '性能监控', size: 'medium',
        options: {
          refresh: 5, display: 'bars', showCpu: true, showMemory: true, showDisk: true,
          showUptime: true, showFps: true,
        },
      },
      {
        id: 'npm', type: 'custom', title: 'ECharts 最新版', size: 'large',
        options: {
          url: 'https://registry.npmjs.org/echarts/latest',
          method: 'GET',
          fixture: './fixtures/npm-echarts.json',
          fields: [
            { label: '版本', path: 'version', unit: ' ' },
            { label: '许可证', path: 'license', unit: ' ' },
            { label: '文件数', path: 'dist.fileCount', unit: ' 个' },
            { label: '依赖', path: 'dependencies.#', unit: ' 个' },
          ],
          refresh: 600,
        },
      },
      {
        id: 'trend', type: 'chart', title: '气温趋势', size: 'large',
        options: {
          url: 'https://api.open-meteo.com/v1/forecast?latitude={{lat}}&longitude={{lon}}&hourly=temperature_2m&forecast_days=1',
          series: [{ name: '气温', path: 'hourly.temperature_2m' }],
          labelsPath: 'hourly.time',
          kind: 'area',
          unit: '°C',
          max: 0,
          fixture: './fixtures/temperature.json',
          refresh: 300,
        },
      },
      {
        id: 'sine-plugin', type: 'jsplugin', title: '正弦波 · JS 插件', size: 'large',
        options: { pluginUrl: './plugins/sine.js', manifestUrl: './plugins/sine.manifest.json', runtime: 'worker', timeout: 8000, refresh: 60 },
      },
      {
        id: 'storage-plugin', type: 'jsplugin', title: '浏览器存储 · JS 插件', size: 'large',
        options: { pluginUrl: './plugins/storage.js', manifestUrl: './plugins/storage.manifest.json', runtime: 'worker', timeout: 8000, refresh: 60 },
      },
    ],
  };

  function deepClone(v) {
    return JSON.parse(JSON.stringify(v));
  }

  const LEGACY_WEATHER_DEFAULTS = { location: '南平', latitude: 26.64, longitude: 118.17 };
  const LEGACY_TREND_URL = 'https://api.open-meteo.com/v1/forecast?latitude=26.64&longitude=118.17&hourly=temperature_2m&forecast_days=1';
  const GEO_TREND_URL = 'https://api.open-meteo.com/v1/forecast?latitude={{lat}}&longitude={{lon}}&hourly=temperature_2m&forecast_days=1';

  function isLegacyWeatherDefaults(opts) {
    if (!opts || typeof opts !== 'object') return false;
    const lat = Number(opts.latitude);
    const lon = Number(opts.longitude);
    const location = String(opts.location ?? '').trim();
    return Math.abs(lat - LEGACY_WEATHER_DEFAULTS.latitude) < 0.005
      && Math.abs(lon - LEGACY_WEATHER_DEFAULTS.longitude) < 0.005
      && (!location || location === LEGACY_WEATHER_DEFAULTS.location);
  }

  function normalizeConfig(cfg) {
    const out = Object.assign(deepClone(DEFAULT_CONFIG), cfg || {});
    const weatherGeoMigrated = Boolean(cfg && cfg.ui && cfg.ui.weatherGeoMigrated);
    let weatherGeoChanged = false;
    out.search = Object.assign(deepClone(DEFAULT_CONFIG.search), (cfg && cfg.search) || {});
    if (!['full', 'subtle', 'off'].includes(out.motion)) out.motion = 'full';
    if (!['zcode', 'vercel', 'linear', 'github', 'catppuccin', 'nord'].includes(out.skin)) out.skin = 'zcode';
    const types = new Set(STATIC_PRESETS.map((p) => p.type));
    const cleanWidgets = (list) => (Array.isArray(list) ? list : [])
      .filter((w) => w && types.has(w.type))
      .map((w) => {
        const next = deepClone(w);
        if (next.type === 'runtime') {
          if (!next.title || next.title === '运行状态') next.title = '性能监控';
          const preset = STATIC_PRESETS.find((p) => p.type === 'runtime');
          next.options = Object.assign({}, preset?.defaultOptions, next.options || {});
          if (!next.options.refresh || Number(next.options.refresh) === 60) next.options.refresh = preset?.defaultOptions?.refresh ?? 2;
        }
        // 旧版本把示例城市“南平 / 26.64,118.17”写成了天气和气温趋势的默认值。
        // 只迁移一次：清空后交给定位解析，之后用户手动填南平也不会再被改掉。
        if (!weatherGeoMigrated && next.type === 'weather' && isLegacyWeatherDefaults(next.options)) {
          next.options = Object.assign({}, next.options || {}, { location: '', latitude: '', longitude: '' });
          weatherGeoChanged = true;
        }
        if (!weatherGeoMigrated && next.type === 'chart' && String(next.options?.url || '').trim() === LEGACY_TREND_URL) {
          next.options = Object.assign({}, next.options || {}, { url: GEO_TREND_URL });
          weatherGeoChanged = true;
        }
        return next;
      });

    // 0.3.x 早期把页码图标当两个字符的符号存；现在图标是 SVG 名称（grid/bookmark…），
    // 继续 slice(0, 2) 会把 bookmark 截成 bo，侧栏只剩两个字母。这里同时迁移旧值。
    const LEGACY_PAGE_ICONS = { gr: 'grid', bo: 'bookmark', se: 'search', st: 'star', ca: 'calendar', rs: 'rss', gl: 'globe', co: 'code' };
    let pages = [];
    if (Array.isArray(cfg && cfg.pages)) {
      pages = cfg.pages
        .filter((p) => p && typeof p === 'object')
        .map((p, i) => {
          const rawIcon = String(p.icon || 'grid').trim();
          return {
            id: String(p.id || `page-${i + 1}`).replace(/[^\w-]/g, '') || `page-${i + 1}`,
            name: String(p.name || `页面 ${i + 1}`).slice(0, 28),
            icon: (LEGACY_PAGE_ICONS[rawIcon] || rawIcon).slice(0, 24),
            widgets: cleanWidgets(p.widgets),
          };
        });
    }

    if (!pages.length) {
      pages = [{
        id: 'home',
        name: '主页',
        icon: 'grid',
        widgets: cleanWidgets(cfg && cfg.widgets),
      }];
    }

    const seen = new Set();
    pages.forEach((p, i) => {
      let id = p.id || `page-${i + 1}`;
      while (seen.has(id)) id = `${id}-${i + 1}`;
      seen.add(id);
      p.id = id;
    });

    const active = pages.find((p) => p.id === (cfg && cfg.activePage)) || pages[0];
    out.pages = pages;
    out.activePage = active.id;
    // widgets 始终是当前页的别名 旧代码 / 旧组件操作不需要知道 pages 的存在
    out.widgets = active.widgets;
    out.background = Object.assign(deepClone(DEFAULT_CONFIG.background), (cfg && cfg.background) || {});
    if (window.__OHMYDESK_NATIVE__?.standalone) {
      // 桌面版不加载页面壁纸：桌面层透出 Windows 壁纸，控制面板用主题底色。
      out.background.mode = 'none';
      out.background.url = '';
      if (!out.subtitle || /ohmydesk/i.test(out.subtitle)) {
        out.subtitle = 'Ohmydesk Desktop';
      }
    }
    if (!['theme', 'image', 'video', 'none'].includes(out.background.mode)) out.background.mode = 'theme';
    delete out.background.scene;
    delete out.background.sceneAudio;
    if (out.background.source === 'library') {
      // 旧版壁纸库配置已废弃，回退到主题背景。
      out.background.mode = 'theme';
      out.background.url = '';
    }
    for (const key of ['source', 'libraryId', 'libraryKind', 'libraryTitle', 'libraryUrl', 'libraryNote', 'scene', 'sceneAudio']) delete out.background[key];
    out.layoutMode = out.layoutMode === 'free' ? 'free' : 'grid';
    out.componentOpacity = clamp(Number.isFinite(Number(out.componentOpacity)) ? Number(out.componentOpacity) : 1, 0.2, 1);
    out.desktopGlass = out.desktopGlass === true || out.desktopGlass === 'true';
    out.idleFade = out.idleFade !== false && out.idleFade !== 'false';
    out.idleSeconds = clamp(Number.isFinite(Number(out.idleSeconds)) ? Number(out.idleSeconds) : 60, 5, 3600);
    out.pauseOnMaximized = out.pauseOnMaximized !== false && out.pauseOnMaximized !== 'false';
    out.pauseOnFocus = out.pauseOnFocus === true || out.pauseOnFocus === 'true';
    out.lyrics = Object.assign(deepClone(DEFAULT_CONFIG.lyrics), (cfg && cfg.lyrics) || {});
    out.lyrics.independent = out.lyrics.independent !== false && out.lyrics.independent !== 'false';
    out.lyrics.ambient = out.lyrics.ambient !== false && out.lyrics.ambient !== 'false';
    out.lyrics.bilingual = out.lyrics.bilingual !== false && out.lyrics.bilingual !== 'false';
    out.lyrics.ambientSeconds = clamp(Number.isFinite(Number(out.lyrics.ambientSeconds)) ? Number(out.lyrics.ambientSeconds) : 10, 3, 120);
    if (!out.lyrics.mediaSource || typeof out.lyrics.mediaSource !== 'object') out.lyrics.mediaSource = { mode: 'auto', apps: [], only: false };
    // priority 是 0.8.0 初版的名字，0.8.1 起统一叫 keyword；旧配置继续按关键词匹配。
    if (out.lyrics.mediaSource.mode === 'priority') out.lyrics.mediaSource.mode = 'keyword';
    out.lyrics.mediaSource.mode = ['auto', 'playing', 'keyword'].includes(out.lyrics.mediaSource.mode) ? out.lyrics.mediaSource.mode : 'auto';
    out.lyrics.mediaSource.apps = Array.isArray(out.lyrics.mediaSource.apps) ? out.lyrics.mediaSource.apps.filter((item) => typeof item === 'string' && item.trim()).map((item) => item.trim()) : [];
    out.lyrics.mediaSource.only = Boolean(out.lyrics.mediaSource.only);
    out.taskbarInset = clamp(Number.isFinite(Number(out.taskbarInset)) ? Number(out.taskbarInset) : 0, 0, 120);
    out.background.opacity = clamp(Number.isFinite(Number(out.background.opacity)) ? Number(out.background.opacity) : 0.72, 0, 1);
    out.background.blur = clamp(Number.isFinite(Number(out.background.blur)) ? Number(out.background.blur) : 0, 0, 40);
    out.background.dim = clamp(Number.isFinite(Number(out.background.dim)) ? Number(out.background.dim) : 0.28, 0, 0.8);
    out.ui = Object.assign(deepClone(DEFAULT_CONFIG.ui), (cfg && cfg.ui) || {});
    out.ui.sidebarCollapsed = Boolean(out.ui.sidebarCollapsed);
    out.ui.weatherGeoMigrated = true;
    if (!weatherGeoMigrated || weatherGeoChanged) state._configMigrated = true;

    // 0.4.3：用户明确要求补上“书签/闹钟”组件。只迁移一次，避免每次启动
    // 都往布局里塞卡片；已有同类型组件时不再重复添加。
    if (!out.ui.widgets043) {
      const present = new Set(out.widgets.map((w) => w.type));
      if (!present.has('bookmarks')) {
        const preset = deepClone(DEFAULT_CONFIG.widgets.find((w) => w.type === 'bookmarks'));
        if (preset) out.widgets.push(preset);
      }
      if (!present.has('alarm')) {
        out.widgets.push({
          id: 'alarm',
          type: 'alarm',
          title: '闹钟',
          size: 'small',
          options: { time: '07:30', label: '起床', days: 'daily', enabled: true, sound: true },
        });
      }
      out.ui.widgets043 = true;
    }
    state._configMigrated = true;

    if (Number((cfg && cfg.schemaVersion) || 0) < 2) {
      const present = new Set(out.widgets.map((w) => w.type));
      for (const w of deepClone(DEFAULT_CONFIG.widgets)) {
        if ((w.type === 'runtime' || w.type === 'jsplugin') && !present.has(w.type)) {
          out.widgets.push(w);
          present.add(w.type);
        }
      }
    }
    out.schemaVersion = 2;
    return out;
  }

  function activePage() {
    return (state.config && state.config.pages || []).find((p) => p.id === state.config.activePage)
      || (state.config && state.config.pages && state.config.pages[0])
      || null;
  }

  function syncActivePage() {
    const page = activePage();
    if (page && state.config) page.widgets = state.config.widgets || [];
  }

  function configHasWidgets(cfg) {
    return Boolean(cfg && (Array.isArray(cfg.widgets)
      || (Array.isArray(cfg.pages) && cfg.pages.some((p) => p && Array.isArray(p.widgets)))));
  }

  function loadSavedConfig() {
    try {
      const raw = localStorage.getItem(STORE_KEY) || LEGACY_STORE_KEY.map((key) => localStorage.getItem(key)).find(Boolean) || null;
      if (raw) {
        const parsed = JSON.parse(raw);
        // schema 2 允许只存 pages（顶层 widgets 是可选的镜像）。只认顶层 widgets
        // 会把合法的 pages-only 配置静默丢弃并回退到默认布局。
        if (configHasWidgets(parsed)) return normalizeConfig(parsed);
      }
    } catch (_) { /* ignore */ }
    return normalizeConfig(DEFAULT_CONFIG);
  }

  async function loadNativeConfig() {
    if (!window.__OHMYDESK_NATIVE__?.standalone) return null;
    try {
      const res = await fetch('/config', { cache: 'no-store' });
      if (!res.ok) return null;
      const data = await res.json();
      if (!data?.ok || !data.config || (!Array.isArray(data.config.pages) && !Array.isArray(data.config.widgets))) return null;
      return {
        config: normalizeConfig(data.config),
        initialized: data.initialized !== false,
      };
    } catch (err) {
      console.warn('[ohmydesk] 读取配置文件失败，回退浏览器存储', err);
      return null;
    }
  }

  async function writeNativeConfig(cfg) {
    if (!window.__OHMYDESK_NATIVE__?.standalone) return null;
    const res = await fetch('/config', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(cfg),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || data?.ok === false) {
      throw new Error(data?.error || `HTTP ${res.status}`);
    }
    return data;
  }

  let nativeConfigTimer = 0;
  let nativeConfigQueue = Promise.resolve(null);

  function enqueueNativeConfigSave(cfg) {
    if (!window.__OHMYDESK_NATIVE__?.standalone) return nativeConfigQueue;
    // 排队写入，避免防抖定时器和 saveConfig() 的两次请求互相覆盖。
    const snapshot = JSON.parse(JSON.stringify(cfg));
    nativeConfigQueue = nativeConfigQueue
      .catch(() => null)
      .then(() => writeNativeConfig(snapshot))
      .catch((err) => {
        console.warn('[ohmydesk] 写入配置文件失败', err);
        return null;
      });
    return nativeConfigQueue;
  }

  function scheduleNativeConfigSave(delay = 250) {
    if (!window.__OHMYDESK_NATIVE__?.standalone) return nativeConfigQueue;
    clearTimeout(nativeConfigTimer);
    nativeConfigTimer = setTimeout(() => {
      enqueueNativeConfigSave(state.config);
    }, delay);
    return nativeConfigQueue;
  }

  async function flushNativeConfig() {
    if (!window.__OHMYDESK_NATIVE__?.standalone) return null;
    clearTimeout(nativeConfigTimer);
    return enqueueNativeConfigSave(state.config);
  }

  function persistConfig() {
    syncActivePage();
    localStorage.setItem(STORE_KEY, JSON.stringify(state.config));
    scheduleNativeConfigSave();
    window.dispatchEvent(new CustomEvent('gh:lyrics-config', { detail: state.config.lyrics || {} }));
  }

  function loadSavedCss() {
    try { return localStorage.getItem(CSS_KEY) || LEGACY_CSS_KEY.map((key) => localStorage.getItem(key)).find(Boolean) || ''; } catch (_) { return ''; }
  }

  function persistCss(css) {
    localStorage.setItem(CSS_KEY, css || '');
  }

  // =========================================================
  // API
  // =========================================================
  async function fetchJsonOnce(url, options = {}) {
    if (!url) throw new Error('缺少接口地址');
    let headers = {};
    if (options.headers) {
      if (typeof options.headers === 'string') {
        try { headers = JSON.parse(options.headers || '{}'); }
        catch (_) { throw new Error('请求头不是合法 JSON'); }
      } else {
        headers = { ...options.headers };
      }
    }
    const method = (options.method || 'GET').toUpperCase();
    const init = { method, headers, mode: 'cors', cache: 'no-store' };
    if (method !== 'GET' && options.body) {
      init.body = options.body;
      if (!headers['Content-Type'] && !headers['content-type']) headers['Content-Type'] = 'application/json';
    }
    let res;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15000);
    try {
      res = await fetch(url, { ...init, signal: controller.signal });
    } catch (err) {
      throw new Error(`网络或 CORS 拒绝：${err.message || '无法访问接口'}`);
    } finally {
      clearTimeout(timer);
    }
    const text = await res.text();
    if (!res.ok) {
      const hint = res.status === 403 ? '（GitHub 等接口可能触发限流）' : '';
      const error = new Error(`HTTP ${res.status}${hint}`);
      error.retryable = res.status === 429 || res.status >= 500;
      throw error;
    }
    try { return JSON.parse(text); }
    catch (_) { throw new Error('接口返回的不是 JSON（可能被登录页或 CORS 拦截）'); }
  }

  async function fetchJson(url, options = {}) {
    let last;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        return await fetchJsonOnce(url, options);
      } catch (err) {
        last = err;
        if (err && err.retryable === false) throw err;
        if (attempt < 2) await new Promise((r) => setTimeout(r, 700 * (attempt + 1)));
      }
    }
    throw last;
  }

  async function fetchJsonWithFallback(url, options, fixture) {
    try {
      return { data: await fetchJson(url, options), fallback: false, warning: '' };
    } catch (err) {
      if (!fixture) throw err;
      try {
        return {
          data: await fetchJson(fixture, { method: 'GET' }),
          fallback: true,
          warning: `主接口不可用：${err.message || '请求失败'}`,
        };
      } catch (_) {
        throw err;
      }
    }
  }

  function pickPath(root, path) {
    const raw = String(path || '').trim();
    if (!raw) return root;
    const parts = raw.replace(/\[(\d+)\]/g, '.$1').split('.').filter(Boolean);
    let cur = root;
    for (const part of parts) {
      if (part === '#') return Array.isArray(cur) ? cur.length : (cur && typeof cur === 'object' ? Object.keys(cur).length : 0);
      if (cur == null) return undefined;
      cur = cur[part];
    }
    return cur;
  }

  function fmtValue(v) {
    if (v == null || v === '') return '—';
    if (typeof v === 'number') return Number.isInteger(v) ? v.toLocaleString('zh-CN') : v.toFixed(2).replace(/\.00$/, '');
    if (typeof v === 'boolean') return v ? '是' : '否';
    if (Array.isArray(v)) return `${v.length} 项`;
    if (typeof v === 'object') {
      const text = JSON.stringify(v);
      return text.length > 80 ? `${text.slice(0, 77)}…` : text;
    }
    return String(v);
  }

  function seriesValues(arr) {
    if (!Array.isArray(arr)) return [];
    return arr.map((x) => {
      if (Array.isArray(x)) x = x.length > 1 ? x[1] : x[0];
      else if (x && typeof x === 'object') x = x.value ?? x.count ?? Object.values(x)[0];
      return Number(x);
    }).filter((x) => Number.isFinite(x));
  }

  async function fetchCustom(opts = {}) {
    const result = await fetchJsonWithFallback(opts.url, opts, opts.fixture);
    const data = result.data;
    const fields = Array.isArray(opts.fields) ? opts.fields : [];
    return {
      values: fields.map((f) => ({
        label: f.label || f.path || '字段',
        value: fmtValue(pickPath(data, f.path)),
        unit: f.unit || '',
      })),
      fallback: result.fallback,
      warning: result.warning,
    };
  }

  async function fetchChart(opts = {}) {
    let url = String(opts.url || '');
    let result = null;
    if (hasGeoPlaceholder(url)) {
      try {
        const geo = await resolveUserLocation();
        url = fillGeoPlaceholders(url, geo);
      } catch (err) {
        if (!opts.fixture) throw err;
        result = {
          data: await fetchJson(opts.fixture, { method: 'GET' }),
          fallback: true,
          warning: `无法获取当前地区：${err.message || err}`,
        };
      }
    }
    if (!result) result = await fetchJsonWithFallback(url, opts, opts.fixture);
    const data = result.data;
    const list = Array.isArray(opts.series) ? opts.series : [];
    const series = list.map((s, i) => ({
      name: s.name || `系列 ${i + 1}`,
      color: s.color || '',
      values: seriesValues(pickPath(data, s.path)),
    })).filter((s) => s.values.length);
    const labels = Array.isArray(pickPath(data, opts.labelsPath)) ? pickPath(data, opts.labelsPath) : [];
    return {
      series,
      labels,
      kind: opts.kind || 'area',
      unit: opts.unit || '',
      max: Number(opts.max) || 0,
      fallback: result.fallback,
      warning: result.warning,
    };
  }

  const WEATHER = {
    0: ['晴', '☀️'], 1: ['大部晴朗', '🌤️'], 2: ['多云', '⛅'], 3: ['阴', '☁️'],
    45: ['雾', '🌫️'], 48: ['雾凇', '🌫️'],
    51: ['毛毛雨', '🌦️'], 53: ['毛毛雨', '🌦️'], 55: ['毛毛雨', '🌦️'],
    56: ['冻毛毛雨', '🌧️'], 57: ['冻毛毛雨', '🌧️'],
    61: ['小雨', '🌧️'], 63: ['中雨', '🌧️'], 65: ['大雨', '🌧️'],
    66: ['冻雨', '🌧️'], 67: ['冻雨', '🌧️'],
    71: ['小雪', '🌨️'], 73: ['中雪', '🌨️'], 75: ['大雪', '🌨️'], 77: ['雪粒', '🌨️'],
    80: ['阵雨', '🌦️'], 81: ['阵雨', '🌦️'], 82: ['强阵雨', '⛈️'],
    85: ['阵雪', '🌨️'], 86: ['强阵雪', '🌨️'],
    95: ['雷暴', '⛈️'], 96: ['雷暴冰雹', '⛈️'], 99: ['雷暴冰雹', '⛈️'],
  };

  function weatherInfo(code) {
    return WEATHER[Number(code)] || ['未知', '◌'];
  }

  const USER_GEO_TTL = 30 * 60 * 1000;
  let userGeoCache = null;
  let userGeoPromise = null;

  function parseCoordinate(value, limit) {
    if (value === '' || value === null || value === undefined) return null;
    const n = Number(value);
    if (!Number.isFinite(n) || n < -limit || n > limit) return null;
    return n;
  }

  function geoFromHostPayload(data) {
    if (!data || data.ok === false) throw new Error((data && data.error) || '无法获取当前地区');
    const latitude = Number(data.latitude);
    const longitude = Number(data.longitude);
    if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) throw new Error('定位结果缺少经纬度');
    const location = String(data.location || '').trim() || '当前位置';
    return {
      location,
      latitude,
      longitude,
      source: String(data.source || 'windows'),
      accuracy: Number(data.accuracy) || 0,
    };
  }

  async function readUserGeoFromHost() {
    const endpoint = nativeHostEndpoint('/geo/locate');
    if (!endpoint) throw new Error('本机定位服务未就绪');
    const res = await fetch(endpoint, { cache: 'no-store' });
    let data = null;
    try { data = await res.json(); } catch (_) { /* ignore */ }
    if (!res.ok) throw new Error((data && data.error) || `HTTP ${res.status}`);
    return geoFromHostPayload(data);
  }

  async function readUserGeoFromIp() {
    const data = await fetchJson('https://ipwho.is/?lang=zh-CN', { method: 'GET' });
    if (data && data.success === false) throw new Error(data.message || 'IP 定位失败');
    const latitude = Number(data && data.latitude);
    const longitude = Number(data && data.longitude);
    if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) throw new Error('IP 定位结果缺少经纬度');
    const location = String((data && (data.city || data.region)) || '').trim() || '当前位置';
    return { location, latitude, longitude, source: 'ipwho.is', accuracy: 0 };
  }

  async function resolveUserLocation(force = false) {
    const now = Date.now();
    if (!force && userGeoCache && now - userGeoCache.at < USER_GEO_TTL) return userGeoCache;
    if (!force && userGeoPromise) return userGeoPromise;
    const task = (async () => {
      let geo;
      if (window.__OHMYDESK_NATIVE__?.standalone) {
        // 桌面宿主内定位由主进程完成（Windows 定位优先，直连 IP 兜底），
        // 不在 WebView 里直连 ipwho.is：浏览器请求会吃系统代理，识别成代理节点城市。
        try {
          geo = await readUserGeoFromHost();
        } catch (err) {
          throw new Error(`无法获取当前地区（${err.message || err}），可在组件设置里手动填写地名和经纬度`);
        }
      } else {
        try {
          geo = await readUserGeoFromIp();
        } catch (err) {
          throw new Error(`无法获取当前地区（${err.message || err}），可在组件设置里手动填写地名和经纬度`);
        }
      }
      return { ...geo, at: Date.now() };
    })();
    userGeoPromise = task;
    try {
      const resolved = await task;
      userGeoCache = resolved;
      return resolved;
    } finally {
      if (userGeoPromise === task) userGeoPromise = null;
    }
  }

  function hasGeoPlaceholder(rawUrl) {
    return /\{\{\s*(?:lat|latitude|lon|longitude)\s*\}\}/i.test(String(rawUrl || ''));
  }

  function fillGeoPlaceholders(rawUrl, geo) {
    return String(rawUrl || '').replace(/\{\{\s*(lat|latitude|lon|longitude)\s*\}\}/gi, (_, key) => {
      const k = String(key).toLowerCase();
      return (k === 'lat' || k === 'latitude') ? String(geo.latitude) : String(geo.longitude);
    });
  }

  async function fetchWeather(opts = {}) {
    const unit = opts.unit === 'fahrenheit' ? 'fahrenheit' : 'celsius';
    let lat = parseCoordinate(opts.latitude, 90);
    let lon = parseCoordinate(opts.longitude, 180);
    let location = String(opts.location || '').trim();
    // 地名、经纬度留空即按当前地区自动定位；手动填了经纬度则完全尊重用户配置。
    if (lat === null || lon === null) {
      const geo = await resolveUserLocation();
      if (lat === null) lat = geo.latitude;
      if (lon === null) lon = geo.longitude;
      if (!location) location = geo.location;
    }
    const url = 'https://api.open-meteo.com/v1/forecast'
      + `?latitude=${encodeURIComponent(lat)}&longitude=${encodeURIComponent(lon)}`
      + '&current=temperature_2m,relative_humidity_2m,apparent_temperature,weather_code,wind_speed_10m'
      + '&hourly=temperature_2m,weather_code,precipitation_probability'
      + '&daily=weather_code,temperature_2m_max,temperature_2m_min'
      + `&temperature_unit=${unit}&timezone=auto&forecast_days=6`;
    const result = await fetchJsonWithFallback(url, {}, opts.fixture);
    const data = result.data;
    const cur = data.current || {};
    const [desc, icon] = weatherInfo(cur.weather_code);
    const daily = data.daily || {};
    const days = (daily.time || []).map((t, i) => {
      const idx = i;
      const [d, ico] = weatherInfo((daily.weather_code || [])[idx]);
      const date = new Date(`${t}T12:00:00`);
      return {
        weekday: WEEK[date.getDay()] || t.slice(5),
        icon: ico,
        desc: d,
        min: (daily.temperature_2m_min || [])[idx],
        max: (daily.temperature_2m_max || [])[idx],
      };
    });
    const hourly = data.hourly || {};
    const hourTimes = Array.isArray(hourly.time) ? hourly.time : [];
    const nowHour = String(cur.time || '').slice(0, 13);
    let startHour = nowHour ? hourTimes.findIndex((t) => String(t || '').slice(0, 13) >= nowHour) : 0;
    if (startHour < 0) startHour = 0;
    const hours = [];
    const hourCodes = hourly.weather_code || [];
    const hourTemps = hourly.temperature_2m || [];
    const hourPrecips = hourly.precipitation_probability || [];
    for (let i = startHour; i < hourTimes.length && hours.length < 24; i += 1) {
      const temp = Number(hourTemps[i]);
      if (!Number.isFinite(temp)) continue;
      const [d, ico] = weatherInfo(hourCodes[i]);
      const time = String(hourTimes[i] || '').slice(11, 16) || '--:--';
      const precip = Number(hourPrecips[i]);
      hours.push({
        time,
        label: hours.length === 0 ? '现在' : time,
        icon: ico,
        desc: d,
        temp,
        precip: Number.isFinite(precip) ? Math.round(precip) : null,
        isNow: hours.length === 0,
      });
    }
    return {
      temp: cur.temperature_2m,
      feelsLike: cur.apparent_temperature,
      humidity: cur.relative_humidity_2m,
      windSpeed: cur.wind_speed_10m,
      icon,
      desc,
      location: location || '本地',
      unit: unit === 'fahrenheit' ? '°F' : '°C',
      daily: days,
      hourly: hours,
      fallback: result.fallback,
      warning: result.warning,
    };
  }

  function fetchBrowser() {
    const nav = navigator;
    const conn = nav.connection || nav.mozConnection || nav.webkitConnection || {};
    const offset = -new Date().getTimezoneOffset() / 60;
    const tz = `UTC${offset >= 0 ? '+' : ''}${Number.isInteger(offset) ? offset : offset.toFixed(1)}`;
    const downlink = conn.downlink ? ` · ${conn.downlink}M` : '';
    return {
      values: [
        { label: '时区', value: tz },
        { label: '语言', value: nav.language || '—' },
        { label: '视口', value: `${window.innerWidth}×${window.innerHeight}` },
        { label: 'CPU 线程', value: nav.hardwareConcurrency || '—' },
        { label: '设备内存', value: nav.deviceMemory ? `${nav.deviceMemory} GB` : '—' },
        { label: '网络', value: conn.effectiveType ? `${conn.effectiveType.toUpperCase()}${downlink}` : (nav.onLine ? '在线' : '离线') },
      ],
    };
  }

  function measureFps(ms = 450) {
    return new Promise((resolve) => {
      if (document.hidden || autoPaused || typeof requestAnimationFrame !== 'function') {
        resolve(null);
        return;
      }
      let frames = 0;
      const start = performance.now();
      const tick = (now) => {
        frames += 1;
        if (now - start >= ms) {
          resolve(Math.round((frames * 1000) / Math.max(1, now - start)));
          return;
        }
        requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    });
  }

  const RUNTIME_MIN_REFRESH = 1;
  const RUNTIME_MAX_REFRESH = 3600;
  const RUNTIME_DEFAULT_REFRESH = 2;

  function runtimeRefreshSec(value) {
    const n = Number(value);
    if (!Number.isFinite(n) || n <= 0) return RUNTIME_DEFAULT_REFRESH;
    return clamp(n, RUNTIME_MIN_REFRESH, RUNTIME_MAX_REFRESH);
  }

  function runtimeFpsWindow(refreshSec) {
    // 探测间隔越短 帧率采样窗口越短 避免一次探测占用大半个周期
    return Math.round(clamp(refreshSec * 300, 250, 450));
  }

  async function fetchRuntime(opts = {}) {
    const refreshSec = runtimeRefreshSec(opts.refresh);
    const wantFps = opts.showFps !== false;
    const readInfo = async () => {
      const url = nativeHostEndpoint('/sysinfo');
      if (!url) return null;
      const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
      const timer = ctrl ? setTimeout(() => ctrl.abort(), 2500) : 0;
      try {
        const res = await fetch(url, { cache: 'no-store', signal: ctrl?.signal });
        return res.ok ? await res.json() : null;
      } catch (_) { /* nativeHost 未运行或超时 */ }
      finally { if (timer) clearTimeout(timer); }
    };
    const fpsTask = wantFps ? measureFps(runtimeFpsWindow(refreshSec)) : Promise.resolve(null);
    // 系统指标与帧率并行探测 不再先后串行叠加等待
    const [info, measuredFps] = await Promise.all([readInfo(), fpsTask]);
    const fps = Number.isFinite(measuredFps) && measuredFps > 0 ? measuredFps : null;
    const supported = Boolean(info && info.supported);
    return {
      supported,
      cpuPercent: supported ? Number(info.cpuPercent) || 0 : null,
      memPercent: supported ? Number(info.memPercent) || 0 : null,
      memUsed: supported ? Number(info.memUsed) || 0 : 0,
      memTotal: supported ? Number(info.memTotal) || 0 : 0,
      diskPercent: supported ? Number(info.diskPercent) || 0 : null,
      diskFree: supported ? Number(info.diskFree) || 0 : 0,
      diskTotal: supported ? Number(info.diskTotal) || 0 : 0,
      uptimeSeconds: supported ? Number(info.uptimeSeconds) || 0 : 0,
      fps,
      fpsFromHost: false,
      source: supported ? 'nativeHost' : '',
      note: supported
        ? 'CPU 内存 磁盘来自 Native Host 系统 API'
        : (wantFps ? 'Native Host 未响应，只保留帧率采样' : 'Native Host 未响应'),
    };
  }

  const PLUGIN_STORAGE_PREFIX = 'ohmydesk.plugin.';
  // 旧版插件存储前缀，仅用于首启迁移。
  const LEGACY_PLUGIN_STORAGE_PREFIX = 'wallpaper_' + 'ohmydesk.plugin.';
  const PLUGIN_HTTP_LIMIT = 5 * 1024 * 1024;
  const PLUGIN_NATIVE_HOST_READ = new Set(['health', 'sysinfo', 'shortcuts', 'lyrics', 'clipboard']);
  const NATIVE_HOST_PATHS = {
    health: '/health',
    sysinfo: '/sysinfo',
    shortcuts: '/shortcuts',
    lyrics: '/lyrics',
    arknights: '/arknights',
    http: '/http',
    media: '/media',
    clipboard: '/clipboard',
    'open-url': '/open-url',
    launch: '/launch',
    convert: '/convert',
    'convert-status': '/convert/status',
    'convert-file': '/convert/file',
    'media-file': '/media-file',
  };

  function pluginManifestCacheKey(url, version = '') {
    return `${url}#${version || ''}`;
  }

  function pluginManifestFromOption(opts) {
    const inline = opts && (opts.pluginManifest || opts.manifest);
    if (!inline) return null;
    if (typeof inline === 'object') return inline;
    try { return JSON.parse(String(inline)); }
    catch (err) { throw new Error(`manifest JSON 解析失败：${err.message || err}`); }
  }

  async function loadPluginManifest(pluginUrl, opts = {}) {
    if (!PluginSecurity) throw new Error('plugin-security.js 未加载，已拒绝 JS 插件');
    const inline = pluginManifestFromOption(opts);
    if (inline) {
      const manifest = PluginSecurity.normalizeManifest(inline, {
        id: opts.pluginId || '',
        version: opts.pluginVersion || '',
      });
      manifest.resolvedRef = '';
      manifest.resolvedRefType = '';
      return manifest;
    }
    const manifestUrl = PluginSecurity.deriveManifestUrl(pluginUrl, opts.manifestUrl);
    if (!manifestUrl) {
      throw new Error('插件缺少 manifest.json；请填写 manifest 地址或使用带 manifest 的插件地址');
    }
    if (/^https?:/i.test(pluginUrl)) {
      const pluginOrigin = new URL(pluginUrl).origin;
      const manifestOrigin = new URL(manifestUrl).origin;
      if (pluginOrigin !== manifestOrigin) {
        throw new Error('manifest 必须与插件同源，拒绝加载跨源权限声明');
      }
    }
    const key = pluginManifestCacheKey(manifestUrl, opts.pluginVersion);
    if (PLUGIN_MANIFEST_CACHE.has(key)) return PLUGIN_MANIFEST_CACHE.get(key);
    let res;
    try {
      res = await fetch(manifestUrl, { cache: 'no-store', credentials: 'omit' });
    } catch (err) {
      throw new Error(`读取 manifest 失败：${err.message || err}`);
    }
    if (!res.ok) throw new Error(`读取 manifest 失败：HTTP ${res.status}`);
    let raw;
    try { raw = await res.json(); }
    catch (err) { throw new Error(`manifest 不是合法 JSON：${err.message || err}`); }
    const manifest = PluginSecurity.normalizeManifest(raw, {
      id: opts.pluginId || '',
      version: opts.pluginVersion || '',
    });
    // jsDelivr 会把 @latest 解析到具体 tag；这两个头让调用方能把安装地址
    // 固定到解析后的 tag，避免已安装插件在后台被 @latest 悄悄换代。
    manifest.resolvedRef = String(res.headers.get('x-jsd-version') || '').trim();
    manifest.resolvedRefType = String(res.headers.get('x-jsd-version-type') || '').trim().toLowerCase();
    manifest.manifestUrl = manifestUrl;
    PLUGIN_MANIFEST_CACHE.set(key, manifest);
    return manifest;
  }

  async function loadManifestForEntry(entry) {
    if (!entry || !entry.url) throw new Error('插件条目缺少 url');
    if (entry.manifestData && entry.manifestData.id === entry.id && entry.manifestData.version === entry.version) {
      return entry.manifestData;
    }
    return loadPluginManifest(entry.url, {
      pluginId: entry.id || '',
      pluginVersion: entry.version || '',
      manifestUrl: entry.manifestUrl || '',
    });
  }

  function pluginStorageBase(manifest) {
    if (!manifest || !manifest.id) throw new Error('插件 manifest 缺少 id');
    return `${PLUGIN_STORAGE_PREFIX}${manifest.id}.`;
  }

  function pluginStorageKey(manifest, key) {
    const name = String(key || '').trim();
    if (!name || name.length > 128) throw new Error('插件存储键为空或超过 128 字符');
    if (name.includes('\0')) throw new Error('插件存储键包含非法字符');
    return `${pluginStorageBase(manifest)}${name}`;
  }

  function legacyPluginStorageKey(key) {
    return `${PLUGIN_STORAGE_PREFIX}${String(key || '').trim()}`;
  }

  function migrateLegacyPluginStorage(manifest) {
    const base = pluginStorageBase(manifest);
    const legacyBase = `${LEGACY_PLUGIN_STORAGE_PREFIX}${manifest.id}.`;
    try {
      for (let i = localStorage.length - 1; i >= 0; i -= 1) {
        const k = localStorage.key(i) || '';
        if (!k.startsWith(legacyBase)) continue;
        const next = `${base}${k.slice(legacyBase.length)}`;
        if (localStorage.getItem(next) == null) localStorage.setItem(next, localStorage.getItem(k));
        localStorage.removeItem(k);
      }
    } catch (_) { /* ignore */ }
  }

  function readPluginStorage(manifest, key, fallback = null) {
    try {
      migrateLegacyPluginStorage(manifest);
      const scoped = pluginStorageKey(manifest, key);
      let raw = localStorage.getItem(scoped);
      if (raw == null) {
        // 0.4.x 只有一个全局命名空间；第一次读取时迁移到插件自己的命名空间。
        const legacy = `${LEGACY_PLUGIN_STORAGE_PREFIX}${String(key || '').trim()}`;
        const old = localStorage.getItem(legacy);
        if (old != null) {
          localStorage.setItem(scoped, old);
          localStorage.removeItem(legacy);
          raw = old;
        }
      }
      return raw == null ? fallback : JSON.parse(raw);
    } catch (_) {
      return fallback;
    }
  }

  function writePluginStorage(manifest, key, value) {
    const raw = JSON.stringify(value);
    if (raw.length > 100000) throw new Error('插件存储值超过 100KB');
    localStorage.setItem(pluginStorageKey(manifest, key), raw);
    return true;
  }

  function removePluginStorage(manifest, key) {
    localStorage.removeItem(pluginStorageKey(manifest, key));
    return true;
  }

  function listPluginStorage(manifest, prefix = '') {
    const base = pluginStorageBase(manifest);
    const p = String(prefix || '');
    const out = [];
    for (let i = 0; i < localStorage.length; i += 1) {
      const k = localStorage.key(i) || '';
      if (!k.startsWith(base)) continue;
      const name = k.slice(base.length);
      if (name.startsWith(p)) out.push(name);
    }
    return out.sort();
  }

  function requirePluginApi(manifest, name) {
    if (!manifest || !Array.isArray(manifest.apis)) throw new Error('插件没有 manifest');
    if (manifest.apis.includes('*') || manifest.apis.includes(name)) return;
    throw new Error(`插件未在 manifest 声明 API：${name}`);
  }

  function requireNativeHostOp(manifest, op) {
    if (!manifest || !Array.isArray(manifest.nativeHost)) throw new Error('插件没有 manifest');
    if (manifest.nativeHost.includes('*') || manifest.nativeHost.includes(op)) return;
    throw new Error(`插件未在 manifest 声明 Native Host：${op}`);
  }

  function pluginHttpOptions(raw) {
    const options = raw && typeof raw === 'object' ? raw : {};
    const method = String(options.method || 'GET').toUpperCase();
    if (method !== 'GET' && method !== 'POST') throw new Error('插件 HTTP 只允许 GET / POST');
    let headers = {};
    if (options.headers) {
      if (typeof options.headers === 'string') headers = JSON.parse(options.headers || '{}');
      else headers = { ...options.headers };
    }
    for (const key of Object.keys(headers)) {
      const lower = key.toLowerCase();
      if (lower === 'cookie' || lower === 'host' || lower === 'origin' || lower === 'referer') delete headers[key];
    }
    const init = {
      method,
      headers,
      mode: 'cors',
      credentials: 'omit',
      cache: 'no-store',
      redirect: 'follow',
    };
    if (method !== 'GET' && options.body != null) {
      init.body = typeof options.body === 'string' ? options.body : JSON.stringify(options.body);
      if (!Object.keys(headers).some((key) => key.toLowerCase() === 'content-type')) {
        init.headers['Content-Type'] = 'application/json';
      }
    }
    const timeout = clamp(Number(options.timeout) || 15000, 1000, 30000);
    return { init, timeout };
  }

  function pluginCookieValue(rawOptions) {
    const options = rawOptions && typeof rawOptions === 'object' ? rawOptions : {};
    const raw = options.cookie !== undefined ? options.cookie : options.cookies;
    if (raw == null || raw === '') return '';
    let cookie = '';
    if (typeof raw === 'string') {
      cookie = raw;
    } else if (Array.isArray(raw)) {
      cookie = raw.map((item) => String(item || '').trim()).filter(Boolean).join('; ');
    } else if (typeof raw === 'object') {
      cookie = Object.entries(raw)
        .filter(([key, value]) => key && value != null)
        .map(([key, value]) => `${key}=${value}`)
        .join('; ');
    } else {
      throw new Error('options.cookie 必须是字符串或对象');
    }
    cookie = cookie.trim();
    if (!cookie) return '';
    if (cookie.length > 16 * 1024 || /[\r\n]/.test(cookie)) {
      throw new Error('Cookie 过长或包含非法换行');
    }
    return cookie;
  }

  // 仅用于 apis: ["http"] 的通用 HTTP 代理回退：不再要求额外声明 nativeHost: ["http"]，
  // 但目标仍受 manifest.cors / allowLocalNetwork 与宿主 /http 校验约束。
  async function nativeHostRequest(manifest, op, params = {}) {
    if (op !== 'http') throw new Error(`未授权的本机服务接口：${op}`);
    const body = (params && params.body) || {};
    const target = String(body && body.url || '').trim();
    const check = PluginSecurity.originAllowed(manifest, target);
    if (!check.ok) throw new Error(`CORS 拒绝：${check.reason}`);
    const endpoint = nativeHostEndpoint(NATIVE_HOST_PATHS.http);
    if (!endpoint) throw new Error('Native Host 未启动或没有配置地址');
    const res = await fetch(endpoint, {
      method: 'POST',
      cache: 'no-store',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      let detail = '';
      try {
        const payload = await res.json();
        const raw = payload && (payload.error || payload.message);
        if (raw) detail = typeof raw === 'string' ? raw : JSON.stringify(raw);
      } catch (_) { /* 错误体不是 JSON 时保留状态码 */ }
      throw new Error(`本机服务 HTTP ${res.status}${detail ? `：${detail}` : ''}`);
    }
    return res.json();
  }

  async function pluginNativeHostHttpRequest(manifest, url, options, cookie, allowWithoutNativeHostPermission = false) {
    if (!allowWithoutNativeHostPermission) {
      requireNativeHostOp(manifest, 'http');
    } else {
      // apis: ["http"] 已经授权 HTTP，只是旧 nativeHost 没声明时也允许走本机代理。
      requirePluginApi(manifest, 'http');
      const check = PluginSecurity.originAllowed(manifest, url);
      if (!check.ok) throw new Error(`CORS 拒绝：${check.reason}`);
    }
    const { init, timeout } = pluginHttpOptions(options);
    const headers = {};
    for (const [key, value] of Object.entries(init.headers || {})) {
      if (key.toLowerCase() === 'cookie' || key.toLowerCase() === 'host') continue;
      headers[key] = String(value);
    }
    const body = {
      url,
      method: init.method,
      headers,
      body: init.body == null ? '' : String(init.body),
      cookie,
      timeout,
      allowLocalNetwork: manifest.allowLocalNetwork === true,
    };
    const result = allowWithoutNativeHostPermission
      ? await nativeHostRequest(manifest, 'http', { body })
      : await pluginNativeHostCall(manifest, 'http', { body });
    if (!result || result.ok === false) {
      throw new Error((result && result.error) || 'Native Host 请求失败');
    }
    const status = Number(result.status) || 0;
    if (status && (status < 200 || status >= 300)) throw new Error(`HTTP ${status}`);
    const text = String(result.body == null ? '' : result.body);
    if (text.length > PLUGIN_HTTP_LIMIT) throw new Error('接口响应超过 5MB，已拦截');
    return text;
  }

  async function pluginHttpRequest(manifest, params = {}) {
    requirePluginApi(manifest, 'http');
    const url = String(params.url || '').trim();
    if (!url) throw new Error('缺少接口地址');
    const check = PluginSecurity.originAllowed(manifest, url);
    if (!check.ok) throw new Error(`CORS 拒绝：${check.reason}`);
    const rawOptions = params.options && typeof params.options === 'object' ? params.options : {};
    const cookie = pluginCookieValue(rawOptions);
    if (cookie || rawOptions.credentials === 'include') {
      if (!cookie) throw new Error('带 Cookie 的请求需要传 options.cookie；本机服务没有浏览器 Cookie 罐');
      return pluginNativeHostHttpRequest(manifest, url, rawOptions, cookie);
    }
    const { init, timeout } = pluginHttpOptions(params.options);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeout);
    let res;
    try {
      res = await fetch(url, { ...init, signal: controller.signal });
    } catch (err) {
      if (err && err.name === 'AbortError') throw new Error('请求超时');
      // WebView2 直连失败时改走 Native Host 的本机 HTTP 代理：它能走系统代理，
      // 也绕开浏览器 CORS。apis: ["http"] 已在上面校验，cors 白名单保持不变。
      try {
        return await pluginNativeHostHttpRequest(manifest, url, rawOptions, '', true);
      } catch (nativeErr) {
        throw new Error(`网络或 CORS 拒绝：${err.message || '无法访问接口'}；本机代理也失败：${nativeErr.message || nativeErr}`);
      }
    } finally {
      clearTimeout(timer);
    }
    if (res.url) {
      const finalCheck = PluginSecurity.originAllowed(manifest, res.url);
      if (!finalCheck.ok) throw new Error(`重定向到未声明域，已拦截：${finalCheck.reason}`);
    }
    const length = Number(res.headers.get('content-length') || 0);
    if (length > PLUGIN_HTTP_LIMIT) throw new Error('接口响应超过 5MB，已拦截');
    const text = await res.text();
    if (text.length > PLUGIN_HTTP_LIMIT) throw new Error('接口响应超过 5MB，已拦截');
    if (!res.ok) {
      // GitHub 一类站点在国内直连常被 403/429 或 TLS 拦截；改走本机代理再试一次。
      if (res.status === 403 || res.status === 429 || res.status >= 500) {
        try {
          return await pluginNativeHostHttpRequest(manifest, url, rawOptions, '', true);
        } catch (_) { /* 本机代理也失败时保留原始 HTTP 状态 */ }
      }
      throw new Error(`HTTP ${res.status}`);
    }
    return text;
  }

  async function pluginHttpFetch(manifest, params = {}) {
    const text = await pluginHttpRequest(manifest, params);
    try { return JSON.parse(text); }
    catch (_) { throw new Error('接口返回的不是 JSON'); }
  }

  async function pluginHttpText(manifest, params = {}) {
    return pluginHttpRequest(manifest, params);
  }

  const PLUGIN_NOTIFY_LOG = new Map();

  function pluginNotify(manifest, params = {}) {
    requirePluginApi(manifest, 'notify');
    const message = String(params.message || '').trim();
    if (!message) throw new Error('通知内容不能为空');
    if (message.length > 240) throw new Error('通知内容超过 240 字符');
    const now = Date.now();
    const key = String(manifest.id || '');
    const recent = (PLUGIN_NOTIFY_LOG.get(key) || []).filter((ts) => now - ts < 60000);
    if (recent.length >= 20) throw new Error('通知过于频繁，请稍后再试');
    recent.push(now);
    PLUGIN_NOTIFY_LOG.set(key, recent);
    toast(message, params.level === 'err' ? 'err' : 'ok');
    return true;
  }

  const PLUGIN_OPEN_LOG = new Map();

  async function pluginOpenExternal(manifest, params = {}) {
    requirePluginApi(manifest, 'openExternal');
    const url = String(params.url || '');
    if (!/^https?:\/\//i.test(url)) throw new Error('只允许打开 http(s) 链接');
    const now = Date.now();
    const key = String(manifest.id || '');
    const recent = (PLUGIN_OPEN_LOG.get(key) || []).filter((ts) => now - ts < 60000);
    if (recent.length >= 10) throw new Error('打开链接过于频繁，请稍后再试');
    recent.push(now);
    PLUGIN_OPEN_LOG.set(key, recent);
    if (isDesktopOverlay()) return openExternalFromOverlay(url);
    window.open(url, '_blank', 'noopener,noreferrer');
    return true;
  }

  async function pluginClipboardRead(manifest) {
    requirePluginApi(manifest, 'clipboard');
    let text = '';
    // 壁纸 CEF 里 navigator.clipboard.readText() 可能一直 pending；
    // 有 nativeHost 时优先走它的只读接口。
    const endpoint = nativeHostEndpoint('/clipboard');
    if (endpoint) {
      try {
        const res = await fetch(endpoint, { cache: 'no-store' });
        if (res.ok) {
          const data = await res.json();
          text = String(data.text || '');
        }
      } catch (_) { /* 回退浏览器剪贴板 */ }
    }
    if (!text && navigator.clipboard?.readText) {
      try {
        text = await Promise.race([
          navigator.clipboard.readText(),
          new Promise((resolve) => window.setTimeout(() => resolve(''), 700)),
        ]);
      } catch (_) { /* ignore */ }
    }
    return String(text || '').slice(0, 100000);
  }

  async function pluginNativeHostCall(manifest, op, params = {}) {
    requireNativeHostOp(manifest, op);
    if (op === 'http') {
      // 通用 Cookie 代理也必须服从 manifest.cors；否则 nativeHost: ["http"]
      // 会变成绕过域名白名单的任意请求入口。
      const target = String(params && params.body && params.body.url || '').trim();
      const check = PluginSecurity.originAllowed(manifest, target);
      if (!check.ok) throw new Error(`CORS 拒绝：${check.reason}`);
    }
    const path = NATIVE_HOST_PATHS[op];
    if (!path) throw new Error(`未知本机服务接口：${op}`);
    const query = { ...(params && typeof params.query === 'object' ? params.query : {}) };
    delete query.op;
    delete query.token;
    const method = String(params && params.method || (params && params.body != null ? 'POST' : 'GET')).toUpperCase();
    if (method !== 'GET' && method !== 'POST') throw new Error('本机服务只允许 GET / POST');
    const endpoint = nativeHostEndpoint(path, method === 'GET' ? query : {});
    if (!endpoint) throw new Error('Native Host 未启动或没有配置地址');
    if (method === 'GET' && PLUGIN_NATIVE_HOST_READ.has(op)) {
      const apiEndpoint = nativeHostEndpoint('/api', { op, ...query });
      if (apiEndpoint) {
        try {
          const unified = await fetchJsonLoose(apiEndpoint, 5000);
          if (unified && unified.ok && unified.data !== undefined) return unified.data;
          if (unified && unified.error) throw new Error(unified.error);
        } catch (err) {
          // 0.4.x nativeHost 没有 /api，回退到旧端点；401 等明确错误不要掩盖。
          if (!/HTTP 404|HTTP 405|接口返回的不是 JSON/.test(String(err.message || err))) throw err;
        }
      }
    }
    const init = { method, cache: 'no-store' };
    if (method === 'POST') {
      init.headers = { 'Content-Type': 'application/json' };
      let body = (params && params.body) || {};
      if (op === 'http') {
        // 通用 HTTP 代理的局域网权限只由 manifest 决定。直连 nativeHost.post('http')
        // 调用者可以自带任意 body 字段，这里必须覆盖而不能透传。
        const source = body && typeof body === 'object' && !Array.isArray(body) ? body : {};
        body = { ...source, allowLocalNetwork: manifest.allowLocalNetwork === true };
      }
      init.body = JSON.stringify(body);
    }
    const res = await fetch(endpoint, init);
    if (!res.ok) {
      let detail = '';
      try {
        const payload = await res.json();
        const raw = payload && (payload.error || payload.message);
        if (raw) detail = typeof raw === 'string' ? raw : JSON.stringify(raw);
      } catch (_) { /* 错误体不是 JSON 时保留状态码 */ }
      throw new Error(`本机服务 HTTP ${res.status}${detail ? `：${detail}` : ''}`);
    }
    return res.json();
  }

  const PLUGIN_SIDECAR_CALLS = new Map();

  // Python sidecar：真正的外部脚本通道。方法名由插件自定义，
  // 宿主只负责进程与超时；权限边界写在 manifest（sidecar 一律高危）。
  async function pluginSidecarCall(manifest, params = {}) {
    const sidecar = manifest && manifest.sidecar;
    if (!sidecar) throw new Error('插件没有声明 sidecar');
    const method = String(params.method || '').trim();
    if (!/^[A-Za-z][A-Za-z0-9._-]{0,63}$/.test(method)) throw new Error(`sidecar 方法名非法：${method}`);
    const key = String(manifest.id || '');
    const now = Date.now();
    const recent = (PLUGIN_SIDECAR_CALLS.get(key) || []).filter((ts) => now - ts < 60000);
    if (recent.length >= 60) throw new Error('sidecar 调用过于频繁，请稍后再试');
    recent.push(now);
    PLUGIN_SIDECAR_CALLS.set(key, recent);

    const args = params && typeof params.params === 'object' && params.params ? params.params : {};
    const res = await fetch('/plugins/sidecar/call', {
      method: 'POST',
      cache: 'no-store',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pluginId: key, method, params: args }),
    });
    let data = null;
    try { data = await res.json(); } catch (_) { /* 非 JSON 错误体 */ }
    if (!res.ok || !data || data.ok !== true) {
      const detail = data && (data.error || data.message);
      throw new Error(`sidecar 调用失败${detail ? `：${detail}` : `（HTTP ${res.status}）`}`);
    }
    return data.data;
  }

  const PluginHostApi = {
    async dispatch(manifest, method, params = {}) {
      switch (method) {
        case 'http.fetch':
          return pluginHttpFetch(manifest, params);
        case 'http.text':
          return pluginHttpText(manifest, params);
        case 'ui.notify':
          return pluginNotify(manifest, params);
        case 'clipboard.read':
          return pluginClipboardRead(manifest);
        case 'storage.get':
          requirePluginApi(manifest, 'storage');
          return readPluginStorage(manifest, params.key, params.fallback ?? null);
        case 'storage.set':
          requirePluginApi(manifest, 'storage');
          return writePluginStorage(manifest, params.key, params.value);
        case 'storage.remove':
          requirePluginApi(manifest, 'storage');
          return removePluginStorage(manifest, params.key);
        case 'storage.keys':
          requirePluginApi(manifest, 'storage');
          return listPluginStorage(manifest, params.prefix || '');
        case 'storage.estimate':
          requirePluginApi(manifest, 'storage');
          return (navigator.storage && navigator.storage.estimate)
            ? navigator.storage.estimate()
            : null;
        case 'nativeHost.call':
          return pluginNativeHostCall(manifest, String(params.op || ''), params.params || {});
        case 'sidecar.call':
          return pluginSidecarCall(manifest, params);
        case 'ui.openExternal':
          return pluginOpenExternal(manifest, params);
        default:
          throw new Error(`未知插件 API：${method}`);
      }
    },
  };

  function pluginCtx(manifest, workerSide = false) {
    return {
      env: {
        worker: workerSide,
        timezone: (() => {
          try { return Intl.DateTimeFormat().resolvedOptions().timeZone || '—'; }
          catch (_) { return '—'; }
        })(),
        language: navigator.language || '—',
        pageUrl: location.href,
        now: new Date().toISOString(),
      },
      manifest: manifest ? { ...manifest } : null,
      fetchJson: (url, options = {}) => PluginHostApi.dispatch(manifest, 'http.fetch', { url, options }),
      fetchText: (url, options = {}) => PluginHostApi.dispatch(manifest, 'http.text', { url, options }),
      pickPath,
      fmtBytes,
      storageEstimate: () => PluginHostApi.dispatch(manifest, 'storage.estimate', {}),
      sleep: (ms) => new Promise((r) => setTimeout(r, Math.max(0, Number(ms) || 0))),
      api: {
        call: (method, params = {}) => PluginHostApi.dispatch(manifest, method, params),
      },
      sidecar: manifest && manifest.sidecar
        ? { call: (method, params = {}) => PluginHostApi.dispatch(manifest, 'sidecar.call', { method, params }) }
        : undefined,
      nativeHost: {
        get: (op, params = {}) => PluginHostApi.dispatch(manifest, 'nativeHost.call', { op, params: { ...params, method: 'GET' } }),
        post: (op, params = {}) => PluginHostApi.dispatch(manifest, 'nativeHost.call', { op, params: { ...params, method: 'POST' } }),
      },
      storage: {
        get: (key, fallback = null) => PluginHostApi.dispatch(manifest, 'storage.get', { key, fallback }),
        set: (key, value) => PluginHostApi.dispatch(manifest, 'storage.set', { key, value }),
        remove: (key) => PluginHostApi.dispatch(manifest, 'storage.remove', { key }),
        keys: (prefix = '') => PluginHostApi.dispatch(manifest, 'storage.keys', { prefix }),
      },
      ui: {
        openExternal: (url) => PluginHostApi.dispatch(manifest, 'ui.openExternal', { url }),
        notify: (message, level = 'ok') => PluginHostApi.dispatch(manifest, 'ui.notify', { message, level }),
      },
      clipboard: {
        readText: () => PluginHostApi.dispatch(manifest, 'clipboard.read', {}),
      },
    };
  }

  function normalizePluginResult(data) {
    if (data == null) return { view: 'text', text: '插件没有返回数据' };
    if (typeof data !== 'object') return { view: 'text', text: String(data) };
    return data;
  }

  // 主线程回退会让插件直接拿到 window/fetch，等于绕过 manifest；安全模式下只允许 Worker。
  async function runJsPluginWorker(pluginUrl, manifest, options, timeout) {
    const workerUrl = await getPluginWorkerUrl();
    return new Promise((resolve, reject) => {
      let worker;
      let settled = false;
      const finish = (fn, value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        try { if (worker) worker.terminate(); } catch (_) { /* ignore */ }
        fn(value);
      };
      const timer = setTimeout(() => finish(reject, new Error('插件执行超时')), timeout + 500);
      try {
        worker = new Worker(workerUrl, { type: 'module' });
      } catch (err) {
        finish(reject, new Error(`无法创建插件 Worker：${err.message || err}`));
        return;
      }
      worker.onmessage = async (event) => {
        const payload = event.data || {};
        if (payload.__host) {
          try {
            const data = await PluginHostApi.dispatch(manifest, payload.method, payload.params || {});
            worker.postMessage({ __hostReply: true, id: payload.id, ok: true, data });
          } catch (err) {
            worker.postMessage({ __hostReply: true, id: payload.id, ok: false, error: err.message || String(err) });
          }
          return;
        }
        if (payload.ok) {
          finish(resolve, { ...normalizePluginResult(payload.data), pluginRuntime: 'Worker', pluginManifest: manifest });
        } else {
          finish(reject, new Error(payload.error || '插件执行失败'));
        }
      };
      worker.onerror = (event) => {
        finish(reject, new Error(event.message || '插件 Worker 加载失败'));
      };
      worker.postMessage({
        pluginUrl,
        pluginId: manifest.id,
        options: options || {},
        pageUrl: location.href,
        timeout,
        manifest: {
          id: manifest.id,
          name: manifest.name,
          version: manifest.version,
          apis: manifest.apis,
          cors: manifest.cors,
          nativeHost: manifest.nativeHost,
          sidecar: manifest.sidecar,
        },
      });
    });
  }

  async function fetchJsPlugin(opts = {}) {
    const raw = String(opts.pluginUrl || '').trim();
    const code = String(opts.pluginCode || '').trim();
    if (!raw && !code) throw new Error('插件地址和脚本内容都为空');
    let pluginUrl = raw && /^(https?:|data:|blob:)/i.test(raw)
      ? raw
      : (raw ? new URL(raw, location.href).href : '');
    if (code && !opts.manifestUrl && !opts.pluginManifest && !opts.manifest) {
      throw new Error('内联脚本缺少 manifest；请在 manifest 地址里声明权限');
    }
    const manifest = await loadPluginManifest(code ? (opts.manifestUrl || '') : pluginUrl, {
      ...opts,
      pluginId: opts.pluginId || '',
    });
    if (!manifest) throw new Error('插件缺少 manifest');
    if (PluginSecurity.isRemotePluginUrl(pluginUrl) && !/^https:/i.test(pluginUrl)) {
      throw new Error('远程插件必须使用 HTTPS');
    }
    const timeout = clamp(Number(opts.timeout) || 8000, 1000, 30000);
    // sidecar 的真实超时由 manifest.sidecar.timeoutMs 决定；Worker 外层必须留出
    // 进程启动和 IPC 的余量，否则默认 8 秒会提前杀掉合法的 15 秒 sidecar 调用。
    const workerTimeout = WidgetRetry.effectiveWorkerTimeout(timeout, manifest);
    let blobUrl = '';
    try {
      // 入口脚本一律先由页面 fetch 成源码，再以 Blob module 交给 Worker。
      // 这样 Worker 不再需要放行 cdn.jsdelivr.net 等远程脚本源，插件内部即使
      // 动态 import 外部 URL 也只能落到自己的 CSP 之外（被拦截）。
      let source = code;
      if (!source) {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), timeout);
        try {
          const res = await fetch(pluginUrl, {
            cache: 'no-store',
            credentials: 'omit',
            signal: controller.signal,
          });
          if (!res.ok) throw new Error(`读取插件脚本失败：HTTP ${res.status}`);
          source = await res.text();
        } catch (err) {
          if (err && err.name === 'AbortError') throw new Error('插件脚本加载超时');
          const message = err && err.message ? err.message : String(err);
          throw new Error(message.startsWith('读取插件脚本失败') ? message : `读取插件脚本失败：${message}`);
        } finally {
          clearTimeout(timer);
        }
      }
      blobUrl = URL.createObjectURL(new Blob([source], { type: 'text/javascript' }));
      pluginUrl = blobUrl;
      return await runJsPluginWorker(pluginUrl, manifest, opts, workerTimeout);
    } finally {
      if (blobUrl) setTimeout(() => URL.revokeObjectURL(blobUrl), 5000);
    }
  }

  // 歌词插件是唯一取词实现：壁纸媒体条和底部播放条都走这里，
  // 页面不再保留 lyrics-engine 之类的内置模块。
  const LYRICS_PLUGIN_URL = './plugins/lyrics.js';

  async function lookupLyrics(opts = {}) {
    const data = await fetchJsPlugin({
      pluginUrl: LYRICS_PLUGIN_URL,
      title: String(opts.title || '').trim(),
      artist: String(opts.artist || '').trim(),
      album: String(opts.album || '').trim(),
      duration: Number(opts.duration) || 0,
      providers: String(opts.providers || ''),
      localLrc: String(opts.localLrc || ''),
      showTranslation: opts.showTranslation,
      timeout: 20000,
    });
    return data && typeof data === 'object' ? data : null;
  }

  // 给第三方脚本的最小入口；宿主仍按 manifest 校验权限。
  window.OhmydeskRunPlugin = (pluginUrl, options = {}) => fetchJsPlugin({
    pluginUrl,
    timeout: Number(options.timeout) || 20000,
    ...options,
  });
  window.OhmydeskLyricsLookup = lookupLyrics;

  async function fetchWidgetData(w) {
    const opts = w.options || {};
    switch (w.type) {
      case 'weather': return fetchWeather(opts);
      case 'custom': return fetchCustom(opts);
      case 'chart': return fetchChart(opts);
      case 'browser': return fetchBrowser(opts);
      case 'runtime': return fetchRuntime(opts);
      case 'jsplugin': return fetchJsPlugin(opts);
      default: throw new Error(`静态版不支持 ${w.type} 请改用天气 / 自定义 API / 图表 / 书签 / JS 插件`);
    }
  }

  function toast(msg, type = 'ok', duration = 2200) {
    const wrap = $('#toastWrap');
    if (!wrap) return null;
    const el = document.createElement('div');
    const setType = (next) => {
      el.className = `toast${next === 'err' ? ' err' : ''}${next === 'progress' ? ' progress' : ''}`;
    };
    setType(type);
    el.textContent = msg;
    wrap.appendChild(el);
    let fadeTimer = 0;
    let removeTimer = 0;
    const close = (delay = 0) => {
      clearTimeout(fadeTimer);
      clearTimeout(removeTimer);
      const fade = () => {
        el.style.opacity = '0';
        el.style.transform = 'translateY(8px)';
        removeTimer = setTimeout(() => el.remove(), 400);
      };
      if (delay > 0) fadeTimer = setTimeout(fade, delay);
      else fade();
    };
    if (duration > 0) close(duration);
    return {
      el,
      update(text, nextType = 'ok', nextDuration = 2200) {
        clearTimeout(fadeTimer);
        clearTimeout(removeTimer);
        setType(nextType);
        el.textContent = text;
        el.style.opacity = '1';
        el.style.transform = 'translateY(0)';
        if (nextDuration > 0) close(nextDuration);
      },
      close,
    };
  }

  async function copyText(text, okMessage = '已复制') {
    const value = String(text ?? '');
    try {
      if (window.__OHMYDESK_NATIVE__?.standalone) {
        const res = await fetch('/clipboard', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ text: value }),
        });
        if (!res.ok) throw new Error('剪贴板不可用');
      } else {
        await navigator.clipboard.writeText(value);
      }
    } catch (_) {
      try {
        await navigator.clipboard.writeText(value);
      } catch (__) {
        const area = document.createElement('textarea');
        area.value = value;
        area.style.cssText = 'position:fixed;left:-9999px;top:0';
        document.body.appendChild(area);
        area.select();
        const ok = document.execCommand('copy');
        area.remove();
        if (!ok) throw new Error('剪贴板不可用');
      }
    }
    toast(okMessage, 'ok');
  }

  // ---------------------------------------------------------
  // 页面级错误兜底：CEF/脚本异常时至少给一个可操作的页面提示，
  // 不再把整个界面换成一整页 Chromium 错误或空白。
  // ---------------------------------------------------------
  function pageErrorText(err) {
    if (!err) return '未知错误';
    if (typeof err === 'string') return err;
    if (err.message) return String(err.message);
    try { return JSON.stringify(err); } catch (_) { return String(err); }
  }

  function showPageError(err, context = '页面运行异常') {
    const msg = pageErrorText(err);
    if (/ResizeObserver loop|Script error\.?$/i.test(msg)) return;
    let panel = $('#appError');
    if (!panel) {
      panel = document.createElement('div');
      panel.id = 'appError';
      panel.className = 'app-error';
      panel.setAttribute('role', 'alert');
      panel.innerHTML = `
        <div class="app-error-head">
          <strong id="appErrorTitle"></strong>
          <button class="app-error-close" type="button" aria-label="关闭错误提示">×</button>
        </div>
        <p id="appErrorMessage"></p>
        <pre id="appErrorDetail" hidden></pre>
        <div class="app-error-actions">
          <button class="btn ghost tiny" type="button" data-app-error-close>收起</button>
          <button class="btn tiny" type="button" data-app-error-reload>刷新页面</button>
        </div>`;
      (document.body || document.documentElement).appendChild(panel);
      panel.addEventListener('click', (event) => {
        if (event.target.closest('[data-app-error-reload]')) { location.reload(); return; }
        if (event.target.closest('[data-app-error-close]') || event.target.closest('.app-error-close')) {
          panel.remove();
        }
      });
    }
    const title = $('#appErrorTitle', panel);
    const body = $('#appErrorMessage', panel);
    const detail = $('#appErrorDetail', panel);
    if (title) title.textContent = context;
    if (body) {
      body.textContent = msg;
      body.title = msg;
    }
    if (detail) {
      const extra = err && err.stack ? String(err.stack) : '';
      detail.textContent = extra;
      detail.hidden = !extra;
    }
    panel.hidden = false;
    // 只在第一次异常时弹提示，后续异常更新面板即可，避免刷屏。
    if (!window.__ohmydeskErrorToastShown) {
      window.__ohmydeskErrorToastShown = true;
      toast(`页面异常：${shortText(msg, 80)}`, 'err');
    }
  }

  function installGlobalErrorGuard() {
    if (window.__ohmydeskErrorGuard) return;
    window.__ohmydeskErrorGuard = true;
    window.addEventListener('error', (event) => {
      if (!event || (event.target && event.target !== window && !event.error)) return;
      showPageError(event.error || event.message, '脚本错误');
    });
    window.addEventListener('unhandledrejection', (event) => {
      showPageError(event.reason || '未处理的异步异常', '异步错误');
    });
  }

  // 壁纸模式的 CEF 对原生 confirm 支持很差 统一走页面内确认框
  function settleConfirm(ok) {
    const modal = $('#ghConfirm');
    if (modal) modal.hidden = true;
    const resolve = confirmResolver;
    confirmResolver = null;
    if (resolve) resolve(Boolean(ok));
  }

  function shellConfirm(message, options = {}) {
    const modal = $('#ghConfirm');
    if (!modal) return Promise.resolve(window.confirm(message));
    if (confirmResolver) settleConfirm(false);
    const title = $('#ghConfirmTitle');
    const lead = $('#ghConfirmLead');
    const text = $('#ghConfirmText');
    const extra = $('#ghConfirmExtra');
    const ok = $('#ghConfirmOk');
    const cancel = $('#ghConfirmCancel');
    if (title) title.textContent = options.title || '确认操作';
    let hasLead = false;
    if (lead) {
      const leadHtml = String(options.leadHtml || '').trim();
      if (leadHtml) {
        lead.innerHTML = PluginSecurity && typeof PluginSecurity.sanitizeHtml === 'function'
          ? PluginSecurity.sanitizeHtml(leadHtml)
          : leadHtml;
        hasLead = true;
      } else {
        lead.innerHTML = '';
      }
      lead.hidden = !hasLead;
    }
    if (text) {
      text.textContent = String(message || '');
      text.hidden = !String(message || '');
    }
    let hasExtra = false;
    if (extra) {
      const extraHtml = String(options.extraHtml || '').trim();
      if (extraHtml) {
        extra.innerHTML = PluginSecurity && typeof PluginSecurity.sanitizeHtml === 'function'
          ? PluginSecurity.sanitizeHtml(extraHtml)
          : extraHtml;
        hasExtra = true;
      } else {
        extra.innerHTML = '';
      }
      extra.hidden = !hasExtra;
    }
    modal.classList.toggle('gh-confirm-has-lead', hasLead);
    modal.classList.toggle('gh-confirm-wide', Boolean(options.wide || hasExtra));
    if (ok) {
      ok.textContent = options.okText || '确定';
      ok.classList.toggle('gh-confirm-ok', options.danger !== false);
    }
    if (cancel) cancel.textContent = options.cancelText || '取消';
    modal.hidden = false;
    window.setTimeout(() => ok?.focus(), 30);
    return new Promise((resolve) => {
      confirmResolver = resolve;
    });
  }

  // =========================================================
  // 待机隐藏：无操作 N 秒后只留背景 单击恢复
  // =========================================================
  function idleEnabled() {
    // 桌面注入模式下鼠标被桌面图标层吃掉，页面收不到 pointermove；
    // 桌面覆盖层收不到桌面图标层的鼠标移动，空闲淡出会直接黑屏，因此强制常显。
    if (window.__OHMYDESK_DESKTOP__) return false;
    return Boolean(state.config && state.config.idleFade !== false);
  }

  function idleSeconds() {
    return clamp(Number(state.config?.idleSeconds) || 60, 5, 3600);
  }

  function idleSuspended() {
    const modal = $('#modal');
    return Boolean(state.editing || (modal && !modal.hidden));
  }

  function clearIdleTimer() {
    if (state.idleTimer) {
      clearTimeout(state.idleTimer);
      state.idleTimer = 0;
    }
  }

  function revealIdle() {
    if (!state.idleHidden) return;
    state.idleHidden = false;
    document.body.classList.remove('idle-hidden');
  }

  function hideIdle() {
    state.idleTimer = 0;
    if (!idleEnabled() || idleSuspended() || document.hidden) {
      resetIdleTimer();
      return;
    }
    state.idleHidden = true;
    document.body.classList.add('idle-hidden');
  }

  function resetIdleTimer() {
    clearIdleTimer();
    if (!idleEnabled() || idleSuspended()) {
      revealIdle();
      return;
    }
    if (state.idleHidden) return;
    state.idleTimer = window.setTimeout(hideIdle, idleSeconds() * 1000);
  }

  function noteIdleActivity(event) {
    if (state.idleHidden) {
      if (event?.type === 'pointerdown' || event?.type === 'touchstart' || event?.type === 'keydown') {
        revealIdle();
        resetIdleTimer();
      }
      return;
    }
    const now = Date.now();
    if (event?.type === 'pointermove' && now - state.idleActivityAt < 180) return;
    state.idleActivityAt = now;
    resetIdleTimer();
  }

  function startIdleFade() {
    if (state.idleBound) return;
    state.idleBound = true;
    ['pointerdown', 'pointermove', 'keydown', 'wheel', 'touchstart', 'scroll'].forEach((name) => {
      window.addEventListener(name, noteIdleActivity, { passive: true, capture: true });
    });
    resetIdleTimer();
  }

  function syncIdleControls() {
    const enabled = idleEnabled();
    const fade = $('#cfgIdleFade');
    if (fade) fade.checked = enabled;
    const seconds = $('#cfgIdleSeconds');
    if (seconds) {
      seconds.value = String(idleSeconds());
      seconds.disabled = !enabled;
    }
    const value = $('#idleSecondsVal');
    if (value) value.textContent = `${idleSeconds()} 秒`;
  }

  function syncLyricsControls() {
    const cfg = state.config?.lyrics || DEFAULT_CONFIG.lyrics;
    const independent = $('#cfgLyricsIndependent');
    if (independent) independent.checked = cfg.independent !== false;
    const ambient = $('#cfgLyricsAmbient');
    if (ambient) ambient.checked = cfg.ambient !== false;
    const seconds = $('#cfgLyricsAmbientSeconds');
    if (seconds) {
      seconds.value = String(cfg.ambientSeconds || 10);
      seconds.disabled = cfg.ambient === false;
    }
    const value = $('#lyricsAmbientSecondsVal');
    if (value) value.textContent = `${cfg.ambientSeconds || 10} 秒`;
  }

  // =========================================================
  // 桌面底部安全区：避免内容压在 Windows 任务栏下面
  // =========================================================
  function taskbarInsetPx() {
    const manual = Math.round(clamp(Number(state.config?.taskbarInset) || 0, 0, 120));
    if (manual > 0) return manual;
    if (!isDesktopOverlay()) return 0;
    const screenInfo = window.screen || {};
    const screenH = Number(screenInfo.height) || 0;
    const availH = Number(screenInfo.availHeight) || 0;
    const availTop = Number(screenInfo.availTop) || 0;
    if (screenH > availH && availH > 0) {
      return Math.round(clamp(screenH - availH - Math.max(0, availTop), 0, 120));
    }
    return 0;
  }

  function applyTaskbarInset() {
    const manual = Math.round(clamp(Number(state.config?.taskbarInset) || 0, 0, 120));
    const px = taskbarInsetPx();
    const key = `${manual}|${px}`;
    if (state.taskbarAppliedKey === key) return;
    state.taskbarAppliedKey = key;
    document.documentElement.style.setProperty('--ohmydesk-safe-bottom', `${px}px`);
    document.documentElement.dataset.taskbarInset = String(px);
    const value = $('#taskbarInsetVal');
    if (value) {
      value.textContent = manual > 0
        ? `${manual} px`
        : (px > 0 ? `自动 · ${px}px` : '自动');
    }
  }

  function isUnsupportedVideoUrl(url) {
    return /\.(mp4|m4v|mov|avi|mkv|wmv)(?:[?#]|$)/i.test(String(url || ''));
  }

  function warnVideoFailure(src) {
    if (state.bgVideoWarned === src) return;
    state.bgVideoWarned = src;
    toast(
      isUnsupportedVideoUrl(src)
        ? '当前环境不支持 MP4/H.264 背景视频，请转换为 WebM/OGV 后再试'
        : '背景视频加载失败；仅支持 WebM/OGV',
      'err',
    );
  }

  function cancelVideoBackgroundRetry() {
    state.bgVideoRetrySeq += 1;
    state.bgVideoRetryAttempts = 0;
    if (state.bgVideoRetryTimer) {
      clearTimeout(state.bgVideoRetryTimer);
      state.bgVideoRetryTimer = 0;
    }
  }

  // 重试地址要带一个每次变化的参数，否则 CEF 会把首次连接失败的负缓存
  // 继续复用，video.load() 看起来执行了，实际根本不会重新发请求。
  function videoUrlKey(url) {
    try {
      const u = new URL(url, location.href);
      u.searchParams.delete('_ohmydesk_retry');
      u.hash = '';
      return u.href;
    } catch (_) {
      return String(url || '');
    }
  }

  function withVideoRetryParam(url, attempt) {
    try {
      const u = new URL(url, location.href);
      u.searchParams.set('_ohmydesk_retry', `${Date.now()}-${attempt}`);
      return u.href;
    } catch (_) {
      return url;
    }
  }

  function isCurrentVideoBackground(src) {
    const video = $('#pageBgVideo');
    if (!video || video.hidden) return false;
    const target = videoUrlKey(src);
    const current = videoUrlKey(video.currentSrc || video.src || state.bgVideoUrl || '');
    return Boolean(target && current && target === current);
  }

  // 开机时 nativeHost 往往比 CEF 晚就绪，第一次 video 请求会直接失败；
  // 失败后 CEF 还会缓存这个错误。这里轮询 nativeHost /health，就绪后用
  // 带 cache-buster 的地址重新加载，避免背景一直空到下次手动刷新。
  function scheduleVideoBackgroundRetry(src) {
    const target = videoUrlKey(src);
    if (!target || !/^https?:\/\//i.test(target)) return;
    if (!isCurrentVideoBackground(target)) return;
    if (state.bgVideoRetryAttempts >= 30) {
      if (isDesktopOverlay()) warnVideoFailure(target);
      return;
    }
    if (state.bgVideoRetryTimer) return;
    const seq = state.bgVideoRetrySeq;
    const attempt = state.bgVideoRetryAttempts + 1;
    state.bgVideoRetryAttempts = attempt;
    const delay = attempt === 1 ? 1200 : 2000;
    state.bgVideoRetryTimer = setTimeout(async () => {
      state.bgVideoRetryTimer = 0;
      if (seq !== state.bgVideoRetrySeq || !isCurrentVideoBackground(target)) return;
      const healthUrl = healthUrlForImage(target);
      if (healthUrl) {
        const ready = await probeNativeHostHealth(healthUrl);
        if (seq !== state.bgVideoRetrySeq || !isCurrentVideoBackground(target)) return;
        if (!ready) {
          scheduleVideoBackgroundRetry(target);
          return;
        }
      }
      const video = $('#pageBgVideo');
      if (!video || !isCurrentVideoBackground(target)) return;
      video.src = withVideoRetryParam(target, attempt);
      video.load();
      const played = video.play();
      if (played && typeof played.catch === 'function') played.catch(() => {});
    }, delay);
  }

  function retryFailedVideoIfNeeded() {
    const video = $('#pageBgVideo');
    if (!video || video.hidden || !video.error) return;
    const src = state.bgVideoUrl || video.currentSrc || video.src || '';
    if (!src) return;
    if (isUnsupportedVideoUrl(src)) {
      if (isDesktopOverlay()) warnVideoFailure(src);
      return;
    }
    if (!/^https?:\/\//i.test(src)) return;
    scheduleVideoBackgroundRetry(src);
  }

  function bindBackgroundVideoEvents() {
    const video = $('#pageBgVideo');
    if (!video || video.dataset.errorBound === '1') return;
    video.dataset.errorBound = '1';
    video.addEventListener('loadeddata', () => {
      state.bgVideoWarned = '';
      cancelVideoBackgroundRetry();
    });
    video.addEventListener('error', () => {
      const src = state.bgVideoUrl || video.currentSrc || video.src || '';
      if (!src) return;
      if (isUnsupportedVideoUrl(src)) {
        if (isDesktopOverlay()) warnVideoFailure(src);
        return;
      }
      if (!/^https?:\/\//i.test(src)) return;
      scheduleVideoBackgroundRetry(src);
    });
  }

  // =========================================================
  // 启动
  // =========================================================
  async function boot() {
    installGlobalErrorGuard();
    window.addEventListener('pagehide', (event) => {
      if (!event.persisted) {
        notifyNativeHostUIClosed();
        const native = window.__OHMYDESK_NATIVE__ || {};
        // 桌面覆盖层和独立设置窗都从磁盘配置启动，关闭时不能再把旧内存状态写回去
        // 否则设置页刚保存的配置会被覆盖。
        if (!native.desktopOverlay && !native.settingsWindow) {
          flushNativeConfig().catch(() => { /* 页面正在销毁，不再提示 */ });
        }
      }
    });
    try {
      state.presets = STATIC_PRESETS;
      const nativeConfig = await loadNativeConfig();
      state.config = nativeConfig?.initialized ? nativeConfig.config : loadSavedConfig();
      if (!nativeConfig?.initialized && window.__OHMYDESK_NATIVE__?.standalone) {
        try {
          await writeNativeConfig(state.config);
        } catch (err) {
          console.warn('[ohmydesk] 初始化配置文件失败', err);
        }
      }
      // 先和 nativeHost 对齐已安装插件：把 GUI 的启用状态/删除 tombstone
      // 应用回本地配置，再渲染页面；nativeHost 不可用时静默跳过。
      await syncPluginsWithNativeHost({ apply: true });
      if (state._configMigrated) {
        state._configMigrated = false;
        persistConfig();
      }
      state.version = String(
        (window.__OHMYDESK_NATIVE__ && window.__OHMYDESK_NATIVE__.version) || '0.8.0'
      );
      try {
        const versionRes = await fetch('./version.json?v=' + Date.now(), { cache: 'no-store' });
        if (versionRes.ok) {
          const versionData = await versionRes.json();
          const versionText = String(versionData && versionData.version || '').trim();
          if (versionText) state.version = versionText;
        }
      } catch (_) { /* version.json 不存在时使用构建版本兜底 */ }
      // 插件目录要依次尝试多个在线注册表；断网、代理未就绪或 CDN 缓慢时可能
      // 连续等数秒。它不参与首屏配置与布局，改为后台加载，插件页仍会 await
      // 同一个 state.storePromise，不会重复请求，也不会拖慢设置窗口启动。
      void ensureStore().catch(() => { /* 目录加载失败由插件页降级处理 */ });
      applySavedCss();
      bindBackgroundVideoEvents();
      applyConfig();
      renderAll();
      startClock();
      startPluginStatePolling();
      bindGlobal();
      initDesktopSearch();
      bindExternalLinkGuard();
      startIdleFade();
      updateGridCols();
      if (window.__OHMYDESK_NATIVE__?.settingsWindow) setupSettingsWindow();
      if (location.hash === '#edit') openEditor();
      if (location.hash === '#style') {
        openEditor();
        switchTab('style');
      }
      window.addEventListener('resize', debounce(() => {
        applySidebarState();
        updateGridCols();
        applyTaskbarInset();
      }, 120));
      window.addEventListener('visibilitychange', onVisibility);
      window.addEventListener('online', () => retryWidgetsWithTransientErrors(true));
      const mq = window.matchMedia('(prefers-color-scheme: dark)');
      if (mq.addEventListener) mq.addEventListener('change', onSchemeChange);
      autoPauseReady = true;
      if (autoPaused) applyAutoPauseState();
      document.documentElement.dataset.ohmydeskBooted = '1';
      // 启动略慢时兜底提示可能已出现；既然真实初始化已经完成，及时移除它。
      document.getElementById('bootFallback')?.remove();
      notifyFirstPaint();
      startNativeHostStatusPolling();
    } catch (err) {
      showPageError(err, '主页加载失败');
      notifyFirstPaint();
      // 保留原始页面骨架，允许用户重试；只在完全没有 DOM 时给最小提示。
      if (!document.body || !document.body.children.length) {
        document.body.innerHTML = `
          <div class="fatal">
            <h2>加载失败</h2>
            <p>${esc(err.message || '未知错误')}</p>
            <p>请检查浏览器是否允许 localStorage 或刷新页面重试</p>
          </div>`;
      }
    }
  }

  function onVisibility() {
    if (document.hidden) {
      clearIdleTimer();
      return;
    }
    revealIdle();
    resetIdleTimer();
    if (!autoPaused) (state.config?.widgets || []).forEach((w) => loadWidget(w));
  }

  function onSchemeChange() {
    if (!state.config || state.config.theme === 'auto') applyTheme();
  }

  function applyConfig() {
    const c = state.config;
    if (!c) return;
    document.title = c.title || '主页';
    const tbName = $('#tbName');
    if (tbName) tbName.textContent = c.title || 'Ohmydesk（UI）';
    applyAccent(c.accent);
    applyFont();
    applyTheme();
    applySkin();
    applyMotion();
    applyComponentOpacity();
    applyDesktopGlass();
    applySidebarState();
    buildSearchEngines();
    syncEditorFields();
    updateGridCols();
    renderRailPages();
    renderPageChrome();
    applyBackground();
    applyTaskbarInset();
    refreshStatus(true);
  }

  // =========================================================
  // 多主页面 / 侧栏
  // =========================================================
  function renderRailPages() {
    const wrap = $('#railPages');
    if (!wrap || !state.config) return;
    const pages = state.config.pages || [];
    wrap.innerHTML = pages.map((p) => {
      const active = p.id === state.config.activePage;
      return `<button type="button" class="rail-item rail-page${active ? ' active' : ''}" data-page="${esc(p.id)}" title="${esc(p.name)}">
        <span class="rail-ico" aria-hidden="true">${glyphIcon(p.icon || 'grid')}</span>
        <span class="rail-text rail-page-name">${esc(p.name)}</span>
        <span class="rail-count">${(p.widgets || []).length}</span>
      </button>`;
    }).join('');
    requestAnimationFrame(syncRailIndicators);
  }

  function renderPageChrome() {
    const p = activePage();
    if (!p || !state.config) return;
    const title = $('#pageTitle');
    const meta = $('#pageMeta');
    const crumb = $('#tbCrumb');
    const name = p.name || '主页';
    if (title) title.textContent = name;
    if (meta) meta.textContent = `${(p.widgets || []).length} 个组件 · ${state.config.pages.length} 个页面`;
    if (crumb) crumb.textContent = `~/pages/${name}`;
    document.title = state.config.title ? `${state.config.title} / ${name}` : name;
  }

  function renderPageEditor() {
    const wrap = $('#pageEditorList');
    if (!wrap || !state.config) return;
    const pages = state.config.pages || [];
    wrap.innerHTML = pages.map((p) => {
      const active = p.id === state.config.activePage;
      return `<div class="page-edit-row${active ? ' active' : ''}" data-page-id="${esc(p.id)}">
        <button type="button" class="page-icon-btn" data-page-icon="${esc(p.icon || 'grid')}" title="更换页面图标" aria-label="更换页面图标">${glyphIcon(p.icon || 'grid')}</button>
        <input class="page-name-input" data-page-name value="${esc(p.name || '')}" aria-label="页面名称" spellcheck="false">
        <span class="page-edit-count">${(p.widgets || []).length}</span>
        <button type="button" class="page-del" data-page-del title="删除页面" aria-label="删除页面">${icon('close')}</button>
      </div>`;
    }).join('');
  }

  function switchPage(id) {
    if (!state.config) return;
    const pages = state.config.pages || [];
    const page = pages.find((p) => p.id === id);
    if (!page) return;
    if (page.id === state.config.activePage) return;
    syncActivePage();
    state.config.activePage = page.id;
    state.config.widgets = page.widgets || [];
    persistConfig();
    renderRailPages();
    renderPageChrome();
    renderAll();
    renderPageEditor();
  }

  function createPage() {
    if (!state.config) return;
    const pages = state.config.pages || (state.config.pages = []);
    const page = {
      id: `page-${Date.now().toString(36)}`,
      name: `页面 ${pages.length + 1}`,
      icon: '◫',
      widgets: [],
    };
    pages.push(page);
    state.config.activePage = page.id;
    state.config.widgets = page.widgets;
    persistConfig();
    renderRailPages();
    renderPageChrome();
    renderAll();
    renderPageEditor();
    if (state.editing) switchTab('pages');
    toast('已新建页面 可在设置里改名');
  }

  function deletePage(id) {
    if (!state.config) return;
    const pages = state.config.pages || [];
    if (pages.length <= 1) { toast('至少保留一个主页面', 'err'); return; }
    const idx = pages.findIndex((p) => p.id === id);
    if (idx < 0) return;
    const wasActive = pages[idx].id === state.config.activePage;
    pages.splice(idx, 1);
    if (wasActive) {
      const next = pages[Math.min(idx, pages.length - 1)] || pages[0];
      state.config.activePage = next.id;
      state.config.widgets = next.widgets || [];
    }
    persistConfig();
    renderRailPages();
    renderPageChrome();
    renderAll();
    renderPageEditor();
    toast('页面已删除');
  }

  function applySidebarState() {
    // 窄屏时侧栏会变成顶部横向条 此时不能再套用桌面端的折叠宽度
    // 否则会出现 72px 宽但内容横排的畸形布局
    const narrow = window.innerWidth <= 960;
    const collapsed = !narrow && Boolean(state.config?.ui?.sidebarCollapsed);
    document.documentElement.dataset.rail = collapsed ? 'collapsed' : 'expanded';
    const btn = $('#railCollapse');
    if (btn) {
      btn.innerHTML = icon(collapsed ? 'chevron-right' : 'chevron-left');
      btn.title = collapsed ? '展开侧栏' : '收起侧栏';
      btn.setAttribute('aria-label', btn.title);
    }
    const top = $('#sidebarToggle');
    if (top) top.setAttribute('aria-pressed', collapsed ? 'true' : 'false');
    const check = $('#cfgRailCollapsed');
    if (check) check.checked = collapsed;
  }

  function toggleSidebar() {
    if (!state.config) return;
    state.config.ui = state.config.ui || {};
    state.config.ui.sidebarCollapsed = !state.config.ui.sidebarCollapsed;
    applySidebarState();
    persistSoon();
    updateGridCols();
  }

  // =========================================================
  // 背景：主题渐变 / 图片 / 视频
  // =========================================================
  function localMediaPath(raw) {
    const s = String(raw || '').trim();
    if (!s) return '';
    if (/^[a-zA-Z]:[\\/]/.test(s)) return s;
    if (s.startsWith('\\\\')) return s;
    if (/^file:\/\//i.test(s)) {
      try {
        const u = new URL(s);
        if (u.protocol === 'file:' && !u.host) {
          return decodeURIComponent(u.pathname).replace(/^\/+/, '');
        }
      } catch (_) { /* ignore */ }
    }
    return '';
  }

  function mediaUrl(raw) {
    const s = String(raw || '').trim();
    if (!s) return '';
    const local = localMediaPath(s);
    if (local && /\.(webm|ogv|ogg|png|jpe?g|gif|webp|avif|bmp|svg)(?:[?#]|$)/i.test(local)) {
      // WebView 不允许页面直接播放 file:/// 视频（会报
      // MEDIA_ELEMENT_ERROR: Format error） 本地媒体统一由 nativeHost 流式转发
      const proxied = nativeHostEndpoint('/media-file', { path: local });
      if (proxied) return proxied;
    }
    if (/^[a-zA-Z]:[\\/]/.test(s)) return `file:///${s.replace(/\\/g, '/')}`;
    if (s.startsWith('\\\\')) return `file://${s.replace(/\\/g, '/')}`;
    return s;
  }

  function numberOr(value, fallback) {
    const n = Number(value);
    return Number.isFinite(n) ? n : fallback;
  }

  // 桌面版：页面由 WebView2 虚拟主机加载，所有本机能力都走 host object。
  // 不再识别旧宿主属性、nativeHost 地址或手填 token。
  function nativeHostBase() {
    const native = window.__OHMYDESK_NATIVE__;
    if (!native || !native.standalone) return null;
    try {
      return { base: new URL('/', location.origin), token: '' };
    } catch (_) {
      return null;
    }
  }

  function nativeHostEndpoint(pathname, params = {}) {
    const c = nativeHostBase();
    if (!c) return '';
    const u = new URL(c.base.href);
    u.pathname = `${u.pathname.replace(/\/+$/, '')}${pathname}`;
    u.search = '';
    u.hash = '';
    const q = u.searchParams;
    Object.entries(params).forEach(([k, v]) => {
      if (v !== '' && v != null) q.set(k, String(v));
    });
    if (c.token) q.set('token', c.token);
    return u.toString();
  }

  // 桌面宿主没有独立的 nativeHost 小窗；页面关闭不需要通知任何外部进程。
  function notifyNativeHostUIClosed() {
    if (window.__OHMYDESK_NATIVE__?.standalone) return;
  }

  // 壁纸里 window.open / target=_blank 会把壁纸本身导走；统一交给本机
  // nativeHost 调用系统默认浏览器。没有配置或服务未启动时返回明确原因。
  async function openExternalViaNativeHost(rawUrl) {
    let target = '';
    try { target = new URL(String(rawUrl || ''), location.href).href; } catch (_) { target = ''; }
    if (!/^https?:\/\//i.test(target)) {
      return { ok: false, reason: 'invalid', message: '只支持 http(s) 链接' };
    }
    const endpoint = nativeHostEndpoint('/open-url');
    if (!endpoint) {
      return { ok: false, reason: 'not-configured', message: '桌面宿主未就绪' };
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    try {
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: target }),
        cache: 'no-store',
        signal: controller.signal,
      });
      let data = null;
      try { data = await res.json(); } catch (_) { /* ignore */ }
      if (!res.ok) {
        return {
          ok: false,
          reason: res.status === 401 ? 'unauthorized' : 'http',
          message: data && data.error ? data.error : `HTTP ${res.status}`,
        };
      }
      return { ok: true, url: target };
    } catch (err) {
      return {
        ok: false,
        reason: err && err.name === 'AbortError' ? 'timeout' : 'offline',
        message: err && err.message ? err.message : '无法连接本机服务',
      };
    } finally {
      clearTimeout(timer);
    }
  }

  async function openExternalFromOverlay(rawUrl) {
    const result = await openExternalViaNativeHost(rawUrl);
    if (result.ok) {
      toast('已在浏览器中打开', 'ok');
      return true;
    }
    if (result.reason === 'invalid') {
      toast(result.message || '链接格式不支持', 'err');
      return false;
    }
    toast('桌面宿主未能打开链接，请稍后重试', 'err');
    return false;
  }

  function resolvedBackground() {
    const cfg = state.config?.background || {};
    const mode = ['theme', 'image', 'video', 'none'].includes(cfg.mode) ? cfg.mode : 'theme';
    return {
      mode,
      url: mediaUrl(cfg.url || ''),
      opacity: clamp(numberOr(cfg.opacity, 0.72), 0, 1),
      blur: clamp(numberOr(cfg.blur, 0), 0, 40),
      dim: clamp(numberOr(cfg.dim, 0.28), 0, 0.8),
    };
  }

  let bgRetryTimer = 0;
  let bgRetrySeq = 0;
  let bgObjectUrl = '';
  let bgObjectSource = '';

  function releaseBgObjectUrl() {
    if (bgObjectUrl) {
      try { URL.revokeObjectURL(bgObjectUrl); } catch (_) { /* ignore */ }
      bgObjectUrl = '';
    }
    bgObjectSource = '';
  }

  function cancelBackgroundRetry() {
    bgRetrySeq += 1;
    if (bgRetryTimer) {
      clearTimeout(bgRetryTimer);
      bgRetryTimer = 0;
    }
  }

  function imageResourceSettled(url) {
    try {
      const entries = performance.getEntriesByName(url);
      // 连接被拒绝的失败请求也会留下 responseEnd，但没有实际传输字节；
      // 不能只看 responseEnd，否则 nativeHost 晚启动时会被误判为已加载。
      return entries.some((entry) => (entry.transferSize || 0) > 0
        || (entry.encodedBodySize || 0) > 0
        || (entry.decodedBodySize || 0) > 0);
    } catch (_) {
      return false;
    }
  }

  function healthUrlForImage(url) {
    try {
      const u = new URL(url, location.href);
      const token = u.searchParams.get('token') || '';
      u.pathname = '/health';
      u.search = '';
      if (token) u.searchParams.set('token', token);
      return u.href;
    } catch (_) {
      return '';
    }
  }

  async function probeNativeHostHealth(healthUrl) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    try {
      const res = await fetch(healthUrl, { cache: 'no-store', signal: controller.signal });
      return res.ok;
    } catch (_) {
      return false;
    } finally {
      clearTimeout(timer);
    }
  }

  // 启动阶段本机服务可能比页面晚就绪，最初那次 CSS 背景请求会失败。
  // 这里不靠 Image 探测（CEF 对跨源 Image 会误报），而是：
  // 1) 先让 CSS 自己加载；2) 若 performance 里没有成功记录，轮询 /health；
  // 3) nativeHost 就绪后 fetch 封面并转成 blob URL，保证 CEF 一定重绘。
  function applyImageBackground(media, url) {
    // 已经用 blob 挂载同一张图时只改外层 opacity，不要把 blob 撤掉重来；
    // 否则拖动背景不透明度滑块会让 CEF 在失败缓存和重试之间闪一下。
    if (bgObjectUrl && bgObjectSource === url) return;
    cancelBackgroundRetry();
    releaseBgObjectUrl();
    bgObjectSource = url;
    media.style.backgroundImage = `url(${JSON.stringify(url)})`;
    if (!/^https?:\/\//i.test(url)) return;
    const healthUrl = healthUrlForImage(url);
    if (!healthUrl) return;
    const seq = bgRetrySeq;
    let attempts = 0;
    const schedule = () => {
      if (seq !== bgRetrySeq) return;
      attempts += 1;
      if (attempts < 300) bgRetryTimer = setTimeout(tick, 2000);
    };
    const tick = async () => {
      if (seq !== bgRetrySeq) return;
      const ready = await probeNativeHostHealth(healthUrl);
      if (seq !== bgRetrySeq) return;
      if (!ready) {
        schedule();
        return;
      }
      try {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 20000);
        let blob = null;
        try {
          const res = await fetch(url, { cache: 'no-store', signal: controller.signal });
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          blob = await res.blob();
        } finally {
          clearTimeout(timer);
        }
        if (seq !== bgRetrySeq) return;
        if (!blob || !/^image\//i.test(blob.type || '')) throw new Error('not an image');
        releaseBgObjectUrl();
        bgObjectUrl = URL.createObjectURL(blob);
        media.style.backgroundImage = `url("${bgObjectUrl}")`;
      } catch (_) {
        // 极端情况下 CEF 不允许 blob URL，退回带缓存参数的 CSS 地址；
        // 即使这次仍失败，下一轮还会重试。
        try {
          const sep = url.includes('?') ? '&' : '?';
          media.style.backgroundImage = `url(${JSON.stringify(`${url}${sep}_ohmydesk_bg=${Date.now()}`)})`;
        } catch (_) { /* ignore */ }
        schedule();
      }
    };
    bgRetryTimer = setTimeout(async () => {
      if (seq !== bgRetrySeq) return;
      if (imageResourceSettled(url)) return;
      tick();
    }, 1500);
  }

  function applyBackground() {
    // 桌面宿主不再渲染页面壁纸：桌面层透出真正的 Windows 壁纸，
    // 控制面板使用主题底色。背景视频/图片一律不加载。
    if (window.__OHMYDESK_NATIVE__?.standalone) {
      cancelVideoBackgroundRetry();
      cancelBackgroundRetry();
      releaseBgObjectUrl();
      const pageBg = $('#pageBg');
      const media = $('#pageBgMedia');
      const video = $('#pageBgVideo');
      if (pageBg) pageBg.hidden = true;
      if (media) { media.hidden = true; media.style.backgroundImage = ''; }
      if (video) { try { video.pause(); } catch (_) {} video.hidden = true; video.removeAttribute('src'); }
      state.bgVideoUrl = '';
      return;
    }
    const bg = resolvedBackground();
    if (bg.mode !== 'video') cancelVideoBackgroundRetry();
    const pageBg = $('#pageBg');
    const media = $('#pageBgMedia');
    const video = $('#pageBgVideo');
    if (!pageBg || !media || !video) return;
    const hasMedia = ((bg.mode === 'image' || bg.mode === 'video') && Boolean(bg.url));
    const paused = false;
    const key = [bg.mode, bg.url, bg.opacity, bg.blur, bg.dim, hasMedia ? 1 : 0, paused ? 1 : 0].join('|');
    if (state.bgAppliedKey === key) return;
    state.bgAppliedKey = key;
    pageBg.hidden = !hasMedia;
    pageBg.dataset.mode = bg.mode;
    document.documentElement.dataset.bg = bg.mode;
    document.body.classList.toggle('has-bg', hasMedia);
    document.documentElement.style.setProperty('--bg-opacity', String(bg.opacity));
    document.documentElement.style.setProperty('--bg-blur', `${bg.blur}px`);
    document.documentElement.style.setProperty('--bg-dim', String(bg.dim));
    if (bg.mode === 'image' && bg.url) {
      video.pause();
      video.hidden = true;
      media.hidden = false;
      applyImageBackground(media, bg.url);
    } else if (bg.mode === 'video' && bg.url) {
      cancelBackgroundRetry();
      releaseBgObjectUrl();
      media.hidden = true;
      media.style.backgroundImage = '';
      video.hidden = false;
      if (state.bgVideoUrl !== bg.url) {
        cancelVideoBackgroundRetry();
        state.bgVideoWarned = '';
        state.bgVideoUrl = bg.url;
        video.src = bg.url;
        video.load();
      }
      if (paused) video.pause();
      else if (video.paused) video.play().catch(() => {});
    } else {
      cancelBackgroundRetry();
      releaseBgObjectUrl();
      video.pause();
      video.hidden = true;
      media.hidden = true;
      media.style.backgroundImage = '';
      state.bgVideoUrl = '';
    }
    if (bg.mode === 'video' && bg.url) retryFailedVideoIfNeeded();
  }

  function syncBackgroundFields() {
    if (window.__OHMYDESK_NATIVE__?.standalone) return;
    const bg = state.config?.background || {};
    const mode = ['theme', 'image', 'video', 'none'].includes(bg.mode) ? bg.mode : 'theme';
    const modeEl = $('#cfgBgMode');
    if (modeEl) modeEl.value = mode;
    const urlEl = $('#cfgBgUrl');
    if (urlEl) urlEl.value = bg.url || '';
    const opacityEl = $('#cfgBgOpacity');
    if (opacityEl) opacityEl.value = String(numberOr(bg.opacity, 0.72));
    const opacityVal = $('#bgOpacityVal');
    if (opacityVal) opacityVal.textContent = `${Math.round(numberOr(bg.opacity, 0.72) * 100)}%`;
    const blurEl = $('#cfgBgBlur');
    if (blurEl) blurEl.value = String(numberOr(bg.blur, 0));
    const blurVal = $('#bgBlurVal');
    if (blurVal) blurVal.textContent = `${numberOr(bg.blur, 0)} px`;
    const dimEl = $('#cfgBgDim');
    if (dimEl) dimEl.checked = numberOr(bg.dim, 0.28) > 0.01;
    const urlField = $('#bgUrlField');
    if (urlField) urlField.hidden = mode === 'theme' || mode === 'none';
  }

  function renderAbout() {
    const wrap = $('#aboutGrid');
    if (!wrap) return;
    // 设置没打开 或当前不在“关于”页时不必每 2 秒重建一遍 DOM
    const activeTab = $('.tab.active')?.dataset.tab;
    if (!state.editing || (activeTab !== 'about' && activeTab !== 'advanced')) return;
    const native = Boolean(window.__OHMYDESK_NATIVE__?.standalone);
    const page = activePage();
    const rows = [
      ['数据源', native ? 'Native Host · WebView2 内部通信' : '浏览器 / 静态数据'],
      ['当前页面', page ? `${page.name} · ${(page.widgets || []).length} 个组件` : '—'],
      ['页面数量', `${state.config?.pages?.length || 0} 个`],
      ['屏幕', `${window.innerWidth}×${window.innerHeight} · ${window.devicePixelRatio || 1}x`],
      ['音频可视化', native ? '128 频段 · Native Media' : '浏览器预览'],
      ['版本', `v${state.version || '1.0.0'}`],
      ['说明', native ? '不监听本地端口；页面与主进程直接通信' : '静态页'],
    ];
    wrap.innerHTML = rows.map(([k, v]) => `<div class="about-row"><span>${esc(k)}</span><b>${esc(v)}</b></div>`).join('');
  }

  // 原生桌面宿主本身就是桌面层。
  function isDesktopOverlay() {
    return Boolean(window.__OHMYDESK_NATIVE__?.desktopOverlay);
  }

  function isNativeHost() {
    return Boolean(window.__OHMYDESK_NATIVE__?.standalone);
  }

  // 桌面宿主没有 nativeHost 进程，也不再显示连接状态。
  function startNativeHostStatusPolling() {
    // no-op：本机能力由 C# 主进程直接提供。
  }


  function validHex(v) {
    return typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v.trim()) ? v.trim() : '';
  }

  function applyAccent(accent) {
    const root = document.documentElement;
    if (validHex(accent)) root.style.setProperty('--accent', accent);
    else root.style.removeProperty('--accent');
  }

  function componentOpacityValue() {
    return clamp(numberOr(state.config?.componentOpacity, 1), 0.2, 1);
  }

  function applyComponentOpacity() {
    const pct = `${Math.round(componentOpacityValue() * 100)}%`;
    if (state.opacityApplied === pct) return;
    state.opacityApplied = pct;
    document.documentElement.style.setProperty('--ui-card-pct', pct);
  }

  function applyDesktopGlass() {
    document.documentElement.classList.toggle('desktop-glass', state.config?.desktopGlass === true);
  }

  function validFontStack(v) {
    return /^[\p{L}\p{N} ,._'"+-]{1,120}$/u.test(String(v || '').trim());
  }

  function applyFont() {
    const root = document.documentElement;
    const c = state.config || {};
    let stack = FONT_STACKS[c.font] || FONT_STACKS.sans;
    if (c.font === 'custom') {
      const custom = String(c.fontCustom || '').trim();
      stack = validFontStack(custom) ? custom : FONT_STACKS.sans;
    }
    root.style.setProperty('--font-sans', stack);
    const size = clamp(Number(c.fontSize) || 14, 12, 18);
    root.style.setProperty('--ui-font-size', `${size}px`);
  }

  function applyMotion() {
    const mode = ['full', 'subtle', 'off'].includes(state.config?.motion) ? state.config.motion : 'full';
    document.documentElement.dataset.motion = mode;
  }

  function applyTheme() {
    const pref = state.config?.theme || 'auto';
    const dark = pref === 'dark' || (pref === 'auto' &&
      window.matchMedia('(prefers-color-scheme: dark)').matches);
    document.documentElement.dataset.theme = dark ? 'dark' : 'light';
    const btn = $('#themeBtn');
    if (btn) {
      btn.innerHTML = icon(dark ? 'sun' : 'moon');
      btn.title = dark ? '切换到浅色主题' : '切换到深色主题';
    }
    const rt = $('#railTheme');
    if (rt) rt.textContent = pref === 'auto' ? `auto · ${dark ? 'dark' : 'light'}` : pref;
    const meta = $('#cfgAccent');
    if (meta && !validHex(state.config?.accent)) meta.value = dark ? '#f5f5f5' : '#171717';
  }


  // ---------- 界面主题 ----------
  const SKINS = [
    { id: 'zcode', name: '默认', colors: ['#161616', '#2b2b2b', '#ffffff'] },
    { id: 'vercel', name: '黑白', colors: ['#000000', '#0a0a0a', '#ededed'] },
    { id: 'linear', name: '靛蓝', colors: ['#08090a', '#101113', '#5e6ad2'] },
    { id: 'github', name: '代码', colors: ['#0d1117', '#161b22', '#2f81f7'] },
    { id: 'catppuccin', name: '紫调', colors: ['#1e1e2e', '#313244', '#cba6f7'] },
    { id: 'nord', name: '极地', colors: ['#2e3440', '#3b4252', '#88c0d0'] },
  ];

  function applySkin() {
    const id = SKINS.some((s) => s.id === state.config?.skin) ? state.config.skin : 'zcode';
    document.documentElement.dataset.skin = id;
  }

  function renderSkinGrid() {
    const wrap = $('#skinGrid');
    if (!wrap) return;
    const cur = SKINS.some((s) => s.id === state.config?.skin) ? state.config.skin : 'zcode';
    wrap.innerHTML = SKINS.map((s) => `
      <button type="button" class="skin-item${s.id === cur ? ' active' : ''}" data-skin="${s.id}" title="${esc(s.name)}">
        <span class="skin-swatch" aria-hidden="true">${s.colors.map((c) => `<i style="background:${c}"></i>`).join('')}</span>
        <span class="skin-name">${esc(s.name)}</span>
      </button>`).join('');
  }

  function buildSearchEngines() {
    const sel = $('#searchEngine');
    if (!sel) return;
    const engines = state.config?.search?.engines || [];
    sel.innerHTML = engines
      .map((e) => `<option value="${esc(e.key)}">${esc(e.name)}</option>`)
      .join('');
    const cur = state.config?.search?.engine;
    if (engines.some((e) => e.key === cur)) sel.value = cur;
  }

  function updateGridCols() {
    const width = window.innerWidth;
    // 侧栏可收缩；设置窗是浮层 不再挤占主区宽度
    const collapsed = Boolean(state.config?.ui?.sidebarCollapsed);
    const rail = width > 960 ? (collapsed ? 72 : 232) : 0;
    const pad = width > 1200 ? 40 : width > 960 ? 32 : 24;
    const avail = width - rail - pad;
    const fullAvail = width - (width > 960 ? (collapsed ? 72 : 232) : 0) - pad;
    const maxByWidth = fullAvail < 520 ? 1 : fullAvail < 900 ? 2 : fullAvail < 1180 ? 3 : fullAvail < 1500 ? 4 : fullAvail < 1800 ? 5 : 8;
    const fit = Math.max(1, Math.floor((avail + 12) / (172 + 12)));
    const max = Math.min(maxByWidth, fit);
    const cols = clamp(Number(state.config?.columns) || 4, 1, max);
    state.cols = cols;
    document.documentElement.style.setProperty('--cols', String(cols));
    const rc = $('#railCols');
    if (rc) rc.textContent = String(cols);
    applyWindowLayout();
    syncTabIndicators();
    syncRailIndicators();
  }

  // =========================================================
  // 窗口式布局：拖动标题栏移动 拖八向把手缩放 占格不重叠
  // =========================================================
  function intOr(v, d) {
    const n = parseInt(v, 10);
    return Number.isFinite(n) ? n : d;
  }

  function windowMode() {
    // 不再用 hover/maxTouchPoints 排除触屏本：部分驱动在
    // Windows 触屏设备/远程桌面里会报告 hover:none，但鼠标拖动仍然可用。
    // 只要桌面宽度足够就启用窗口式布局，触摸指针也能走 pointer 事件。
    if (state.config?.layoutMode === 'free') return window.innerWidth > 760;
    return state.cols >= 2 && window.innerWidth > 760;
  }

  function defaultRect(w, cols) {
    const size = w.size || 'medium';
    if (size === 'full') return { w: cols, h: 3 };
    if (size === 'large') return { w: Math.min(2, cols), h: 3 };
    if (size === 'small') return { w: 1, h: 2 };
    return { w: 1, h: 3 };
  }

  function computeWindowLayout(cols) {
    const widgets = state.config?.widgets || [];
    const occupied = new Set();
    const key = (x, y) => `${x}:${y}`;
    const free = (x, y, w, h) => {
      if (x < 0 || y < 0 || x + w > cols || w < 1 || h < WIN_MIN_H) return false;
      for (let yy = y; yy < y + h; yy += 1) {
        for (let xx = x; xx < x + w; xx += 1) {
          if (occupied.has(key(xx, yy))) return false;
        }
      }
      return true;
    };
    const mark = (x, y, w, h) => {
      for (let yy = y; yy < y + h; yy += 1) {
        for (let xx = x; xx < x + w; xx += 1) occupied.add(key(xx, yy));
      }
    };
    const out = new Map();
    for (const w of widgets) {
      const d = defaultRect(w, cols);
      const large = w.size === 'large' || w.size === 'full';
      const minW = Math.min(cols, large ? 2 : 1);
      const minH = large ? 4 : WIN_MIN_H;
      const ww = intOr(w.w, 0);
      const hh = intOr(w.h, 0);
      const rw = clamp(ww > 0 ? Math.max(ww, minW) : d.w, minW, cols);
      const rh = clamp(hh > 0 ? Math.max(hh, minH) : Math.max(d.h, minH), minH, 12);
      let x = intOr(w.x, 0);
      let y = intOr(w.y, 0);
      if (!free(x, y, rw, rh)) {
        let placed = false;
        for (let yy = 0; yy < 200 && !placed; yy += 1) {
          for (let xx = 0; xx <= cols - rw; xx += 1) {
            if (free(xx, yy, rw, rh)) { x = xx; y = yy; placed = true; break; }
          }
        }
        if (!placed) { x = 0; y = 0; }
      }
      out.set(w.id, { x, y, w: rw, h: rh });
      // 首次进入窗口模式时把落点写回配置 之后拖动只影响自己 别的窗口不会重排
      if (w.x === undefined || w.x === null || w.y === undefined || w.y === null) {
        w.x = x; w.y = y;
      }
      if (!w.w) w.w = rw;
      if (!w.h) w.h = rh;
      mark(x, y, rw, rh);
    }
    return out;
  }

  function initFreeRects() {
    const grid = $('#grid');
    if (!grid) return;
    const gridRect = grid.getBoundingClientRect();
    const widgets = state.config?.widgets || [];
    $$('.card', grid).forEach((card) => {
      const w = widgets.find((item) => item.id === card.dataset.id);
      if (!w) return;
      const rect = card.getBoundingClientRect();
      if (!Number.isFinite(Number(w.fx))) w.fx = Math.round(rect.left - gridRect.left);
      if (!Number.isFinite(Number(w.fy))) w.fy = Math.round(rect.top - gridRect.top);
      if (!Number.isFinite(Number(w.fw))) w.fw = Math.round(rect.width);
      if (!Number.isFinite(Number(w.fh))) w.fh = Math.round(rect.height);
    });
  }

  function captureFreeRects() {
    const grid = $('#grid');
    if (!grid) return;
    const gridRect = grid.getBoundingClientRect();
    const widgets = state.config?.widgets || [];
    $$('.card', grid).forEach((card) => {
      const w = widgets.find((item) => item.id === card.dataset.id);
      if (!w) return;
      const rect = card.getBoundingClientRect();
      w.fx = Math.round(rect.left - gridRect.left);
      w.fy = Math.round(rect.top - gridRect.top);
      w.fw = Math.round(rect.width);
      w.fh = Math.round(rect.height);
    });
  }

  function updateFreeGridHeight() {
    const grid = $('#grid');
    if (!grid) return;
    let bottom = 0;
    $$('.card', grid).forEach((card) => {
      const top = parseFloat(card.style.top) || 0;
      const height = parseFloat(card.style.height) || card.offsetHeight;
      bottom = Math.max(bottom, top + height);
    });
    grid.style.height = `${Math.max(320, Math.ceil(bottom + 24))}px`;
  }

  function freeMinSize(w) {
    // 自由布局下大卡片如果被旧版本保存成 200×109，插件内容会全被裁掉，
    // 拖拽区也露不出来。按卡片尺寸给一个可用的下限，而不是只保底 200×96。
    const size = String(w && w.size || 'medium');
    if (size === 'large' || size === 'full') return { w: 340, h: 280 };
    if (size === 'small') return { w: FREE_MIN_W, h: FREE_MIN_H };
    return { w: 280, h: 170 };
  }

  function applyFreeWindowLayout(cards) {
    const grid = $('#grid');
    if (!grid) return;
    const widgets = state.config?.widgets || [];
    const needInit = cards.some((card) => {
      const w = widgets.find((item) => item.id === card.dataset.id);
      return w && (!Number.isFinite(Number(w.fx)) || !Number.isFinite(Number(w.fy))
        || !Number.isFinite(Number(w.fw)) || !Number.isFinite(Number(w.fh)));
    });
    if (needInit) initFreeRects();
    const width = grid.getBoundingClientRect().width;
    // 启动早期 WebView 可能还没拿到最终宽度：此时不能按 0 宽夹紧，
    // 否则所有卡片的 fx 会被写成 0，下次启动就全叠在左列。
    const sized = width >= 320;
    cards.forEach((card) => {
      const w = widgets.find((item) => item.id === card.dataset.id);
      if (!w) return;
      const min = freeMinSize(w);
      const minW = Math.max(FREE_MIN_W, min.w);
      const minH = Math.max(FREE_MIN_H, min.h);
      let fw = sized
        ? clamp(Number(w.fw) || Math.max(360, minW), minW, Math.max(minW, width))
        : Math.max(minW, Number(w.fw) || minW);
      let fh = clamp(Number(w.fh) || Math.max(220, minH), minH, 4000);
      let fx = Number(w.fx);
      let fy = Number(w.fy);
      if (!Number.isFinite(fx)) fx = 0;
      if (!Number.isFinite(fy)) fy = 0;
      fx = sized ? clamp(fx, 0, Math.max(0, width - fw)) : Math.max(0, fx);
      fy = Math.max(0, fy);
      if (sized) {
        w.fx = Math.round(fx); w.fy = Math.round(fy);
        w.fw = Math.round(fw); w.fh = Math.round(fh);
      }
      card.style.position = 'absolute';
      card.style.left = `${w.fx}px`;
      card.style.top = `${w.fy}px`;
      card.style.width = `${w.fw}px`;
      card.style.height = `${w.fh}px`;
      card.style.gridColumn = '';
      card.style.gridRow = '';
      card.dataset.free = '1';
      delete card.dataset.x; delete card.dataset.y;
      delete card.dataset.w; delete card.dataset.h;
    });
    updateFreeGridHeight();
  }

  function clearFreeCardStyle(card) {
    card.style.position = '';
    card.style.left = '';
    card.style.top = '';
    card.style.width = '';
    card.style.height = '';
    delete card.dataset.free;
  }

  function setLayoutMode(mode) {
    const next = mode === 'free' ? 'free' : 'grid';
    if (next === 'free' && state.config.layoutMode !== 'free') captureFreeRects();
    state.config.layoutMode = next;
    document.documentElement.dataset.layout = next;
    const toggle = $('#cfgFreeLayout');
    if (toggle) toggle.checked = next === 'free';
    applyWindowLayout();
    persistSoon();
  }

  function applyWindowLayout() {
    const grid = $('#grid');
    if (!grid) return;
    // 拖动/缩放期间不要被 persistSoon 触发的 applyConfig 重置几何和 z-index。
    if (document.body.classList.contains('win-busy')) return;
    const on = windowMode();
    const freeMode = state.config?.layoutMode === 'free';
    if (freeMode) initFreeRects();
    document.documentElement.dataset.windows = on ? 'on' : 'off';
    document.documentElement.dataset.layout = freeMode ? 'free' : 'grid';
    const cards = $$('.card', grid);
    const widgets = state.config?.widgets || [];
    cards.forEach((card) => {
      const w = widgets.find((item) => item.id === card.dataset.id);
      card.dataset.pinned = w?.pinned ? '1' : '0';
      card.dataset.topmost = w?.topmost ? '1' : '0';
      card.style.zIndex = on && w?.topmost ? '30' : (on && w?.z ? String(clampCardZ(w.z)) : '');
    });
    if (!on) {
      cards.forEach((card) => {
        clearFreeCardStyle(card);
        card.style.gridColumn = '';
        card.style.gridRow = '';
        card.style.zIndex = '';
        delete card.dataset.x; delete card.dataset.y;
        delete card.dataset.w; delete card.dataset.h;
      });
      grid.style.height = '';
      return;
    }
    if (freeMode) {
      applyFreeWindowLayout(cards);
      return;
    }
    cards.forEach(clearFreeCardStyle);
    grid.style.height = '';
    const layout = computeWindowLayout(state.cols);
    cards.forEach((card) => {
      const r = layout.get(card.dataset.id);
      if (!r) return;
      card.style.gridColumn = `${r.x + 1} / span ${r.w}`;
      card.style.gridRow = `${r.y + 1} / span ${r.h}`;
      card.dataset.x = String(r.x); card.dataset.y = String(r.y);
      card.dataset.w = String(r.w); card.dataset.h = String(r.h);
    });
  }

  function gridMetrics() {
    const grid = $('#grid');
    const cs = getComputedStyle(grid);
    const gap = parseFloat(cs.columnGap) || 12;
    const rowGap = parseFloat(cs.rowGap) || gap;
    const rect = grid.getBoundingClientRect();
    const cols = state.cols || 4;
    const colW = (rect.width - gap * (cols - 1)) / cols;
    const rowH = parseFloat(cs.gridAutoRows) || ROW_H;
    return { grid, cols, gap, rowGap, colW, rowH, left: rect.left, top: rect.top, width: rect.width };
  }

  function isRectFree(r, exceptId) {
    if (r.x < 0 || r.y < 0 || r.x + r.w > state.cols || r.w < 1 || r.h < WIN_MIN_H) return false;
    return !$$('.card', $('#grid')).some((card) => {
      if (card.dataset.id === exceptId) return false;
      const o = {
        x: intOr(card.dataset.x, 0), y: intOr(card.dataset.y, 0),
        w: intOr(card.dataset.w, 1), h: intOr(card.dataset.h, 1),
      };
      return r.x < o.x + o.w && o.x < r.x + r.w && r.y < o.y + o.h && o.y < r.y + r.h;
    });
  }

  function ensureGhost() {
    let el = $('#winGhost');
    if (!el) {
      el = document.createElement('div');
      el.id = 'winGhost';
      el.className = 'win-ghost';
      $('#grid').appendChild(el);
    }
    return el;
  }

  function showGhost(r, bad = false) {
    const m = gridMetrics();
    const el = ensureGhost();
    el.classList.add('on');
    el.classList.toggle('bad', bad);
    el.style.left = `${r.x * (m.colW + m.gap)}px`;
    el.style.top = `${r.y * (m.rowH + m.rowGap)}px`;
    el.style.width = `${r.w * m.colW + (r.w - 1) * m.gap}px`;
    el.style.height = `${r.h * m.rowH + (r.h - 1) * m.rowGap}px`;
  }

  function hideGhost() {
    const el = $('#winGhost');
    if (el) el.classList.remove('on');
  }

  function rectSize(r, cols) {
    if (r.w >= cols) return 'full';
    if (r.w >= 2) return 'large';
    if (r.h <= 2) return 'small';
    return 'medium';
  }

  function applyWindowRect(id, r) {
    const w = (state.config?.widgets || []).find((x) => x.id === id);
    if (!w) return;
    w.x = r.x; w.y = r.y; w.w = r.w; w.h = r.h;
    w.size = rectSize(r, state.cols);
    const card = $(`.card[data-id="${cssEscape(id)}"]`);
    if (card) card.className = `card size-${w.size}`;
    applyWindowLayout();
    renderWidgetList();
    persistSoon();
  }

  function freeWidget(id) {
    return (state.config?.widgets || []).find((w) => w.id === id);
  }

  function raiseWindowCard(card) {
    // 重新渲染后 state.windowZ 可能还是旧的 40，而卡片已经带着保存的
    // z=70 回来了；只按 state.windowZ 自增会把卡片“抬起”到更低的层级。
    let top = Math.max(40, Number(state.windowZ) || 40);
    $$('.card').forEach((item) => {
      top = Math.max(top, Number(item.style.zIndex) || 0);
    });
    // 顶到天花板后不再上涨，保持在标题栏/搜索面板之下。
    state.windowZ = Math.min(top + 1, CARD_Z_MAX);
    card.style.zIndex = String(state.windowZ);
    const w = freeWidget(card.dataset.id);
    if (w) w.z = state.windowZ;
  }

  // 任务栏区域不可交互，自由布局的窗口也不该滑进去（原生宿主没有
  // 桌面覆盖层的 --ohmydesk-safe-bottom，需要自己按可用区算）。
  function windowVisibleBottom() {
    return Math.max(220, window.innerHeight - taskbarInsetPx());
  }

  function ensureAlignGuides() {
    let layer = $('#alignGuides');
    if (!layer) {
      layer = document.createElement('div');
      layer.id = 'alignGuides';
      layer.className = 'align-guides';
      layer.setAttribute('aria-hidden', 'true');
      layer.innerHTML = '<span class="align-guide align-guide-v"></span><span class="align-guide align-guide-h"></span>';
      document.body.appendChild(layer);
    }
    return layer;
  }

  function hideAlignGuides() {
    const layer = $('#alignGuides');
    if (!layer) return;
    $$('.align-guide.on', layer).forEach((el) => el.classList.remove('on'));
  }

  function collectAlignTargets(grid, movingCard) {
    const gridRect = grid.getBoundingClientRect();
    const xs = [0, gridRect.width / 2, gridRect.width];
    const ys = [0, Math.max(0, windowVisibleBottom() - gridRect.top)];
    $$('.card', grid).forEach((card) => {
      if (card === movingCard) return;
      const r = card.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) return;
      const left = r.left - gridRect.left;
      const top = r.top - gridRect.top;
      xs.push(left, left + r.width / 2, left + r.width);
      ys.push(top, top + r.height / 2, top + r.height);
    });
    return { xs, ys };
  }

  function findAlignSnap(anchors, targets) {
    let best = null;
    for (const anchor of anchors) {
      for (const target of targets) {
        const delta = target - anchor;
        const dist = Math.abs(delta);
        if (dist > ALIGN_SNAP_PX) continue;
        if (!best || dist < best.dist) best = { dist, delta, line: target };
      }
    }
    return best;
  }

  function updateAlignGuides(xLine, yLine) {
    const layer = ensureAlignGuides();
    const gridRect = $('#grid')?.getBoundingClientRect();
    if (!gridRect) return;
    const v = $('.align-guide-v', layer);
    const h = $('.align-guide-h', layer);
    if (xLine != null) {
      v.style.left = `${Math.round(gridRect.left + xLine)}px`;
      v.classList.add('on');
    } else {
      v.classList.remove('on');
    }
    if (yLine != null) {
      h.style.top = `${Math.round(gridRect.top + yLine)}px`;
      h.classList.add('on');
    } else {
      h.classList.remove('on');
    }
  }

  function startFreeWindowMove(e, card) {
    if (e.button !== 0) return;
    const w = freeWidget(card.dataset.id);
    if (!w || w.pinned) return;
    try { card.setPointerCapture(e.pointerId); } catch (_) { /* ignore */ }
    // 布局切换会重置 z-index，这里在自由布局生效后再提到最上层。
    raiseWindowCard(card);
    const grid = $('#grid');
    const gridRect = grid.getBoundingClientRect();
    const rect = card.getBoundingClientRect();
    const start = { fx: rect.left - gridRect.left, fy: rect.top - gridRect.top };
    const maxX = Math.max(0, gridRect.width - rect.width);
    const maxY = Math.max(0, windowVisibleBottom() - gridRect.top - rect.height);
    const sx = e.clientX;
    const sy = e.clientY;
    let moved = false;
    card.style.animation = 'none';
    hideAlignGuides();
    const alignTargets = collectAlignTargets(grid, card);

    const onMove = (ev) => {
      const dx = ev.clientX - sx;
      const dy = ev.clientY - sy;
      if (!moved && Math.hypot(dx, dy) < 4) return;
      if (!moved) {
        moved = true;
        ev.preventDefault();
        card.classList.add('win-dragging');
        document.body.classList.add('win-busy');
      }
      let fx = clamp(start.fx + dx, 0, maxX);
      let fy = clamp(start.fy + dy, 0, maxY);
      let xLine = null;
      let yLine = null;
      if (!ev.altKey) {
        const xSnap = findAlignSnap([fx, fx + rect.width / 2, fx + rect.width], alignTargets.xs);
        if (xSnap) {
          const snapped = clamp(fx + xSnap.delta, 0, maxX);
          if (Math.abs(snapped - (fx + xSnap.delta)) < 0.5) {
            fx = snapped;
            xLine = xSnap.line;
          }
        }
        const ySnap = findAlignSnap([fy, fy + rect.height / 2, fy + rect.height], alignTargets.ys);
        if (ySnap) {
          const snapped = clamp(fy + ySnap.delta, 0, maxY);
          if (Math.abs(snapped - (fy + ySnap.delta)) < 0.5) {
            fy = snapped;
            yLine = ySnap.line;
          }
        }
      }
      card.style.left = `${fx}px`;
      card.style.top = `${fy}px`;
      updateAlignGuides(xLine, yLine);
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      hideAlignGuides();
      document.body.classList.remove('win-busy');
      card.classList.remove('win-dragging');
      if (moved) {
        w.fx = Math.round(parseFloat(card.style.left) || 0);
        w.fy = Math.round(parseFloat(card.style.top) || 0);
        updateFreeGridHeight();
        persistSoon();
      }
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  }

  function startFreeWindowResize(e, card, dir) {
    if (e.button !== 0) return;
    const w = freeWidget(card.dataset.id);
    if (!w || w.pinned) return;
    e.preventDefault();
    try { card.setPointerCapture(e.pointerId); } catch (_) { /* ignore */ }
    raiseWindowCard(card);
    const gridRect = $('#grid').getBoundingClientRect();
    const rect = card.getBoundingClientRect();
    const start = {
      fx: Math.round(rect.left - gridRect.left), fy: Math.round(rect.top - gridRect.top),
      fw: Math.round(rect.width), fh: Math.round(rect.height),
    };
    const sx = e.clientX;
    const sy = e.clientY;
    card.style.animation = 'none';
    card.classList.add('win-resizing');
    document.body.classList.add('win-busy');
    const maxH = Math.max(FREE_MIN_H, windowVisibleBottom() - gridRect.top - start.fy);

    const onMove = (ev) => {
      const dx = ev.clientX - sx;
      const dy = ev.clientY - sy;
      let fx = start.fx, fy = start.fy, fw = start.fw, fh = start.fh;
      if (dir.includes('e')) fw = clamp(start.fw + dx, FREE_MIN_W, Math.max(FREE_MIN_W, gridRect.width - start.fx));
      if (dir.includes('s')) fh = clamp(start.fh + dy, FREE_MIN_H, maxH);
      if (dir.includes('w')) {
        fw = clamp(start.fw - dx, FREE_MIN_W, start.fx + start.fw);
        fx = start.fx + start.fw - fw;
      }
      if (dir.includes('n')) {
        fh = Math.max(FREE_MIN_H, start.fh - dy);
        fy = Math.max(0, start.fy + start.fh - fh);
      }
      card.style.left = `${fx}px`;
      card.style.top = `${fy}px`;
      card.style.width = `${fw}px`;
      card.style.height = `${fh}px`;
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      card.classList.remove('win-resizing');
      document.body.classList.remove('win-busy');
      w.fx = Math.round(parseFloat(card.style.left) || 0);
      w.fy = Math.round(parseFloat(card.style.top) || 0);
      w.fw = Math.round(parseFloat(card.style.width) || start.fw);
      w.fh = Math.round(parseFloat(card.style.height) || start.fh);
      updateFreeGridHeight();
      persistSoon();
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  }

  function startThresholdWindowMove(e, card, targetEl) {
    if (e.button !== 0 || card.dataset.pinned === '1') return;
    const sx = e.clientX;
    const sy = e.clientY;
    let started = false;
    const cleanup = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
    };
    const onUp = () => cleanup();
    const onMove = (ev) => {
      if (started) return;
      if (Math.hypot(ev.clientX - sx, ev.clientY - sy) < 8) return;
      started = true;
      cleanup();
      // 拖动已经成立时吞掉随后那次 click，避免松手又弹出文件选择框。
      const swallowClick = (ce) => {
        ce.preventDefault();
        ce.stopPropagation();
        targetEl.removeEventListener('click', swallowClick, true);
      };
      targetEl.addEventListener('click', swallowClick, true);
      setTimeout(() => targetEl.removeEventListener('click', swallowClick, true), 600);
      ev.preventDefault();
      if (state.config?.layoutMode !== 'free') {
        setLayoutMode('free');
        toast('已切换为自由窗口布局，可拖动和缩放卡片');
      }
      startFreeWindowMove({
        button: 0,
        clientX: ev.clientX,
        clientY: ev.clientY,
        pointerId: ev.pointerId,
        preventDefault: () => {},
      }, card);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  }

  function startWindowMove(e, card) {
    if (e.button !== 0) return;
    if (card.dataset.pinned === '1') return;
    if (state.config?.layoutMode === 'free') {
      startFreeWindowMove(e, card);
      return;
    }
    // 网格布局下不要一按下就切换自由布局：那会让卡片在双击的第一下
    // 就跳位，第二次点击落空，dblclick 永远触发不了。等指针真正移动
    // 超过阈值再切换，单击/双击都保持原样。
    const sx = e.clientX;
    const sy = e.clientY;
    let moved = false;
    const cleanup = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
    };
    const onMove = (ev) => {
      if (moved) return;
      if (Math.hypot(ev.clientX - sx, ev.clientY - sy) < 5) return;
      moved = true;
      cleanup();
      ev.preventDefault();
      setLayoutMode('free');
      toast('已切换为自由窗口布局，可拖动和缩放卡片');
      // 从当前指针位置接着拖，避免切换布局时卡片出现一次跳变。
      startFreeWindowMove({
        button: 0,
        clientX: ev.clientX,
        clientY: ev.clientY,
        pointerId: ev.pointerId,
        preventDefault: () => {},
      }, card);
    };
    const onUp = cleanup;
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  }

  function startWindowResize(e, card, dir) {
    if (e.button !== 0) return;
    if (card.dataset.pinned === '1') return;
    if (state.config?.layoutMode !== 'free') {
      setLayoutMode('free');
      toast('已切换为自由窗口布局，可拖动和缩放卡片');
      startFreeWindowResize(e, card, dir);
      return;
    }
    if (state.config?.layoutMode === 'free') {
      startFreeWindowResize(e, card, dir);
      return;
    }
    e.preventDefault();
    try { card.setPointerCapture(e.pointerId); } catch (_) { /* ignore */ }
    const m = gridMetrics();
    const start = {
      x: intOr(card.dataset.x, 0), y: intOr(card.dataset.y, 0),
      w: intOr(card.dataset.w, 1), h: intOr(card.dataset.h, WIN_MIN_H),
    };
    const sx = e.clientX;
    const sy = e.clientY;
    let target = { ...start };
    let valid = true;
    card.style.animation = 'none';
    card.classList.add('win-resizing');
    document.body.classList.add('win-busy');
    showGhost(target, false);

    const onMove = (ev) => {
      const dCol = Math.round((ev.clientX - sx) / (m.colW + m.gap));
      const dRow = Math.round((ev.clientY - sy) / (m.rowH + m.rowGap));
      const r = { ...start };
      if (dir.includes('e')) r.w = clamp(start.w + dCol, 1, m.cols - start.x);
      if (dir.includes('s')) r.h = clamp(start.h + dRow, WIN_MIN_H, 12);
      if (dir.includes('w')) {
        const nx = clamp(start.x + dCol, 0, start.x + start.w - 1);
        r.x = nx;
        r.w = start.x + start.w - nx;
      }
      if (dir.includes('n')) {
        const ny = clamp(start.y + dRow, 0, start.y + start.h - WIN_MIN_H);
        r.y = ny;
        r.h = start.y + start.h - ny;
      }
      target = r;
      valid = isRectFree(r, card.dataset.id);
      showGhost(r, !valid);
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      card.classList.remove('win-resizing');
      document.body.classList.remove('win-busy');
      hideGhost();
      if (valid) applyWindowRect(card.dataset.id, target);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  }

  function bindWindowInteractions() {
    const grid = $('#grid');
    if (!grid || grid.dataset.winBound) return;
    grid.dataset.winBound = '1';
    // 用捕获阶段先拿到 pointerdown：第三方插件如果给卡片内容绑了
    // stopPropagation，冒泡阶段的手势会被它截断，表现就是“拖不动”。
    grid.addEventListener('pointerdown', (e) => {
      if (document.documentElement.dataset.windows !== 'on') return;
      if (e.button !== 0 || e.isPrimary === false) return;
      const card = e.target.closest('.card');
      if (!card) return;
      const handle = e.target.closest('.win-handle');
      const grip = e.target.closest('[data-win-grip]');
      const head = e.target.closest('.card-head');
      const shortcuts = card.classList.contains('card-shortcuts');
      const interactive = e.target.closest('button, input, select, textarea, a, [contenteditable="true"], video, audio, .pl-bar, .pd-seek, .plugin-upload-drop, .plugin-upload-select-btn, iframe');
      // 钉住的卡片只锁位置，不锁右键菜单；提示一次避免用户以为卡死。
      if (card.dataset.pinned === '1') {
        if (handle) toast('卡片已钉住：右键“取消钉住”后可缩放');
        return;
      }
      // 自由布局允许窗口重叠；被压在下面的卡片会连缩放把手都点不到。
      // 任何一次按下都把它提到最上层，保证拖动/缩放把手始终可命中。
      raiseWindowCard(card);
      if (handle) {
        e.stopPropagation();
        startWindowResize(e, card, handle.dataset.dir);
        return;
      }
      if (grip) {
        e.stopPropagation();
        startWindowMove(e, card);
        return;
      }
      // 只有标题栏能移动卡片：标题栏空白区/标题文字按下即拖动，
      // 桌面应用卡片用阈值区分“轻点重命名”和“拖动”。
      // 标题栏上的按钮等交互元素保持原生行为，不触发拖动。
      if (head) {
        if (interactive) return;
        e.stopPropagation();
        if (shortcuts) startThresholdWindowMove(e, card, head);
        else startWindowMove(e, card);
        return;
      }
      // 正文（空白处、上传区、图标列表、按钮）一律不再作为窗口拖动手柄，
      // 交给插件自己的点击、选择、滚动和图标拖动排序处理。
    }, true);

    // 自由布局允许重叠，被盖住的卡片连四角缩放手柄都会点不到。
    // 鼠标进入任意可见区域就先抬到最上层，手柄随后就能正常命中。
    grid.addEventListener('pointerover', (e) => {
      if (document.documentElement.dataset.windows !== 'on') return;
      if (state.config?.layoutMode !== 'free') return;
      const card = e.target.closest('.card');
      if (!card || card.dataset.topmost === '1') return;
      if ((Number(card.style.zIndex) || 0) >= (Number(state.windowZ) || 0)) return;
      raiseWindowCard(card);
    });

    // 另一个卡片压住缩放角时，elementsFromPoint 仍能拿到下面的手柄。
    // 光标一进入这种“被盖住的手柄”，先把所属卡片抬起来，随后按下才能命中。
    grid.addEventListener('pointermove', (e) => {
      if (document.documentElement.dataset.windows !== 'on') return;
      if (state.config?.layoutMode !== 'free') return;
      const stack = document.elementsFromPoint(e.clientX, e.clientY);
      for (const el of stack) {
        if (!el.classList?.contains('win-handle')) continue;
        const card = el.closest('.card');
        if (card) raiseWindowCard(card);
        break;
      }
    }, true);
    grid.addEventListener('dblclick', (e) => {
      if (document.documentElement.dataset.windows !== 'on') return;
      const card = e.target.closest('.card');
      if (!card) return;
      // 标准插件声明 data-plugin-activate="double" 的图标，双击由插件动作处理；
      // 不能被“双击打开卡片/编辑”的默认逻辑吃掉。
      if (e.target.closest('.plugin-list-item[data-plugin-activate="double"]')) return;
      // 桌面应用整条标题栏双击是重命名；这里让捕获阶段放行，否则空白处
      // 会被 openCardTarget 当成“打开卡片”吃掉。
      if (e.target.closest('.card-shortcuts .card-head, .card-title-input, [data-win-grip]')) return;
      if (e.target.closest('a[href], button, input, select, textarea, .win-handle')) return;
      openCardTarget(card, e);
    }, true);
  }


  // ---------- 右键菜单 ----------
  let ctxMenuEl = null;
  let ctxBackdropEl = null;

  function closeCtxMenu() {
    let closed = false;
    if (ctxBackdropEl) {
      ctxBackdropEl.remove();
      ctxBackdropEl = null;
      closed = true;
    }
    if (ctxMenuEl) {
      ctxMenuEl.remove();
      ctxMenuEl = null;
      closed = true;
    }
    if (closed) window.__ohmydeskReportHitRegions?.();
    return closed;
  }

  function showContextMenu(x, y, items) {
    closeCtxMenu();
    // 桌面空白点击会被原生热区转给 DefView，页面收不到 pointerdown。
    // 菜单打开时铺一层透明 backdrop，让整屏暂时归 WebView 命中；
    // 点空白先关闭菜单并吃掉这一下，和系统菜单的行为一致。
    const backdrop = document.createElement('div');
    backdrop.className = 'ctx-backdrop';
    backdrop.setAttribute('aria-hidden', 'true');
    backdrop.addEventListener('pointerdown', (event) => {
      event.preventDefault();
      event.stopPropagation();
      closeCtxMenu();
    }, true);
    document.body.appendChild(backdrop);
    ctxBackdropEl = backdrop;

    const menu = document.createElement('div');
    menu.className = 'ctx-menu';
    menu.id = 'ctxMenu';
    menu.setAttribute('role', 'menu');
    items.forEach((item) => {
      if (item.sep) {
        const sep = document.createElement('div');
        sep.className = 'ctx-sep';
        menu.appendChild(sep);
        return;
      }
      if (item.hint) {
        const hint = document.createElement('div');
        hint.className = 'ctx-hint';
        hint.textContent = item.hint;
        menu.appendChild(hint);
        return;
      }
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `ctx-item${item.danger ? ' danger' : ''}`;
      btn.setAttribute('role', 'menuitem');
      btn.textContent = item.label;
      btn.addEventListener('click', () => {
        closeCtxMenu();
        item.run();
      });
      menu.appendChild(btn);
    });
    menu.style.left = '-9999px';
    menu.style.top = '0px';
    document.body.appendChild(menu);
    const r = menu.getBoundingClientRect();
    const left = Math.max(8, Math.min(x, window.innerWidth - r.width - 8));
    const top = Math.max(8, Math.min(y, window.innerHeight - r.height - 8));
    menu.style.left = `${left}px`;
    menu.style.top = `${top}px`;
    ctxMenuEl = menu;
    window.__ohmydeskReportHitRegions?.();
  }

  function resetWindowLayout() {
    (state.config?.widgets || []).forEach((w) => {
      delete w.x; delete w.y; delete w.w; delete w.h;
      delete w.fx; delete w.fy; delete w.fw; delete w.fh;
    });
    applyWindowLayout();
    persistSoon();
  }

  function setWidgetWindowFlag(id, key, value) {
    const w = (state.config?.widgets || []).find((x) => x.id === id);
    if (!w) return;
    w[key] = Boolean(value);
    applyWindowLayout();
    renderWidgetList();
    persistSoon();
  }

  function openCardContextMenu(e, card) {
    const id = card.dataset.id;
    const w = (state.config?.widgets || []).find((x) => x.id === id);
    if (!w) return;
    const items = [
      { label: '编辑组件', run: () => openEditModal(id) },
      { label: '刷新数据', run: () => loadWidget(w, true) },
    ];
    if (card.classList.contains('card-shortcuts')) {
      items.unshift({ label: '重命名标题', run: () => startCardTitleRename(card) });
    }
    items.push(
      { label: '重置窗口', run: () => {
        delete w.x; delete w.y; delete w.w; delete w.h;
        delete w.fx; delete w.fy; delete w.fw; delete w.fh;
        applyWindowLayout();
        persistSoon();
      } },
      { sep: true },
      { label: w.pinned ? '取消钉住' : '钉住位置', run: () => setWidgetWindowFlag(id, 'pinned', !w.pinned) },
      { label: w.topmost ? '取消置顶' : '置于顶层', run: () => setWidgetWindowFlag(id, 'topmost', !w.topmost) },
      { sep: true },
      { label: '添加组件', run: openAddModal },
      { sep: true },
      { label: '删除组件', danger: true, run: () => removeWidget(id) },
      { sep: true },
      { hint: 'Shift + 右键：原版菜单' },
    );
    showContextMenu(e.clientX, e.clientY, items);
  }

  function bindContextMenus() {
    document.addEventListener('contextmenu', (e) => {
      // Shift+右键：完全不拦，交给 WebView2 的原版菜单（复制/粘贴/检查元素等）。
      if (e.shiftKey) return;

      // 输入框、下拉框、可编辑区域、链接、图片：交给原版菜单。
      // 这样输入框里剪切/复制/粘贴/全选一定有，不会出现“右键没反应”。
      if (e.target.closest('input, textarea, select, [contenteditable=""], [contenteditable="true"], [contenteditable="plaintext-only"], a[href], img')) return;

      const card = e.target.closest('.card');
      if (card) {
        e.preventDefault();
        openCardContextMenu(e, card);
        return;
      }

      // 其余所有区域（侧栏、标题栏、状态栏、编辑器空白、页面空白）统一弹页面菜单，
      // 不再像以前那样直接 return 导致“有些地方能右键、有些地方不能”。
      e.preventDefault();
      window.__ohmydeskContextSource = 'dom-page';
      openPageMenuAt(e.clientX, e.clientY);
    });
    document.addEventListener('pointerdown', (e) => {
      if (ctxMenuEl && !ctxMenuEl.contains(e.target)) closeCtxMenu();
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') closeCtxMenu();
    });
    window.addEventListener('blur', closeCtxMenu);
    document.addEventListener('scroll', closeCtxMenu, true);
    window.addEventListener('resize', closeCtxMenu);
  }

  function openPageMenuAt(x, y) {
    const freeLayout = state.config?.layoutMode === 'free';
    const railCollapsed = Boolean(state.config?.ui?.sidebarCollapsed);
    showContextMenu(x, y, [
      { label: '添加组件', run: openAddModal },
      { label: '新建页面', run: createPage },
      { sep: true },
      { label: '刷新全部组件', run: () => { renderAll(); toast('全部组件已刷新'); } },
      { label: freeLayout ? '切换为网格布局' : '切换为自由布局', run: () => setLayoutMode(freeLayout ? 'grid' : 'free') },
      { label: '整理窗口', run: resetWindowLayout },
      { sep: true },
      { label: railCollapsed ? '展开侧栏' : '收起侧栏', run: toggleSidebar },
      { label: '打开设置', run: () => { if (!state.editing) openEditor(); } },
      { sep: true },
      { hint: window.__OHMYDESK_NATIVE__?.desktopOverlay
        ? 'Shift + 右键空白处：Windows 原版桌面菜单'
        : 'Shift + 右键：原版菜单' },
    ]);
  }

  // 桌面热区在空白处收到右键后，通过 CDP 调到这里；坐标已经是页面客户区。
  window.__ohmydeskContextMenuAt = function (x, y) {
    window.__ohmydeskContextSource = 'hotzone-blank';
    openPageMenuAt(Number(x) || 0, Number(y) || 0);
  };

  // ---------- tab / 侧栏滑动指示器 ----------
  function ensureIndicator(container, cls) {
    let el = container.querySelector(`.${cls}`);
    if (!el) {
      el = document.createElement('span');
      el.className = cls;
      container.prepend(el);
    }
    return el;
  }

  function syncTabIndicators() {
    const tabs = $('.tabs');
    if (!tabs) return;
    const active = $('.tab.active', tabs);
    const ind = ensureIndicator(tabs, 'tab-indicator');
    if (!active || !active.offsetWidth) { ind.style.width = '0px'; return; }
    ind.style.width = `${Math.max(0, active.offsetWidth - 6)}px`;
    ind.style.transform = `translateX(${active.offsetLeft + 3}px)`;
  }

  function syncRailIndicators() {
    $$('.rail-section').forEach((section) => {
      const active = $('.rail-item.active', section);
      if (!active) return;
      const ind = ensureIndicator(section, 'rail-indicator');
      const horizontal = getComputedStyle(section).flexDirection === 'row';
      if (horizontal) {
        ind.style.left = `${active.offsetLeft}px`;
        ind.style.right = 'auto';
        ind.style.top = '0';
        ind.style.width = `${active.offsetWidth}px`;
        ind.style.height = `${active.offsetHeight}px`;
        ind.style.transform = 'none';
      } else {
        ind.style.left = '0';
        ind.style.right = '0';
        ind.style.top = '0';
        ind.style.width = '';
        ind.style.height = `${active.offsetHeight}px`;
        ind.style.transform = `translateY(${active.offsetTop}px)`;
      }
    });
  }


  // =========================================================
  // 时钟
  // =========================================================
  let clockTimer = null;

  function startClock() {
    if (autoPaused) return;
    tick();
    clearInterval(clockTimer);
    clockTimer = setInterval(tick, 1000);
  }

  function tick() {
    const now = new Date();
    const hh = String(now.getHours()).padStart(2, '0');
    const mm = String(now.getMinutes()).padStart(2, '0');
    const ss = String(now.getSeconds()).padStart(2, '0');
    const t = $('#clockTime');
    const s = $('#clockSec');
    const d = $('#clockDate');
    const g = $('#clockGreeting');
    const rc = $('#railClock');
    if (t) t.textContent = `${hh}:${mm}`;
    if (s) s.textContent = ss;
    if (rc) rc.textContent = `${hh}:${mm}`;
    if (d) d.textContent = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')} · ${WEEK[now.getDay()]}`;
    const h = now.getHours();
    const auto = h < 5 ? '夜深了' : h < 9 ? '早上好' : h < 12 ? '上午好'
      : h < 14 ? '中午好' : h < 18 ? '下午好' : h < 22 ? '晚上好' : '夜深了';
    if (g) g.textContent = isDesktopOverlay()
      ? `${auto} · Ohmydesk Desktop`
      : (state.config?.subtitle ? `${state.config.subtitle} · ${auto}` : auto);
    updateAlarms();
    if (state.editing) renderAbout();
  }

  function refreshStatus(resetUpdated) {
    const widgets = state.config?.widgets || [];
    const count = widgets.length;
    const rw = $('#railWidgetCount');
    if (rw) rw.textContent = String(count);
    const sbw = $('#sbWidgets');
    if (sbw) sbw.textContent = `${count} 个组件`;
    const ver = `v${state.version || '1.0.0'}`;
    const sbv = $('#sbVersion');
    if (sbv) sbv.textContent = ver;
    const sbr = $('#sbRefresh');
    if (sbr) sbr.textContent = isNativeHost()
      ? 'Native Host · 内部通信'
      : '浏览器直连 · JS 插件';
    const rh = $('#railHost');
    if (rh) rh.textContent = isNativeHost() ? 'Ohmydesk Desktop' : '本地';
    const rv = $('#railVersion');
    if (rv) rv.textContent = ver;
    if (resetUpdated || !state.updatedAt) state.updatedAt = Date.now();
    const upd = $('#sbUpdated');
    if (upd) {
      const d = new Date(state.updatedAt);
      upd.textContent = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')} 更新`;
    }
  }

  // =========================================================
  // 网格渲染
  // =========================================================
  function renderAll() {
    clearTimers();
    const grid = $('#grid');
    grid.innerHTML = '';
    const allWidgets = state.config?.widgets || [];
    const widgets = allWidgets.filter((w) => !isPluginDisabled(w));
    if (!allWidgets.length) {
      grid.innerHTML = `<div class="page-empty">
        <div class="page-empty-mark">${icon('plus')}</div>
        <div class="page-empty-title">这个页面还是空的</div>
        <div class="page-empty-desc">在设置里添加组件 或从其他页面复制一份布局 </div>
        <button type="button" class="btn" data-empty-add>添加第一个组件</button>
      </div>`;
      const add = grid.querySelector('[data-empty-add]');
      if (add) add.addEventListener('click', openAddModal);
    }
    for (const w of widgets) grid.appendChild(buildCard(w));
    updateGridCols();
    for (const w of widgets) loadWidget(w);
    renderWidgetList();
    renderRailPages();
    if (state.editing && !document.activeElement?.closest('#pageEditorList')) renderPageEditor();
    renderPageChrome();
    refreshStatus(false);
  }

  function clearTimers() {
    for (const t of state.timers.values()) clearTimeout(t);
    state.timers.clear();
    state.timerDue.clear();
    state.widgetErrors.clear();
  }

  function suspendAutoPauseTimers() {
    if (clockTimer) {
      clearInterval(clockTimer);
      clockTimer = null;
    }
    // 保留 timerDue，恢复时只立即补刷已经到期的组件，未到期继续按原定时间等待。
    for (const t of state.timers.values()) clearTimeout(t);
    state.timers.clear();
    for (const st of players.values()) {
      if (st.progressRaf) {
        cancelAnimationFrame(st.progressRaf);
        st.progressRaf = 0;
      }
    }
  }

  function resumeAutoPauseTimers() {
    startClock();
    const widgets = state.config?.widgets || [];
    const now = Date.now();
    const due = [];
    for (const w of widgets) {
      if (isPluginDisabled(w)) continue;
      const dueAt = state.timerDue.get(w.id);
      if (dueAt == null) continue;
      if (dueAt <= now) due.push(w);
      else armWidgetTimer(w, dueAt - now);
    }
    if (due.length) {
      // 先让桌面恢复可见与可交互，下一拍再补刷暂停期间到期的数据。
      setTimeout(() => {
        if (!autoPaused) due.forEach((w) => { if (!isPluginDisabled(w)) loadWidget(w); });
      }, 0);
    }
    // 之前处于网络/超时失败态的组件在恢复后也尽快重试一次。
    setTimeout(() => {
      if (!autoPaused) retryWidgetsWithTransientErrors(false);
    }, 350);
    for (const st of players.values()) {
      if (st.audio && !st.audio.paused) {
        syncProgress(st);
        startProgressLoop(st);
      }
    }
    window.__ohmydeskReportHitRegions?.();
  }

  function applyAutoPauseState() {
    if (!autoPauseReady) return;
    if (autoPaused) suspendAutoPauseTimers();
    else resumeAutoPauseTimers();
  }

  function presetOf(type) {
    return state.presets.find((p) => p.type === type);
  }

  function cardOpenUrl(raw) {
    const value = String(raw || '').trim();
    if (!/^https?:\/\//i.test(value)) return '';
    try { return new URL(value).href; } catch (_) { return ''; }
  }

  function markCardOpenUrl(card, data, w) {
    if (!card) return;
    const candidate = cardOpenUrl(
      data?.openUrl || data?.homepage || data?.webUrl || data?.targetUrl
      || w?.options?.openUrl,
    );
    if (candidate) card.dataset.openUrl = candidate;
    else delete card.dataset.openUrl;
  }

  function firstCardLink(card) {
    if (!card) return '';
    const links = [...card.querySelectorAll('[data-body] a[href]')];
    for (const link of links) {
      try {
        const url = new URL(link.getAttribute('href') || '', location.href);
        if (/^https?:$/i.test(url.protocol)) return url.href;
      } catch (_) { /* ignore */ }
    }
    return '';
  }

  function openCardTarget(card, event) {
    const target = event?.target;
    // 双击链接本身时交给链接的单击/外部链接拦截处理，避免打开两次。
    if (target?.closest?.('a[href], button, input, select, textarea, .win-handle')) return false;
    const url = cardOpenUrl(card?.dataset.openUrl) || firstCardLink(card);
    if (!url) {
      // 没配链接的组件（尤其 jsplugin）也让双击有明确反馈：打开设置，
      // 用户可以在「双击打开地址」里补 URL。避免双击像坏掉一样无响应。
      const id = card?.dataset?.id;
      if (id) {
        openEditModal(id);
        toast('该组件未配置链接，已打开设置');
        return true;
      }
      return false;
    }
    event?.preventDefault?.();
    event?.stopPropagation?.();
    if (isDesktopOverlay()) void openExternalFromOverlay(url);
    else window.open(url, '_blank', 'noopener,noreferrer');
    return true;
  }

  function startCardTitleRename(card) {
    const w = (state.config?.widgets || []).find((x) => x.id === card.dataset.id);
    const title = card.querySelector('.card-title');
    if (!w || !title || card.querySelector('.card-title-input')) return;
    const input = document.createElement('input');
    input.className = 'card-title-input';
    input.type = 'text';
    input.maxLength = 48;
    input.value = w.title || presetOf(w.type)?.defaultTitle || w.type;
    title.replaceWith(input);
    let done = false;
    const finish = (save) => {
      if (done) return;
      done = true;
      const value = input.value.replace(/\r/g, '').replace(/\n+/g, ' ').trim().slice(0, 48);
      if (save) {
        w.title = value || presetOf(w.type)?.defaultTitle || w.type;
        title.textContent = w.title;
        title.title = '双击重命名';
        persistSoon();
        renderWidgetList();
      }
      input.replaceWith(title);
    };
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); finish(true); }
      else if (e.key === 'Escape') { e.preventDefault(); finish(false); }
    });
    input.addEventListener('blur', () => finish(true));
    input.focus();
    input.select();
  }

  function buildCard(w) {
    const el = document.createElement('section');
    el.className = `card size-${w.size || 'medium'}`;
    el.style.setProperty('--card-i', String(state.config?.widgets?.indexOf(w) ?? 0));
    el.dataset.id = w.id;
    el.dataset.type = w.type;
    const isShortcuts = w.type === 'jsplugin' && /(^|\/)shortcuts\.js(?:\?|$)/.test(String(w.options?.pluginUrl || ''));
    // 桌面应用是常驻窗口式卡片，悬停时不要像普通内容卡一样整体上浮。
    if (isShortcuts) el.classList.add('card-shortcuts');
    el.innerHTML = `
      <header class="card-head"${isShortcuts ? ' title="双击标题栏重命名"' : ''}>
        ${isShortcuts ? `<span class="win-corner-grip" data-win-grip title="拖动移动窗口">${icon('grip')}</span>` : ''}
        <span class="card-title" title="${isShortcuts ? '双击重命名' : ''}">${esc(w.title || presetOf(w.type)?.defaultTitle || w.type)}</span>
        <span class="card-tools">
          <span class="dot loading" data-dot></span>
          <button class="mini-btn" data-act="refresh" title="刷新">${icon('refresh')}</button>
          <button class="mini-btn" data-act="edit" title="编辑">${icon('edit')}</button>
          <button class="mini-btn" data-act="delete" title="删除">${icon('trash')}</button>
        </span>
      </header>
      <div class="card-body" data-body>
        <div class="skeleton"><i style="width:62%"></i><i style="width:88%"></i><i style="width:44%"></i></div>
      </div>
      ${['n', 's', 'e', 'w', 'nw', 'ne', 'sw', 'se'].map((d) => `<span class="win-handle" data-dir="${d}" aria-hidden="true"></span>`).join('')}`;
    if (isShortcuts) {
      // 整条标题栏都是重命名热区，而不是只有标题文字可点；工具按钮和
      // 左上角拖动把手仍然优先执行自己的动作。
      el.querySelector('.card-head')?.addEventListener('dblclick', (e) => {
        if (e.target.closest('.card-tools, [data-win-grip], button, input, select, textarea, a, .card-title-input')) return;
        e.preventDefault();
        e.stopPropagation();
        startCardTitleRename(el);
      });
    }
    el.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-act]');
      if (!btn) return;
      const act = btn.dataset.act;
      if (act === 'refresh') loadWidget(w, true);
      if (act === 'edit') openEditModal(w.id);
      if (act === 'delete') removeWidget(w.id);
    });
    return el;
  }

  function setDot(dot, cls) {
    if (!dot) return;
    dot.className = `dot ${cls}`;
  }

  // 开机或睡眠唤醒后的前几秒，网络、TLS 与本机 sidecar 可能尚未就绪。
  // 对这类瞬时失败先保留已有画面并退避重试，避免把启动抖动直接显示成错误卡片。
  const WidgetRetry = window.OhmydeskWidgetRetry;
  if (!WidgetRetry) throw new Error('widget-retry.js 未加载，无法执行组件失败恢复');
  const WIDGET_RETRY_DELAYS = WidgetRetry.RETRY_DELAYS;
  const isTransientWidgetError = WidgetRetry.isTransientError;
  const transientWidgetDataMessage = WidgetRetry.transientDataMessage;

  function queueWidgetRetry(w, retryIndex, message) {
    const delay = WIDGET_RETRY_DELAYS[retryIndex];
    if (delay == null) return false;
    state.widgetErrors.set(w.id, message);
    state.timerDue.set(w.id, Date.now() + delay);
    if (autoPaused) return true;
    clearTimeout(state.timers.get(w.id));
    const timer = setTimeout(() => {
      state.timers.delete(w.id);
      if (autoPaused) return;
      if (document.hidden) {
        state.timerDue.set(w.id, Date.now() + 60000);
        const hiddenTimer = setTimeout(() => {
          state.timers.delete(w.id);
          if (!autoPaused) loadWidget(w);
        }, 60000);
        state.timers.set(w.id, hiddenTimer);
        return;
      }
      loadWidget(w, false, retryIndex + 1);
    }, delay);
    state.timers.set(w.id, timer);
    return true;
  }

  function retryWidgetsWithTransientErrors(force = false) {
    if (autoPaused || document.hidden || !state.config?.widgets) return;
    for (const w of state.config.widgets) {
      if (isPluginDisabled(w)) continue;
      const message = state.widgetErrors.get(w.id);
      if (message && isTransientWidgetError(message)) loadWidget(w, force);
    }
  }

  async function loadWidget(w, force = false, retryAttempt = 0) {
    if (isPluginDisabled(w)) return;
    if (w.type === 'jsplugin') syncWidgetPluginVersion(w);
    const card = $(`.card[data-id="${cssEscape(w.id)}"]`);
    if (!card) return;
    clearTimeout(state.timers.get(w.id));
    state.timers.delete(w.id);
    state.timerDue.delete(w.id);
    state.widgetErrors.delete(w.id);
    const startedAt = Date.now();
    const body = $('[data-body]', card);
    const dot = $('[data-dot]', card);
    const preset = presetOf(w.type);

    if (preset?.clientOnly) {
      body.innerHTML = renderByType(w, null);
      bindPlayers(body);
      bindPluginActions(body);
      bindShortcutIconReorder(body, w);
      bindPluginUploads(body, w);
      markCardOpenUrl(card, null, w);
      setDot(dot, 'ok');
      state.updatedAt = Date.now();
      refreshStatus(false);
      return;
    }

    setDot(dot, 'loading');
    try {
      const data = await fetchWidgetData(w, force);
      const transientData = transientWidgetDataMessage(data);
      if (transientData && retryAttempt < WIDGET_RETRY_DELAYS.length) {
        queueWidgetRetry(w, retryAttempt, transientData);
        return;
      }
      if (transientData) state.widgetErrors.set(w.id, transientData);
      // 性能监控：结构没变时原地更新数据，曲线由逐帧控制器平滑滚动，不重建节点
      if (!(w.type === 'runtime' && updateRuntimeWidget(body, w, data))) {
        disposeRuntimeWidget(body);
        body.innerHTML = renderByType(w, data);
        bindPlayers(body);
        bindPluginActions(body);
        bindShortcutIconReorder(body, w);
        bindPluginUploads(body, w);
        if (w.type === 'runtime') mountRuntimeWidget(body, w, data);
      }
      markCardOpenUrl(card, data, w);
      setDot(dot, transientData ? 'err' : 'ok');
    } catch (err) {
      const message = String(err && err.message ? err.message : err || '获取数据失败');
      if (isTransientWidgetError(message) && retryAttempt < WIDGET_RETRY_DELAYS.length) {
        queueWidgetRetry(w, retryAttempt, message);
        return;
      }
      state.widgetErrors.set(w.id, message);
      disposeRuntimeWidget(body);
      body.innerHTML = `<div class="error-box"><span>${icon('warning')}</span><span>${esc(message)}</span></div>`;
      setDot(dot, 'err');
    }
    state.updatedAt = Date.now();
    refreshStatus(false);
    schedule(w, Date.now() - startedAt);
  }

  function shortcutWidgetNearPoint(x, y) {
    const widgets = new Map((state.config?.widgets || []).map((w) => [String(w.id), w]));
    const cards = [...document.querySelectorAll('.card.card-shortcuts[data-id]')];
    let best = null;
    let bestDist = Infinity;
    for (const card of cards) {
      const w = widgets.get(String(card.dataset.id || ''));
      if (!w || w.type !== 'jsplugin') continue;
      const r = card.getBoundingClientRect();
      if (r.width < 2 || r.height < 2) continue;
      const dx = x < r.left ? r.left - x : x > r.right ? x - r.right : 0;
      const dy = y < r.top ? r.top - y : y > r.bottom ? y - r.bottom : 0;
      const dist = dx * dx + dy * dy;
      if (dist === 0) return w;
      if (dist < bestDist) {
        bestDist = dist;
        best = w;
      }
    }
    return best;
  }

  // 资源管理器拖动文件/快捷方式经过桌面时，宿主持续发来 ohmydesk.files-drag：
  // 先把即将接收条目的「桌面应用」卡片高亮出来（和松手落点的“最近卡片”判定一致），
  // 松手后再由 handleDroppedShortcutFiles 真正入库。
  let shortcutDropCard = null;

  function clearShortcutDropTarget() {
    if (!shortcutDropCard) return;
    shortcutDropCard.classList.remove('is-drop-target');
    shortcutDropCard.removeAttribute('data-drop-hint');
    shortcutDropCard = null;
  }

  function updateShortcutDropTarget(x, y) {
    if (!Number.isFinite(x) || !Number.isFinite(y)) {
      clearShortcutDropTarget();
      return;
    }
    const w = shortcutWidgetNearPoint(x, y);
    const card = w
      ? document.querySelector(`.card.card-shortcuts[data-id="${cssEscape(w.id)}"]`)
      : null;
    if (card === shortcutDropCard) return;
    clearShortcutDropTarget();
    if (!card) return;
    shortcutDropCard = card;
    card.dataset.dropHint = '松开即可添加';
    card.classList.add('is-drop-target');
  }

  // 热区收到资源管理器拖入后，把条目加入最近的桌面应用卡片。
  // 有显式勾选白名单的卡片追加 selection；全量模式刷新后直接出现。
  async function handleDroppedShortcutFiles(data) {
    clearShortcutDropTarget();
    const items = Array.isArray(data?.items) ? data.items.filter((it) => it && it.id) : [];
    if (!items.length) {
      toast(String(data?.error || '没有可添加的文件或文件夹'), 'err', 2600);
      return;
    }
    const x = Number(data.x);
    const y = Number(data.y);
    const w = shortcutWidgetNearPoint(Number.isFinite(x) ? x : 0, Number.isFinite(y) ? y : 0);
    if (!w) {
      const label = items.length === 1 ? (items[0].name || '1 项') : `${items.length} 项`;
      toast(`已登记 ${label}，但当前页面没有「桌面应用」组件`, 'err', 3200);
      return;
    }

    const title = w.title || '桌面应用';
    const ids = [...new Set(items.map((it) => String(it.id || '').trim()).filter(Boolean))];
    const selection = Array.isArray(w.options?.selection)
      ? w.options.selection.map((id) => String(id || '').trim()).filter(Boolean)
      : null;
    const addedIds = [];
    if (selection) {
      const existing = new Set(selection);
      for (const id of ids) {
        if (existing.has(id)) continue;
        selection.push(id);
        existing.add(id);
        addedIds.push(id);
      }
      w.options = { ...(w.options || {}), selection };
      if (addedIds.length) persistSoon();
    } else {
      addedIds.push(...ids);
    }

    await loadWidget(w, true);
    const card = document.querySelector(`.card[data-id="${cssEscape(w.id)}"]`);
    if (card) {
      const markIds = addedIds.length ? addedIds : ids;
      for (const id of markIds) {
        const el = card.querySelector(`.plugin-list-item[data-plugin-target="${cssEscape(id)}"]`);
        if (!el) continue;
        el.classList.add('is-drop-added');
        setTimeout(() => el.classList.remove('is-drop-added'), 1800);
      }
    }

    if (addedIds.length) {
      const label = items.length === 1 ? (items[0].name || '1 项') : `${items.length} 项`;
      toast(`已添加到「${title}」：${label}`, 'ok', 2400);
    } else {
      toast(`「${title}」中已存在`, 'ok', 1800);
    }
  }

  function armWidgetTimer(w, delay) {
    clearTimeout(state.timers.get(w.id));
    const timer = setTimeout(() => {
      state.timers.delete(w.id);
      if (autoPaused) return;
      if (document.hidden) {
        state.timerDue.set(w.id, Date.now() + 60000);
        const hiddenTimer = setTimeout(() => {
          state.timers.delete(w.id);
          if (!autoPaused) loadWidget(w);
        }, 60000);
        state.timers.set(w.id, hiddenTimer);
        return;
      }
      loadWidget(w);
    }, Math.max(0, delay));
    state.timers.set(w.id, timer);
  }

  function schedule(w, elapsedMs = 0) {
    clearTimeout(state.timers.get(w.id));
    state.timers.delete(w.id);
    const preset = presetOf(w.type);
    let sec = Number(w.options?.refresh) || preset?.defaultTtl || 300;
    const minSec = Number(preset?.minTtl) > 0 ? Number(preset.minTtl) : 5;
    if (!Number.isFinite(sec) || sec < minSec) sec = minSec;
    if (sec > 3600) sec = 3600;
    const period = sec * 1000;
    // 从本次探测开始计时 短间隔组件的探测耗时不会把周期整体拖长
    const jitter = Math.min(1200, period * 0.1);
    const delay = Math.max(0, period - Math.max(0, Number(elapsedMs) || 0)) + Math.random() * jitter;
    state.timerDue.set(w.id, Date.now() + delay);
    if (autoPaused) return;
    armWidgetTimer(w, delay);
  }

  function renderByType(w, data) {
    const fn = RENDERERS[w.type] || (String(w.type || '').startsWith('plugin-') ? renderPlugin : null);
    if (!fn) return '<div class="error-box">暂不支持该组件类型</div>';
    try {
      return fn(data, w);
    } catch (err) {
      return `<div class="error-box">${esc(err.message || '渲染失败')}</div>`;
    }
  }

  // =========================================================
  // 各组件渲染
  // =========================================================
  const RENDERERS = {
    weather: renderWeather,
    system: renderSystem,
    docker: renderDocker,
    rss: renderRSS,
    ipinfo: renderIP,
    httpcheck: renderHTTP,
    custom: renderCustom,
    chart: renderChart,
    bookmarks: renderBookmarks,
    alarm: renderAlarm,
    browser: renderBrowser,
    runtime: renderRuntime,
    jsplugin: renderPlugin,
  };

  function fallbackFoot(d) {
    if (!d || !d.fallback) return '';
    return `<div class="data-foot"><span>本地示例</span><span>${esc(d.warning || '主接口不可用')}</span></div>`;
  }

  function renderWeather(d) {
    if (!d) return '';
    const u = d.unit || '°C';
    const days = (d.daily || []).slice(1, 6);
    const hours = (d.hourly || []).slice(0, 24);
    return `
      <div class="weather${hours.length ? ' has-hourly' : ''}">
        <div class="weather-now">
          <div class="weather-icon">${glyphIcon(d.icon)}</div>
          <div>
            <div class="weather-temp">${Math.round(d.temp)}<span>${esc(u)}</span></div>
            <div class="weather-desc">${esc(d.desc)} · ${esc(d.location)}</div>
          </div>
        </div>
        <div class="weather-meta">
          <span>体感 ${Math.round(d.feelsLike)}${esc(u)}</span>
          <span>湿度 ${d.humidity}%</span>
          <span>风速 ${Math.round(d.windSpeed)} km/h</span>
        </div>
        ${days.length ? `<div class="forecast weather-daily">${days.map((x) => `
          <div class="fc">
            <span class="fc-day">${esc(x.weekday)}</span>
            <span class="fc-ico">${glyphIcon(x.icon)}</span>
            <span class="fc-temp">${Math.round(x.min)}°/${Math.round(x.max)}°</span>
          </div>`).join('')}</div>` : ''}
        ${hours.length ? `<div class="forecast forecast-hourly weather-hourly">${hours.map((x) => {
          const tip = `${x.time} ${x.desc} ${Math.round(x.temp)}${u}${x.precip != null && x.precip > 0 ? ` · 降水 ${x.precip}%` : ''}`;
          return `
          <div class="fc${x.isNow ? ' is-now' : ''}" title="${esc(tip)}">
            <span class="fc-day">${esc(x.label)}</span>
            <span class="fc-ico">${glyphIcon(x.icon)}</span>
            <span class="fc-temp">${Math.round(x.temp)}°</span>
          </div>`;
        }).join('')}</div>` : ''}
        ${fallbackFoot(d)}
      </div>`;
  }

  function renderSystem(d, w) {
    if (!d) return '';
    const mode = w?.options?.display || 'graph';
    const hist = Array.isArray(d.history) ? d.history : [];
    const last = hist[hist.length - 1] || {};
    const netIn = Number(last.netIn || 0);
    const netOut = Number(last.netOut || 0);

    const meta = `
      <div class="sys-meta">
        <span title="${esc(d.hostname || '')}">up ${esc(fmtUptime(d.uptime))}</span>
        <span>${d.cores || '--'} 核</span>
        <span>load ${Number(d.load1 || 0).toFixed(2)}</span>
        ${netIn || netOut ? `<span class="sys-net">↓ ${fmtRate(netIn)} · ↑ ${fmtRate(netOut)}</span>` : ''}
      </div>`;

    if (mode === 'graph') {
      const netMax = Math.max(512 * 1024, ...hist.map((s) => Number(s.netIn || 0) + Number(s.netOut || 0)));
      const cells = [
        { name: 'CPU', key: 'cpu', text: `${Number(d.cpu || 0).toFixed(1)}%`, max: 100, color: 'var(--color-chart-1)' },
        { name: '内存', key: 'mem', text: `${Number(d.memPercent || 0).toFixed(1)}%`, max: 100, color: 'var(--color-chart-2)' },
        { name: '磁盘', key: 'disk', text: `${Number(d.diskPercent || 0).toFixed(1)}%`, max: 100, color: 'var(--color-chart-3)' },
        { name: '网络', key: 'net', text: fmtRateShort(netIn + netOut), max: netMax, color: 'var(--color-chart-6)' },
      ];
      return `
        <div class="sys-graph">
          ${cells.map((c) => `
            <div class="spark-cell" style="--spark:${c.color}">
              <span class="spark-name">${c.name}</span>
              ${sparkline(hist, c.key, c.max)}
              <span class="spark-val">${esc(c.text)}</span>
            </div>`).join('')}
          <div class="spark-axis"><span>${spanLabel(hist)}</span><span>现在</span></div>
        </div>
        ${meta}`;
    }

    if (mode === 'rings') {
      const rings = [
        { name: 'CPU', pct: d.cpu, text: `${Number(d.cpu || 0).toFixed(1)}%`, color: 'var(--color-chart-1)' },
        { name: '内存', pct: d.memPercent, text: `${Number(d.memPercent || 0).toFixed(1)}%`, color: 'var(--color-chart-2)' },
        { name: '磁盘', pct: d.diskPercent, text: `${Number(d.diskPercent || 0).toFixed(1)}%`, color: 'var(--color-chart-3)' },
        { name: '负载', pct: d.cores ? (Number(d.load1 || 0) / d.cores) * 100 : 0, text: Number(d.load1 || 0).toFixed(2), color: 'var(--color-chart-6)' },
      ];
      return `
        <div class="sys-rings">
          ${rings.map((r) => ringGauge(r.name, r.pct, r.text, r.color)).join('')}
        </div>
        ${meta}`;
    }

    const lvl = (pct) => (Number(pct) >= 90 ? ' crit' : Number(pct) >= 80 ? ' warn' : '');
    const rows = [
      ['CPU', d.cpu, `${Number(d.cpu || 0).toFixed(1)}%`],
      ['内存', d.memPercent, `${fmtBytes(d.memUsed)} / ${fmtBytes(d.memTotal)}`],
      ['磁盘', d.diskPercent, `${fmtBytes(d.diskUsed)} / ${fmtBytes(d.diskTotal)}`],
    ];
    return `
      <div class="sys">
        ${rows.map(([label, pct, text]) => `
          <div class="bar-row">
            <div class="bar-label"><span>${label}</span><span class="bar-val">${esc(text)}</span></div>
            <div class="bar"><i class="${lvl(pct).trim()}" style="width:${clamp(pct || 0, 0, 100)}%"></i></div>
          </div>`).join('')}
        ${meta}
      </div>`;
  }

  // 迷你曲线：把采样序列压进 200×h 的 viewBox
  function sparkline(hist, key, max, height = 26) {
    const w = 200;
    const h = Math.max(26, Number(height) || 26);
    const pad = 1;
    const vals = hist.map((s) => Number(key === 'net' ? Number(s.netIn || 0) + Number(s.netOut || 0) : s[key]) || 0);
    const top = Math.max(Number(max) || 100, 1);
    let pts;
    if (vals.length <= 1) {
      const v = vals.length ? vals[0] : 0;
      const y = pad + (1 - clamp(v / top, 0, 1)) * (h - pad * 2);
      pts = [{ x: 0, y }, { x: w, y }];
    } else {
      pts = vals.map((v, i) => ({
        x: (i / (vals.length - 1)) * w,
        y: pad + (1 - clamp(v / top, 0, 1)) * (h - pad * 2),
      }));
    }
    const line = pts.map((p, i) => `${i ? 'L' : 'M'}${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ');
    const area = `M${pts[0].x.toFixed(1)},${h} ${line.replace(/^M/, 'L')} L${pts[pts.length - 1].x.toFixed(1)},${h} Z`;
    return `<svg class="spark" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none" aria-hidden="true">
      <line class="spark-grid" x1="0" y1="${(h * 0.33).toFixed(1)}" x2="${w}" y2="${(h * 0.33).toFixed(1)}"/>
      <line class="spark-grid" x1="0" y1="${(h * 0.66).toFixed(1)}" x2="${w}" y2="${(h * 0.66).toFixed(1)}"/>
      <path class="spark-area" d="${area}"/>
      <path class="spark-line" d="${line}"/>
    </svg>`;
  }

  function spanLabel(hist) {
    if (!hist.length) return '采样中';
    if (hist.length < 2) return '采样中';
    const span = Math.max(0, (hist[hist.length - 1].t || 0) - (hist[0].t || 0));
    if (span >= 60) return `-${Math.round(span / 60)} 分钟`;
    return `-${span}s`;
  }

  function ringGauge(name, pct, text, color) {
    const p = clamp(Number(pct) || 0, 0, 100);
    const r = 26;
    const circ = 2 * Math.PI * r;
    const stroke = p >= 90 ? 'var(--color-destructive)' : p >= 80 ? 'var(--color-warning)' : color;
    return `<div class="ring" style="--ring:${stroke}">
      <svg viewBox="0 0 64 64" aria-hidden="true">
        <circle class="ring-track" cx="32" cy="32" r="${r}"/>
        <circle class="ring-val" cx="32" cy="32" r="${r}" stroke-dasharray="${circ.toFixed(2)}" stroke-dashoffset="${(circ * (1 - p / 100)).toFixed(2)}"/>
      </svg>
      <div class="ring-txt"><b>${esc(text)}</b><span>${esc(name)}</span></div>
    </div>`;
  }

  function renderDocker(d) {
    if (!d) return '';
    const list = d.containers || [];
    if (!list.length) return '<div class="empty">没有容器</div>';
    return `
      <div class="docker-list">
        ${list.slice(0, 12).map((c) => `
          <div class="docker-item" title="${esc(c.image || '')}">
            <span class="state-dot ${esc(c.state)}"></span>
            <span class="docker-name">${esc(c.name)}</span>
            <span class="docker-status">${esc(c.status)}</span>
          </div>`).join('')}
        ${list.length > 12 ? `<div class="more">还有 ${list.length - 12} 个容器</div>` : ''}
      </div>`;
  }

  function renderRSS(d) {
    if (!d) return '';
    const items = d.items || [];
    if (!items.length) return '<div class="empty">暂无内容</div>';
    return `
      <div class="rss-list">
        ${items.map((it) => `
          <a class="rss-item" href="${esc(it.link)}" target="_blank" rel="noopener noreferrer" title="${esc(it.summary || '')}">
            <span class="rss-title">${esc(it.title || '无标题')}</span>
            <span class="rss-date">${esc(relTime(it.pubAt || it.date))}</span>
          </a>`).join('')}
      </div>`;
  }

  function renderIP(d) {
    if (!d) return '';
    const loc = [d.country, d.region, d.city].filter(Boolean).join(' · ');
    return `
      <div class="ip">
        <div class="ip-addr">${esc(d.ip)}</div>
        <div class="ip-meta">
          ${loc ? `<span>${esc(loc)}</span>` : ''}
          ${d.timezone ? `<span>${esc(d.timezone)}</span>` : ''}
        </div>
        ${d.isp ? `<div class="ip-isp">${esc(d.isp)}</div>` : ''}
      </div>`;
  }

  function renderHTTP(d) {
    if (!d) return '';
    const list = d.results || [];
    if (!list.length) return '<div class="empty">暂无监控项</div>';
    return `
      <div class="check-list">
        ${list.map((x) => `
          <div class="check-item" title="${esc(x.url || '')}">
            <span class="state-dot ${x.ok ? 'running' : 'exited'}"></span>
            <span class="check-name">${esc(x.name)}</span>
            <span class="check-code">${x.ok ? (x.status || 'OK') : esc(x.error || 'FAIL')}</span>
            <span class="check-lat">${x.latencyMs != null ? `${x.latencyMs}ms` : ''}</span>
          </div>`).join('')}
      </div>`;
  }

  function renderCustom(d) {
    if (!d) return '';
    const vals = d.values || [];
    if (!vals.length) return '<div class="empty">未提取到字段 请检查路径</div>';
    return `
      <div class="kv-list">
        ${vals.map((v) => `
          <div class="kv">
            <div class="kv-label">${esc(v.label)}</div>
            <div class="kv-value">${esc(v.value)}<span class="kv-unit">${esc(v.unit || '')}</span></div>
          </div>`).join('')}
      </div>${fallbackFoot(d)}`;
  }

  function renderChart(d) {
    if (!d || !Array.isArray(d.series) || !d.series.length) {
      return '<div class="empty">没有可绘制的数据</div>';
    }
    const unit = d.unit || '';
    const palette = ['var(--color-chart-1)', 'var(--color-chart-2)', 'var(--color-chart-3)', 'var(--color-chart-4)', 'var(--color-chart-5)', 'var(--color-chart-6)'];
    const colorOf = (c, i) => (/^#[0-9a-fA-F]{3,8}$/.test(String(c || '')) ? c : palette[i % palette.length]);
    const series = d.series.map((s, i) => ({
      name: String(s.name || `系列 ${i + 1}`),
      color: colorOf(s.color, i),
      values: (s.values || []).map(Number).filter((v) => Number.isFinite(v)),
    })).filter((s) => s.values.length);
    if (!series.length) return '<div class="empty">没有可绘制的数字</div>';

    const points = series.reduce((n, s) => Math.min(n, s.values.length), Infinity);
    const all = series.flatMap((s) => s.values.slice(0, points));
    let lo = Math.min(...all);
    let hi = Math.max(...all);
    if (hi === lo) {
      hi = lo + 1;
      lo = Math.max(0, lo - 0.5);
    }
    const fixedMax = Number(d.max) > 0;
    if (fixedMax) {
      hi = Number(d.max);
      lo = Math.min(0, Number(d.min) || 0);
    } else if (unit === '%' && lo >= 0 && hi <= 100) {
      lo = 0;
      hi = 100;
    } else {
      const pad = (hi - lo) * 0.08 || 1;
      hi += pad;
      lo = lo >= 0 ? Math.max(0, lo - pad) : lo - pad;
    }

    const W = 300, H = 160, L = 36, R = 8, T = 8, B = 22;
    const pw = W - L - R;
    const ph = H - T - B;
    const xFor = (i) => (points <= 1 ? L + pw / 2 : L + (i / (points - 1)) * pw);
    const yFor = (v) => T + ph - ((v - lo) / (hi - lo || 1)) * ph;
    const fmtTick = (v) => {
      const abs = Math.abs(v);
      if (abs >= 10000) return `${(v / 1000).toFixed(0)}k`;
      if (abs >= 1000) return `${(v / 1000).toFixed(1)}k`;
      if (abs >= 100) return v.toFixed(0);
      if (abs >= 10) return v.toFixed(0);
      return v.toFixed(1).replace(/\.0$/, '');
    };
    const shortLabel = (s) => {
      s = String(s || '');
      if (!s) return '';
      if (s.length >= 16 && s[10] === 'T') return s.slice(11, 16);
      if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(5, 10);
      return s.length > 12 ? `${s.slice(0, 10)}…` : s;
    };

    const ticks = [0, 1, 2, 3, 4].map((k) => {
      const v = hi - ((hi - lo) * k) / 4;
      const y = T + (ph * k) / 4;
      return `<line class="chart-grid" x1="${L}" y1="${y.toFixed(1)}" x2="${W - R}" y2="${y.toFixed(1)}"/>
        <text class="chart-tick" x="${L - 4}" y="${(y + 3).toFixed(1)}" text-anchor="end">${esc(fmtTick(v))}</text>`;
    }).join('');

    const paths = series.map((s) => {
      const vals = s.values.slice(0, points);
      const line = vals.map((v, i) => `${i ? 'L' : 'M'}${xFor(i).toFixed(1)},${yFor(v).toFixed(1)}`).join(' ');
      if (d.kind === 'bar') {
        const bw = Math.max(1.5, (pw / Math.max(points, 1)) * (series.length > 1 ? 0.55 : 0.72));
        const group = bw * series.length;
        const si = series.indexOf(s);
        return vals.map((v, i) => {
          const x = xFor(i) - group / 2 + si * bw;
          const y = yFor(v);
          const h = Math.max(1, T + ph - y);
          return `<rect class="chart-bar" x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${bw.toFixed(1)}" height="${h.toFixed(1)}" fill="${s.color}"><title>${esc(`${d.labels?.[i] || `#${i + 1}`} · ${s.name}: ${fmtChartVal(v)}${unit}`)}</title></rect>`;
        }).join('');
      }
      const area = d.kind === 'area' && points > 1
        ? `<path class="chart-area" d="M${xFor(0).toFixed(1)},${(T + ph).toFixed(1)} ${line.replace(/^M/, 'L')} L${xFor(points - 1).toFixed(1)},${(T + ph).toFixed(1)} Z" fill="${s.color}"/>`
        : '';
      const dots = vals.map((v, i) => (i % Math.max(1, Math.ceil(points / 48)) === 0 || i === points - 1)
        ? `<circle class="chart-dot" cx="${xFor(i).toFixed(1)}" cy="${yFor(v).toFixed(1)}" r="2" fill="${s.color}"><title>${esc(`${d.labels?.[i] || `#${i + 1}`} · ${s.name}: ${fmtChartVal(v)}${unit}`)}</title></circle>`
        : '').join('');
      return `${area}<path class="chart-line" d="${line}" stroke="${s.color}"/>${dots}`;
    }).join('');

    const idxs = points <= 1 ? [0] : [0, Math.floor((points - 1) / 2), points - 1];
    const anchors = ['start', 'middle', 'end'];
    const xLabels = (d.labels || []).length
      ? idxs.map((idx, k) => d.labels[idx]
        ? `<text class="chart-xlabel" x="${xFor(idx).toFixed(1)}" y="${H - 4}" text-anchor="${anchors[k]}">${esc(shortLabel(d.labels[idx]))}</text>`
        : '').join('')
      : '';

    const legend = series.map((s) => {
      const last = s.values[Math.min(points, s.values.length) - 1];
      return `<span class="chart-legend-item"><i style="background:${s.color}"></i>${esc(s.name)}<b>${esc(fmtChartVal(last))}${esc(unit)}</b></span>`;
    }).join('');

    return `
      <div class="chart-card">
        <div class="chart-legend">${legend}</div>
        <svg class="chart-svg" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" role="img" aria-label="${esc(series.map((s) => s.name).join('、'))}">
          ${ticks}
          ${paths}
          ${xLabels}
        </svg>
        <div class="chart-foot"><span>${points} 个数据点</span><span>${[d.pluginRuntime ? `JS 插件 · ${d.pluginRuntime}` : (d.fallback ? '本地示例' : '浏览器直连'), d.warning || '', d.status ? d.status : '', d.latencyMs != null ? `${d.latencyMs}ms` : ''].filter(Boolean).join(' · ')}</span></div>
      </div>`;
  }

  // 标准 upload 视图：插件只返回文件上传描述，宿主统一负责拖拽/选择、
  // 表单控件、nativeHost 上传、进度轮询与下载。任何插件都能复用，不再为
  // 某一个“格式转换”插件在 app.js 里写专用分支。
  // 上传视图会用宿主页面同源身份向 Native Host 发请求，插件返回的路径必须
  // 落在已授权接口的固定端点表里，不能把 submitPath 指到 /app/exit 等接口。
  const PLUGIN_UPLOAD_ENDPOINTS = Object.freeze({
    convert: Object.freeze({
      submitPath: '/convert',
      statusPath: '/convert/status',
      filePath: '/convert/file',
    }),
  });

  function pluginUploadConfig(d) {
    const raw = d && d.upload && typeof d.upload === 'object' ? d.upload : {};
    const formats = (Array.isArray(raw.formats) ? raw.formats : (Array.isArray(d && d.formats) ? d.formats : []))
      .filter((f) => f && f.value)
      .map((f) => ({ value: String(f.value), label: String(f.label || f.value) }));
    const fallbackFormat = formats[0] ? formats[0].value : 'webm';
    const wanted = String(raw.format || (d && d.format) || fallbackFormat);
    const labels = raw.labels && typeof raw.labels === 'object' ? raw.labels : {};
    const nativeHost = String(raw.nativeHost || 'convert').trim();
    const allowed = Object.prototype.hasOwnProperty.call(PLUGIN_UPLOAD_ENDPOINTS, nativeHost)
      ? PLUGIN_UPLOAD_ENDPOINTS[nativeHost]
      : null;
    const endpointOf = (key) => {
      if (!allowed) return '';
      const value = raw[key] == null || raw[key] === '' ? allowed[key] : String(raw[key]).trim();
      return value === allowed[key] ? value : '';
    };
    const submitPath = endpointOf('submitPath');
    const statusPath = endpointOf('statusPath');
    const filePath = endpointOf('filePath');
    const invalid = allowed && submitPath && statusPath && filePath
      ? ''
      : `上传视图配置了未授权的宿主接口（nativeHost=${nativeHost}）`;
    return {
      nativeHost,
      submitPath,
      statusPath,
      filePath,
      invalid,
      accept: String(raw.accept || 'video/*,audio/*,image/*,.mkv,.avi,.mov,.webm,.mp4,.m4v,.wmv,.flv,.ts,.mp3,.wav,.flac,.m4a,.ogg,.opus,.png,.jpg,.jpeg,.webp,.gif'),
      maxBytes: Math.max(1, Number(raw.maxBytes) || 4 * 1024 * 1024 * 1024),
      formats,
      format: formats.some((f) => f.value === wanted) ? wanted : fallbackFormat,
      crf: Number.isFinite(Number(raw.crf ?? (d && d.crf))) ? Number(raw.crf ?? (d && d.crf)) : 34,
      gpu: raw.gpu !== false && (!d || d.gpu !== false),
      labels: {
        dropTitle: String(labels.dropTitle || '拖入文件，或点击选择'),
        dropHint: String(labels.dropHint || '视频 / 音频 / 图片 · 最大 4 GB · 本机 ffmpeg 处理'),
        start: String(labels.start || '开始转换'),
        reset: String(labels.reset || '重新选择'),
        download: String(labels.download || '下载结果'),
      },
    };
  }

  function renderPluginUpload(d, w) {
    const cfg = pluginUploadConfig(d);
    if (cfg.invalid) {
      return `<div class="plugin-upload"><div class="plugin-upload-empty"><b>上传视图配置无效</b><span>${esc(cfg.invalid)}</span></div></div>`;
    }
    const endpoint = nativeHostEndpoint(cfg.submitPath);
    const statusEndpoint = nativeHostEndpoint(cfg.statusPath);
    const fileEndpoint = nativeHostEndpoint(cfg.filePath);
    if (!endpoint) {
      return `<div class="plugin-upload"><div class="plugin-upload-empty"><b>还没有连接 Native Host</b><span>重新启动 Ohmydesk Desktop 后再刷新本页。</span></div></div>`;
    }
    const formats = cfg.formats.length
      ? cfg.formats
      : [{ value: cfg.format, label: cfg.format }];
    const current = cfg.format;
    const currentLabel = (formats.find((f) => f.value === current) || formats[0] || {}).label || current;
    return `
      <div class="plugin-upload" data-plugin-upload
        data-upload-nativeHost="${esc(cfg.nativeHost)}"
        data-upload-submit-url="${esc(endpoint)}"
        data-upload-status-url="${esc(statusEndpoint)}"
        data-upload-file-url="${esc(fileEndpoint)}"
        data-upload-max="${esc(cfg.maxBytes)}"
        data-upload-crf="${esc(cfg.crf)}">
        <div class="plugin-upload-drop" data-upload-drop tabindex="0" role="button" aria-label="拖入媒体文件">
          <input type="file" data-upload-input hidden accept="${esc(cfg.accept)}">
          <span class="plugin-upload-drop-icon">⇄</span>
          <span class="plugin-upload-drop-title">${esc(cfg.labels.dropTitle)}</span>
          <span class="plugin-upload-drop-hint">${esc(cfg.labels.dropHint)}</span>
          <span class="plugin-upload-file" data-upload-file-label>尚未选择文件</span>
        </div>
        <div class="plugin-upload-row">
          <div class="plugin-upload-field"><span>输出格式</span>
            <div class="plugin-upload-select" data-upload-select>
              <button type="button" class="plugin-upload-select-btn" data-upload-format-btn aria-haspopup="listbox" aria-expanded="false">
                <span data-upload-format-text>${esc(currentLabel)}</span>
                <svg class="plugin-upload-select-chevron" viewBox="0 0 10 6" aria-hidden="true"><path d="M1 1l4 4 4-4"/></svg>
              </button>
              <div class="plugin-upload-menu" data-upload-format-menu role="listbox" hidden>
                ${formats.map((f) => `<button type="button" class="plugin-upload-option" role="option" aria-selected="${f.value === current ? 'true' : 'false'}" data-upload-value="${esc(f.value)}">${esc(f.label || f.value)}</button>`).join('')}
              </div>
            </div>
            <input type="hidden" data-upload-format value="${esc(current)}">
          </div>
          <label class="plugin-upload-check"><input type="checkbox" data-upload-gpu ${cfg.gpu ? 'checked' : ''}><span>允许 GPU 编码</span></label>
        </div>
        <div class="plugin-upload-actions">
          <button type="button" class="btn primary" data-upload-start disabled>${esc(cfg.labels.start)}</button>
          <button type="button" class="btn tiny" data-upload-reset hidden>${esc(cfg.labels.reset)}</button>
          <a class="btn tiny plugin-upload-download" data-upload-download hidden target="_blank" rel="noopener noreferrer">${esc(cfg.labels.download)}</a>
        </div>
        <div class="plugin-upload-progress" data-upload-progress hidden><i data-upload-bar style="width:0%"></i></div>
        <div class="plugin-upload-status" data-upload-status>等待选择文件</div>
      </div>`;
  }

  function pluginListIcon(raw, manifest) {
    const url = String(raw || '').trim();
    if (!url || url.length > 200000) return '';
    if (/^data:image\/(?:png|jpe?g|webp|gif);base64,[a-z0-9+/=\s]+$/i.test(url)) return url;
    if (!/^https?:\/\//i.test(url) || /\.svg(?:[?#]|$)/i.test(url)) return '';
    // 列表图标由页面直接加载，不经过 fetch/CORS；必须同样服从 manifest 的
    // CORS 与 allowLocalNetwork，否则无网络权限的插件也能用 <img> 外传数据。
    if (!manifest || !PluginSecurity || typeof PluginSecurity.originAllowed !== 'function') return '';
    try {
      const check = PluginSecurity.originAllowed(manifest, url);
      return check && check.ok ? url : '';
    } catch (_) {
      return '';
    }
  }

  function renderPlugin(d, w) {
    if (!d) return '';
    const view = ['kv', 'chart', 'table', 'list', 'text', 'raw', 'audio', 'html', 'upload', 'converter'].includes(d.view)
      ? d.view
      : (d.values ? 'kv' : d.series ? 'chart' : d.rows ? 'table' : d.items ? 'list' : d.tracks ? 'audio' : (d.upload || d.formats || d.converter) ? 'upload' : d.html ? 'html' : d.text ? 'text' : 'raw');
    const foot = pluginActionsBar(d) + pluginFoot(d);
    if (view === 'upload' || view === 'converter') {
      // 兼容旧版已缓存的 converter 结果；新插件统一返回 view: 'upload'。
      const data = view === 'converter' && !d.upload ? { ...d, upload: d } : d;
      return renderPluginUpload(data, w) + foot;
    }
    if (view === 'kv') {
      let vals = Array.isArray(d.values) ? d.values : [];
      if (!vals.length) {
        vals = Object.entries(d)
          .filter(([k, v]) => !['view', 'latencyMs', 'updatedAt'].includes(k) && (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean'))
          .map(([k, v]) => ({ label: k, value: String(v) }));
      }
      if (!vals.length) return '<div class="empty">插件没有返回可展示的数据</div>' + foot;
      return `
        <div class="kv-list">
          ${vals.map((v) => `
            <div class="kv">
              <div class="kv-label">${esc(v.label)}</div>
              <div class="kv-value">${esc(v.value)}<span class="kv-unit">${esc(v.unit || '')}</span></div>
            </div>`).join('')}
        </div>${foot}`;
    }
    if (view === 'chart') {
      if (!Array.isArray(d.series) || !d.series.length) return '<div class="empty">插件返回的 chart 数据为空</div>' + foot;
      return renderChart({ ...d, kind: d.kind || 'area' });
    }
    if (view === 'table') {
      const columns = Array.isArray(d.columns) ? d.columns : [];
      const rows = (Array.isArray(d.rows) ? d.rows : []).slice(0, 200);
      if (!rows.length) return '<div class="empty">插件返回的表格为空</div>' + foot;
      const cols = columns.length
        ? columns.map((c) => (typeof c === 'string' ? { key: '', label: c } : { key: c.key || '', label: c.label || c.key || '' }))
        : Object.keys(rows[0] && typeof rows[0] === 'object' && !Array.isArray(rows[0]) ? rows[0] : {}).map((k) => ({ key: k, label: k }));
      const cell = (row, idx, col) => {
        if (Array.isArray(row)) return row[idx];
        if (col.key) return row[col.key];
        return Object.values(row)[idx];
      };
      return `
        <div class="plugin-table-wrap">
          <table class="plugin-table">
            ${cols.length ? `<thead><tr>${cols.map((c) => `<th>${esc(c.label)}</th>`).join('')}</tr></thead>` : ''}
            <tbody>${rows.map((row) => `<tr>${(cols.length ? cols : Object.values(row)).map((c, i) => `<td>${esc(cell(row, i, c))}</td>`).join('')}</tr>`).join('')}</tbody>
          </table>
        </div>${foot}`;
    }
    if (view === 'list') {
      const items = (Array.isArray(d.items) ? d.items : []).slice(0, 100);
      if (!items.length) return `<div class="empty">${d.hint ? esc(d.hint) : '插件返回的列表为空'}</div>` + foot;
      const kvHtml = Array.isArray(d.values) && d.values.length
        ? `<div class="kv-list">${d.values.map((v) => `
            <div class="kv">
              <div class="kv-label">${esc(v.label)}</div>
              <div class="kv-value">${esc(v.value)}<span class="kv-unit">${esc(v.unit || '')}</span></div>
            </div>`).join('')}</div>`
        : '';
      const grid = d.layout === 'grid';
      return `${kvHtml}
        <div class="plugin-list${grid ? ' is-grid' : ''}">
          ${items.map((it) => {
            const title = typeof it === 'string' ? it : it.title;
            const meta = typeof it === 'string' ? '' : (it.meta || it.subtitle || '');
            const href = typeof it === 'object' && it && /^(https?:|\/)/i.test(String(it.url || '')) ? it.url : '';
            const iconUrl = typeof it === 'object' && it ? pluginListIcon(it.icon, d.pluginManifest) : '';
            const acts = (typeof it === 'object' && it && Array.isArray(it.actions)) ? it.actions.filter((a) => a && a.key) : [];
            const one = (typeof it === 'object' && it && it.action && it.action.key) ? it.action : null;
            const double = !!(one && (one.activate === 'double' || one.doubleClick === true));
            const actHtml = acts.length
              ? `<span class="plugin-list-acts">${acts.map((a) => `<button type="button" class="pa-btn ${esc(a.kind || '')}" data-plugin-action="${esc(a.key)}" data-plugin-target="${esc(it.id ?? '')}">${esc(a.label || a.key)}</button>`).join('')}</span>`
              : '';
            const iconHtml = iconUrl ? `<span class="plugin-list-icon"><img src="${esc(iconUrl)}" alt="" loading="lazy" draggable="false"></span>` : (it.id === '__folder_more__' ? `<span class="plugin-list-icon folder-more-icon">＋</span>` : '');
            const body = `${iconHtml}<span class="plugin-list-body"><span class="plugin-list-title">${esc(title || '')}</span>${meta ? `<span class="plugin-list-meta">${esc(meta)}</span>` : ''}${one ? '' : actHtml}</span>`;
            const cls = `plugin-list-item${grid ? ' is-grid' : ''}${iconUrl ? ' has-icon' : ''}`;
            if (one) {
              return `<button type="button" class="${cls}" data-plugin-action="${esc(one.key)}" data-plugin-target="${esc(it.id ?? '')}" data-plugin-activate="${double ? 'double' : ''}" title="${esc(double ? '双击打开 ' + (title || '') : (meta || title || ''))}">${body}</button>`;
            }
            return (href && !acts.length)
              ? `<a class="${cls}" href="${esc(href)}" target="_blank" rel="noopener noreferrer">${body}</a>`
              : `<div class="${cls}">${body}</div>`;
          }).join('')}
        </div>${foot}`;
    }
    if (view === 'audio') {
      const apis = Array.isArray(d.pluginManifest && d.pluginManifest.apis) ? d.pluginManifest.apis : [];
      if (!apis.includes('media') && !apis.includes('*')) {
        return '<div class="empty">manifest 未声明 media，拒绝播放外部音视频</div>' + foot;
      }
      return renderAudio(d) + foot;
    }
    if (view === 'html') {
      const html = PluginSecurity ? PluginSecurity.sanitizeHtml(d.html || '') : esc(String(d.html || ''));
      return `<div class="plugin-html">${html}</div>${foot}`;
    }
    if (view === 'text') return `<pre class="plugin-text">${esc(d.text || '')}</pre>${foot}`;
    return `<pre class="plugin-raw">${esc(JSON.stringify(d, null, 2))}</pre>${foot}`;
  }

  function pluginActionsBar(d) {
    const acts = Array.isArray(d && d.actions) ? d.actions.filter((a) => a && a.key) : [];
    if (!acts.length) return '';
    return `<div class="plugin-actions">${acts.map((a) => `<button type="button" class="pa-btn ${esc(a.kind || '')}" data-plugin-action="${esc(a.key)}">${esc(a.label || a.key)}</button>`).join('')}</div>`;
  }

  function bindShortcutIconReorder(root, w) {
    if (!root || !w || root.dataset.shortcutReorderBound === '1') return;
    if (!root.closest('.card.card-shortcuts')) return;
    root.dataset.shortcutReorderBound = '1';
    let drag = null;
    let suppressClickUntil = 0;

    root.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 || e.isPrimary === false) return;
      const item = e.target.closest('.plugin-list-item[data-plugin-target]');
      const grid = root.querySelector('.plugin-list.is-grid');
      if (!item || !grid || !grid.contains(item)) return;
      drag = {
        item,
        grid,
        startX: e.clientX,
        startY: e.clientY,
        pointerId: e.pointerId,
        active: false,
      };
      try { item.setPointerCapture(e.pointerId); } catch (_) { /* ignore */ }
    });

    root.addEventListener('pointermove', (e) => {
      if (!drag || e.pointerId !== drag.pointerId) return;
      if (!drag.active) {
        if (Math.hypot(e.clientX - drag.startX, e.clientY - drag.startY) < 6) return;
        drag.active = true;
        drag.item.classList.add('is-dragging');
        root.classList.add('is-reordering');
      }
      e.preventDefault();
      const target = [...drag.grid.querySelectorAll('.plugin-list-item[data-plugin-target]')]
        .find((el) => {
          if (el === drag.item) return false;
          const r = el.getBoundingClientRect();
          return e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom;
        });
      if (!target) return;
      const rect = target.getBoundingClientRect();
      const sameRow = e.clientY >= rect.top && e.clientY <= rect.bottom;
      const after = sameRow
        ? e.clientX > rect.left + rect.width / 2
        : e.clientY > rect.top + rect.height / 2;
      if (after) target.after(drag.item);
      else target.before(drag.item);
    });

    const finish = (e) => {
      if (!drag || e.pointerId !== drag.pointerId) return;
      const moved = drag.active;
      const item = drag.item;
      const grid = drag.grid;
      drag = null;
      item.classList.remove('is-dragging');
      root.classList.remove('is-reordering');
      if (!moved) return;
      e.preventDefault();
      e.stopPropagation();
      suppressClickUntil = Date.now() + 350;
      const ids = [...grid.querySelectorAll('.plugin-list-item[data-plugin-target]')]
        .map((el) => el.dataset.pluginTarget)
        .filter(Boolean);
      if (!ids.length) return;
      // 拖动只重排当前可见图标；暂时不可见的已选项保留在末尾，避免一次
      // nativeHost 返回不完整列表就把用户的配置丢掉。
      const previous = Array.isArray(w.options?.selection)
        ? w.options.selection.map((id) => String(id || '').trim()).filter(Boolean)
        : [];
      const present = new Set(ids);
      const hidden = previous.filter((id) => !present.has(id));
      w.options = w.options || {};
      w.options.selection = [...ids, ...hidden];
      persistSoon();
    };
    root.addEventListener('pointerup', finish);
    root.addEventListener('pointercancel', finish);
    root.addEventListener('click', (e) => {
      if (Date.now() >= suppressClickUntil) return;
      e.preventDefault();
      e.stopPropagation();
    }, true);
  }

  function bindPluginActions(root) {
    if (root.dataset.pluginActionsBound === '1') return;
    root.dataset.pluginActionsBound = '1';
    const actionButton = (e) => {
      const btn = e.target.closest('[data-plugin-action]');
      return btn && root.contains(btn) ? btn : null;
    };
    const run = (btn) => {
      const card = root.closest('.card');
      const id = card && card.dataset.id;
      if (!id) return;
      runWidgetAction(id, btn.dataset.pluginAction, btn.dataset.pluginTarget || '', btn);
    };
    // 部分 WebView 版本不会给 button 合成 dblclick，
    // 因此桌面图标用两次 click 的时间差判断双击，不依赖原生 dblclick。
    // 即使 CEF 缓存了旧版 1.0.0 shortcuts 插件（item 上没有 activate:"double"），
    // 只要卡片是 card-shortcuts，也强制走双击，避免旧缓存退回单击启动。
    const shortcutsCard = !!root.closest('.card.card-shortcuts');
    let lastTap = null;
    root.addEventListener('click', (e) => {
      const btn = actionButton(e);
      if (!btn) return;
      const double = btn.dataset.pluginActivate === 'double'
        || (shortcutsCard && btn.classList.contains('plugin-list-item'));
      if (double) {
        const now = Date.now();
        if (lastTap && lastTap.btn === btn && now - lastTap.at <= 480) {
          lastTap = null;
          e.preventDefault();
          run(btn);
        } else {
          lastTap = { btn, at: now };
        }
        return;
      }
      e.preventDefault();
      run(btn);
    });
  }

  async function runWidgetAction(id, action, target, triggerEl) {
    const w = (state.config.widgets || []).find((x) => x.id === id);
    if (!w || !action) return;
    const card = $(`.card[data-id="${cssEscape(id)}"]`);
    const body = card && $('[data-body]', card);
    if (!body) return;
    // 启动快捷方式只把请求交给 ShellExecute，列表内容不会变。
    // 不锁整张卡片，改为在点击的图标和 toast 上立即显示“正在启动 / 已启动”，
    // 避免打开较慢的应用时页面像没反应，用户不确定启动是否成功。
    const launchOnly = action === 'launch';
    let launchItem = null;
    let launchName = '';
    let launchToast = null;
    let launchToken = '';
    let launchStartedAt = 0;
    const setLaunchState = (state, text) => {
      if (!launchItem) return;
      launchItem.classList.toggle('is-launching', state === 'launching');
      launchItem.classList.toggle('is-launched', state === 'ok');
      launchItem.classList.toggle('is-launch-failed', state === 'err');
      let badge = launchItem.querySelector('.plugin-launch-state');
      if (!badge) {
        badge = document.createElement('span');
        badge.className = 'plugin-launch-state';
        launchItem.appendChild(badge);
      }
      badge.className = `plugin-launch-state${state === 'ok' ? ' ok' : state === 'err' ? ' err' : ''}`;
      badge.textContent = text;
      if (state === 'launching') launchItem.setAttribute('aria-busy', 'true');
      else launchItem.removeAttribute('aria-busy');
    };
    const finishLaunch = (ok, errorMessage = '') => {
      if (launchItem) {
        setLaunchState(ok ? 'ok' : 'err', ok ? '已启动' : '启动失败');
        const token = launchToken;
        const item = launchItem;
        setTimeout(() => {
          if (item.dataset.launchToken !== token) return;
          if (item.classList.contains('is-launching')) return;
          item.classList.remove('is-launched', 'is-launch-failed');
          item.querySelector('.plugin-launch-state')?.remove();
        }, ok ? 1500 : 2400);
      }
      if (ok) {
        launchToast?.update(`已启动：${launchName || '应用'}`, 'ok', 1800);
      } else {
        launchToast?.close();
        toast(errorMessage || '启动失败', 'err');
      }
    };
    if (launchOnly) {
      launchItem = triggerEl && triggerEl.closest ? triggerEl.closest('.plugin-list-item') : null;
      if (launchItem && launchItem.classList.contains('is-launching')) return;
      launchName = launchItem?.querySelector('.plugin-list-title')?.textContent?.trim() || '应用';
      launchToken = String(Date.now()) + '-' + Math.random().toString(36).slice(2);
      launchStartedAt = Date.now();
      if (launchItem) {
        launchItem.dataset.launchToken = launchToken;
        launchItem.classList.remove('is-launched', 'is-launch-failed');
        setLaunchState('launching', '正在启动…');
      }
      launchToast = toast(`正在启动：${launchName}…`, 'progress', 0);
    } else {
      body.classList.add('busy');
    }
    try {
      const data = await fetchJsPlugin({
        ...(w.options || {}),
        __action: action,
        __payload: target ? { id: target } : null,
      });
      if (launchOnly) {
        const hint = String(data?.hint || '').trim();
        const launchFailed = data?.launched === false || (data?.launched !== true && Boolean(hint));
        if (launchFailed) {
          finishLaunch(false, String(data?.launchError || hint || '启动失败').trim());
          return;
        }
        // 让“正在启动”状态至少可感知一下，避免请求过快时一闪而过。
        const remain = Math.max(0, 350 - (Date.now() - launchStartedAt));
        if (remain > 0) await new Promise((resolve) => setTimeout(resolve, remain));
        finishLaunch(true);
        return;
      }
      body.innerHTML = renderByType(w, data);
      bindPlayers(body);
      bindPluginActions(body);
      bindShortcutIconReorder(body, w);
      bindPluginUploads(body, w);
    } catch (err) {
      if (launchOnly) finishLaunch(false, err?.message || '启动失败');
      else toast(err.message || '操作失败', 'err');
    } finally {
      if (!launchOnly) body.classList.remove('busy');
    }
  }

  function uploadBytes(n) {
    const v = Number(n) || 0;
    if (v < 1024) return `${v} B`;
    if (v < 1024 * 1024) return `${(v / 1024).toFixed(1)} KB`;
    if (v < 1024 * 1024 * 1024) return `${(v / 1024 / 1024).toFixed(1)} MB`;
    return `${(v / 1024 / 1024 / 1024).toFixed(2)} GB`;
  }

  function uploadConfigFromBox(box) {
    return {
      nativeHost: box.dataset.uploadNativeHost || 'convert',
      status: box.dataset.uploadStatusUrl || '',
      file: box.dataset.uploadFileUrl || '',
      maxBytes: Number(box.dataset.uploadMax) || 0,
      crf: Number(box.dataset.uploadCrf) || 34,
    };
  }

  function uploadSetStatus(box, progress, text, isError) {
    const wrap = $('[data-upload-progress]', box);
    const bar = $('[data-upload-bar]', box);
    const status = $('[data-upload-status]', box);
    if (wrap) wrap.hidden = false;
    if (bar) bar.style.width = `${Math.max(0, Math.min(100, progress * 100)).toFixed(1)}%`;
    if (status) {
      status.textContent = text || '';
      status.classList.toggle('err', Boolean(isError));
      status.classList.toggle('ok', !isError && progress >= 1);
    }
  }

  function uploadPick(box, file) {
    if (!box || !file) return;
    const cfg = uploadConfigFromBox(box);
    if (cfg.maxBytes && Number(file.size) > cfg.maxBytes) {
      uploadSetStatus(box, 0, `文件超过上限 ${uploadBytes(cfg.maxBytes)}`, true);
      return;
    }
    box._uploadFile = file;
    const label = $('[data-upload-file-label]', box);
    if (label) label.textContent = `${file.name} · ${uploadBytes(file.size)}`;
    const start = $('[data-upload-start]', box);
    if (start) start.disabled = false;
    const reset = $('[data-upload-reset]', box);
    if (reset) reset.hidden = false;
    const download = $('[data-upload-download]', box);
    if (download) download.hidden = true;
    uploadSetStatus(box, 0, '已选择文件，点击开始转换');
  }

  function bindPluginUploads(root, w) {
    root.querySelectorAll('[data-plugin-upload]').forEach((box) => {
      if (box.dataset.uploadBound === '1') return;
      box.dataset.uploadBound = '1';
      const drop = $('[data-upload-drop]', box);
      const input = $('[data-upload-input]', box);
      const start = $('[data-upload-start]', box);
      const reset = $('[data-upload-reset]', box);
      const formatInput = $('[data-upload-format]', box);
      const formatBtn = $('[data-upload-format-btn]', box);
      const formatMenu = $('[data-upload-format-menu]', box);
      const formatText = $('[data-upload-format-text]', box);
      if (!drop || !input || !start) return;

      // 壁纸 CEF 原生 <select> 会卡渲染线程；标准 upload 视图统一使用
      // 按钮 + 列表下拉，插件不再各自造一套。
      const closeFormatMenu = () => {
        if (!formatMenu) return;
        formatMenu.hidden = true;
        if (formatBtn) formatBtn.setAttribute('aria-expanded', 'false');
      };
      const chooseFormat = (option) => {
        if (!option || !formatInput) return;
        formatInput.value = option.dataset.uploadValue || '';
        if (formatText) formatText.textContent = (option.textContent || '').trim();
        if (formatMenu) formatMenu.querySelectorAll('[data-upload-value]').forEach((item) => {
          item.setAttribute('aria-selected', item === option ? 'true' : 'false');
        });
        closeFormatMenu();
        if (formatBtn) formatBtn.focus();
      };
      if (formatBtn && formatMenu) {
        formatBtn.addEventListener('click', (event) => {
          event.preventDefault();
          event.stopPropagation();
          const opening = formatMenu.hidden;
          closeFormatMenu();
          if (!opening) return;
          formatMenu.hidden = false;
          formatBtn.setAttribute('aria-expanded', 'true');
          const selected = formatMenu.querySelector('[aria-selected="true"]') || formatMenu.firstElementChild;
          if (selected) selected.focus();
        });
        formatMenu.addEventListener('click', (event) => {
          const option = event.target.closest('[data-upload-value]');
          if (!option) return;
          event.preventDefault();
          chooseFormat(option);
        });
        formatMenu.addEventListener('keydown', (event) => {
          if (event.key !== 'Escape') return;
          event.preventDefault();
          closeFormatMenu();
          formatBtn.focus();
        });
        if (!box._uploadDocBound) {
          box._uploadDocBound = true;
          document.addEventListener('click', (event) => {
            if (!box.isConnected) return;
            if (box.contains(event.target)) return;
            closeFormatMenu();
          });
        }
      }

      const stop = (e) => { e.preventDefault(); e.stopPropagation(); };
      drop.addEventListener('click', (e) => {
        if (e.target.closest('input,button,a,select')) return;
        input.click();
      });
      drop.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          input.click();
        }
      });
      input.addEventListener('change', () => uploadPick(box, input.files && input.files[0]));
      ['dragenter', 'dragover'].forEach((name) => drop.addEventListener(name, (e) => {
        stop(e);
        drop.classList.add('over');
      }));
      ['dragleave', 'dragend'].forEach((name) => drop.addEventListener(name, (e) => {
        stop(e);
        drop.classList.remove('over');
      }));
      drop.addEventListener('drop', (e) => {
        stop(e);
        drop.classList.remove('over');
        const file = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
        if (file) uploadPick(box, file);
      });
      start.addEventListener('click', () => startPluginUpload(box, w));
      if (reset) reset.addEventListener('click', () => {
        box._uploadFile = null;
        input.value = '';
        start.disabled = true;
        reset.hidden = true;
        const download = $('[data-upload-download]', box);
        if (download) download.hidden = true;
        const label = $('[data-upload-file-label]', box);
        if (label) label.textContent = '尚未选择文件';
        uploadSetStatus(box, 0, '等待选择文件');
      });
    });
  }

  async function assertWidgetNativeHost(w, op) {
    const opts = w && w.options ? w.options : {};
    if (!opts.pluginUrl && !opts.pluginCode) throw new Error('组件缺少插件来源');
    const manifest = await loadPluginManifest(opts.pluginCode ? (opts.manifestUrl || '') : opts.pluginUrl, opts);
    if (!manifest.nativeHost.includes('*') && !manifest.nativeHost.includes(op)) {
      throw new Error(`插件未在 manifest 声明 nativeHost：${op}`);
    }
    return manifest;
  }

  async function startPluginUpload(box, w) {
    const file = box && box._uploadFile;
    const cfg = box ? uploadConfigFromBox(box) : null;
    if (!file || !cfg) {
      toast('先选择要转换的文件', 'err');
      return;
    }
    try {
      await assertWidgetNativeHost(w, cfg.nativeHost);
    } catch (err) {
      toast(err.message || 'manifest 未授权该上传任务', 'err');
      return;
    }
    const allowedEndpoints = Object.prototype.hasOwnProperty.call(PLUGIN_UPLOAD_ENDPOINTS, cfg.nativeHost)
      ? PLUGIN_UPLOAD_ENDPOINTS[cfg.nativeHost]
      : null;
    const endpointMatches = (raw, expected) => {
      try {
        const parsed = new URL(String(raw || ''));
        return parsed.origin === location.origin && parsed.pathname === expected;
      } catch (_) {
        return false;
      }
    };
    if (!allowedEndpoints
      || !endpointMatches(box.dataset.uploadSubmitUrl, allowedEndpoints.submitPath)
      || !endpointMatches(cfg.status, allowedEndpoints.statusPath)
      || !endpointMatches(cfg.file, allowedEndpoints.filePath)) {
      toast('上传接口路径未授权，已拒绝', 'err');
      return;
    }
    const start = $('[data-upload-start]', box);
    const reset = $('[data-upload-reset]', box);
    const download = $('[data-upload-download]', box);
    const format = ($('[data-upload-format]', box) || {}).value || 'webm';
    const gpu = Boolean(($('[data-upload-gpu]', box) || {}).checked);
    const crf = cfg.crf;
    const prev = state.uploadJobs.get(w.id);
    if (prev) clearInterval(prev.timer);
    state.uploadJobs.delete(w.id);
    if (start) start.disabled = true;
    if (reset) reset.hidden = true;
    if (download) download.hidden = true;
    uploadSetStatus(box, 0.01, '正在上传…');

    const form = new FormData();
    form.append('file', file, file.name);
    form.append('format', format);
    form.append('crf', String(crf));
    form.append('gpu', gpu ? '1' : '0');

    const endpoint = box.dataset.uploadSubmitUrl;
    const xhr = new XMLHttpRequest();
    xhr.open('POST', endpoint, true);
    xhr.upload.onprogress = (e) => {
      if (!e.lengthComputable || !e.total) return;
      uploadSetStatus(box, 0.02 + (e.loaded / e.total) * 0.28, `正在上传 ${Math.round((e.loaded / e.total) * 100)}%`);
    };
    xhr.onerror = () => {
      uploadSetStatus(box, 0, '上传失败：Native Host 没有响应', true);
      if (start) start.disabled = false;
    };
    xhr.onload = () => {
      let data = null;
      try { data = JSON.parse(xhr.responseText || '{}'); } catch (_) { /* ignore */ }
      if (xhr.status < 200 || xhr.status >= 300 || !data || !data.id) {
        const msg = (data && (data.error || data.message)) || `上传失败（HTTP ${xhr.status}）`;
        uploadSetStatus(box, 0, msg, true);
        if (start) start.disabled = false;
        return;
      }
      uploadSetStatus(box, 0.3, '已上传，ffmpeg 正在处理…');
      pollPluginUpload(box, w, data.id, cfg);
    };
    xhr.send(form);
  }

  function pollPluginUpload(box, w, id, cfg) {
    if (!cfg.status || !cfg.file) return;
    const statusUrl = new URL(cfg.status);
    statusUrl.searchParams.set('id', id);
    const fileUrl = new URL(cfg.file);
    fileUrl.searchParams.set('id', id);
    let ticking = false;
    const tick = async () => {
      if (!document.body.contains(box)) {
        const cur = state.uploadJobs.get(w.id);
        if (cur && cur.id === id) {
          clearInterval(cur.timer);
          state.uploadJobs.delete(w.id);
        }
        return;
      }
      if (ticking) return;
      ticking = true;
      try {
        const res = await fetch(statusUrl.toString(), { cache: 'no-store' });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || `状态查询失败（HTTP ${res.status}）`);
        if (data.state === 'done') {
          const cur = state.uploadJobs.get(w.id);
          if (cur && cur.id === id) clearInterval(cur.timer);
          state.uploadJobs.delete(w.id);
          uploadSetStatus(box, 1, `完成 · ${data.filename || ''}`, false);
          const start = $('[data-upload-start]', box);
          const reset = $('[data-upload-reset]', box);
          const download = $('[data-upload-download]', box);
          if (start) start.disabled = false;
          if (reset) reset.hidden = false;
          if (download) {
            download.href = fileUrl.toString();
            download.setAttribute('download', data.filename || 'converted');
            download.hidden = false;
          }
          return;
        }
        if (data.state === 'error') {
          const cur = state.uploadJobs.get(w.id);
          if (cur && cur.id === id) clearInterval(cur.timer);
          state.uploadJobs.delete(w.id);
          uploadSetStatus(box, 0, data.error || '转换失败', true);
          const start = $('[data-upload-start]', box);
          if (start) start.disabled = false;
          return;
        }
        const p = Number(data.progress) || 0;
        uploadSetStatus(box, 0.3 + p * 0.7, `${data.stage || '正在转换'} ${Math.round(p * 100)}%`);
      } catch (err) {
        const cur = state.uploadJobs.get(w.id);
        if (cur && cur.id === id) clearInterval(cur.timer);
        state.uploadJobs.delete(w.id);
        uploadSetStatus(box, 0, err.message || '转换状态查询失败', true);
        const start = $('[data-upload-start]', box);
        if (start) start.disabled = false;
      } finally {
        ticking = false;
      }
    };
    const timer = setInterval(tick, 800);
    state.uploadJobs.set(w.id, { timer, id, box });
    tick();
  }

  function pluginFoot(d) {
    const parts = [];
    if (d.latencyMs != null) parts.push(`${d.latencyMs}ms`);
    if (d.updatedAt) {
      try {
        parts.push(new Date(Number(d.updatedAt) * 1000).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', second: '2-digit' }));
      } catch (_) { /* ignore */ }
    }
    return `<div class="plugin-foot"><span>JS 插件${d.pluginRuntime ? ` · ${esc(d.pluginRuntime)}` : ''}</span><span>${parts.join(' · ')}</span></div>`;
  }

  function fmtChartVal(v) {
    const n = Number(v);
    if (!Number.isFinite(n)) return '--';
    const abs = Math.abs(n);
    if (abs >= 10000) return `${(n / 1000).toFixed(0)}k`;
    if (abs >= 1000) return `${(n / 1000).toFixed(1)}k`;
    if (abs >= 100) return n.toFixed(0);
    return n.toFixed(1).replace(/\.0$/, '');
  }

  function renderBookmarks(_data, w) {
    const links = (w?.options?.links || []).filter((l) => l && (l.url || l.title));
    if (!links.length) return '<div class="empty">暂无书签 点右上角编辑添加</div>';
    const groups = new Map();
    for (const l of links) {
      const g = String(l.group || '常用').trim() || '常用';
      if (!groups.has(g)) groups.set(g, []);
      groups.get(g).push(l);
    }
    const cols = clamp(Number(w?.options?.columns) || 3, 1, 6);
    return `
      <div class="bm-groups">
        ${[...groups].map(([g, items]) => `
          <div class="bm-group">
            <div class="bm-group-name">${esc(g)}</div>
            <div class="bm-links" style="grid-template-columns:repeat(${cols},minmax(0,1fr))">
              ${items.map((l) => {
                const href = normalizeUrl(l.url);
                return `
                <a class="bm" href="${esc(href)}" target="_blank" rel="noopener noreferrer" title="${esc(href)}" data-search-link="${esc(l.title || hostOf(href) || href)}">
                  <span class="bm-ico">${iconHtml(l.icon, l)}</span>
                  <span class="bm-title">${esc(l.title || hostOf(href) || href)}</span>
                </a>`;
              }).join('')}
            </div>
          </div>`).join('')}
      </div>`;
  }

  // ---------- 闹钟组件 ----------
  const ALARM_DAY_LABELS = {
    daily: '每天', weekdays: '工作日', weekends: '周末', once: '仅一次',
  };

  function parseAlarmTime(raw) {
    const m = String(raw || '').trim().match(/^(\d{1,2})\s*[:：]\s*(\d{1,2})$/);
    if (!m) return null;
    const h = Number(m[1]);
    const min = Number(m[2]);
    if (h < 0 || h > 23 || min < 0 || min > 59) return null;
    return { h, min };
  }

  function alarmDayAllowed(kind, day) {
    if (kind === 'weekdays') return day >= 1 && day <= 5;
    if (kind === 'weekends') return day === 0 || day === 6;
    return true;
  }

  function nextAlarmDate(h, min, kind, now) {
    if (kind === 'once') {
      const today = new Date(now.getFullYear(), now.getMonth(), now.getDate(), h, min, 0, 0);
      return today > now ? today : null;
    }
    for (let offset = 0; offset <= 7; offset += 1) {
      const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() + offset, h, min, 0, 0);
      if (d <= now) continue;
      if (alarmDayAllowed(kind, d.getDay())) return d;
    }
    return null;
  }

  function formatAlarmCountdown(ms) {
    const sec = Math.max(0, Math.round(ms / 1000));
    if (sec < 60) return `${sec} 秒后`;
    const min = Math.floor(sec / 60);
    if (min < 60) return `${min} 分钟后`;
    const h = Math.floor(min / 60);
    const rest = min % 60;
    if (h < 24) return `${h} 小时 ${rest} 分后`;
    const d = Math.floor(h / 24);
    return `${d} 天 ${h % 24} 小时后`;
  }

  function playAlarmTone() {
    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      const ctx = state.alarmAudio || new AC();
      state.alarmAudio = ctx;
      if (ctx.state === 'suspended') ctx.resume().catch(() => {});
      [0, 0.28, 0.56].forEach((offset, i) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.value = i === 1 ? 660 : 880;
        gain.gain.setValueAtTime(0.0001, ctx.currentTime + offset);
        gain.gain.exponentialRampToValueAtTime(0.18, ctx.currentTime + offset + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + offset + 0.22);
        osc.connect(gain).connect(ctx.destination);
        osc.start(ctx.currentTime + offset);
        osc.stop(ctx.currentTime + offset + 0.25);
      });
    } catch (_) { /* 音频被 CEF 拦截时仍然保留页面提示 */ }
  }

  function renderAlarm(_data, w) {
    const o = w?.options || {};
    const time = parseAlarmTime(o.time) ? String(o.time).replace('：', ':') : '07:30';
    const kind = ALARM_DAY_LABELS[o.days] ? o.days : 'daily';
    const enabled = o.enabled !== false;
    const label = shortText(o.label || '提醒', 24);
    return `
      <div class="alarm-widget" data-alarm-id="${esc(w.id)}" data-alarm-time="${esc(time)}"
        data-alarm-days="${esc(kind)}" data-alarm-enabled="${enabled ? '1' : '0'}"
        data-alarm-sound="${o.sound === false ? '0' : '1'}" data-alarm-label="${esc(label)}"
        data-alarm-state="${enabled ? 'active' : 'off'}">
        <div class="alarm-main">
          <span class="alarm-time">${esc(time)}</span>
          <span class="alarm-label" title="${esc(o.label || '')}">${esc(label)}</span>
        </div>
        <div class="alarm-foot">
          <span class="alarm-count">${enabled ? '计算中…' : '已关闭'}</span>
          <span class="alarm-badge">${ALARM_DAY_LABELS[kind]}</span>
        </div>
      </div>`;
  }

  function updateAlarms() {
    const now = new Date();
    $$('.alarm-widget').forEach((el) => {
      const enabled = el.dataset.alarmEnabled === '1';
      const count = $('.alarm-count', el);
      if (!enabled) {
        el.dataset.alarmState = 'off';
        if (count) count.textContent = '已关闭';
        return;
      }
      const parts = parseAlarmTime(el.dataset.alarmTime);
      if (!parts) {
        el.dataset.alarmState = 'error';
        if (count) count.textContent = '时间格式应为 HH:MM';
        return;
      }
      const kind = ALARM_DAY_LABELS[el.dataset.alarmDays] ? el.dataset.alarmDays : 'daily';
      const id = el.dataset.alarmId || el.closest('.card')?.dataset.id || 'alarm';
      const todayTarget = new Date(now.getFullYear(), now.getMonth(), now.getDate(), parts.h, parts.min, 0, 0);
      const todayAllowed = kind === 'once' || alarmDayAllowed(kind, now.getDay());
      const fireKey = `${id}|${now.getFullYear()}-${now.getMonth() + 1}-${now.getDate()}|${parts.h}:${parts.min}`;
      const inFireWindow = todayAllowed && now >= todayTarget && (now - todayTarget) < 60000;
      if (inFireWindow && !state.alarmFired.has(fireKey)) {
        state.alarmFired.add(fireKey);
        el.dataset.alarmState = 'done';
        if (el.dataset.alarmSound === '1') playAlarmTone();
        toast(`闹钟：${el.dataset.alarmLabel || '提醒'}`, 'ok');
      }
      const next = nextAlarmDate(parts.h, parts.min, kind, now);
      if (!next) {
        el.dataset.alarmState = 'done';
        if (count) count.textContent = '本次已过';
        return;
      }
      if (el.dataset.alarmState === 'done' && !inFireWindow) el.dataset.alarmState = 'active';
      if (count) count.textContent = formatAlarmCountdown(next - now);
    });
  }

  // 链接没写协议时补 https:// 否则 favicon 推导和跳转都会失效
  function normalizeUrl(url) {
    const raw = String(url || '').trim();
    if (!raw) return '';
    if (/^[a-z][a-z0-9+.-]*:/i.test(raw) || raw.startsWith('//')) return raw;
    return `https://${raw.replace(/^\/+/, '')}`;
  }

  function hostOf(url) {
    try {
      const u = new URL(normalizeUrl(url));
      return u.hostname || '';
    } catch {
      return '';
    }
  }

  // 图标优先级：手填图片地址 > 手填 Emoji/文字 > 站点 favicon > 首字母色块
  function iconHtml(icon, link) {
    const raw = String(icon || '').trim();
    const letter = esc(letterOf(link));
    if (raw && isImageIcon(raw)) {
      return `<img class="bm-fav" src="${esc(raw)}" alt="" loading="lazy" referrerpolicy="no-referrer" data-letter="${letter}">`;
    }
    if (raw) return `<span class="bm-emoji">${glyphIcon(raw)}</span>`;

    const host = hostOf(link?.url);
    if (!host) return `<span class="bm-letter">${letter}</span>`;

    const bare = host.replace(/^www\./, '');
    // 依次尝试：站点自带的 favicon → DuckDuckGo → iowen（国内可达） 都失败再退回首字母
    const chain = [
      `https://icons.duckduckgo.com/ip3/${bare}.ico`,
      `https://api.iowen.cn/favicon/${bare}.png`,
    ];
    return `<img class="bm-fav" src="${esc(`https://${host}/favicon.ico`)}" alt="" loading="lazy"
      referrerpolicy="no-referrer" data-letter="${letter}" data-chain="${esc(chain.join('|'))}">`;
  }

  function isImageIcon(v) {
    return /^(https?:)?\/\//i.test(v) || v.startsWith('/') || v.startsWith('data:');
  }

  function letterOf(link) {
    const t = String(link?.title || '').trim() || hostOf(link?.url);
    const ch = [...t][0] || '?';
    return /[a-z]/.test(ch) ? ch.toUpperCase() : ch;
  }

  // favicon 降级：后备服务 → 首字母色块
  function faviconFallback(el) {
    const rest = String(el.dataset.chain || '').split('|').filter(Boolean);
    if (rest.length) {
      el.dataset.chain = rest.slice(1).join('|');
      el.src = rest[0];
      armFavicon(el);
      return;
    }
    const span = document.createElement('span');
    span.className = 'bm-letter';
    span.textContent = el.dataset.letter || '?';
    el.replaceWith(span);
  }

  // 有些域名会一直挂着不响应 超时也要降级 否则图标位置空白
  const favTimers = new WeakMap();
  function armFavicon(el) {
    clearTimeout(favTimers.get(el));
    const timer = setTimeout(() => {
      if (!el.isConnected) return;
      if (el.complete && el.naturalWidth > 0) return;
      faviconFallback(el);
    }, 4000);
    favTimers.set(el, timer);
  }

  window.addEventListener('error', (e) => {
    const el = e.target;
    if (!el || el.tagName !== 'IMG' || !el.classList.contains('bm-fav')) return;
    faviconFallback(el);
  }, true);

  // 新插入的图标也挂上超时保护（innerHTML 渲染不会触发 load 事件回调）
  if (typeof MutationObserver === 'function') {
    const mo = new MutationObserver((records) => {
      for (const r of records) {
        for (const node of r.addedNodes) {
          if (node.nodeType !== 1) continue;
          if (node.matches?.('img.bm-fav')) armFavicon(node);
          else node.querySelectorAll?.('img.bm-fav').forEach(armFavicon);
        }
      }
    });
    mo.observe(document.body, { childList: true, subtree: true });
  }

  function renderBrowser(d) {
    const vals = (d && d.values) || [];
    if (!vals.length) return '<div class="empty">暂无浏览器信息</div>';
    return `
      <div class="kv-list browser-kv">
        ${vals.map((v) => `
          <div class="kv">
            <div class="kv-label">${esc(v.label)}</div>
            <div class="kv-value">${esc(v.value)}</div>
          </div>`).join('')}
      </div>`;
  }

// =========================================================
  // 性能监控 · 平滑曲线
  // 参考 Argus（Ray-lea/Argus）的性能页图表：
  //   · 时间轴窗口 + 滚动时钟：窗口右沿 = min(now - lag, 最新采样)，
  //     显示延迟 lag = 2 个采样周期 + 250ms，新采样从右沿外侧滑入，不会一格一格跳
  //   · 单调三次 Hermite（PCHIP 权重）插值，采样点之间是连续曲线，没有折角
  //   · 每帧只平移已绘制的几何，新采样到来才重画路径
  //   · FPS 量程与读数都做缓动，不瞬切
  // =========================================================
  const runtimeHistories = new Map();
  const runtimeScaleStates = new Map();
  const RUNTIME_HISTORY_LIMIT = 120;
  const RUNTIME_WINDOW_SAMPLES = 60;   // 窗口内采样格数（Argus chartSamples）
  const RUNTIME_LAG_INTERVALS = 2;     // 显示延迟：2 个采样周期（Argus chartLagIntervals）
  const RUNTIME_LAG_SLACK_MS = 250;    // 额外缓冲（Argus chartLagSlackMs）
  const RUNTIME_RESCALE_MS = 420;      // 量程与读数缓动时长（Argus rescale）
  const RUNTIME_MIXED_W = 300;
  const RUNTIME_MIXED_H = 70;
  const RUNTIME_MIXED_PAD_Y = 5;
  const RUNTIME_SPARK_W = 200;
  const RUNTIME_SPARK_H = 24;
  const RUNTIME_SPARK_PAD_Y = 2.5;

  // 逻辑时钟：自动暂停 / 页面隐藏期间冻结，恢复后从原位置继续滚动，
  // 不会因为暂停时长把整段曲线一下甩到左边。采样时间戳与窗口右沿都以它为准。
  let runtimeClockOffset = 0;
  let runtimeClockFrozenAt = 0;
  let runtimeClockFrozen = false;
  function runtimeClockNow() {
    return runtimeClockFrozen ? runtimeClockFrozenAt : Date.now() - runtimeClockOffset;
  }
  function runtimeClockSetFrozen(frozen) {
    const next = Boolean(frozen);
    if (next === runtimeClockFrozen) return;
    if (next) {
      runtimeClockFrozenAt = Date.now() - runtimeClockOffset;
      runtimeClockFrozen = true;
    } else {
      runtimeClockOffset = Date.now() - runtimeClockFrozenAt;
      runtimeClockFrozen = false;
    }
  }
  const runtimePauseHold = { auto: false, hidden: false };
  function runtimeSyncPauseHold() {
    runtimeClockSetFrozen(runtimePauseHold.auto || runtimePauseHold.hidden);
  }
  subscribeAutoPause((paused) => {
    runtimePauseHold.auto = Boolean(paused);
    runtimeSyncPauseHold();
  });
  document.addEventListener('visibilitychange', () => {
    runtimePauseHold.hidden = Boolean(document.hidden);
    runtimeSyncPauseHold();
  });

  function runtimeNumber(value, max = 100) {
    if (value === null || value === undefined || value === '') return null;
    const n = Number(value);
    if (!Number.isFinite(n)) return null;
    return clamp(n, 0, max);
  }

  function runtimeIntervalMs(w) {
    return runtimeRefreshSec(w?.options?.refresh) * 1000;
  }

  function runtimeSpanMs(w) {
    return (RUNTIME_WINDOW_SAMPLES - 1) * runtimeIntervalMs(w);
  }

  function runtimeWindowLabel(w) {
    const sec = Math.round((RUNTIME_WINDOW_SAMPLES * runtimeIntervalMs(w)) / 1000);
    if (sec >= 120) {
      const min = sec / 60;
      return `-${Number.isInteger(min) ? min : min.toFixed(1)} 分钟`;
    }
    return `-${sec} 秒`;
  }

  // 只在采样时记录，不依赖渲染次数；数值条模式也保留历史，
  // 用户切到曲线图时不会从空白开始。
  function recordRuntimeSample(w, d, has) {
    const key = String(w?.id || 'runtime');
    const interval = runtimeIntervalMs(w);
    const now = runtimeClockNow();
    const fps = runtimeNumber(d?.fps, 1000);
    const sample = {
      t: now,
      cpu: has ? runtimeNumber(d?.cpuPercent, 100) : null,
      mem: has ? runtimeNumber(d?.memPercent, 100) : null,
      disk: has ? runtimeNumber(d?.diskPercent, 100) : null,
      fps: fps && fps > 0 ? fps : null,
    };
    let hist = runtimeHistories.get(key);
    if (!hist) {
      hist = [];
      runtimeHistories.set(key, hist);
    }
    const last = hist[hist.length - 1];
    // 同一时刻的重复探测（手动刷新等）覆盖最后一个采样，不产生重复点
    if (last && now - last.t < Math.min(500, interval * 0.5)) {
      sample.t = last.t;
      hist[hist.length - 1] = sample;
    } else {
      hist.push(sample);
    }
    if (hist.length > RUNTIME_HISTORY_LIMIT) hist.splice(0, hist.length - RUNTIME_HISTORY_LIMIT);
    return hist;
  }

  function runtimeSeries(d, w, hist) {
    const o = w?.options || {};
    const has = Boolean(d && d.supported);
    const show = (key) => o[key] !== false;
    const rows = [];

    if (show('showCpu') && has) {
      const value = Number(d.cpuPercent || 0);
      rows.push({
        name: 'CPU', key: 'cpu', text: `${value.toFixed(1)}%`,
        max: 100, color: 'var(--color-chart-1)', value,
      });
    }
    if (show('showMemory') && has) {
      const value = Number(d.memPercent || 0);
      rows.push({
        name: '内存', key: 'mem', text: `${value.toFixed(1)}%`,
        max: 100, color: 'var(--color-chart-2)', value,
      });
    }
    if (show('showDisk') && has) {
      const value = Number(d.diskPercent || 0);
      rows.push({
        name: '磁盘', key: 'disk', text: `${value.toFixed(1)}%`,
        max: 100, color: 'var(--color-chart-3)', value,
      });
    }
    const fps = runtimeNumber(d?.fps, 1000);
    if (show('showFps') && fps && fps > 0) {
      const peak = Math.max(60, ...hist.map((s) => Number(s.fps) || 0));
      rows.push({
        name: 'FPS', key: 'fps', text: `${Math.round(fps)} FPS`,
        max: Math.ceil(peak / 30) * 30, color: 'var(--color-chart-6)', value: fps,
      });
    }
    return rows;
  }

  function runtimeFoot(d, w, has, fps) {
    const o = w?.options || {};
    const foot = [];
    if (o.showUptime !== false && has) foot.push(`运行 ${fmtUptime(d.uptimeSeconds)}`);
    if (!has && fps) foot.push('Native Host 未连接，仅显示帧率');
    if (d?.note) foot.push(d.note);
    return foot;
  }

  function fmtRefreshSec(sec) {
    return String(Math.round(Number(sec) * 10) / 10);
  }

  function runtimeFootParts(d, w, has, fps) {
    const foot = runtimeFoot(d, w, has, fps);
    if (!foot.length) return null;
    return {
      main: foot[0],
      side: foot.slice(1).join(' · ') || `每 ${fmtRefreshSec(runtimeRefreshSec(w?.options?.refresh))}s 刷新`,
    };
  }

  function runtimeFootHtml(parts) {
    if (!parts) return '';
    return `<div class="perf-curve-foot" data-runtime-foot><span data-runtime-foot-main>${esc(parts.main)}</span><span data-runtime-foot-side>${esc(parts.side)}</span></div>`;
  }

  // 窗口右沿（毫秒时间戳）——Argus Clock::end 的等价实现。
  // 稳态下 end = now - lag；数据断流时 end 停在最新采样上，不会滑进空白。
  // 刚启动时先按「1 个采样周期 + 缓冲」的延迟起步：延迟不小于采样周期，
  // 窗口就不会被最新采样截停而出现一格一格的跳动；之后再平滑过渡到完整延迟。
  function runtimeWindowEndMs(w, hist, now) {
    if (!hist || !hist.length) return 0;
    const interval = runtimeIntervalMs(w);
    const lag = RUNTIME_LAG_INTERVALS * interval + RUNTIME_LAG_SLACK_MS;
    const base = Math.min(lag, interval + RUNTIME_LAG_SLACK_MS);
    const latest = hist[hist.length - 1].t;
    const first = hist[0].t;
    const rampMs = Math.max(500, (lag - base) * 3);
    const warm = base === lag ? 1 : clamp((now - first - interval) / rampMs, 0, 1);
    const lagEff = base + (lag - base) * warm;
    return Math.min(now - lagEff, latest);
  }

  function runtimeCoord(value) {
    return String(Math.round(Number(value) * 100) / 100);
  }

  function runtimeCurveSlope(a, b) {
    const span = Math.max(b.x - a.x, 1e-4);
    return { span, value: (b.y - a.y) / span };
  }

  // Argus curve_tangents 的等价实现：PCHIP 加权调和平均，
  // 相邻斜率异号（局部极值）时切线为 0，段内不会超调。
  function runtimeCurveTangent(prev, next) {
    if (prev.value * next.value <= 0) return 0;
    const wNext = 2 * next.span + prev.span;
    const wPrev = next.span + 2 * prev.span;
    return (wNext + wPrev) / (wNext / next.value + wPrev / prev.value);
  }

  // 单调三次 Hermite 样条的 SVG 路径（等价于带切线权重的分段三次贝塞尔）
  function runtimeCurvePath(pts) {
    const n = pts.length;
    if (n < 2) return '';
    const slopes = new Array(n - 1);
    for (let i = 0; i < n - 1; i++) slopes[i] = runtimeCurveSlope(pts[i], pts[i + 1]);
    let d = `M${runtimeCoord(pts[0].x)},${runtimeCoord(pts[0].y)}`;
    let prevRight = slopes[0].value;
    for (let i = 0; i < n - 1; i++) {
      const slope = slopes[i];
      const left = prevRight;
      const right = i + 1 < n - 1 ? runtimeCurveTangent(slope, slopes[i + 1]) : slope.value;
      prevRight = right;
      const third = (pts[i + 1].x - pts[i].x) / 3;
      const low = Math.min(pts[i].y, pts[i + 1].y);
      const high = Math.max(pts[i].y, pts[i + 1].y);
      const c1x = pts[i].x + third;
      const c1y = clamp(pts[i].y + left * third, low, high);
      const c2x = pts[i + 1].x - third;
      const c2y = clamp(pts[i + 1].y - right * third, low, high);
      d += ` C${runtimeCoord(c1x)},${runtimeCoord(c1y)} ${runtimeCoord(c2x)},${runtimeCoord(c2y)} ${runtimeCoord(pts[i + 1].x)},${runtimeCoord(pts[i + 1].y)}`;
    }
    return d;
  }

  // 单条序列以 geomEnd 为右沿的几何（含左沿外一个采样，保证曲线从边界连续进画）。
  // 点为 null 的采样处断线，不把缺失值画成 0。
  function runtimeSeriesGeometry(hist, spec, geomEnd) {
    const max = Math.max(1, Number(spec.max) || 100);
    const w = spec.w;
    const h = spec.h;
    const padY = spec.padY;
    const span = spec.spanMs;
    // 几何需要覆盖左沿外一段：可见右沿比最新采样滞后 lag（Argus 的显示延迟），
    // 左沿最多退到 geomEnd - span - lag，再多取一格让曲线从左边界连续进入。
    const lookback = RUNTIME_LAG_INTERVALS * spec.intervalMs + RUNTIME_LAG_SLACK_MS;
    const fromT = geomEnd - span - lookback - spec.intervalMs;
    const xOf = (t) => ((t - (geomEnd - span)) / span) * w;
    const yOf = (v) => padY + (1 - clamp(Number(v) || 0, 0, max) / max) * (h - padY * 2);
    let line = '';
    let fill = '';
    let run = [];
    const flush = () => {
      if (run.length >= 2) {
        const d = runtimeCurvePath(run);
        const first = run[0];
        const last = run[run.length - 1];
        line += `${d} `;
        fill += `${d} L${runtimeCoord(last.x)},${runtimeCoord(h)} L${runtimeCoord(first.x)},${runtimeCoord(h)} Z `;
      }
      run = [];
    };
    for (let i = 0; i < hist.length; i++) {
      const sample = hist[i];
      if (sample.t < fromT || sample.t > geomEnd) continue;
      const value = sample[spec.key];
      if (value === null || value === undefined) {
        flush();
        continue;
      }
      run.push({ x: xOf(sample.t), y: yOf(value) });
    }
    flush();
    return { line: line.trim(), fill: fill.trim() };
  }

  function runtimeFpsTarget(hist, end, span) {
    const start = end - span;
    let peak = 0;
    for (let i = 0; i < hist.length; i++) {
      const s = hist[i];
      if (s.t < start || s.t > end) continue;
      if (s.fps !== null && s.fps !== undefined && s.fps > peak) peak = s.fps;
    }
    return Math.max(60, Math.ceil(peak / 30) * 30);
  }

  function renderRuntimeCurves(d, w, hist, refresh) {
    const rows = runtimeSeries(d, w, hist);
    const has = Boolean(d && d.supported);
    if (!rows.length) {
      return has
        ? '<div class="empty">在组件设置里开启至少一项性能指标</div>'
        : '<div class="empty">Native Host 未连接；请重新启动 Ohmydesk Desktop</div>';
    }
    const fps = rows.find((row) => row.key === 'fps')?.value || 0;
    const foot = runtimeFootParts(d, w, has, fps);
    const spanMs = runtimeSpanMs(w);
    const intervalMs = runtimeIntervalMs(w);
    const geomEnd = hist.length ? hist[hist.length - 1].t : 0;
    const end = runtimeWindowEndMs(w, hist, runtimeClockNow());
    const tx = geomEnd && spanMs ? ((geomEnd - end) / spanMs) * RUNTIME_SPARK_W : 0;
    const y1 = runtimeCoord(RUNTIME_SPARK_PAD_Y + (1 - 0.33) * (RUNTIME_SPARK_H - RUNTIME_SPARK_PAD_Y * 2));
    const y2 = runtimeCoord(RUNTIME_SPARK_PAD_Y + (1 - 0.66) * (RUNTIME_SPARK_H - RUNTIME_SPARK_PAD_Y * 2));

    return `
      <div class="perf-curves" data-runtime-root data-runtime-mode="curves">
        <div class="sys-graph">
          ${rows.map((row) => {
            const geo = runtimeSeriesGeometry(hist, {
              key: row.key, max: row.max, w: RUNTIME_SPARK_W, h: RUNTIME_SPARK_H,
              padY: RUNTIME_SPARK_PAD_Y, spanMs, intervalMs,
            }, geomEnd);
            return `
            <div class="spark-cell" style="--spark:${row.color}" data-runtime-series="${row.key}">
              <span class="spark-name">${row.name}</span>
              <svg class="spark" viewBox="0 0 ${RUNTIME_SPARK_W} ${RUNTIME_SPARK_H}" preserveAspectRatio="none" aria-hidden="true">
                <line class="spark-grid" x1="0" y1="${y1}" x2="${RUNTIME_SPARK_W}" y2="${y1}"/>
                <line class="spark-grid" x1="0" y1="${y2}" x2="${RUNTIME_SPARK_W}" y2="${y2}"/>
                <g data-runtime-plot transform="translate(${runtimeCoord(tx)},0)">
                  <path class="spark-area" d="${geo.fill}"></path>
                  <path class="spark-line" d="${geo.line}"></path>
                </g>
              </svg>
              <span class="spark-val" data-runtime-val="${row.key}">${esc(row.text)}</span>
            </div>`;
          }).join('')}
        </div>
        <div class="spark-axis"><span>${esc(runtimeWindowLabel(w))}</span><span>现在</span></div>
        ${runtimeFootHtml(foot)}
      </div>`;
  }

  function renderRuntimeMixed(d, w, hist, refresh) {
    const rows = runtimeSeries(d, w, hist);
    const has = Boolean(d && d.supported);
    if (!rows.length) {
      return has
        ? '<div class="empty">在组件设置里开启至少一项性能指标</div>'
        : '<div class="empty">Native Host 未连接；请重新启动 Ohmydesk Desktop</div>';
    }
    const fps = rows.find((row) => row.key === 'fps');
    const foot = runtimeFootParts(d, w, has, fps?.value || 0);
    const spanMs = runtimeSpanMs(w);
    const intervalMs = runtimeIntervalMs(w);
    const geomEnd = hist.length ? hist[hist.length - 1].t : 0;
    const end = runtimeWindowEndMs(w, hist, runtimeClockNow());
    const tx = geomEnd && spanMs ? ((geomEnd - end) / spanMs) * RUNTIME_MIXED_W : 0;
    const grid = [0.25, 0.5, 0.75].map((p) => {
      const y = runtimeCoord(RUNTIME_MIXED_PAD_Y + (1 - p) * (RUNTIME_MIXED_H - RUNTIME_MIXED_PAD_Y * 2));
      return `<line class="spark-grid" x1="0" y1="${y}" x2="${RUNTIME_MIXED_W}" y2="${y}"/>`;
    }).join('');
    const geo = {};
    rows.forEach((row) => {
      geo[row.key] = runtimeSeriesGeometry(hist, {
        key: row.key, max: row.max, w: RUNTIME_MIXED_W, h: RUNTIME_MIXED_H,
        padY: RUNTIME_MIXED_PAD_Y, spanMs, intervalMs,
      }, geomEnd);
    });

    return `
      <div class="perf-curves perf-mixed" data-runtime-root data-runtime-mode="mixed">
        <div class="perf-mixed-chart">
          <svg class="perf-mixed-svg" viewBox="0 0 ${RUNTIME_MIXED_W} ${RUNTIME_MIXED_H}" preserveAspectRatio="none" aria-hidden="true">
            ${grid}
            <g data-runtime-plot transform="translate(${runtimeCoord(tx)},0)">
              ${rows.map((row) => `<path class="perf-mixed-fill" data-runtime-fill="${row.key}" style="--spark:${row.color}" d="${geo[row.key].fill}"></path>`).join('')}
              ${rows.map((row) => `<path class="perf-mixed-line" data-runtime-line="${row.key}" style="--spark:${row.color}" d="${geo[row.key].line}"></path>`).join('')}
            </g>
          </svg>
        </div>
        <div class="perf-mixed-axis"><span>${esc(runtimeWindowLabel(w))}</span><span>现在</span></div>
        <div class="perf-mixed-legend">
          ${rows.map((row) => `
            <span class="perf-mixed-item" style="--spark:${row.color}" title="${esc(row.name)} ${esc(row.text)}">
              <i class="perf-mixed-swatch"></i><span>${esc(row.name)}</span><b data-runtime-val="${row.key}">${esc(row.text)}</b>
            </span>`).join('')}
        </div>
        ${runtimeFootHtml(foot)}
      </div>`;
  }

  function renderRuntime(d, w) {
    const o = w?.options || {};
    const has = Boolean(d && d.supported);
    const pct = (v) => clamp(Number(v) || 0, 0, 100);
    const show = (key) => o[key] !== false;
    const refresh = runtimeRefreshSec(o.refresh);
    const hist = recordRuntimeSample(w, d, has);

    if (o.display === 'curves') {
      return renderRuntimeCurves(d, w, hist, refresh);
    }
    if (o.display === 'mixed') {
      return renderRuntimeMixed(d, w, hist, refresh);
    }

    const items = [];

    if (show('showCpu')) {
      const value = has ? pct(d.cpuPercent) : 0;
      items.push(`
        <div class="perf-item">
          <div class="perf-head"><span class="perf-label">${icon('cpu')} CPU</span><b data-runtime-val="cpu">${has ? `${value.toFixed(1)}%` : '--'}</b></div>
          <div class="perf-track"><i class="perf-bar${value >= 85 ? ' is-hot' : value >= 65 ? ' is-warm' : ''}" data-runtime-bar="cpu" style="width:${has ? value : 0}%"></i></div>
          <div class="perf-meta" data-runtime-meta="cpu">${has ? '处理器总占用' : 'Native Host 未连接'}</div>
        </div>`);
    }
    if (show('showMemory')) {
      const value = has ? pct(d.memPercent) : 0;
      items.push(`
        <div class="perf-item">
          <div class="perf-head"><span class="perf-label">${icon('memory')} 内存</span><b data-runtime-val="mem">${has ? `${value.toFixed(1)}%` : '--'}</b></div>
          <div class="perf-track"><i class="perf-bar${value >= 85 ? ' is-hot' : value >= 65 ? ' is-warm' : ''}" data-runtime-bar="mem" style="width:${has ? value : 0}%"></i></div>
          <div class="perf-meta" data-runtime-meta="mem">${has ? `${fmtBytes(d.memUsed)} / ${fmtBytes(d.memTotal)}` : 'Native Host 未连接'}</div>
        </div>`);
    }
    if (show('showDisk')) {
      const value = has ? pct(d.diskPercent) : 0;
      items.push(`
        <div class="perf-item">
          <div class="perf-head"><span class="perf-label">${icon('disk')} 系统盘</span><b data-runtime-val="disk">${has ? `${value.toFixed(1)}%` : '--'}</b></div>
          <div class="perf-track"><i class="perf-bar${value >= 90 ? ' is-hot' : value >= 75 ? ' is-warm' : ''}" data-runtime-bar="disk" style="width:${has ? value : 0}%"></i></div>
          <div class="perf-meta" data-runtime-meta="disk">${has ? `${fmtBytes(d.diskFree)} 可用 / ${fmtBytes(d.diskTotal)}` : 'Native Host 未连接'}</div>
        </div>`);
    }
    if (show('showUptime')) {
      items.push(`
        <div class="perf-item perf-plain">
          <div class="perf-head"><span class="perf-label">${icon('clock')} 运行时长</span><b data-runtime-val="uptime">${has ? esc(fmtUptime(d.uptimeSeconds)) : '--'}</b></div>
          <div class="perf-meta">${has ? 'Windows 启动至今' : 'Native Host 未连接'}</div>
        </div>`);
    }
    if (show('showFps')) {
      const fps = Number(d?.fps);
      items.push(`
        <div class="perf-item perf-plain">
          <div class="perf-head"><span class="perf-label">${icon('activity')} 渲染帧率</span><b data-runtime-val="fps">${Number.isFinite(fps) && fps > 0 ? `${Math.round(fps)} FPS` : '--'}</b></div>
          <div class="perf-meta">${d?.fpsFromHost ? '桌面宿主渲染' : '页面帧率采样'}</div>
        </div>`);
    }

    if (!items.length) return '<div class="empty">在组件设置里开启至少一项性能指标</div>';
    return `
      <div class="perf-grid" data-runtime-root data-runtime-mode="bars">${items.join('')}</div>
      <div class="data-foot" data-runtime-foot><span data-runtime-foot-main>${esc(d?.note || '')}</span><span data-runtime-foot-side>每 ${fmtRefreshSec(refresh)}s 刷新</span></div>`;
  }

  // ---------------- 平滑曲线的逐帧控制器 ----------------

  function runtimeViewSignature(w, d) {
    const o = w?.options || {};
    const has = Boolean(d && d.supported);
    const refresh = runtimeRefreshSec(o.refresh);
    const mode = o.display === 'curves' ? 'curves' : (o.display === 'mixed' ? 'mixed' : 'bars');
    if (mode === 'bars') {
      return ['bars', refresh, has ? 1 : 0,
        o.showCpu !== false ? 1 : 0, o.showMemory !== false ? 1 : 0, o.showDisk !== false ? 1 : 0,
        o.showUptime !== false ? 1 : 0, o.showFps !== false ? 1 : 0].join('|');
    }
    const hist = runtimeHistories.get(String(w?.id || 'runtime')) || [];
    const keys = runtimeSeries(d, w, hist).map((row) => row.key).join(',');
    return [mode, refresh, has ? 1 : 0, keys].join('|');
  }

  function runtimeSetText(el, text) {
    const next = String(text);
    if (el.__runtimeText === next) return;
    el.__runtimeText = next;
    el.textContent = next;
  }

  function runtimeSetTween(ctrl, key, target, now, snap = false) {
    const t = target === null || target === undefined || !Number.isFinite(Number(target)) ? null : Number(target);
    let tw = ctrl.tweens.get(key);
    if (!tw) {
      tw = { shown: t, from: t, to: t, t0: now, dur: 0 };
      ctrl.tweens.set(key, tw);
      return;
    }
    if (tw.to === t) return;
    if (snap || tw.shown === null || tw.shown === undefined || t === null) {
      tw.shown = t;
      tw.from = t;
      tw.to = t;
      tw.t0 = now;
      tw.dur = 0;
      return;
    }
    tw.from = tw.shown;
    tw.to = t;
    tw.t0 = now;
    tw.dur = RUNTIME_RESCALE_MS;
  }

  function runtimeTweenValue(ctrl, key, now) {
    const tw = ctrl.tweens.get(key);
    if (!tw) return null;
    if (tw.to === null || tw.to === undefined) return null;
    if (tw.dur <= 0) {
      tw.shown = tw.to;
      return tw.shown;
    }
    const p = clamp((now - tw.t0) / tw.dur, 0, 1);
    tw.shown = p >= 1 ? tw.to : tw.from + (tw.to - tw.from) * (1 - Math.pow(1 - p, 3));
    return tw.shown;
  }

  function runtimePaintNumbers(ctrl, now) {
    if (ctrl.mode === 'bars') {
      for (const key of ['cpu', 'mem', 'disk', 'fps']) {
        const v = runtimeTweenValue(ctrl, key, now);
        const el = ctrl.valEls[key];
        if (el) runtimeSetText(el, v === null ? '--' : (key === 'fps' ? `${Math.round(v)} FPS` : `${v.toFixed(1)}%`));
        const bar = ctrl.barViews[key];
        if (!bar) continue;
        bar.style.width = v === null ? '0%' : `${clamp(v, 0, 100)}%`;
        const hot = key === 'disk' ? 90 : 85;
        const warm = key === 'disk' ? 75 : 65;
        bar.classList.toggle('is-hot', v !== null && v >= hot);
        bar.classList.toggle('is-warm', v !== null && v >= warm && v < hot);
      }
      return;
    }
    for (const s of ctrl.series) {
      const el = ctrl.valEls[s.key];
      if (!el) continue;
      const v = runtimeTweenValue(ctrl, s.key, now);
      runtimeSetText(el, v === null ? '--' : (s.key === 'fps' ? `${Math.round(v)} FPS` : `${v.toFixed(1)}%`));
    }
  }

  function runtimeApplyFoot(ctrl) {
    const foot = ctrl.body.querySelector('[data-runtime-foot]');
    if (!foot) return;
    const d = ctrl.data;
    const has = Boolean(d && d.supported);
    const mainEl = foot.querySelector('[data-runtime-foot-main]');
    const sideEl = foot.querySelector('[data-runtime-foot-side]');
    const refresh = runtimeRefreshSec(ctrl.w?.options?.refresh);
    if (ctrl.mode === 'bars') {
      if (mainEl) runtimeSetText(mainEl, d?.note || '');
      if (sideEl) runtimeSetText(sideEl, `每 ${fmtRefreshSec(refresh)}s 刷新`);
      return;
    }
    const fps = runtimeNumber(d?.fps, 1000) || 0;
    const parts = runtimeFootParts(d, ctrl.w, has, fps);
    if (!parts) {
      foot.hidden = true;
      return;
    }
    foot.hidden = false;
    if (mainEl) runtimeSetText(mainEl, parts.main);
    if (sideEl) runtimeSetText(sideEl, parts.side);
  }

  function runtimeApplyData(ctrl, d, snap = false) {
    ctrl.data = d;
    const w = ctrl.w;
    const has = Boolean(d && d.supported);
    const now = performance.now();
    if (ctrl.mode === 'bars') {
      runtimeSetTween(ctrl, 'cpu', has ? clamp(Number(d.cpuPercent) || 0, 0, 100) : null, now, snap);
      runtimeSetTween(ctrl, 'mem', has ? clamp(Number(d.memPercent) || 0, 0, 100) : null, now, snap);
      runtimeSetTween(ctrl, 'disk', has ? clamp(Number(d.diskPercent) || 0, 0, 100) : null, now, snap);
      const fps = Number(d?.fps);
      runtimeSetTween(ctrl, 'fps', Number.isFinite(fps) && fps > 0 ? fps : null, now, snap);
      if (ctrl.valEls.uptime) runtimeSetText(ctrl.valEls.uptime, has ? fmtUptime(d.uptimeSeconds) : '--');
      if (ctrl.metaEls.cpu) runtimeSetText(ctrl.metaEls.cpu, has ? '处理器总占用' : 'Native Host 未连接');
      if (ctrl.metaEls.mem) runtimeSetText(ctrl.metaEls.mem, has ? `${fmtBytes(d.memUsed)} / ${fmtBytes(d.memTotal)}` : 'Native Host 未连接');
      if (ctrl.metaEls.disk) runtimeSetText(ctrl.metaEls.disk, has ? `${fmtBytes(d.diskFree)} 可用 / ${fmtBytes(d.diskTotal)}` : 'Native Host 未连接');
    } else {
      const rows = runtimeSeries(d, w, ctrl.hist);
      for (const row of rows) runtimeSetTween(ctrl, row.key, Number(row.value) || 0, now, snap);
    }
    runtimeApplyFoot(ctrl);
    if (snap) runtimePaintNumbers(ctrl, now);
  }

  function runtimeRebuildGeometry(ctrl) {
    const hist = ctrl.hist;
    const geomEnd = ctrl.geomEnd;
    for (const s of ctrl.series) {
      const max = s.isFps ? Math.max(30, ctrl.fpsShown || 60) : 100;
      const geo = runtimeSeriesGeometry(hist, {
        key: s.key, max, w: s.w, h: s.h, padY: s.padY,
        spanMs: ctrl.spanMs, intervalMs: ctrl.intervalMs,
      }, geomEnd);
      if (s.lineEl) s.lineEl.setAttribute('d', geo.line);
      if (s.fillEl) s.fillEl.setAttribute('d', geo.fill);
    }
    ctrl.geomDirty = false;
  }

  function runtimePaint(ctrl, now) {
    const hist = ctrl.hist;
    if (!hist.length) return;
    if (ctrl.mode === 'bars') {
      runtimePaintNumbers(ctrl, now);
      return;
    }
    const end = runtimeWindowEndMs(ctrl.w, hist, runtimeClockNow());
    const latest = hist[hist.length - 1].t;
    // 新采样到来才把几何重新锚定到最新采样；两次采样之间只平移已绘制的曲线。
    if (latest !== ctrl.geomEnd) {
      ctrl.geomEnd = latest;
      ctrl.geomDirty = true;
    }
    if (ctrl.hasFps) {
      const target = runtimeFpsTarget(hist, end, ctrl.spanMs);
      let st = runtimeScaleStates.get(ctrl.key);
      if (!st) {
        st = { shown: ctrl.fpsShown || target, from: ctrl.fpsShown || target, to: ctrl.fpsShown || target, t0: now };
        runtimeScaleStates.set(ctrl.key, st);
      }
      if (st.to !== target) {
        st.from = st.shown;
        st.to = target;
        st.t0 = now;
      }
      const p = clamp((now - st.t0) / RUNTIME_RESCALE_MS, 0, 1);
      const next = p >= 1 ? st.to : st.from * Math.pow(st.to / st.from, 1 - Math.pow(1 - p, 3));
      st.shown = next;
      if (Math.abs(next - ctrl.fpsShown) > 1e-3) {
        ctrl.fpsShown = next;
        ctrl.geomDirty = true;
      }
    }
    if (ctrl.geomDirty) runtimeRebuildGeometry(ctrl);
    const txFor = (w) => runtimeCoord(((ctrl.geomEnd - end) / ctrl.spanMs) * w);
    for (const s of ctrl.series) {
      if (s.plotEl) s.plotEl.setAttribute('transform', `translate(${txFor(s.w)},0)`);
    }
    runtimePaintNumbers(ctrl, now);
  }

  function createRuntimeController(body, root, w, data) {
    const key = String(w?.id || 'runtime');
    const hist = runtimeHistories.get(key) || [];
    const mode = root.dataset.runtimeMode || 'bars';
    const ctrl = {
      key, body, root, w, data, hist, mode,
      intervalMs: runtimeIntervalMs(w),
      spanMs: runtimeSpanMs(w),
      sig: runtimeViewSignature(w, data),
      series: [], valEls: {}, barViews: {}, metaEls: {}, tweens: new Map(),
      raf: 0, disposed: false, geomEnd: 0, geomDirty: true,
      fpsShown: 60, hasFps: false,
      autoPauseOff: null, visibilityHandler: null,
    };

    root.querySelectorAll('[data-runtime-val]').forEach((el) => {
      if (el.dataset.runtimeVal) ctrl.valEls[el.dataset.runtimeVal] = el;
    });
    if (mode === 'bars') {
      root.querySelectorAll('[data-runtime-bar]').forEach((el) => {
        if (el.dataset.runtimeBar) ctrl.barViews[el.dataset.runtimeBar] = el;
      });
      root.querySelectorAll('[data-runtime-meta]').forEach((el) => {
        if (el.dataset.runtimeMeta) ctrl.metaEls[el.dataset.runtimeMeta] = el;
      });
    } else {
      const rows = runtimeSeries(data, w, hist);
      const mixed = mode === 'mixed';
      const plot = mixed ? root.querySelector('[data-runtime-plot]') : null;
      ctrl.series = rows.map((row) => {
        const cell = mixed ? null : root.querySelector(`[data-runtime-series="${row.key}"]`);
        return {
          key: row.key,
          isFps: row.key === 'fps',
          w: mixed ? RUNTIME_MIXED_W : RUNTIME_SPARK_W,
          h: mixed ? RUNTIME_MIXED_H : RUNTIME_SPARK_H,
          padY: mixed ? RUNTIME_MIXED_PAD_Y : RUNTIME_SPARK_PAD_Y,
          plotEl: mixed ? plot : (cell ? cell.querySelector('[data-runtime-plot]') : null),
          lineEl: mixed ? root.querySelector(`[data-runtime-line="${row.key}"]`) : (cell ? cell.querySelector('.spark-line') : null),
          fillEl: mixed ? root.querySelector(`[data-runtime-fill="${row.key}"]`) : (cell ? cell.querySelector('.spark-area') : null),
        };
      });
      const fpsRow = rows.find((row) => row.key === 'fps');
      ctrl.hasFps = Boolean(fpsRow);
      if (ctrl.hasFps) {
        let st = runtimeScaleStates.get(key);
        if (!st) {
          st = { shown: fpsRow.max, from: fpsRow.max, to: fpsRow.max, t0: performance.now() };
          runtimeScaleStates.set(key, st);
        }
        ctrl.fpsShown = st.shown;
      }
      ctrl.geomEnd = hist.length ? hist[hist.length - 1].t : 0;
    }

    const scheduleFrame = () => {
      if (ctrl.disposed || ctrl.raf) return;
      ctrl.raf = requestAnimationFrame(tick);
    };

    const tick = () => {
      ctrl.raf = 0;
      if (ctrl.disposed) return;
      if (!body.isConnected || !root.isConnected || !body.contains(root)) {
        ctrl.dispose();
        return;
      }
      if (autoPaused) return;
      runtimePaint(ctrl, performance.now());
      scheduleFrame();
    };

    ctrl.dispose = () => {
      if (ctrl.disposed) return;
      ctrl.disposed = true;
      if (ctrl.raf) {
        cancelAnimationFrame(ctrl.raf);
        ctrl.raf = 0;
      }
      if (ctrl.autoPauseOff) {
        ctrl.autoPauseOff();
        ctrl.autoPauseOff = null;
      }
      if (ctrl.visibilityHandler) {
        document.removeEventListener('visibilitychange', ctrl.visibilityHandler);
        ctrl.visibilityHandler = null;
      }
      if (body.__runtimeCtrl === ctrl) body.__runtimeCtrl = null;
    };

    ctrl.start = () => {
      runtimeApplyData(ctrl, data, true);
      ctrl.autoPauseOff = subscribeAutoPause((paused) => {
        if (ctrl.disposed || paused) return;
        ctrl.geomDirty = true;
        scheduleFrame();
      });
      ctrl.visibilityHandler = () => { if (!document.hidden && !autoPaused) scheduleFrame(); };
      document.addEventListener('visibilitychange', ctrl.visibilityHandler);
      scheduleFrame();
    };

    return ctrl;
  }

  function disposeRuntimeWidget(body) {
    const ctrl = body && body.__runtimeCtrl;
    if (!ctrl) return;
    body.__runtimeCtrl = null;
    ctrl.dispose();
  }

  function updateRuntimeWidget(body, w, data) {
    const ctrl = body && body.__runtimeCtrl;
    if (!ctrl || ctrl.disposed) return false;
    if (!body.contains(ctrl.root)) return false;
    const has = Boolean(data && data.supported);
    recordRuntimeSample(w, data, has);
    if (runtimeViewSignature(w, data) !== ctrl.sig) return false;
    runtimeApplyData(ctrl, data);
    return true;
  }

  function mountRuntimeWidget(body, w, data) {
    disposeRuntimeWidget(body);
    const root = body.querySelector('[data-runtime-root]');
    if (!root) return;
    const ctrl = createRuntimeController(body, root, w, data);
    body.__runtimeCtrl = ctrl;
    ctrl.start();
  }

  // =========================================================
  // 播放器（插件 view: audio）
  // =========================================================
  const players = new Map(); // cardId -> { tracks, index, audio, el, bound }
  let dockEl = null;
  let dockKey = '';
  let lyricInst = null;
  let lyricSeq = 0;
  let ncmPoll = null;

  function fmtClock(sec) {
    const s = Math.max(0, Math.floor(Number(sec) || 0));
    return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
  }

  function renderAudio(d) {
    const tracks = (Array.isArray(d?.tracks) ? d.tracks : []).filter((t) => t && t.url);
    if (!tracks.length) {
      const why = d?.hint ? `：${esc(d.hint)}` : ' 在设置里填歌单链接或 ID';
      return `<div class="empty">没有可播放的曲目${why}</div>`;
    }
    const first = tracks[0];
    const list = `
      <ol class="pl-list" data-pl-list${d.list === false ? ' hidden' : ''}>
        ${tracks.map((t, i) => `
          <li class="pl-track${i === 0 ? ' active' : ''}" data-pl-track="${i}" role="button" tabindex="0"
              data-url="${esc(t.url)}" data-name="${esc(t.name || '')}"
              data-artist="${esc(t.artist || '')}" data-cover="${esc(t.cover || '')}"
              data-lrc="${esc(t.lrc || '')}" data-tlrc="${esc(t.tlrc || '')}">
            <span class="pl-idx">${i + 1}</span>
            <span class="pl-name-cell" title="${esc(t.name || '未知曲目')}">${esc(shortText(t.name || '未知曲目', 28))}</span>
            <span class="pl-artist-cell" title="${esc(t.artist || '')}">${esc(shortText(t.artist || '', 20))}</span>
          </li>`).join('')}
      </ol>`;
    const art = first.cover
      ? `<img data-pl-cover src="${esc(first.cover)}" alt="" loading="lazy" referrerpolicy="no-referrer">`
      : `<span class="pl-art-ph" data-pl-ph aria-hidden="true">${icon('music')}</span>`;
    return `
      <div class="player" data-player>
        <div class="pl-art">${art}</div>
        <div class="pl-main">
          <div class="pl-top">
            <div class="pl-now">
              <div class="pl-name" data-pl-name title="${esc(first.name || '未知曲目')}">${esc(shortText(first.name || '未知曲目', 34))}</div>
              <div class="pl-artist" data-pl-artist title="${esc(first.artist || '')}">${esc(shortText(first.artist || '', 24))}</div>
            </div>
            <div class="pl-ctrl">
              <button type="button" class="pl-btn" data-pl-prev title="上一首" aria-label="上一首">${icon('prev')}</button>
              <button type="button" class="pl-btn play" data-pl-toggle title="播放" aria-label="播放">${icon('play')}</button>
              <button type="button" class="pl-btn" data-pl-next title="下一首" aria-label="下一首">${icon('next')}</button>
            </div>
          </div>
          <div class="pl-bar" data-pl-seek><i data-pl-fill></i></div>
          <div class="pl-times"><span data-pl-cur>00:00</span><span data-pl-dur>00:00</span></div>
          ${list}
          ${d.hint ? `<div class="pl-hint">${esc(d.hint)}</div>` : ''}
        </div>
      </div>`;
  }

  // ---------- 底部播放条 / 歌词 ----------
  function ensureDock() {
    if (dockEl) return dockEl;
    const el = document.createElement('div');
    el.id = 'playerDock';
    el.className = 'player-dock';
    el.hidden = true;
    el.innerHTML = `
      <section class="pd-lyrics" data-pd-lyrics hidden>
        <div class="pd-lyrics-bg" data-pd-bg></div>
        <div class="pd-lyrics-top">
          <div class="pd-lyrics-now">
            <img data-pd-lyrics-cover alt="" referrerpolicy="no-referrer">
            <div><strong data-pd-lyrics-title>—</strong><span data-pd-lyrics-artist></span></div>
          </div>
          <button type="button" class="pd-lyrics-mode" data-pd-lyrics-mode title="切换歌词显示" aria-label="切换到右侧全屏歌词" aria-pressed="false">右侧全屏</button>
          <button type="button" class="pd-close" data-pd-lyrics-close title="收起歌词" aria-label="收起歌词">${icon('close')}</button>
        </div>
        <div class="pd-lyrics-scroll" data-pd-lyrics-box></div>
        <div class="pd-lyrics-empty" data-pd-lyrics-empty hidden></div>
      </section>
      <div class="pd-bar">
        <button type="button" class="pd-art" data-pd-art title="展开歌词" aria-label="展开歌词">
          <span class="pd-art-fallback" data-pd-fallback>${icon('music')}</span>
          <img data-pd-cover alt="" loading="lazy" referrerpolicy="no-referrer">
        </button>
        <div class="pd-meta">
          <div class="pd-title" data-pd-title>—</div>
          <div class="pd-artist" data-pd-artist></div>
        </div>
        <div class="pd-mid">
          <div class="pd-controls">
            <button type="button" class="pd-ico" data-pd-prev title="上一首" aria-label="上一首">${icon('prev')}</button>
            <button type="button" class="pd-play" data-pd-toggle title="播放" aria-label="播放">${icon('play')}</button>
            <button type="button" class="pd-ico" data-pd-next title="下一首" aria-label="下一首">${icon('next')}</button>
          </div>
          <div class="pd-line">
            <span data-pd-cur>00:00</span>
            <div class="pd-seek" data-pd-seek><i data-pd-fill></i></div>
            <span data-pd-dur>--:--</span>
          </div>
        </div>
        <div class="pd-tools">
          <button type="button" class="pd-text" data-pd-lyrics-toggle>词</button>
          <button type="button" class="pd-close" data-pd-close title="收起播放条" aria-label="收起播放条">${icon('close')}</button>
        </div>
      </div>`;
    document.body.appendChild(el);
    dockEl = el;
    bindDockUi();
    return el;
  }

  function activateDock(st) {
    if (!st || !st.key) return;
    ensureDock();
    if (dockKey && dockKey !== st.key) {
      const old = dockEl._st;
      const oldCard = old && old.el && old.el.closest('.card');
      if (oldCard) oldCard.classList.remove('music-dock-source');
    }
    dockKey = st.key;
    dockEl._st = st;
    dockEl.hidden = false;
    document.body.classList.add('has-dock');
    const card = st.el && st.el.closest('.card');
    if (card) card.classList.add('music-dock-source');
    syncDock(st);
  }

  function registerDock(st) {
    ensureDock();
    if (!dockKey || dockKey === st.key) activateDock(st);
  }

  function dropDock(st) {
    if (!dockEl || (st && dockEl._st !== st)) return;
    const oldCard = st && st.el && st.el.closest('.card');
    if (oldCard) oldCard.classList.remove('music-dock-source');
    dockEl.hidden = true;
    dockEl._st = null;
    dockKey = '';
    document.body.classList.remove('has-dock');
    document.body.classList.remove('lyrics-full');
    toggleDockLyrics(false);
  }

  function bindDockUi() {
    if (!dockEl || dockEl.dataset.bound) return;
    dockEl.dataset.bound = '1';
    const st = () => dockEl && dockEl._st;
    const q = (sel) => dockEl && dockEl.querySelector(sel);
    q('[data-pd-toggle]').onclick = () => { const s = st(); if (s) togglePlayer(s); };
    q('[data-pd-prev]').onclick = () => { const s = st(); if (s) loadTrack(s, s.index - 1, true); };
    q('[data-pd-next]').onclick = () => { const s = st(); if (s) loadTrack(s, s.index + 1, true); };
    q('[data-pd-art]').onclick = () => toggleDockLyrics();
    q('[data-pd-lyrics-toggle]').onclick = () => toggleDockLyrics();
    q('[data-pd-lyrics-mode]').onclick = () => toggleDockLyricsMode();
    q('[data-pd-lyrics-close]').onclick = () => toggleDockLyrics(false);
    q('[data-pd-close]').onclick = () => dropDock(st());
    const seek = q('[data-pd-seek]');
    if (seek) bindSeekBar(seek, st);
  }

  function syncDock(st) {
    if (!dockEl || dockEl._st !== st || dockEl.hidden) return;
    const t = st.tracks[st.index] || st.tracks[0] || {};
    const cover = dockEl.querySelector('[data-pd-cover]');
    const fallback = dockEl.querySelector('[data-pd-fallback]');
    if (cover) {
      if (t.cover) { cover.src = t.cover; cover.style.display = 'block'; }
      else { cover.removeAttribute('src'); cover.style.display = 'none'; }
    }
    if (fallback) fallback.style.display = t.cover ? 'none' : 'grid';
    const title = dockEl.querySelector('[data-pd-title]');
    const artist = dockEl.querySelector('[data-pd-artist]');
    const btn = dockEl.querySelector('[data-pd-toggle]');
    if (title) {
      title.textContent = shortText(t.name || '未知曲目', 34);
      title.title = t.name || '未知曲目';
    }
    if (artist) {
      artist.textContent = shortText(t.artist || '', 24);
      artist.title = t.artist || '';
    }
    if (btn) {
      const playing = !st.audio.paused;
      btn.innerHTML = playPauseIcon(playing);
      btn.title = playing ? '暂停' : '播放';
    }
    const bg = dockEl.querySelector('[data-pd-bg]');
    if (bg) bg.style.backgroundImage = t.cover ? `url(${JSON.stringify(t.cover)})` : '';
    const lcover = dockEl.querySelector('[data-pd-lyrics-cover]');
    if (lcover) {
      if (t.cover) { lcover.src = t.cover; lcover.style.display = 'block'; }
      else { lcover.removeAttribute('src'); lcover.style.display = 'none'; }
    }
    const ltitle = dockEl.querySelector('[data-pd-lyrics-title]');
    const lartist = dockEl.querySelector('[data-pd-lyrics-artist]');
    if (ltitle) {
      ltitle.textContent = shortText(t.name || '未知曲目', 34);
      ltitle.title = t.name || '未知曲目';
    }
    if (lartist) {
      lartist.textContent = shortText(t.artist || '', 24);
      lartist.title = t.artist || '';
    }
    const lbtn = dockEl.querySelector('[data-pd-lyrics-toggle]');
    const lyrics = dockEl.querySelector('[data-pd-lyrics]');
    if (lbtn && lyrics) lbtn.classList.toggle('active', !lyrics.hidden);
    syncDockProgress(st);
  }

  function syncDockProgress(st) {
    if (!dockEl || dockEl._st !== st || dockEl.hidden) return;
    const dur = audioDurationOf(st);
    const cur = playerLyricPosition(st);
    const fill = dockEl.querySelector('[data-pd-fill]');
    const curEl = dockEl.querySelector('[data-pd-cur]');
    const durEl = dockEl.querySelector('[data-pd-dur]');
    if (fill) fill.style.width = `${dur ? Math.min(100, (cur / dur) * 100) : 0}%`;
    if (curEl) curEl.textContent = fmtClock(cur);
    if (durEl) durEl.textContent = dur ? fmtClock(dur) : '--:--';
  }

  function audioDurationOf(st) {
    if (!st || !st.audio) return 0;
    const d = Number(st.audio.duration);
    if (Number.isFinite(d) && d > 0) return d;
    // 远程音频在 CEF 里有时 duration 一直是 Infinity/NaN；从 seekable
    // 区间取一个可用终点，至少让进度条和拖动可用。
    try {
      const s = st.audio.seekable;
      if (s && s.length) {
        const end = Number(s.end(s.length - 1));
        if (Number.isFinite(end) && end > 0 && end < 86400) return end;
      }
    } catch (_) { /* ignore */ }
    return 0;
  }

  function seekAudioTo(st, seconds) {
    if (!st || !st.audio) return false;
    const dur = audioDurationOf(st);
    if (!dur) return false;
    const next = clamp(Number(seconds) || 0, 0, Math.max(0, dur - 0.05));
    // 远程音频在 CEF 里 currentTime 可能过一会儿才真正跳到目标；歌词和
    // 进度条先按目标时间走，并保留 8 秒守卫，避免回跳到旧行。
    st.lyricSeek = { seconds: next, at: performance.now(), until: performance.now() + 8000 };
    try { st.audio.currentTime = next; } catch (_) { return false; }
    syncProgress(st);
    // 不等 seeking/seeked：CEF 远程音频可能不派发这些事件，主动让歌词
    // 实例按新的 currentTime 重新定位。
    requestAnimationFrame(() => {
      syncProgress(st);
      if (lyricInst) {
        try { lyricInst.refresh(); } catch (_) { /* ignore */ }
      }
    });
    return true;
  }

  // 拖动过程中只更新“预览位置”，不要每个 pointermove 都去改远程音频
  // currentTime——那会把 CEF/远程音频的 seek 队列打满，松手后要等很久
  // 才追到目标。真正的 seek 只在 pointerup/click 提交一次。
  function previewAudioSeek(st, seconds) {
    if (!st) return false;
    const dur = audioDurationOf(st);
    if (!dur) return false;
    const next = clamp(Number(seconds) || 0, 0, Math.max(0, dur - 0.05));
    st.lyricSeek = { seconds: next, at: performance.now(), until: performance.now() + 8000 };
    syncProgress(st);
    if (lyricInst) {
      try { lyricInst.refresh(); } catch (_) { /* ignore */ }
    }
    return true;
  }

  function bindSeekBar(el, stRef) {
    if (!el || el.dataset.seekBound === '1') return;
    const getSt = () => (typeof stRef === 'function' ? stRef() : stRef);
    el.dataset.seekBound = '1';
    el.style.touchAction = 'none';
    let dragging = false;
    let pointerId = null;
    let lastPointer = 0;
    const apply = (clientX, commit) => {
      const st = getSt();
      if (!st) return;
      const rect = el.getBoundingClientRect();
      if (!rect.width) return;
      const ratio = clamp((clientX - rect.left) / rect.width, 0, 1);
      const dur = audioDurationOf(st);
      if (!dur) return;
      const seconds = ratio * dur;
      if (commit) seekAudioTo(st, seconds);
      else previewAudioSeek(st, seconds);
    };
    const move = (event) => {
      if (!dragging) return;
      if (pointerId !== null && event.pointerId !== undefined && event.pointerId !== pointerId) return;
      apply(event.clientX, false);
      if (event.cancelable) event.preventDefault();
    };
    function cleanup() {
      document.removeEventListener('pointermove', move, true);
      document.removeEventListener('pointerup', finish, true);
      document.removeEventListener('pointercancel', cancel, true);
      document.removeEventListener('mousemove', move, true);
      document.removeEventListener('mouseup', finish, true);
    }
    function finish(event, commit = true) {
      if (!dragging) return;
      if (pointerId !== null && event.pointerId !== undefined && event.pointerId !== pointerId) return;
      const id = pointerId;
      dragging = false;
      pointerId = null;
      cleanup();
      if (id !== null) {
        try { el.releasePointerCapture(id); } catch (_) { /* ignore */ }
      }
      if (commit) apply(event.clientX, true);
      lastPointer = Date.now();
    }
    function cancel(event) {
      finish(event, false);
    }
    const begin = (event, usePointer) => {
      if (dragging) return;
      if (event.button !== undefined && event.button !== 0) return;
      dragging = true;
      pointerId = usePointer ? event.pointerId : null;
      lastPointer = Date.now();
      if (usePointer) {
        try { el.setPointerCapture(event.pointerId); } catch (_) { /* ignore */ }
      }
      apply(event.clientX, false);
      if (event.cancelable) event.preventDefault();
      event.stopPropagation();
      if (usePointer) {
        document.addEventListener('pointermove', move, { passive: false, capture: true });
        document.addEventListener('pointerup', finish, { passive: false, capture: true });
        document.addEventListener('pointercancel', cancel, { passive: false, capture: true });
      } else {
        document.addEventListener('mousemove', move, { passive: false, capture: true });
        document.addEventListener('mouseup', finish, { passive: false, capture: true });
      }
    };
    // PointerEvent 正常时 mousedown 会被 dragging 挡住；旧 CEF 只派发
    // mouse 事件时仍能靠下面这条路径拖动。
    el.addEventListener('pointerdown', (event) => begin(event, true));
    el.addEventListener('mousedown', (event) => begin(event, false));
    el.addEventListener('click', (event) => {
      // 旧 CEF 可能只有 click；pointerdown 已经处理时用时间戳跳过重复跳转。
      if (Date.now() - lastPointer > 450) apply(event.clientX, true);
    });
  }

  function startProgressLoop(st) {
    if (!st || st.progressRaf || autoPaused) return;
    const tick = () => {
      st.progressRaf = 0;
      if (!st.audio || st.audio.paused || autoPaused) return;
      syncProgress(st);
      st.progressRaf = requestAnimationFrame(tick);
    };
    st.progressRaf = requestAnimationFrame(tick);
  }

  function refreshDockLyricsLayout() {
    const run = () => {
      if (lyricInst && typeof lyricInst.refresh === 'function') {
        try { lyricInst.refresh(); } catch (_) { /* ignore */ }
      }
    };
    requestAnimationFrame(run);
    setTimeout(run, 260);
  }

  function setDockLyricsMode(mode) {
    if (!dockEl) return;
    const panel = dockEl.querySelector('[data-pd-lyrics]');
    if (!panel) return;
    const full = mode === 'full';
    panel.classList.toggle('full', full);
    document.body.classList.toggle('lyrics-full', full && !panel.hidden);
    const btn = dockEl.querySelector('[data-pd-lyrics-mode]');
    if (btn) {
      btn.textContent = full ? '小窗' : '右侧全屏';
      btn.title = full ? '切换到小窗歌词' : '切换到全屏歌词';
      btn.setAttribute('aria-label', btn.title);
      btn.setAttribute('aria-pressed', full ? 'true' : 'false');
    }
    // 尺寸变化后重新按当前播放位置居中；只切 class 不会触发歌词实例重算
    refreshDockLyricsLayout();
  }

  function toggleDockLyricsMode() {
    if (!dockEl) return;
    const panel = dockEl.querySelector('[data-pd-lyrics]');
    if (!panel || panel.hidden) return;
    setDockLyricsMode(panel.classList.contains('full') ? 'small' : 'full');
  }

  function toggleDockLyrics(force) {
    if (!dockEl) return;
    const box = dockEl.querySelector('[data-pd-lyrics]');
    if (!box) return;
    const open = force === undefined ? box.hidden : !!force;
    box.hidden = !open;
    if (open) setDockLyricsMode(box.classList.contains('full') ? 'full' : 'small');
    else document.body.classList.remove('lyrics-full');
    const btn = dockEl.querySelector('[data-pd-lyrics-toggle]');
    if (btn) btn.classList.toggle('active', open);
    if (open) renderDockLyrics(dockEl._st);
    else {
      lyricSeq += 1;
      if (lyricInst) { try { lyricInst.pause(); } catch (_) { /* ignore */ } lyricInst = null; }
    }
    if (open) refreshDockLyricsLayout();
  }

  const LRC_CREDIT_LABELS = new Set([
    '演唱', '作词', '作曲', '原唱', '音乐总监', '音响总监', '音乐设计', '制作人', '改编编曲', '编曲',
    '混音', '母带', '录音', '和音', '和声', '吉他', '贝斯', '鼓', '键盘', '手碟', 'PGM', '长号',
    '萨克斯', '小号', '弦乐', '中国鼓', 'Program', 'OP', 'SP', '监制', '出品', '发行', '统筹',
    '企划', '封面', '人声', '合声', '制作助理', '艺人统筹', '宣传', '文案', 'MV', '导演', '剪辑',
    '摄影', '美术', '造型', '化妆', '发型', '舞蹈', '编舞', '乐队队长',
  ]);

  function lrcCreditText(text) {
    const m = String(text || '').match(/^([^:：]{1,24})\s*[:：]/);
    if (!m) return false;
    const label = m[1].split(/[\/／]/)[0].trim().replace(/\d+$/, '');
    return LRC_CREDIT_LABELS.has(label);
  }

  function lrcTime(line) {
    const m = String(line || '').match(/\[(\d{1,2}):(\d{2})(?:[.:](\d{1,3}))?\]/);
    if (!m) return null;
    const frac = m[3] ? Number(`0.${m[3].padEnd(3, '0').slice(0, 3)}`) : 0;
    return Number(m[1]) * 60 + Number(m[2]) + frac;
  }

  function cleanLrc(raw) {
    const lines = String(raw || '').replace(/\r/g, '').split('\n');
    const kept = [];
    for (const line of lines) {
      const m = line.match(/^((?:\[[^\]]+\])+)\s*(.*)$/);
      if (m && lrcCreditText(m[2])) continue;
      if (line.trim()) kept.push(line.trimEnd());
    }
    if (!kept.length) return raw;
    const first = kept.map(lrcTime).find((v) => v != null);
    if (first != null && first > 0.5 && !/纯音乐/.test(kept.join('\n'))) {
      kept.unshift('[00:00.00]前奏');
    }
    return kept.join('\n');
  }

  function parseLrcEntries(raw) {
    const out = [];
    for (const line of String(raw || '').replace(/\r/g, '').split('\n')) {
      const m = line.match(/^((?:\[[^\]]+\])+)\s*(.*)$/);
      if (!m) continue;
      const text = m[2].trim();
      if (!text) continue;
      const times = [...m[1].matchAll(/\[(\d{1,2}):(\d{2})(?:[.:](\d{1,3}))?\]/g)]
        .map((x) => Number(x[1]) * 60 + Number(x[2]) + (x[3] ? Number(`0.${x[3].padEnd(3, '0').slice(0, 3)}`) : 0));
      for (const time of times) out.push({ time, text });
    }
    return out;
  }

  function buildBilingualLines(lrc, tlrc) {
    const originals = parseLrcEntries(lrc).filter((e) => !lrcCreditText(e.text) && !/纯音乐/.test(e.text));
    const translations = parseLrcEntries(tlrc).filter((e) => !lrcCreditText(e.text) && !/纯音乐/.test(e.text));
    if (!originals.length || !translations.length) return [];
    return originals.map((o) => {
      let best = null;
      let diff = 1.2;
      for (const t of translations) {
        const d = Math.abs(t.time - o.time);
        if (d <= diff) { diff = d; best = t; }
      }
      return {
        time: o.time,
        text: o.text,
        trans: best && best.text !== o.text ? best.text : '',
      };
    });
  }

  // 纯音乐判定：标题/歌手关键词优先，其次插件返回的 instrumental 标记。
  const INSTRUMENTAL_RE = /(纯音乐|纯享|伴奏|演奏版|钢琴版|吉他版|八音盒|轻音乐|白噪音|雨声|助眠|冥想|instrumental|inst\.?\b|off\s*vocal|karaoke|backing\s*track|\bbgm\b|music\s*box|piano\s*(version|cover)|lofi|lo-fi|ambient)/i;
  function looksInstrumental(title, artist) {
    return INSTRUMENTAL_RE.test(`${title || ''} ${artist || ''}`);
  }

  function lyricIndexAt(lines, current) {
    let lo = 0;
    let hi = lines.length - 1;
    let idx = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (lines[mid].time <= current + 0.05) {
        idx = mid;
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }
    return idx;
  }

  // 统一歌词同步：不依赖 Lyrica 的 play/seeked 启动时机 也不使用 10ms/120ms
  // 定时器 播放时用 10fps 的 rAF 检查行号 暂停时只靠 timeupdate/seeked
  // 全屏切换/窗口缩放会改变可视高度 必须重新居中 否则行号变了但滚动位置还是旧的
  function playerLyricPosition(st) {
    const hint = st && st.lyricSeek;
    const audio = st && st.audio;
    const actual = Math.max(0, Number(audio?.currentTime) || 0);
    if (!hint) return actual;
    const target = Math.max(0, Number(hint.seconds) || 0);
    const now = performance.now();
    const close = Math.abs(actual - target) < 1.2;
    const expired = now >= Number(hint.until || hint.at + 1600);
    if (close || expired) {
      st.lyricSeek = null;
      return actual;
    }
    // 还没追上目标时，按目标时间 + 已过去的播放时间推进；暂停则停在目标。
    const age = Math.max(0, (now - Number(hint.at || now)) / 1000);
    return target + (audio && !audio.paused ? age : 0);
  }

  // 音节视觉宽度：中文一个字占一个字宽，拉丁字母算半个，避免英文长单词
  // 在进度里占掉半行。
  function lyricVisualWidth(text) {
    const value = String(text || '');
    let width = 0;
    for (let i = 0; i < value.length; i += 1) width += value.charCodeAt(i) < 0x2e80 ? 0.5 : 1;
    return width;
  }

  // 逐字进度：只在有真实音节时间轴时返回 0~1，否则 null（整行常亮，不猜）
  function lyricWordProgress(words, position, fallbackStart) {
    if (!Array.isArray(words) || !words.length) return null;
    const norm = [];
    for (const w of words) {
      const start = Array.isArray(w) ? Number(w[0]) : Number(w && w.start);
      const end = Array.isArray(w) ? Number(w[1]) : Number(w && w.end);
      const text = String(Array.isArray(w) ? w[2] : (w && w.text) || '');
      if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start || !text) continue;
      norm.push({ start, end, text, width: lyricVisualWidth(text) });
    }
    if (!norm.length) return null;
    const total = norm.reduce((sum, w) => sum + w.width, 0);
    if (total <= 0) return null;
    if (position <= norm[0].start) return 0;
    if (position >= norm[norm.length - 1].end) return 1;
    let sung = 0;
    for (const w of norm) {
      if (position >= w.end) { sung += w.width; continue; }
      if (position > w.start) sung += w.width * (position - w.start) / Math.max(0.001, w.end - w.start);
      // 落在音节之间的空档（拖音/换气）：停在上一个字唱完的位置，不往前猜
      break;
    }
    return Math.min(1, Math.max(0, sung / total));
  }

  function renderDockLyricLines(box, rawLines, st) {
    const lines = rawLines.slice().sort((a, b) => a.time - b.time);
    const bilingual = lines.some((line) => line.trans);
    box.classList.toggle('bilingual', bilingual);
    // 卡拉OK填充：每行自带一份 aria-hidden 的副本，用 clip-path 从左到右揭开，
    // 通过 --p（0~1）控制进度，主文本保持原样以便选择/朗读。
    box.innerHTML = lines.map((line, i) => `
      <div class="lyric" data-time="${line.time.toFixed(3)}" data-index="${i}">
        <span class="lyric-orig"><span class="lyric-base">${esc(line.text)}</span><span class="lyric-fill" aria-hidden="true">${esc(line.text)}</span></span>
        ${line.trans ? `<span class="lyric-trans">${esc(line.trans)}</span>` : ''}
      </div>`).join('');
    const nodes = [...box.querySelectorAll('.lyric')];
    let active = -2;
    let raf = 0;
    let disposed = false;
    let resizeObserver = null;
    // 播放位置：只用一个时钟。以 audio.currentTime 为锚点，用 rAF 的本地
    // 时间外推，避免“timeupdate 一跳一停”；真正的 seek 由 seeking/seeked
    // 递增 seekEpoch 通知，抖动造成的向后小位移一律不重锚。
    let posBase = 0;
    let posAt = 0;
    let seekEpoch = 0;
    let seenEpoch = 0;
    let lastDriveAt = 0;

    const advancePosition = () => {
      const audio = st.audio;
      const raw = Math.max(0, Number(audio.currentTime) || 0);
      const now = performance.now();
      if (audio.paused) {
        posBase = raw;
        posAt = now;
        seenEpoch = seekEpoch;
        return raw;
      }
      if (!posAt || seenEpoch !== seekEpoch) {
        posBase = raw;
        posAt = now;
        seenEpoch = seekEpoch;
        return raw;
      }
      const rate = Math.max(0.25, Math.min(4, Number(audio.playbackRate) || 1));
      const predicted = posBase + ((now - posAt) / 1000) * rate;
      const drift = raw - predicted;
      // 大幅跳变才是真的位置变化（seek 或缓冲后跳转），重锚。
      if (drift < -0.45 || drift > 0.8) {
        posBase = raw;
        posAt = now;
        return raw;
      }
      // 小抖动：按 12% 缓慢校正长期漂移，不跟着抖。
      posBase = predicted + drift * 0.12;
      posAt = now;
      return posBase;
    };

    const paintProgress = (idx, current) => {
      for (let i = 0; i < nodes.length; i += 1) {
        if (i !== idx) continue;
        const start = lines[i].time;
        const words = lines[i].words;
        let p = 1;
        if (Array.isArray(words) && words.length) {
          p = lyricWordProgress(words, current);
          if (p === null) p = 1;
        }
        nodes[i].style.setProperty('--p', p.toFixed(4));
      }
    };

    // 滚动用 rAF 补间而不是原生 smooth：原生滚动在快速连续换行时会被新目标
    // 打断并“弹”一下，这里允许中途改目标，速度连续，看起来就是一路滑下去。
    let glideRaf = 0;
    let glideFrom = 0;
    let glideTo = 0;
    let glideStart = 0;
    const GLIDE_MS = 460;
    const glideStep = () => {
      const t = Math.min(1, (performance.now() - glideStart) / GLIDE_MS);
      const eased = t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
      box.scrollTop = glideFrom + (glideTo - glideFrom) * eased;
      if (t < 1) {
        glideRaf = requestAnimationFrame(glideStep);
      } else {
        glideRaf = 0;
        box.scrollTop = glideTo;
      }
    };
    const glideToTop = (top) => {
      const max = Math.max(0, box.scrollHeight - box.clientHeight);
      const target = Math.max(0, Math.min(max, top));
      if (Math.abs(target - box.scrollTop) < 0.5) return;
      glideFrom = box.scrollTop;
      glideTo = target;
      glideStart = performance.now();
      if (!glideRaf) glideRaf = requestAnimationFrame(glideStep);
    };

    const scrollToActive = (forceScroll = false) => {
      if (disposed) return;
      const current = advancePosition();
      let idx = lyricIndexAt(lines, current);
      // 滞回：进入下一行要真的越过起点 0.12s，退回上一行要早于起点 0.45s，
      // 在行边界附近来回抖时不切行。
      if (!forceScroll && active >= 0) {
        if (idx > active && current < lines[Math.min(active + 1, lines.length - 1)].time + 0.12) idx = active;
        else if (idx < active && current > lines[active].time - 0.45) idx = active;
        else if (idx > active + 1) idx = active + 1;
      }
      if (idx === active && !forceScroll) { paintProgress(active, current); return; }
      active = idx;
      nodes.forEach((node, i) => {
        node.classList.toggle('active', i === idx);
        node.classList.toggle('passed', i < idx);
        if (i !== idx) node.style.removeProperty('--p');
      });
      paintProgress(idx, current);
      const node = nodes[idx];
      if (!node) return;
      const top = Math.max(0, node.offsetTop - box.clientHeight / 2 + node.offsetHeight / 2);
      if (forceScroll) {
        if (glideRaf) cancelAnimationFrame(glideRaf);
        glideRaf = 0;
        box.scrollTop = top;
        return;
      }
      glideToTop(top);
    };

    const stopGlideAndLoop = () => {
      if (raf) cancelAnimationFrame(raf);
      raf = 0;
      if (glideRaf) cancelAnimationFrame(glideRaf);
      glideRaf = 0;
    };
    const tick = () => {
      raf = 0;
      if (autoPaused) return;
      const panel = box.closest('[data-pd-lyrics]');
      if (disposed || !box.isConnected || (panel && panel.hidden)) return;
      scrollToActive(false);
      if (!st.audio.paused) raf = requestAnimationFrame(tick);
    };
    const start = () => {
      if (disposed || raf || autoPaused) return;
      raf = requestAnimationFrame(tick);
    };
    const onTime = () => {
      if (autoPaused) return;
      const now = performance.now();
      if (now - lastDriveAt < 80) return;
      lastDriveAt = now;
      scrollToActive(false);
    };
    // 只有真正的 seek 才强制重定位；元数据/时长事件在流式音频里会反复触发，
    // 此时 currentTime 往往还停在旧值，强制重定位就会造成行号乱跳。
    const onSeek = () => { seekEpoch += 1; scrollToActive(true); };
    const onMeta = () => { seenEpoch = -1; };
    const onRate = () => { seenEpoch = -1; };
    const onPlay = () => { seekEpoch += 1; scrollToActive(true); start(); };
    const onPause = () => {
      if (raf) cancelAnimationFrame(raf);
      raf = 0;
      scrollToActive(true);
    };
    st.audio.addEventListener('timeupdate', onTime);
    st.audio.addEventListener('seeking', onSeek);
    st.audio.addEventListener('seeked', onSeek);
    st.audio.addEventListener('loadedmetadata', onMeta);
    st.audio.addEventListener('canplay', onMeta);
    st.audio.addEventListener('durationchange', onMeta);
    st.audio.addEventListener('ratechange', onRate);
    st.audio.addEventListener('play', onPlay);
    st.audio.addEventListener('playing', onPlay);
    st.audio.addEventListener('pause', onPause);
    nodes.forEach((node, i) => {
      node.onclick = () => {
        if (disposed) return;
        seekEpoch += 1;
        st.audio.currentTime = lines[i].time;
        scrollToActive(true);
      };
    });
    if (typeof ResizeObserver !== 'undefined') {
      resizeObserver = new ResizeObserver(() => scrollToActive(true));
      resizeObserver.observe(box);
    }
    const unsubscribePause = subscribeAutoPause((paused) => {
      if (disposed) return;
      if (paused) {
        stopGlideAndLoop();
        return;
      }
      scrollToActive(true);
      if (!st.audio.paused) start();
    });
    scrollToActive(true);
    start();
    const cleanup = () => {
      if (disposed) return;
      disposed = true;
      unsubscribePause();
      if (raf) cancelAnimationFrame(raf);
      raf = 0;
      if (glideRaf) cancelAnimationFrame(glideRaf);
      glideRaf = 0;
      if (resizeObserver) resizeObserver.disconnect();
      st.audio.removeEventListener('timeupdate', onTime);
      st.audio.removeEventListener('seeking', onSeek);
      st.audio.removeEventListener('seeked', onSeek);
      st.audio.removeEventListener('loadedmetadata', onMeta);
      st.audio.removeEventListener('canplay', onMeta);
      st.audio.removeEventListener('durationchange', onMeta);
      st.audio.removeEventListener('ratechange', onRate);
      st.audio.removeEventListener('play', onPlay);
      st.audio.removeEventListener('playing', onPlay);
      st.audio.removeEventListener('pause', onPause);
      nodes.forEach((node) => { node.onclick = null; });
    };
    lyricInst = { pause: cleanup, box, refresh: () => scrollToActive(true) };
  }

  async function fetchLyricText(url, kind) {
    const res = await fetch(url, { mode: 'cors', cache: 'no-store' });
    if (!res.ok) throw new Error(String(res.status));
    const raw = await res.text();
    if (!raw || raw.length > 600000) return '';
    const text = raw.trim();
    if (/^\s*\{/.test(text)) {
      try {
        const data = JSON.parse(text);
        if (Array.isArray(data)) return '';
        if (data?.nolyric || data?.uncollected) return '';
        const lyric = kind === 'tlrc'
          ? (data?.tlyric?.lyric || data?.tlyric || data?.trans)
          : (data?.lrc?.lyric || data?.lrc || data?.lyric || data?.data?.lyric);
        if (typeof lyric === 'string') return lyric;
        // Meting 的错误响应通常是 { code, msg }，不要把它当歌词显示。
        if (data?.code || data?.msg || data?.error) return '';
        return '';
      } catch (_) {
        return '';
      }
    }
    return raw;
  }

  async function renderDockLyrics(st) {
    if (!dockEl || !st || dockEl._st !== st) return;
    const oldBox = dockEl.querySelector('[data-pd-lyrics-box]');
    if (!oldBox) return;
    // 每次换一个干净的容器 避免上一首的歌词同步实例继续写入
    const box = oldBox.cloneNode(false);
    oldBox.replaceWith(box);
    if (lyricInst) { try { lyricInst.pause(); } catch (_) { /* ignore */ } }
    lyricInst = null;
    const empty = dockEl.querySelector('[data-pd-lyrics-empty]');
    if (empty) { empty.hidden = true; empty.textContent = '暂无歌词'; }
    const seq = ++lyricSeq;
    const t = st.tracks[st.index] || st.tracks[0] || {};
    let lrc = String(t.lrc || '').trim();
    let tlrc = String(t.tlrc || '').trim();
    if (!lrc && !t.lyricsTried && t.name && typeof window.OhmydeskLyricsLookup === 'function') {
      // 取词统一交给歌词插件：连接 nativeHost 时走多源聚合，没有时插件
      // 自己回退 LRCLIB；播放器只消费插件返回的 LRC 文本。
      if (empty) { empty.textContent = '正在匹配歌词…'; empty.hidden = false; }
      try {
        const hit = await window.OhmydeskLyricsLookup({
          title: t.name,
          artist: t.artist || '',
          duration: audioDurationOf(st),
        });
        if (seq !== lyricSeq) return;
        t.lyricsTried = true;
        const synced = hit && (hit.lrc || '');
        if (hit && hit.status === 'ready' && (synced || (Array.isArray(hit.lines) && hit.lines.length))) {
          t.lrc = synced || '';
          t.parsedLyrics = Array.isArray(hit.lines) && hit.lines.length ? hit.lines : null;
          t.lyricsSource = hit.source || '歌词插件';
          lrc = String(synced || '').trim();
          tlrc = '';
        } else if (hit && hit.instrumental) {
          t.lyricsInstrumental = true;
        }
      } catch (_) {
        if (seq === lyricSeq) {
          // 网络/nativeHost 临时不可用时不要永久标记“已尝试”，
          // 用户重新展开歌词时还能再匹配一次。
          t.lyricsTried = false;
          if (empty) { empty.textContent = '歌词服务未连接，收起后重试'; empty.hidden = false; }
        }
      }
    }
    if (!lrc && !(Array.isArray(t.parsedLyrics) && t.parsedLyrics.length)) {
      if (empty) {
        const instrumental = t.lyricsInstrumental || looksInstrumental(t.name, t.artist);
        empty.textContent = instrumental ? '纯音乐 · 请欣赏' : '暂无歌词';
        empty.hidden = false;
      }
      return;
    }
    if (/^https?:\/\//i.test(lrc)) {
      try {
        lrc = await fetchLyricText(lrc, 'lrc');
      } catch (_) {
        if (seq === lyricSeq && empty) { empty.textContent = '歌词加载失败'; empty.hidden = false; }
        return;
      }
    }
    if (seq !== lyricSeq) return;
    if (tlrc && /^https?:\/\//i.test(tlrc)) {
      try { tlrc = await fetchLyricText(tlrc, 'tlrc'); } catch (_) { tlrc = ''; }
      if (seq !== lyricSeq) return;
    }
    const panel = box.closest('[data-pd-lyrics]');
    if (panel && panel.hidden) return;
    lrc = cleanLrc(lrc);
    const structured = Array.isArray(t.parsedLyrics) && t.parsedLyrics.length
      ? t.parsedLyrics.map((line) => ({
          time: Math.max(0, Number(line && (line.start != null ? line.start : line.time)) || 0),
          text: String((line && (line.text || line.line)) || '').trim(),
          trans: String((line && (line.trans || line.translation)) || '').trim(),
          words: Array.isArray(line && line.words) && line.words.length ? line.words : null,
        })).filter((line) => line.text)
      : null;
    const entries = (structured || parseLrcEntries(lrc))
      .filter((entry) => !lrcCreditText(entry.text) && !/纯音乐/.test(entry.text));
    const looksLikeHtml = /<(?:!doctype|html|head|body|script|div|p|a|meta)\b/i.test(lrc);
    const absurdLines = entries.filter((entry) => entry.text.length > 180).length;
    if (!entries.length || looksLikeHtml || absurdLines > Math.max(3, entries.length * 0.2)) {
      // 接口返回 404 页面/搜索页/验证码/MSTC 文本时，绝不能把原文
      // 当歌词铺满歌词框；统一降级。
      box.textContent = '';
      if (empty) {
        const instrumental = t.lyricsInstrumental || /纯音乐|instrumental/i.test(lrc) || looksInstrumental(t.name, t.artist);
        empty.textContent = instrumental ? '纯音乐 · 请欣赏' : '暂无歌词';
        empty.hidden = false;
      }
      return;
    }
    if (empty) empty.hidden = true;
    const bilingualLines = tlrc ? buildBilingualLines(lrc, tlrc) : [];
    const lines = bilingualLines.some((line) => line.trans) ? bilingualLines : entries;
    // 双语行是另建的一批对象，逐字时间轴按时间戳贴回去，翻译和卡拉OK可以同时要
    if (structured) {
      const wordsByTime = new Map();
      structured.forEach((line) => { if (line.words) wordsByTime.set(line.time.toFixed(2), line.words); });
      lines.forEach((line) => { if (!line.words) line.words = wordsByTime.get(line.time.toFixed(2)) || null; });
    }
    renderDockLyricLines(box, lines, st);
  }

  function bindPlayers(root) {
    root.querySelectorAll('[data-player]').forEach((el) => {
      const card = el.closest('.card');
      const key = card?.dataset.id || 'player';
      const tracks = [...el.querySelectorAll('[data-pl-track]')].map((li) => ({
        url: li.dataset.url,
        name: li.dataset.name,
        artist: li.dataset.artist,
        cover: li.dataset.cover,
        lrc: li.dataset.lrc,
        tlrc: li.dataset.tlrc,
      }));
      if (!tracks.length) return;

      let st = players.get(key);
      const same = st && st.tracks.length === tracks.length && st.tracks.every((t, i) => t.url === tracks[i].url);
      if (!same) {
        if (st) st.audio.pause();
        st = { tracks, index: 0, audio: new Audio(), el: null, bound: false, playing: false };
        st.audio.preload = 'metadata';
        st.audio.volume = 0.85;
        players.set(key, st);
        loadTrack(st, 0, false);
      }
      st.key = key;
      st.el = el;
      bindPlayerUi(st, el);
      registerDock(st);
      syncPlayer(st);
    });
  }

  function loadTrack(st, index, autoplay) {
    if (!st.tracks.length) return;
    const i = ((index % st.tracks.length) + st.tracks.length) % st.tracks.length;
    st.index = i;
    const t = st.tracks[i];
    st.lyricSeek = null;
    st.audio.src = t.url;
    syncPlayer(st);
    syncProgress(st);
    if (dockEl && dockEl._st === st && !dockEl.querySelector('[data-pd-lyrics]').hidden) renderDockLyrics(st);
    if (autoplay) {
      st.audio.play().catch(() => showPlayerHint(st, '浏览器拦截了自动播放 点一下播放键'));
    }
  }

  function togglePlayer(st) {
    if (st.audio.paused) {
      if (!st.audio.src) loadTrack(st, st.index, false);
      st.audio.play().catch(() => showPlayerHint(st, '这个地址可能被版权或防盗链拦住了'));
    } else {
      st.audio.pause();
    }
  }

  function showPlayerHint(st, msg) {
    const box = st.el?.querySelector('[data-pl-artist]');
    if (box) box.textContent = msg;
  }

  function syncPlayer(st) {
    const el = st.el;
    if (!el || !st.tracks.length) return;
    const t = st.tracks[st.index] || st.tracks[0];
    const name = el.querySelector('[data-pl-name]');
    const artist = el.querySelector('[data-pl-artist]');
    const btn = el.querySelector('[data-pl-toggle]');
    if (name) {
      name.textContent = shortText(t.name || '未知曲目', 34);
      name.title = t.name || '未知曲目';
    }
    if (artist) {
      artist.textContent = shortText(t.artist || '', 24);
      artist.title = t.artist || '';
    }
    const art = el.querySelector('.pl-art');
    if (art && t.cover) {
      let img = art.querySelector('img');
      if (!img) {
        art.innerHTML = '<img data-pl-cover alt="" loading="lazy" referrerpolicy="no-referrer">';
        img = art.querySelector('img');
      }
      if (img.getAttribute('src') !== t.cover) img.src = t.cover;
    }
    if (btn) {
      const playing = !st.audio.paused;
      btn.innerHTML = playPauseIcon(playing);
      btn.title = playing ? '暂停' : '播放';
    }
    el.querySelectorAll('[data-pl-track]').forEach((li) => {
      li.classList.toggle('active', Number(li.dataset.plTrack) === st.index);
    });
    syncDock(st);
  }

  function syncProgress(st) {
    const el = st.el;
    if (!el) return;
    const dur = audioDurationOf(st);
    const cur = playerLyricPosition(st);
    const fill = el.querySelector('[data-pl-fill]');
    const curEl = el.querySelector('[data-pl-cur]');
    const durEl = el.querySelector('[data-pl-dur]');
    if (fill) fill.style.width = `${dur ? Math.min(100, (cur / dur) * 100) : 0}%`;
    if (curEl) curEl.textContent = fmtClock(cur);
    if (durEl) durEl.textContent = dur ? fmtClock(dur) : '--:--';
    syncDockProgress(st);
  }

  function bindPlayerUi(st, el) {
    const audio = st.audio;
    if (!st.bound) {
      audio.addEventListener('timeupdate', () => syncProgress(st));
      audio.addEventListener('loadedmetadata', () => { syncProgress(st); syncPlayer(st); startProgressLoop(st); });
      audio.addEventListener('durationchange', () => { syncProgress(st); startProgressLoop(st); });
      audio.addEventListener('seeking', () => {
        syncProgress(st);
        if (lyricInst) { try { lyricInst.refresh(); } catch (_) { /* ignore */ } }
      });
      audio.addEventListener('seeked', () => {
        syncProgress(st);
        if (lyricInst) { try { lyricInst.refresh(); } catch (_) { /* ignore */ } }
      });
      audio.addEventListener('play', () => { syncPlayer(st); startProgressLoop(st); });
      audio.addEventListener('playing', () => { syncPlayer(st); startProgressLoop(st); });
      audio.addEventListener('pause', () => syncPlayer(st));
      audio.addEventListener('ended', () => loadTrack(st, st.index + 1, true));
      audio.addEventListener('error', () => showPlayerHint(st, '音频加载失败 可能被版权或防盗链拦住'));
      st.bound = true;
      startProgressLoop(st);
    }
    const on = (sel, fn) => {
      const node = el.querySelector(sel);
      if (node) node.onclick = fn;
    };
    on('[data-pl-toggle]', () => { activateDock(st); togglePlayer(st); });
    on('[data-pl-prev]', () => { activateDock(st); loadTrack(st, st.index - 1, true); });
    on('[data-pl-next]', () => { activateDock(st); loadTrack(st, st.index + 1, true); });
    const seek = el.querySelector('[data-pl-seek]');
    if (seek) bindSeekBar(seek, () => st);
    el.querySelectorAll('[data-pl-track]').forEach((li) => {
      const go = () => { activateDock(st); loadTrack(st, Number(li.dataset.plTrack), true); };
      li.onclick = go;
      li.onkeydown = (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); go(); } };
    });
  }

  // =========================================================
  // 设置面板
  // =========================================================
  function setNavActive(name) {
    $$('.rail-item[data-nav]').forEach((b) => b.classList.toggle('active', b.dataset.nav === name));
    requestAnimationFrame(syncRailIndicators);
  }

  function openEditor() {
    // 桌面覆盖层不显示页面内的设置浮窗，交给独立控制面板窗口。
    if (window.__OHMYDESK_NATIVE__?.desktopOverlay) {
      try {
        window.chrome?.webview?.postMessage({ type: 'ohmydesk.open-settings' });
      } catch (_) { /* host bridge unavailable */ }
      return;
    }
    state.editing = true;
    revealIdle();
    resetIdleTimer();
    document.body.classList.add('editing');
    const ed = $('#editor');
    ed.classList.add('open');
    ed.setAttribute('aria-hidden', 'false');
    $('#editBtn').classList.add('active');
    syncEditorFields();
    renderWidgetList();
    renderPageEditor();
    loadCss();
    updateGridCols();
    const cur = $('.tab.active');
    setNavActive(cur ? cur.dataset.tab : 'pages');
  }

  function closeEditor() {
    state.editing = false;
    document.body.classList.remove('editing');
    const ed = $('#editor');
    ed.classList.remove('open');
    ed.setAttribute('aria-hidden', 'true');
    $('#editBtn').classList.remove('active');
    setNavActive('overview');
    updateGridCols();
    resetIdleTimer();
  }

  function syncEditorFields() {
    const c = state.config;
    if (!c) return;
    $('#cfgTitle').value = c.title || '';
    $('#cfgSubtitle').value = c.subtitle || '';
    $('#cfgTheme').value = c.theme || 'auto';
    $('#cfgFont').value = c.font || 'sans';
    $('#cfgFontCustom').value = c.fontCustom || '';
    $('#fontCustomField').hidden = (c.font || 'sans') !== 'custom';
    $('#cfgFontSize').value = c.fontSize || 14;
    $('#fontSizeVal').textContent = c.fontSize || 14;
    const accent = validHex(c.accent) ? c.accent : (document.documentElement.dataset.theme === 'dark' ? '#f5f5f5' : '#171717');
    $('#cfgAccent').value = accent;
    $('#cfgAccentText').value = validHex(c.accent) || '';
    renderSkinGrid();
    $('#cfgMotion').value = ['full', 'subtle', 'off'].includes(c.motion) ? c.motion : 'full';
    $('#cfgColumns').value = c.columns || 4;
    $('#colsVal').textContent = c.columns || 4;
    const freeToggle = $('#cfgFreeLayout');
    if (freeToggle) freeToggle.checked = c.layoutMode === 'free';
    const railCheck = $('#cfgRailCollapsed');
    if (railCheck) railCheck.checked = Boolean(c.ui?.sidebarCollapsed);
    syncIdleControls();
    syncLyricsControls();
    const taskbarInset = $('#cfgTaskbarInset');
    if (taskbarInset) taskbarInset.value = String(clamp(Number(c.taskbarInset) || 0, 0, 120));
    applyTaskbarInset();
    const effectiveOpacity = componentOpacityValue();
    const uiOpacity = $('#cfgUiOpacity');
    if (uiOpacity) uiOpacity.value = String(effectiveOpacity);
    const uiOpacityVal = $('#uiOpacityVal');
    if (uiOpacityVal) uiOpacityVal.textContent = `${Math.round(effectiveOpacity * 100)}%`;
    if (!document.activeElement?.closest('#pageEditorList')) renderPageEditor();
    if (!document.activeElement?.closest('[data-pane="background"]')) syncBackgroundFields();
    renderAbout();
    swPaintRanges();
  }

  function switchTab(name) {
    $$('.tab').forEach((t) => t.classList.toggle('active', t.dataset.tab === name));
    $$('.tab-pane').forEach((p) => p.classList.toggle('active', p.dataset.pane === name));
    if (name === 'plugins') renderPluginCatalog();
    if (name === 'pages') renderPageEditor();
    if (name === 'background') syncBackgroundFields();
    if (name === 'about') renderAbout();
    if (state.swReady) {
      if (name === 'general') { swRefreshHost(); swLoadLayer(); }
      if (name === 'lyrics') syncSwLyrics();
      if (name === 'search') renderSwSearch();
      if (name === 'advanced') { swLoadConfigPath(); swRefreshJsonPreview(); renderAbout(); }
    }
    if (state.editing) setNavActive(name);
    requestAnimationFrame(syncTabIndicators);
  }

  // 插件注册表（plugins.json）是唯一源：
  // - bundled：主仓库内置的相对路径；
  // - repo：只登记插件仓库地址，客户端从 jsDelivr @latest 读 manifest，
  //   再把安装地址固定到解析出的 tag；版本、权限、名称都以 manifest 为准。
  function jsdelivrBase(entry) {
    const repo = String(entry?.repo || '').trim().replace(/^\/+|\/+$/g, '');
    const ref = String(entry?.commit || entry?.ref || 'latest').trim();
    const dir = String(entry?.path || '').trim().replace(/^\/+|\/+$/g, '');
    if (!/^[\w.-]+\/[\w.-]+$/.test(repo) || !/^[A-Za-z0-9._-]+$/.test(ref)) return '';
    const base = `https://cdn.jsdelivr.net/gh/${repo}@${encodeURIComponent(ref)}`;
    return dir ? `${base}/${encodeURI(dir)}` : base;
  }

  function registryEntryToStore(entry) {
    if (!entry || typeof entry !== 'object') return null;
    const source = entry.source || (entry.repo ? 'repo' : 'bundled');
    const out = { ...entry, source };
    if (source === 'repo') {
      const base = jsdelivrBase(entry);
      const file = String(entry.entry || 'plugin.js').replace(/^\/+/, '');
      const manifest = String(entry.manifest || 'plugin.manifest.json').replace(/^\/+/, '');
      if (!base || !file || !manifest) return null;
      out.repo = String(entry.repo || '').trim();
      out.ref = String(entry.commit || entry.ref || 'latest').trim();
      out.tracking = !entry.commit;
      out.url = `${base}/${encodeURI(file)}`;
      out.manifestUrl = `${base}/${encodeURI(manifest)}`;
      out.snapshotUrl = `https://ohmydesk-plugin-trust.beefirm-top.workers.dev/v1/plugins/${encodeURIComponent(entry.id || '')}/${encodeURIComponent(out.ref)}`;
      out.name = entry.name || out.repo;
      out.description = entry.description || '正在读取插件 manifest…';
      out.icon = entry.icon || '◈';
      out.version = entry.version || '';
      out.author = entry.author || '';
      out.official = false;
      out.engine = out.engine || 'js';
      out.permissions = entry.permissions || { cors: [], apis: [], nativeHost: [], allowLocalNetwork: false, sidecar: null, risk: 'low' };
      out.tags = Array.isArray(entry.tags) ? entry.tags : [];
    } else {
      out.url = entry.entry || entry.url;
      out.manifestUrl = entry.manifest || entry.manifestUrl;
      if (out.official == null) out.official = true;
      out.engine = out.engine || 'js';
    }
    return out;
  }

  function isRepoRegistryEntry(entry) {
    return Boolean(entry && typeof entry === 'object' && (entry.source === 'repo' || (!entry.source && entry.repo)));
  }

  async function loadRepoManifest(entry, base) {
    if (base.snapshotUrl) {
      try {
        const snapshot = await fetchPluginTrust(base.snapshotUrl, 7000);
        const prefix = String(snapshot.path || '').replace(/^\/+|\/+$/g, '');
        const manifestPath = prefix ? `${prefix}/plugin.manifest.json` : 'plugin.manifest.json';
        const file = snapshot.files?.find((item) => item.path === manifestPath);
        if (!file || typeof file.text !== 'string') throw new Error('Worker snapshot 缺少 plugin.manifest.json');
        const raw = JSON.parse(file.text);
        const manifest = PluginSecurity.normalizeManifest(raw, {
          id: entry.id || '',
          version: entry.version || '',
        });
        if (!snapshot.ref || manifest.id !== entry.id) throw new Error('Worker snapshot manifest 身份不匹配');
        manifest.resolvedRef = String(snapshot.ref);
        manifest.resolvedRefType = 'version';
        manifest.manifestUrl = base.manifestUrl;
        return manifest;
      } catch (_) { /* GitHub CDN is the fallback source */ }
    }
    return loadPluginManifest(base.url, { manifestUrl: base.manifestUrl });
  }

  async function hydrateRepoEntry(entry) {
    const base = registryEntryToStore(entry);
    if (!base) return null;
    try {
      const manifest = await loadRepoManifest(entry, base);
      const resolvedRef = String(manifest.resolvedRef || '').trim();
      const resolvedType = String(manifest.resolvedRefType || '').trim();
      // @latest 只有在仓库打了 tag 时才会解析成 version；HEAD/branch 说明还没发版。
      if (!resolvedRef || (resolvedType && resolvedType !== 'version')) {
        throw new Error('插件仓库还没有版本 tag');
      }
      const pinned = registryEntryToStore({ ...entry, ref: resolvedRef });
      if (!pinned) throw new Error('无法解析插件地址');
      pinned.snapshotUrl = `https://ohmydesk-plugin-trust.beefirm-top.workers.dev/v1/plugins/${encodeURIComponent(manifest.id)}/${encodeURIComponent(resolvedRef)}`;
      return {
        ...pinned,
        manifestData: manifest,
        id: manifest.id,
        name: manifest.name,
        description: manifest.description || '',
        icon: base.icon || '◈',
        size: base.size || 'medium',
        version: manifest.version,
        author: manifest.author || base.author || '',
        permissions: pluginPermissionsOf(manifest),
        tags: Array.isArray(manifest.tags) && manifest.tags.length ? manifest.tags : (base.tags || []),
        tracking: true,
        resolvedRef,
        unavailable: false,
      };
    } catch (err) {
      return {
        ...base,
        id: `repo:${String(entry.repo || '').toLowerCase()}`,
        name: base.name || String(entry.repo || '未知插件'),
        description: `插件仓库读取失败：${err.message || err}`,
        version: '',
        official: false,
        permissions: { cors: [], apis: [], nativeHost: [], allowLocalNetwork: false, sidecar: null, risk: 'low' },
        tags: [],
        tracking: true,
        unavailable: true,
        error: String(err.message || err),
      };
    }
  }

  async function hydrateRepoEntries(entries) {
    if (!entries.length) return;
    const hydrated = await Promise.all(entries.map((entry) => hydrateRepoEntry(entry)));
    const byRepo = new Map();
    for (const item of hydrated) {
      if (item?.repo) byRepo.set(item.repo.toLowerCase(), item);
    }
    state.store = (state.store || []).map((item) => {
      if (!item?.tracking || !item.repo) return item;
      return byRepo.get(item.repo.toLowerCase()) || item;
    });
  }

  // 插件注册表（plugins.json）的在线源与本地回退：
  // - online：主仓库 main 分支的 static/plugins/plugins.json；raw 优先，jsDelivr 兜底；
  // - local：客户端随包附带的 ./plugins/plugins.json，离线时仍可完整使用。
  const ONLINE_PLUGIN_REGISTRIES = [
    {
      url: 'https://ohmydesk-plugin-trust.beefirm-top.workers.dev/v1/plugins',
      fresh: true,
    },
    {
      url: 'https://raw.githubusercontent.com/Heartestrella/Ohmydesk/main/static/plugins/plugins.json',
      fresh: true,
    },
    {
      url: 'https://cdn.jsdelivr.net/gh/Heartestrella/Ohmydesk@main/static/plugins/plugins.json',
      fresh: false,
    },
  ];
  const LOCAL_PLUGIN_REGISTRY = './plugins/plugins.json';
  const CACHED_PLUGIN_REGISTRY = 'ohmydesk:plugin-registry:v1';

  async function fetchRegistryJson(url, options = {}) {
    const timeoutMs = Number(options.timeoutMs) || 4000;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const requestUrl = options.fresh
      ? `${url}${url.includes('?') ? '&' : '?'}t=${Date.now()}`
      : url;
    try {
      const res = await fetch(requestUrl, { cache: 'no-store', signal: controller.signal });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      if (!Array.isArray(data?.plugins)) throw new Error('插件注册表格式无效');
      return data;
    } finally {
      clearTimeout(timer);
    }
  }

  // 供无头回归测试直接校验解析规则；不暴露任何权限或凭据。
  window.OhmydeskRegistry = Object.freeze({
    entryToStore: registryEntryToStore,
    jsdelivrBase,
  });

  async function ensureStore(options = {}) {
    if (options.force) {
      state.storePromise = null;
      state.storeHydration = null;
      state.store = [];
      state.storeMeta = null;
    }
    if (!state.storePromise) {
      const seq = (state.storeSeq || 0) + 1;
      state.storeSeq = seq;
      state.storePromise = (async () => {
        let loaded = null;
        let onlineError = '';
        for (const source of ONLINE_PLUGIN_REGISTRIES) {
          try {
            const data = await fetchRegistryJson(source.url, { fresh: source.fresh, timeoutMs: 4000 });
            loaded = { data, origin: source.url.includes('workers.dev') ? 'worker' : 'online', url: source.url };
            break;
          } catch (err) {
            onlineError = String(err?.message || err || '在线注册表读取失败');
          }
        }
        if (loaded?.origin === 'worker') {
          try {
            const bundledData = await fetchRegistryJson(LOCAL_PLUGIN_REGISTRY, { timeoutMs: 3000 });
            const bundled = bundledData.plugins.filter((entry) => (entry.source || 'bundled') === 'bundled');
            loaded.data.plugins = [...bundled, ...loaded.data.plugins];
          } catch (_) { /* Worker 第三方目录仍可独立展示 */ }
        }
        if (!loaded) {
          try {
            const data = await fetchRegistryJson(LOCAL_PLUGIN_REGISTRY, { timeoutMs: 3000 });
            loaded = { data, origin: 'local', url: LOCAL_PLUGIN_REGISTRY };
          } catch (err) {
            onlineError = `${onlineError ? `${onlineError}；` : ''}${String(err?.message || err || '本地注册表读取失败')}`;
          }
        }
        if (!loaded) {
          try {
            const data = JSON.parse(localStorage.getItem(CACHED_PLUGIN_REGISTRY) || 'null');
            if (Array.isArray(data?.plugins)) loaded = { data, origin: 'cache', url: 'local index cache' };
          } catch (_) { /* no usable local index cache */ }
        }
        if (!loaded || seq !== state.storeSeq) return;
        if (loaded.origin !== 'cache') {
          try { localStorage.setItem(CACHED_PLUGIN_REGISTRY, JSON.stringify(loaded.data)); } catch (_) { /* storage may be disabled */ }
        }
        const bundled = [];
        const repos = [];
        for (const entry of loaded.data.plugins) {
          // 兼容旧的 repo + commit 固定条目；新的 repo-only 条目才走 tag 解析。
          if (isRepoRegistryEntry(entry) && !entry.commit) repos.push(entry);
          else {
            const item = registryEntryToStore(entry);
            if (item) bundled.push(item);
          }
        }
        state.store = [...bundled, ...repos.map(registryEntryToStore).filter(Boolean)];
        state.storeMeta = {
          ...loaded.data,
          registryOrigin: loaded.origin,
          registryUrl: loaded.url,
          registryError: loaded.origin === 'online' ? '' : onlineError,
        };
        // 外部仓库的 manifest 不阻塞首屏；插件页打开时再等这个 Promise。
        state.storeHydration = repos.length ? hydrateRepoEntries(repos) : null;
      })();
    }
    await state.storePromise;
  }

  function pluginKey(url) {
    try {
      const u = new URL(String(url || ''), location.href);
      return `${u.origin}${u.pathname}`;
    } catch (_) {
      return String(url || '').split(/[?#]/)[0];
    }
  }

  function pluginVersionOf(entry) {
    return String(entry?.version || '').trim();
  }

  function versionedPluginUrl(url, version) {
    const raw = String(url || '').trim();
    if (!raw || !version) return raw;
    // 覆盖旧的 v 参数，避免多次升级后 URL 里堆一串 v=1.0.0&v=1.1.0。
    const base = raw.replace(/([?&])v=[^&]*/i, '$1').replace(/[?&]$/, '');
    return `${base}${base.includes('?') ? '&' : '?'}v=${encodeURIComponent(version)}`;
  }

  function installedPluginWidgets(entry) {
    if (!entry || !state.config) return [];
    const key = pluginKey(entry.url);
    return (state.config.widgets || []).filter((w) => {
      if (w.type !== 'jsplugin') return false;
      // pluginId 是新版稳定身份：仓库型插件升级后 URL 会变（tag 不同），
      // 不能只靠 pluginUrl 找旧卡片。旧卡片没有 pluginId 时继续按 URL 匹配。
      if (entry.id && w.options?.pluginId === entry.id) return true;
      return pluginKey(w.options?.pluginUrl) === key;
    });
  }

  // 插件在 nativeHost 里的稳定 ID：新版卡片用 pluginId；旧卡片没有 pluginId 时
  // 用去掉 query/hash 的 URL 作为回退身份，保证同一插件跨版本仍能对上。
  function pluginWidgetIdentity(w) {
    if (!w || w.type !== 'jsplugin') return '';
    const explicit = String(w.options?.pluginId || '').trim();
    if (explicit) return explicit;
    return pluginKey(w.options?.pluginUrl);
  }

  function allPluginWidgets() {
    if (!state.config) return [];
    const out = [];
    const seen = new Set();
    const add = (list) => {
      for (const w of Array.isArray(list) ? list : []) {
        if (!w || w.type !== 'jsplugin' || !w.id || seen.has(w.id)) continue;
        seen.add(w.id);
        out.push(w);
      }
    };
    for (const page of state.config.pages || []) add(page?.widgets);
    // 顶层 widgets 是活动页镜像；有些迁移配置可能只有顶层列表。
    add(state.config.widgets);
    return out;
  }

  function installedPluginSyncRecords() {
    const records = new Map();
    for (const w of allPluginWidgets()) {
      const id = pluginWidgetIdentity(w);
      if (!id || records.has(id)) continue;
      const options = w.options || {};
      const manifestUrl = String(options.manifestUrl || '').trim();
      records.set(id, {
        id,
        name: String(w.title || options.pluginName || id).trim() || id,
        version: String(options.pluginVersion || '').trim(),
        description: String(options.pluginDescription || '').trim(),
        source: String(options.pluginSource || (manifestUrl ? 'manifest' : 'url')).trim(),
        entry: String(options.pluginUrl || '').trim(),
        manifestUrl,
        repo: String(options.pluginRepo || '').trim(),
      });
    }
    return [...records.values()];
  }

  function isPluginDisabled(w) {
    return Boolean(w && w.type === 'jsplugin' && w.options?.pluginEnabled === false);
  }

  function applyNativeHostPluginState(serverState) {
    if (!serverState || !state.config) return false;
    const deleted = new Set((serverState.deleted || []).map(String));
    const byId = new Map();
    for (const record of serverState.plugins || []) {
      if (record && record.id) byId.set(String(record.id), record);
    }
    let changed = false;
    const filterDeleted = (list) => {
      const source = Array.isArray(list) ? list : [];
      const next = source.filter((w) => !(w.type === 'jsplugin' && deleted.has(pluginWidgetIdentity(w))));
      if (next.length !== source.length) changed = true;
      return next;
    };
    for (const page of state.config.pages || []) {
      page.widgets = filterDeleted(page.widgets);
    }
    state.config.widgets = filterDeleted(state.config.widgets);

    for (const w of allPluginWidgets()) {
      const id = pluginWidgetIdentity(w);
      if (!id || deleted.has(id)) continue;
      const record = byId.get(id);
      if (!record) continue;
      const enabled = record.enabled !== false;
      w.options = w.options || {};
      if (w.options.pluginEnabled !== enabled) {
        w.options.pluginEnabled = enabled;
        changed = true;
      }
    }
    if (changed) {
      if (!state.config.widgets?.length && state.config.pages?.length) {
        const active = state.config.pages.find((p) => p.id === state.config.activePage) || state.config.pages[0];
        if (active) state.config.widgets = active.widgets || [];
      }
      persistConfig();
    }
    return changed;
  }

  // nativeHost 面板的“安装”只会排队；页面轮询到这里时再创建 jsplugin 卡片。
  // 这样安装仍然发生在页面自己的 localStorage 配置里，不需要 nativeHost
  // 去碰 CEF 的 localStorage，也不会绕过 manifest/权限校验。
  async function applyNativeHostPendingPlugins(serverState) {
    const pending = Array.isArray(serverState?.pending) ? serverState.pending : [];
    if (!state.config || !pending.length) return 0;
    // 启动阶段 boot() 还会 renderAll()；这里只写配置，避免先 append 再被
    // renderAll 清空网格，导致 loadWidget 认为 runtime 已存在而出现空卡片。
    const appendNow = Boolean(state.pluginStateApplied);
    let added = 0;
    for (const raw of pending) {
      const id = String(raw?.id || '').trim();
      if (!id) continue;
      if (allPluginWidgets().some((w) => pluginWidgetIdentity(w) === id)) continue;
      const entry = {
        id,
        name: String(raw.name || id).trim() || id,
        version: String(raw.version || '').trim(),
        description: String(raw.description || '').trim(),
        source: String(raw.source || 'nativeHost').trim(),
        url: String(raw.entry || raw.url || '').trim(),
        manifestUrl: String(raw.manifestUrl || raw.manifest || '').trim(),
        repo: String(raw.repo || '').trim(),
        icon: String(raw.icon || '◈'),
        size: String(raw.size || 'medium'),
        options: raw.options && typeof raw.options === 'object' ? raw.options : {},
        official: Boolean(raw.official),
        tags: Array.isArray(raw.tags) ? raw.tags : [],
      };
      if (!entry.url) {
        toast(`本机插件「${entry.name}」缺少安装地址`, 'err');
        continue;
      }
      try {
        const manifest = await loadManifestForEntry(entry);
        const version = entry.version || String(manifest.version || '').trim();
        if (!version) throw new Error('插件 manifest 缺少版本号');
        entry.version = version;
        const widget = createPluginWidget(entry, manifest);
        state.config.widgets.push(widget);
        if (appendNow) appendWidgetCard(widget);
        added += 1;
      } catch (err) {
        toast(`nativeHost 插件「${entry.name}」安装失败：${err.message || err}`, 'err');
      }
    }
    if (!added) return 0;
    await saveConfig({ silent: true });
    renderWidgetList();
    toast(`已从 nativeHost 安装 ${added} 个插件`);
    // 再同步一次，让 nativeHost 清掉 pending 并拿到新卡片的 enabled 状态。
    setTimeout(() => { void syncPluginsWithNativeHost({ apply: false, cleanup: false }); }, 700);
    return added;
  }

  // 页面 -> nativeHost：上报所有页面的 jsplugin 卡片；nativeHost 只保存元数据，
  // enabled 由 GUI 决定，所以页面同步不会覆盖用户刚在 GUI 里设置的开关。
  async function syncPluginsWithNativeHost(opts = {}) {
    if (window.__OHMYDESK_NATIVE__?.standalone) return null;
    if (!state.config) return null;
    if (state.pluginSyncPromise) return state.pluginSyncPromise;
    const endpoint = nativeHostEndpoint('/plugins/sync');
    if (!endpoint) return null;
    const payload = { authoritative: true, plugins: installedPluginSyncRecords() };
    const promise = (async () => {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 1500);
      try {
        const res = await fetch(endpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
          cache: 'no-store',
          signal: controller.signal,
        });
        if (!res.ok) return null;
        const data = await res.json();
        return data && data.ok ? data : null;
      } catch (_) {
        return null;
      } finally {
        clearTimeout(timer);
      }
    })();
    state.pluginSyncPromise = promise;
    try {
      const serverState = await promise;
      if (serverState && opts.apply) {
        await applyNativeHostPendingPlugins(serverState);
        const changed = applyNativeHostPluginState(serverState);
        state.pluginStateApplied = true;
        if (changed && opts.cleanup !== false) {
          // 删除 tombstone 在页面移除卡片后，再同步一次让 nativeHost 清理记录。
          setTimeout(() => { void syncPluginsWithNativeHost({ apply: false, cleanup: false }); }, 700);
        }
      }
      return serverState;
    } finally {
      if (state.pluginSyncPromise === promise) state.pluginSyncPromise = null;
    }
  }

  function startPluginStatePolling() {
    if (window.__OHMYDESK_NATIVE__?.standalone) return;
    if (state.pluginSyncTimer) return;
    state.pluginSyncTimer = window.setInterval(async () => {
      if (autoPaused || document.visibilityState !== 'visible' || state.editing) return;
      const serverState = await syncPluginsWithNativeHost({ apply: false });
      if (!serverState) return;
      const installed = await applyNativeHostPendingPlugins(serverState);
      const changed = applyNativeHostPluginState(serverState);
      if ((installed || changed) && !state.editing) renderAll();
    }, 15000);
  }

  // 官方插件升级后，已安装卡片也要跟着换 URL 版本，否则 CEF 会继续命中
  // 旧插件代码的缓存（converter 从 1.0.0 升到 1.1.0 时必须自动生效）。
  function syncWidgetPluginVersion(w) {
    if (!w || w.type !== 'jsplugin' || !state.config) return;
    const key = pluginKey(w.options?.pluginUrl);
    if (!key) return;
    const list = Array.isArray(state.pluginList) && state.pluginList.length
      ? state.pluginList
      : (Array.isArray(state.store) && state.store.length ? state.store : BUILTIN_PLUGINS);
    const pluginId = String(w.options?.pluginId || '');
    const entry = list.find((item) => (pluginId && item.id === pluginId) || (!pluginId && pluginKey(item.url) === key));
    if (!entry) return;
    // 外部仓库条目跟随 tag 更新，但不能在后台静默换代码：
    // 必须先由用户在插件页点“更新”，确认新 manifest 的权限后再固定到新 tag。
    if (entry.tracking) return;
    const next = pluginVersionOf(entry);
    const current = String(w.options?.pluginVersion || '');
    if (current === next && String(w.options?.pluginUrl || '').includes(`v=${encodeURIComponent(next)}`)) return;
    w.options = w.options || {};
    w.options.pluginId = entry.id || w.options.pluginId || '';
    w.options.pluginUrl = versionedPluginUrl(entry.url, next);
    w.options.pluginVersion = next;
    if (entry.manifestUrl) w.options.manifestUrl = entry.manifestUrl;
    Promise.resolve(saveConfig({ silent: true })).catch(() => { /* ignore */ });
  }

  async function renderPluginCatalog(options = {}) {
    const wrap = $('#pluginCatalog');
    if (!wrap) return;
    try {
      await renderPluginCatalogInner(options);
    } catch (err) {
      // 插件目录是 CEF 里最容易一次性堆太多节点的区域；任何渲染异常
      // 都降级成普通列表提示，而不是让整个设置页变成 Aw Snap/空白。
      wrap.innerHTML = `
        <div class="plugin-status warn"><i class="dot err"></i><span>插件页加载失败，已切换为安全模式</span></div>
        <div class="css-block"><p class="css-hint">${esc(err?.message || err || '未知错误')}</p>
        <button class="btn tiny" type="button" data-plugin-retry>重试</button></div>`;
      showPageError(err, '插件页加载失败');
    }
  }

  function pluginPermissionsOf(manifest) {
    if (PluginSecurity?.permissionsOf) return PluginSecurity.permissionsOf(manifest);
    return {
      cors: Array.isArray(manifest?.cors) ? [...manifest.cors] : [],
      apis: Array.isArray(manifest?.apis) ? [...manifest.apis] : [],
      nativeHost: Array.isArray(manifest?.nativeHost) ? [...manifest.nativeHost] : [],
      allowLocalNetwork: manifest?.allowLocalNetwork === true,
      sidecar: manifest?.sidecar?.entry ? { entry: String(manifest.sidecar.entry) } : null,
      risk: manifest?.risk || 'low',
    };
  }

  function permissionDelta(previous, next) {
    if (PluginSecurity?.permissionDelta) return PluginSecurity.permissionDelta(previous, next);
    return [];
  }

  function pluginPermissionChips(entry) {
    const perms = entry && entry.permissions ? entry.permissions : {};
    const risk = perms.risk || 'low';
    const cors = Array.isArray(perms.cors) ? perms.cors : [];
    const apis = Array.isArray(perms.apis) ? perms.apis : [];
    const nativeHost = Array.isArray(perms.nativeHost) ? perms.nativeHost : [];
    const corsText = cors.includes('*') ? 'CORS *' : cors.length ? `CORS ${cors.length}` : 'CORS 无';
    const apiText = apis.includes('*') ? 'API *' : apis.length ? `API ${apis.length}` : 'API 无';
    const extra = [];
    if (nativeHost.includes('*')) extra.push('Native Host *');
    else if (nativeHost.length) extra.push(`Native Host ${nativeHost.length}`);
    if (perms.allowLocalNetwork) extra.push('局域网');
    if (perms.sidecar) extra.push('Sidecar');
    const detail = [corsText, apiText, ...extra].join(' · ');
    return `<div class="plugin-card-perms risk-${esc(risk)}">
      <span class="plugin-risk">${esc(PluginSecurity ? PluginSecurity.riskLabel(risk) : risk)}</span>
      <span>${esc(detail)}</span>
    </div>`;
  }

  async function loadPluginReadme(entry, manifest) {
    if (!window.OhmydeskReadme) return null;
    try {
      return await window.OhmydeskReadme.fetchReadme({
        pluginUrl: entry?.url || '',
        manifestUrl: entry?.manifestUrl || manifest?.manifestUrl || '',
      });
    } catch (_) {
      return null;
    }
  }

  // ---- 插件可信凭证（只提示，不阻止安装） ----
  const PLUGIN_TRUST_CACHE = new Map();
  const PLUGIN_TRUST_BUILTIN_REPO = 'heartestrella/ohmydesk';
  const PLUGIN_TRUST_BUILTIN_PATH = 'static/plugins';
  const PLUGIN_TRUST_SERVICE = 'https://ohmydesk-plugin-trust.beefirm-top.workers.dev';
  const PLUGIN_TRUST_MAX_FILES = 80;
  let builtinPluginTrustPromise = null;

  function pluginTrustMissing(reason = '未找到插件可信凭证') {
    return { trusted: false, status: 'missing', reason, warnings: [], tier: 'unknown' };
  }

  function pluginTrustError(reason) {
    return { trusted: false, status: 'unverified', reason: String(reason || '未验证'), warnings: [], tier: 'unknown' };
  }

  function pluginTrustCacheKey(entry, manifest) {
    return [
      entry?.source || '',
      entry?.id || manifest?.id || '',
      entry?.repo || '',
      entry?.resolvedRef || entry?.ref || entry?.commit || '',
      pluginVersionOf(entry) || manifest?.version || '',
      entry?.url || '',
      entry?.manifestUrl || manifest?.manifestUrl || '',
    ].join('|');
  }

  function pluginTrustIsBuiltin(entry) {
    return entry?.source === 'bundled';
  }

  function pluginTrustExternalBase(entry) {
    const repo = String(entry?.repo || '').trim().replace(/^\/+|\/+$/g, '');
    const ref = String(entry?.resolvedRef || entry?.ref || entry?.commit || '').trim();
    const dir = String(entry?.path || '').trim().replace(/^\/+|\/+$/g, '');
    if (!/^[\w.-]+\/[\w.-]+$/.test(repo) || !ref || ref === 'latest' || !/^[A-Za-z0-9._-]+$/.test(ref)) return null;
    const base = `https://cdn.jsdelivr.net/gh/${repo}@${encodeURIComponent(ref)}`;
    const id = String(entry?.id || '').trim();
    const snapshotUrl = id ? `https://ohmydesk-plugin-trust.beefirm-top.workers.dev/v1/plugins/${encodeURIComponent(id)}/${encodeURIComponent(ref)}` : '';
    return { repo, ref, dir, snapshotUrl, base: dir ? `${base}/${encodeURI(dir)}` : base };
  }

  async function fetchPluginTrust(url, timeoutMs = 4000, mode = 'json') {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(url, { cache: 'no-store', credentials: 'omit', signal: controller.signal });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      if (mode === 'bytes') return new Uint8Array(await res.arrayBuffer());
      return await res.json();
    } catch (err) {
      if (err?.name === 'AbortError') throw new Error('请求超时');
      throw err;
    } finally {
      clearTimeout(timer);
    }
  }

  function loadBuiltinPluginTrustData() {
    if (!builtinPluginTrustPromise) {
      builtinPluginTrustPromise = fetchPluginTrust('./plugins/plugin-attestations.json', 4000)
        .then((data) => ({ data, error: '' }))
        .catch((err) => ({ data: null, error: String(err?.message || err || '读取失败') }));
    }
    return builtinPluginTrustPromise;
  }

  function pickPluginTrustEnvelope(data, pluginId) {
    if (!data || typeof data !== 'object') return null;
    if (data.kind === 'ohmydesk-plugin-attestation-envelope' && data.attestation) return data;
    if (data.envelopes && typeof data.envelopes === 'object' && data.envelopes[pluginId]) return data.envelopes[pluginId];
    if (data.envelope && typeof data.envelope === 'object' && data.envelope.attestation) return data.envelope;
    return null;
  }

  function pluginTrustSafePath(filePath) {
    const raw = String(filePath || '');
    if (!raw || raw.startsWith('/') || raw.includes('\\')) return false;
    return raw.split('/').every((part) => part && part !== '.' && part !== '..');
  }

  async function fetchPluginTrustSignedFile(builtin, external, filePath) {
    if (!pluginTrustSafePath(filePath)) throw new Error(`非法文件路径：${filePath}`);
    if (builtin) {
      if (!filePath.startsWith(`${PLUGIN_TRUST_BUILTIN_PATH}/`)) throw new Error(`非法内置文件路径：${filePath}`);
      const relative = filePath.slice('static/'.length);
      const url = new URL(`./${relative}`, location.href).href;
      return fetchPluginTrust(url, 4500, 'bytes');
    }
    const encoded = filePath.split('/').map(encodeURIComponent).join('/');
    if (external.snapshotUrl) {
      try {
        const snapshot = await fetchPluginTrust(external.snapshotUrl, 4500);
        const file = snapshot.files?.find((item) => item.path === filePath);
        if (file?.text != null) return new TextEncoder().encode(file.text);
      } catch (_) { /* GitHub raw remains the fallback source */ }
    }
    const primary = `${external.base}/${encoded}`;
    try {
      return await fetchPluginTrust(primary, 4500, 'bytes');
    } catch (firstErr) {
      const dir = external.dir ? `${external.dir.split('/').map(encodeURIComponent).join('/')}/` : '';
      const rawUrl = `https://raw.githubusercontent.com/${external.repo}/${encodeURIComponent(external.ref)}/${dir}${encoded}`;
      try {
        return await fetchPluginTrust(rawUrl, 4500, 'bytes');
      } catch (_) {
        throw firstErr;
      }
    }
  }

  async function loadPluginTrustResult(entry, manifest) {
    const trust = window.OhmydeskPluginTrust;
    if (!trust) return pluginTrustError('客户端验签组件未加载');
    const cacheKey = pluginTrustCacheKey(entry, manifest);
    if (PLUGIN_TRUST_CACHE.has(cacheKey)) return PLUGIN_TRUST_CACHE.get(cacheKey);
    const task = (async () => {
      const pluginId = String(manifest?.id || entry?.id || '').trim();
      if (!pluginId) return pluginTrustError('缺少插件 id');
      const version = String(manifest?.version || pluginVersionOf(entry) || '').trim();
      if (!version) return pluginTrustError('缺少插件版本号');
      const builtin = pluginTrustIsBuiltin(entry);
      let envelope = null;
      let external = null;
      if (builtin) {
        const loaded = await loadBuiltinPluginTrustData();
        if (loaded.error) return pluginTrustError(`内置插件凭证读取失败：${loaded.error}`);
        envelope = loaded.data?.envelopes?.[pluginId] || null;
        if (!envelope) return pluginTrustMissing();
      } else {
        external = pluginTrustExternalBase(entry);
        const explicit = String(entry?.attestationUrl || entry?.attestation || '').trim();
        const urls = [];
        if (explicit) {
          try {
            const relativeToRepo = external && !/^[a-z][a-z0-9+.-]*:/i.test(explicit)
              ? `${external.base}/${explicit.replace(/^\/+/, '')}`
              : explicit;
            urls.push(new URL(relativeToRepo, location.href).href);
          } catch (_) { /* 忽略非法地址 */ }
        }
        if (external) {
          urls.push(`${external.base}/plugin-attestation.json`);
          const dir = external.dir ? `${external.dir.split('/').map(encodeURIComponent).join('/')}/` : '';
          urls.push(`https://raw.githubusercontent.com/${external.repo}/${encodeURIComponent(external.ref)}/${dir}plugin-attestation.json`);
          // 在线签发服务：仓库里没有随包凭证时，按 repo + 固定 tag 取 Worker 已签发的凭证。
          const serviceUrl = `${PLUGIN_TRUST_SERVICE}/v1/attestations?repo=${encodeURIComponent(external.repo)}&ref=${encodeURIComponent(external.ref)}`;
          urls.push(serviceUrl);
        }
        if (!urls.length) return pluginTrustMissing();
        let lastErr = '';
        let sawNotFound = false;
        const attempts = await Promise.all([...new Set(urls)].map(async (url) => {
          try {
            return { data: await fetchPluginTrust(url, 3500), error: '' };
          } catch (err) {
            const error = String(err?.message || err || '读取失败');
            return { data: null, error };
          }
        }));
        for (const attempt of attempts) {
          if (!attempt.data) {
            if (attempt.error === 'HTTP 404') sawNotFound = true;
            lastErr = attempt.error || lastErr;
            continue;
          }
          const candidate = pickPluginTrustEnvelope(attempt.data, pluginId);
          if (candidate) { envelope = candidate; break; }
          lastErr = '凭证格式不匹配';
        }
        if (!envelope) {
          if (sawNotFound || !lastErr) return pluginTrustMissing();
          return pluginTrustError(`凭证读取失败（${lastErr}）`);
        }
      }
      const baseExpected = {
        repo: builtin ? PLUGIN_TRUST_BUILTIN_REPO : external.repo,
        path: builtin ? PLUGIN_TRUST_BUILTIN_PATH : external.dir,
        pluginId,
        version,
      };
      if (!builtin && external.ref) baseExpected.ref = external.ref;
      const precheck = await trust.verifyEnvelope(envelope, baseExpected);
      if (!precheck.trusted) return { ...precheck, envelope };
      const signedFiles = Array.isArray(precheck.files) ? precheck.files : [];
      if (!signedFiles.length || signedFiles.length > PLUGIN_TRUST_MAX_FILES) {
        return { ...pluginTrustError('凭证文件列表异常'), envelope };
      }
      let expectedFiles;
      try {
        expectedFiles = await Promise.all(signedFiles.map(async (file) => ({
          path: file.path,
          bytes: await fetchPluginTrustSignedFile(builtin, external, file.path),
        })));
      } catch (err) {
        return { ...pluginTrustError(`插件文件校验失败：${err?.message || err}`), envelope };
      }
      const finalResult = await trust.verifyEnvelope(envelope, { ...baseExpected, files: expectedFiles });
      // envelope 原样交给 Native Host，由 C# 用内置根公钥独立验签并在落盘时比对哈希。
      return { ...finalResult, envelope };
    })();
    PLUGIN_TRUST_CACHE.set(cacheKey, task);
    return task;
  }

  function pluginTrustCardHtml(result) {
    const trust = window.OhmydeskPluginTrust;
    const notice = trust ? trust.formatTrustNotice(result) : { message: '插件可信凭证组件未加载。' };
    const badge = trust ? trust.trustBadgeLabel(result) : '未验证';
    return `<div class="plugin-trust-box ${result?.trusted ? 'ok' : 'warn'}">
      <div class="plugin-trust-head">
        <span>可信凭证</span>
        <span class="plugin-trust-tag">${esc(badge)}</span>
      </div>
      <p class="plugin-trust-text">${esc(notice.message)}</p>
    </div>`;
  }

  function pluginTrustEntryFromOptions(manifest, opts = {}) {
    const source = String(opts.pluginSource || '').trim();
    const repo = String(opts.pluginRepo || '').trim();
    const pluginUrl = String(opts.pluginUrl || '').trim();
    let ref = String(opts.pluginRef || opts.pluginResolvedRef || '').trim();
    if (!ref && repo && pluginUrl) {
      const match = pluginUrl.match(/cdn\.jsdelivr\.net\/gh\/[^/]+\/[^/@]+@([^/]+)/i);
      if (match) {
        try { ref = decodeURIComponent(match[1]); } catch (_) { ref = match[1]; }
      }
    }
    return {
      id: opts.pluginId || manifest?.id || '',
      source: source || (repo ? 'repo' : ''),
      url: pluginUrl,
      manifestUrl: opts.manifestUrl || manifest?.manifestUrl || '',
      repo,
      ref,
      resolvedRef: ref,
      version: manifest?.version || opts.pluginVersion || '',
      path: opts.pluginPath || '',
      attestationUrl: opts.pluginAttestationUrl || '',
    };
  }

  async function hydratePluginTrust(manifest, opts = {}) {
    const box = $('#swPmTrust');
    if (!box) return;
    box.hidden = true;
    box.innerHTML = '';
    const trust = window.OhmydeskPluginTrust;
    if (!trust) return;
    const entry = pluginTrustEntryFromOptions(manifest, opts);
    if (!entry.url && !entry.manifestUrl) return;
    const result = await loadPluginTrustResult(entry, manifest)
      .catch((err) => pluginTrustError(err?.message || err));
    if (!box.isConnected || state.modal?.preset?.type !== 'jsplugin') return;
    box.className = `sw-pm-trust ${result?.trusted ? 'ok' : 'warn'}`;
    box.innerHTML = `<span class="plugin-trust-tag">${esc(trust.trustBadgeLabel(result))}</span>
      <span class="plugin-trust-text">${esc(trust.formatTrustNotice(result).message)}</span>`;
    box.hidden = false;
  }

  // 供无头回归测试调用，不暴露任何密钥或外部权限。
  window.OhmydeskPluginTrustBridge = Object.freeze({
    loadResult: loadPluginTrustResult,
    clearCache() {
      PLUGIN_TRUST_CACHE.clear();
      builtinPluginTrustPromise = null;
    },
  });

  // 无头安全测试需要检查插件结果渲染出的 HTML（列表图标、上传配置等）。
  window.OhmydeskPluginRenderBridge = Object.freeze({
    render(data, widget) {
      return renderByType(widget || { type: 'jsplugin', id: 'plugin-render-bridge' }, data);
    },
  });

  let pluginInstallDialogSequence = 0;

  async function confirmPluginInstall(entry, manifest, previousPermissions = null, isUpdate = false) {
    const warnings = PluginSecurity ? PluginSecurity.manifestWarnings(manifest) : [];
    const description = String(entry.description || manifest.description || '').trim();
    const tags = Array.isArray(entry.tags) && entry.tags.length
      ? entry.tags
      : (Array.isArray(manifest.tags) ? manifest.tags : []);
    const version = pluginVersionOf(entry);
    const delta = permissionDelta(previousPermissions, pluginPermissionsOf(manifest));
    const leadHtml = `<div class="plugin-desc-card">
      <span class="plugin-desc-tag">简介</span>
      <p class="plugin-desc-text">${esc(description || '这个插件没有填写描述')}</p>
    </div>`;
    const lines = [
      ...(tags.length ? [`标签：${tags.join(' / ')}`, ''] : []),
      `作者：${entry.author || manifest.author || '未署名'}    版本：${version ? `v${version}` : '未知'}`,
      `能力：${PluginSecurity.permissionText(manifest)}`,
      ...(delta.length ? ['', '权限变化：', ...delta.map((line) => `• ${line}`)] : []),
      ...(warnings.length ? ['', '风险提示：', ...warnings.map((line) => `• ${line}`)] : []),
      '',
      warnings.length || manifest.risk === 'high' || delta.length
        ? '只安装你信任来源的插件。'
        : '安装后会写入当前页面配置；插件代码将在 Web Worker 中按声明权限运行。',
    ];
    const confirmPromise = shellConfirm(lines.join('\n'), {
      title: `${isUpdate ? '更新' : '安装'}「${entry.name}」`,
      okText: isUpdate ? '更新' : '安装',
      cancelText: '取消',
      danger: manifest.risk === 'high' || delta.length > 0,
      leadHtml,
      extraHtml: '',
      wide: false,
    });
    const modal = $('#ghConfirm');
    const extra = $('#ghConfirmExtra');
    if (!modal || !extra) return confirmPromise;

    const dialogId = String(++pluginInstallDialogSequence);
    modal.dataset.pluginInstallDialogId = dialogId;
    void Promise.all([
      loadPluginReadme(entry, manifest),
      loadPluginTrustResult(entry, manifest).catch((err) => pluginTrustError(err?.message || err)),
    ]).then(([readme, trustResult]) => {
      if (modal.hidden || modal.dataset.pluginInstallDialogId !== dialogId) return;
      const trustHtml = pluginTrustCardHtml(trustResult);
      const readmeHtml = readme && window.OhmydeskReadme
        ? `<div class="plugin-readme-box">
            <div class="plugin-readme-head">
              <span>插件说明</span>
              <em>README.md</em>
            </div>
            <div class="plugin-readme">${window.OhmydeskReadme.renderReadmeHtml(readme.text)}</div>
          </div>`
        : '';
      const extraHtml = `${trustHtml}${readmeHtml}`;
      extra.innerHTML = PluginSecurity && typeof PluginSecurity.sanitizeHtml === 'function'
        ? PluginSecurity.sanitizeHtml(extraHtml)
        : extraHtml;
      extra.hidden = !extraHtml;
      modal.classList.toggle('gh-confirm-wide', Boolean(extraHtml));
    }).catch(() => {});
    return confirmPromise;
  }

  function pluginMatchesSearch(entry, query) {
    const q = String(query || '').trim();
    if (!q) return true;
    const fields = [entry?.name, entry?.description, entry?.id, entry?.author, entry?.engine, ...(Array.isArray(entry?.tags) ? entry.tags : [])]
      .filter((value) => value != null && String(value).trim() !== '');
    const matcher = window.OhmydeskPinyin;
    if (!matcher) {
      const raw = q.toLowerCase();
      return fields.some((value) => String(value).toLowerCase().includes(raw));
    }
    // 插件页主要面向桌面覆盖层：中文名通过全拼/首字母匹配，
    // 英文名和 id 仍按原文匹配；空白输入显示全部。
    return fields.some((value) => matcher.match(value, q));
  }

  function pluginTags(entry) {
    const tags = Array.isArray(entry?.tags)
      ? entry.tags.map((tag) => String(tag || '').trim()).filter(Boolean).slice(0, 8)
      : [];
    return tags.length ? tags : ['未分类'];
  }

  function pluginCardHtml(p, index) {
    const installed = installedPluginWidgets(p);
    const version = pluginVersionOf(p);
    const available = !p.unavailable;
    const stale = available && Boolean(version) && installed.some((w) => w.options?.pluginVersion && w.options.pluginVersion !== version);
    const action = available ? (stale ? 'data-update-plugin' : 'data-add-plugin') : '';
    const label = available ? (stale ? '更新' : installed.length ? '再添加' : '安装') : '不可用';
    const official = p.official !== false;
    return `
      <div class="plugin-card${installed.length ? ' installed' : ''}${available ? '' : ' unavailable'}" data-plugin-index="${index}">
        <div class="plugin-card-top">
          <span class="plugin-ico">${glyphIcon(p.icon)}</span>
          <strong title="${esc(p.name)}">${esc(shortText(p.name, 22))}</strong>
          <span class="plugin-badge${official ? '' : ' third'}">${official ? '官方' : '第三方'}</span>
          <span class="plugin-ver">${version ? `v${esc(version)}` : '—'}</span>
        </div>
        <p>${esc(p.description)}</p>
        <div class="plugin-tags">${pluginTags(p).map((tag) => `<span class="plugin-tag">${esc(tag)}</span>`).join('')}</div>
        ${pluginPermissionChips(p)}
        <div class="plugin-card-meta"><span>${esc(p.author || 'Ohmydesk')}</span><span>${esc(p.engine || 'js')}</span></div>
        <div class="plugin-actions">
          <button class="btn tiny" ${available ? `${action}="${index}"` : 'disabled'} type="button">${label}</button>
          ${installed.length ? `<span class="plugin-installed">已安装 ${installed.length}</span><button class="btn tiny ghost" data-remove-plugin="${index}" type="button">移除</button>` : ''}
        </div>
      </div>`;
  }

  function openPluginPublishDialog() {
    const snippet = JSON.stringify({ source: 'repo', repo: 'your-name/your-plugin' }, null, 2);
    $('#modalTitle').textContent = '发布第三方插件';
    $('#modalBody').innerHTML = `
      <div class="plugin-publish">
        <p class="css-hint">第三方插件独立成仓库，主仓库只登记 <code>source: repo</code>。发新版本只需在插件仓库打 tag，不用再次提 PR。</p>
        <ol class="plugin-publish-steps">
          <li><b>复制模板</b><span>用 Plugin-Template 的 Use this template 建公开仓库。</span></li>
          <li><b>改 manifest</b><span>填写 id、name、version、author、entry；桌面分支不再声明旧版权限字段。</span></li>
          <li><b>本地检查</b><span><code>npm run check</code>、<code>npm run security:scan</code>、<code>npm test</code>。</span></li>
          <li><b>打 tag</b><span><code>git tag v0.1.0 &amp;&amp; git push --tags</code>。</span></li>
          <li><b>生成条目</b><span><code>npm run registry:entry</code>，把输出加到 <code>static/plugins/plugins.json</code>。</span></li>
          <li><b>提 PR</b><span>只改 plugins.json，CI 会解析 tag、跑安全扫描和契约测试。</span></li>
        </ol>
        <pre class="plugin-publish-code" id="pluginPublishCode">${esc(snippet)}</pre>
        <div class="plugin-publish-actions">
          <button class="btn tiny" type="button" data-plugin-copy-entry>复制注册表条目</button>
          <button class="btn tiny ghost" type="button" data-plugin-open-template>打开插件模板</button>
          <button class="btn tiny ghost" type="button" data-plugin-open-spec>打开发布规范</button>
        </div>
        <p class="css-hint">审核通过后，用户下次打开插件页即可看到；已安装插件更新时会重新展示权限变化。</p>
      </div>`;
    $('#modalOk').style.display = 'none';
    showModal();
  }

  async function renderPluginCatalogInner(options = {}) {
    const wrap = $('#pluginCatalog');
    if (!wrap) return;
    await ensureStore({ force: Boolean(options.refreshStore) });
    if (state.storeHydration) {
      try { await state.storeHydration; } catch (_) { /* 单个仓库失败已降级为卡片 */ }
    }
    const all = state.store?.length ? state.store : BUILTIN_PLUGINS;
    state.pluginList = all;
    const meta = state.storeMeta || {};
    // 独立设置窗口：WinUI3 行式插件页（安装到页面 / 已安装 / 插件目录）
    if (state.swReady) { renderSwPlugins(wrap, all); return; }
    const registryOnline = meta.registryOrigin === 'online';
    const registryLabel = registryOnline ? '在线列表' : (meta.registryError ? '本地回退' : '本地内置');
    const registryUrl = meta.registryUrl || LOCAL_PLUGIN_REGISTRY;
    const registryTitle = registryOnline
      ? `在线读取：${meta.registryUrl}`
      : (meta.registryError ? `在线插件列表读取失败，已回退本地内置：${meta.registryError}` : '本地内置插件列表');
    const workerOk = typeof Worker !== 'undefined';
    const installedTotal = all.reduce((n, p) => n + installedPluginWidgets(p).length, 0);
    const query = String(state.pluginQuery || '').trim();
    const selectedTag = String(state.pluginTag || '').trim();
    const matched = all
      .map((entry, index) => ({ entry, index }))
      .filter(({ entry }) => pluginMatchesSearch(entry, query));

    // 标签来自 manifest/store 的 tags，不猜插件类型；同一个插件可以带多个标签。
    const tagCounts = new Map();
    for (const entry of all) {
      const tag = pluginTags(entry)[0];
      tagCounts.set(tag, (tagCounts.get(tag) || 0) + 1);
    }
    const tagNames = [...tagCounts.keys()];
    const tagFiltered = matched.filter(({ entry }) => !selectedTag || pluginTags(entry).includes(selectedTag));

    // 默认按第一个标签分区；选中某个标签时只展示该标签下的结果。
    const groups = [];
    if (selectedTag) {
      groups.push({ tag: selectedTag, items: tagFiltered });
    } else {
      const byPrimary = new Map();
      for (const item of tagFiltered) {
        const tag = pluginTags(item.entry)[0];
        if (!byPrimary.has(tag)) byPrimary.set(tag, []);
        byPrimary.get(tag).push(item);
      }
      for (const tag of tagNames) {
        if (byPrimary.has(tag)) groups.push({ tag, items: byPrimary.get(tag) });
      }
    }
    const visibleTotal = tagFiltered.length;
    const tagBar = `
      <div class="plugin-tag-bar" role="group" aria-label="插件分区">
        <button class="plugin-tag-chip${selectedTag ? '' : ' active'}" type="button" data-plugin-tag="" aria-pressed="${selectedTag ? 'false' : 'true'}">全部<span>${all.length}</span></button>
        ${tagNames.map((tag) => `<button class="plugin-tag-chip${selectedTag === tag ? ' active' : ''}" type="button" data-plugin-tag="${esc(tag)}" aria-pressed="${selectedTag === tag ? 'true' : 'false'}">${esc(tag)}<span>${tagCounts.get(tag) || 0}</span></button>`).join('')}
      </div>`;

    wrap.innerHTML = `
      <div class="plugin-status ${workerOk ? 'ok' : 'warn'}">
        <i class="dot ${workerOk ? 'ok' : 'warn'}"></i>
        <span>${workerOk ? 'Web Worker 可用；插件只在 Worker 执行，主线程回退已关闭' : '当前浏览器不支持 Worker，JS 插件将无法执行'}</span>
      </div>
      <div class="plugin-search-bar">
        <label class="plugin-search">
          <svg class="ui-icon" aria-hidden="true" focusable="false"><use href="#i-search"></use></svg>
          <input id="pluginSearch" data-plugin-search type="search" value="${esc(state.pluginQuery || '')}" placeholder="拼音搜索，如 wangyiyun / wyy" autocomplete="off" spellcheck="false" aria-label="搜索插件">
        </label>
        <span class="plugin-search-hint">全拼 / 首字母</span>
        ${query ? `<button class="btn tiny ghost" type="button" data-plugin-search-clear>清除</button>` : ''}
      </div>
      ${tagBar}
      <div class="plugin-store-bar" title="${esc(registryTitle)}">
        <span>插件注册表 · ${all.length} 个 · ${registryLabel}${query || selectedTag ? ` · 当前 ${visibleTotal} 个` : ''}${meta.updated ? ` · ${esc(meta.updated)}` : ''}</span>
        <span class="plugin-store-links">
          ${meta.spec ? `<a href="${esc(meta.spec)}" target="_blank" rel="noopener noreferrer">开发规范</a>` : ''}
          <a href="${esc(registryUrl)}" target="_blank" rel="noopener noreferrer">plugins.json</a>
          <button class="plugin-publish-link" type="button" data-plugin-refresh>刷新列表</button>
          <button class="plugin-publish-link" type="button" data-plugin-publish>发布插件</button>
        </span>
      </div>
      ${groups.length ? groups.map(({ tag, items }) => `
        <section class="plugin-section">
          <div class="plugin-section-head"><strong>${esc(tag)}</strong><span>${items.length} 个</span></div>
          <div class="plugin-grid">${items.map(({ entry, index }) => pluginCardHtml(entry, index)).join('')}</div>
        </section>`).join('') : `<div class="plugin-empty">没有匹配「${esc(query || selectedTag || '插件')}」的插件</div>`}
      <div class="plugin-status-line"><span>已安装 ${installedTotal} 个卡片</span><span>来源：内置 + 外部仓库 · 显示 ${visibleTotal}/${all.length}</span></div>
      <div class="css-block">
        <div class="css-head"><span>插件协议</span><span class="mono">ES module · spec 1.0</span></div>
        <p class="css-hint">插件导出 <code>run(ctx)</code> 返回 <code>{ view, values, series, rows, items, text }</code> 默认在 Worker 执行；插件不要操作 DOM 官方列表只收录经过检查的插件 </p>
      </div>`;
  }

  // ---- 设置窗口插件页：对齐旧 WinUI3 的分区行式布局 ----
  // 结构：插件（安装到页面）→ 已安装（开关/编辑/删除）→ 插件目录（筛选 + 安装）→ 添加自定义插件。
  // 行内按钮沿用 data-add-plugin / data-update-plugin / data-plugin-search 等属性，
  // 复用 #pluginCatalog 上既有的事件委托和安装/权限确认流程。
  function swPluginPageOf(w) {
    for (const p of state.config?.pages || []) {
      if ((p.widgets || []).some((x) => x && x.id === w.id)) return p;
    }
    return activePage();
  }

  function swPluginInstalledEntries() {
    const out = [];
    const seen = new Set();
    const add = (list, page) => {
      for (const w of Array.isArray(list) ? list : []) {
        if (!w || w.type !== 'jsplugin' || !w.id || seen.has(w.id)) continue;
        seen.add(w.id);
        out.push({ w, page });
      }
    };
    for (const p of state.config?.pages || []) add(p.widgets, p);
    add(state.config?.widgets, activePage());
    return out;
  }

  function swPluginCatalogRow(entry, index) {
    const installed = installedPluginWidgets(entry);
    const version = pluginVersionOf(entry);
    const available = !entry.unavailable;
    const stale = available && Boolean(version)
      && installed.some((w) => w.options?.pluginVersion && w.options.pluginVersion !== version);
    let desc = String(entry.description || '').trim() || `${entry.source || 'bundled'} 插件`;
    if (!available && entry.error) desc += ` · ${entry.error}`;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'sw-btn sw-plugin-install';
    if (!available) { btn.textContent = '不可用'; btn.disabled = true; }
    else if (stale) { btn.textContent = '更新'; btn.dataset.updatePlugin = String(index); }
    else { btn.textContent = installed.length ? '再添加' : '安装'; btn.dataset.addPlugin = String(index); }
    const ctrl = [];
    if (installed.length) {
      const badge = document.createElement('span');
      badge.className = 'sw-version';
      badge.textContent = `已安装 ${installed.length}`;
      ctrl.push(badge);
    }
    ctrl.push(btn);
    const row = swRow({
      icon: 'code',
      title: `${entry.name}${version ? `  v${version}` : ''}`,
      desc,
      keywords: `${entry.id || ''} ${(Array.isArray(entry.tags) ? entry.tags : []).join(' ')}`,
      ctrl,
    });
    row.dataset.pluginIndex = String(index);
    row.classList.add('sw-plugin-row');
    row.draggable = true;
    return row;
  }

  function swFindPluginById(id) {
    return allPluginWidgets().find((w) => w.id === id) || null;
  }

  // 已安装卡片所属插件目录里的下标：目录里没有对应条目时返回 -1
  function swPluginIndexForWidget(w, all) {
    const id = w?.options?.pluginId;
    const key = pluginKey(w?.options?.pluginUrl);
    return (all || []).findIndex((entry) => {
      if (id && entry.id && String(entry.id) === String(id)) return true;
      if (!id && entry.url && key) return pluginKey(entry.url) === key;
      return false;
    });
  }

  // 已安装行：拖动手柄 + 启用开关 + 再添加 + 设置 + 卸载
  function swInstalledRow(w, page, all) {
    const opts = w.options || {};
    const enabled = opts.pluginEnabled !== false;
    const meta = `${page?.name || '页面'} · ${opts.pluginVersion ? `v${opts.pluginVersion}` : '未标版本'} · ${opts.pluginUrl || ''}`;
    const title = w.title || 'JS 插件';
    const row = document.createElement('div');
    row.className = `sw-row sw-installed-row${enabled ? '' : ' is-disabled'}`;
    row.draggable = true;
    row.dataset.swPluginId = w.id;
    row.dataset.swPluginPage = page?.id || '';
    row.dataset.swTitle = title;
    row.dataset.swKeywords = `installed 已安装 启用 停用 设置 卸载 ${title} ${meta}`.toLowerCase();
    row.innerHTML = `<span class="sw-grip" title="拖动排序">${icon('grip')}</span>`
      + `<span class="sw-ico">${icon('code')}</span>`
      + `<div class="sw-text"><span class="sw-title-row"><span class="sw-title">${esc(title)}</span>`
      + `<em class="sw-pill off"${enabled ? ' hidden' : ''}>已停用</em></span>`
      + `<span class="sw-desc">${esc(meta)}</span></div>`;
    const ctrl = document.createElement('div');
    ctrl.className = 'sw-ctrl';
    const toggle = swToggle(enabled, (v) => {
      w.options = w.options || {};
      w.options.pluginEnabled = v;
      row.classList.toggle('is-disabled', !v);
      const pill = $('.sw-pill', row);
      if (pill) pill.hidden = v;
      persistSoon();
      const onActive = (state.config.widgets || []).some((x) => x.id === w.id);
      if (onActive) replaceWidgetCard(w);
      void syncPluginsWithNativeHost({ apply: true });
      swNotify(v ? `已启用 ${title}` : `已停用 ${title}`);
    });
    toggle.title = '启用 / 停用';
    toggle.setAttribute('aria-label', `启用或停用 ${title}`);
    // 右侧「未安装」栏只列当前页面未装的条目，这里保留旧版“再添加”能力
    const addBtn = swButton('再添加', () => {
      const index = swPluginIndexForWidget(w, all);
      if (index < 0) { swNotify('插件目录中没有找到对应条目'); return; }
      void installPlugin(index);
    });
    addBtn.classList.add('sw-installed-btn', 'sw-installed-add');
    addBtn.title = '再添加一个相同插件到当前页面';
    addBtn.setAttribute('aria-label', `再添加一个 ${title} 到当前页面`);
    const editBtn = swButton('设置', () => {
      const home = swPluginPageOf(w);
      if (home && state.config?.activePage !== home.id) switchPage(home.id);
      openEditModal(w.id);
    });
    editBtn.classList.add('sw-installed-btn');
    const delBtn = swButton('卸载', () => { void swUninstallPlugin(w); });
    delBtn.classList.add('sw-installed-btn', 'sw-installed-del');
    ctrl.append(toggle, addBtn, editBtn, delBtn);
    row.appendChild(ctrl);
    return row;
  }

  async function swUninstallPlugin(w) {
    if (!w) return;
    const home = swPluginPageOf(w);
    if (home && state.config?.activePage !== home.id) switchPage(home.id);
    await removeWidget(w.id);
    await syncPluginsWithNativeHost({ apply: true });
    if (state.swReady) void renderPluginCatalog();
  }

  function swEndPluginDrag() {
    const wrap = $('#pluginCatalog');
    state.swPluginDrag = null;
    if (!wrap) return;
    wrap.classList.remove('sw-dragging-installed', 'sw-dragging-catalog');
    $$('.dragging', wrap).forEach((el) => el.classList.remove('dragging'));
    $$('.sw-plugin-drop-over', wrap).forEach((el) => el.classList.remove('sw-plugin-drop-over'));
    const trash = $('#swPluginTrash', wrap);
    if (trash) trash.classList.remove('over');
  }

  // 只调整一页里 jsplugin 组件之间的相对顺序，其他类型组件位置不动
  function swApplyPluginOrder(list, orderedIds) {
    const pos = [];
    list.forEach((w, i) => { if (w && w.type === 'jsplugin') pos.push(i); });
    const ids = pos.map((i) => list[i].id);
    if (ids.length !== orderedIds.length) return false;
    const set = new Set(ids);
    if (!orderedIds.every((id) => set.has(id))) return false;
    if (ids.join('|') === orderedIds.join('|')) return false;
    const byId = new Map(list.map((w) => [w.id, w]));
    orderedIds.forEach((id, k) => { list[pos[k]] = byId.get(id); });
    return true;
  }

  function swCommitPluginOrder(pageId, orderedIds) {
    const page = (state.config?.pages || []).find((p) => p.id === pageId);
    if (!page || !orderedIds.length) return;
    let changed = false;
    if (state.config.activePage === pageId) {
      const list = state.config.widgets || [];
      changed = swApplyPluginOrder(list, orderedIds);
      page.widgets = list;
      if (changed) {
        const grid = $('#grid');
        for (const w of list) {
          const card = grid && $(`.card[data-id="${cssEscape(w.id)}"]`, grid);
          if (card) grid.appendChild(card);
        }
      }
    } else {
      changed = swApplyPluginOrder(page.widgets || [], orderedIds);
    }
    if (changed) {
      persistSoon();
      swNotify('已调整插件顺序');
    }
  }

  function renderSwPlugins(wrap, all) {
    const query = String(state.pluginQuery || '').trim();
    const meta = state.storeMeta || {};
    const registryOnline = meta.registryOrigin === 'online';
    const registryLabel = registryOnline ? '在线列表' : (meta.registryError ? '本地回退' : '本地内置');
    const registryUrl = meta.registryUrl || LOCAL_PLUGIN_REGISTRY;
    const registryTitle = registryOnline
      ? `在线读取：${meta.registryUrl}`
      : (meta.registryError ? `在线插件列表读取失败，已回退本地内置：${meta.registryError}` : '本地内置插件列表');
    wrap.innerHTML = '';
    wrap.classList.add('sw-plugins');

    wrap.appendChild(swHeader('插件'));
    const pages = state.config?.pages || [];
    const pageOptions = pages.map((p) => [p.id, p.name || p.id]);
    if (!pageOptions.length) pageOptions.push([state.config?.activePage || 'default', '当前页面']);
    const pageBox = swSelect(pageOptions, state.config?.activePage || pageOptions[0][0], (id) => {
      switchPage(id);
      void renderPluginCatalog();
    }, 160);
    wrap.appendChild(swRow({
      icon: 'grid', title: '安装到页面', desc: '右侧未安装插件安装到的目标页面',
      keywords: 'target page install 页面 目标', ctrl: pageBox,
    }));

    const entries = swPluginInstalledEntries();
    // 右侧只列当前目标页面未安装的插件；旧版已安装但仍可升级的条目单独置顶
    const fresh = [];
    const updates = [];
    all.forEach((entry, index) => {
      const installed = installedPluginWidgets(entry);
      const version = pluginVersionOf(entry);
      const available = !entry.unavailable;
      const stale = available && Boolean(version)
        && installed.some((w) => w.options?.pluginVersion && w.options.pluginVersion !== version);
      if (stale) updates.push({ entry, index });
      else if (!installed.length) fresh.push({ entry, index });
    });
    const matchEntry = ({ entry }) => pluginMatchesSearch(entry, query);
    const visibleFresh = fresh.filter(matchEntry);
    const visibleUpdates = updates.filter(matchEntry);
    const shown = visibleFresh.length + visibleUpdates.length;

    const layout = document.createElement('div');
    layout.className = 'sw-plugins-layout';

    // ---------- 左栏：已安装 ----------
    const leftCol = document.createElement('section');
    leftCol.className = 'sw-plugins-col sw-plugins-col-installed';
    const leftHead = document.createElement('div');
    leftHead.className = 'sw-plugins-col-head';
    leftHead.innerHTML = `<span class="sw-plugins-col-title">已安装<em class="sw-plugins-count">${entries.length}</em></span>`
      + '<span class="sw-plugins-col-hint">拖动排序 · 拖到底部卸载</span>';
    leftHead.title = `所有页面已安装的插件共 ${entries.length} 个`;
    leftCol.appendChild(leftHead);
    const installedBox = document.createElement('div');
    installedBox.id = 'swPluginInstalled';
    installedBox.className = 'sw-plugin-dropzone sw-plugin-list sw-plugin-installed-list';
    if (!entries.length) {
      const empty = document.createElement('div');
      empty.className = 'sw-plugin-empty';
      empty.innerHTML = `${icon('code')}<span>还没有安装插件<br>从右侧拖动或点「安装」添加</span>`;
      installedBox.appendChild(empty);
    }
    for (const { w, page } of entries) installedBox.appendChild(swInstalledRow(w, page, all));
    leftCol.appendChild(installedBox);
    const trash = document.createElement('div');
    trash.className = 'sw-plugin-trash';
    trash.id = 'swPluginTrash';
    trash.innerHTML = `${icon('trash')}<span>拖到这里卸载</span>`;
    leftCol.appendChild(trash);
    layout.appendChild(leftCol);

    // ---------- 右栏：未安装 ----------
    const rightCol = document.createElement('section');
    rightCol.className = 'sw-plugins-col sw-plugins-col-available';
    const rightHead = document.createElement('div');
    rightHead.className = 'sw-plugins-col-head';
    const rightTitle = document.createElement('span');
    rightTitle.className = 'sw-plugins-col-title';
    rightTitle.innerHTML = `未安装<em class="sw-plugins-count">${fresh.length}</em>`
      + (updates.length ? `<em class="sw-plugins-count warn">可更新 ${updates.length}</em>` : '');
    rightTitle.title = '未安装到上方所选页面的插件';
    rightHead.appendChild(rightTitle);
    const filter = document.createElement('input');
    filter.type = 'search';
    filter.id = 'pluginSearch';
    filter.dataset.pluginSearch = '';
    filter.className = 'sw-input sw-plugin-filter sw-plugins-search';
    filter.placeholder = '筛选未安装… 支持拼音';
    filter.value = state.pluginQuery || '';
    filter.autocomplete = 'off';
    filter.spellcheck = false;
    rightHead.appendChild(filter);
    rightCol.appendChild(rightHead);

    const catalogBox = document.createElement('div');
    catalogBox.id = 'swPluginCatalog';
    catalogBox.className = 'sw-plugin-list sw-plugin-available-list';
    if (!all.length) {
      catalogBox.appendChild(swMuted('插件目录为空'));
    } else if (!shown) {
      const empty = document.createElement('div');
      empty.className = 'sw-plugin-empty';
      const msg = query
        ? `没有匹配「${query}」的未安装插件`
        : (fresh.length === 0 && updates.length === 0 ? '所有插件都已安装' : '没有可安装的插件');
      empty.innerHTML = `${icon('check')}<span>${esc(msg)}</span>`;
      catalogBox.appendChild(empty);
    } else {
      if (visibleUpdates.length) {
        const group = document.createElement('div');
        group.className = 'sw-plugin-group';
        const gh = document.createElement('div');
        gh.className = 'sw-plugin-group-head';
        gh.innerHTML = `可更新<em>${visibleUpdates.length}</em>`;
        group.appendChild(gh);
        for (const { entry, index } of visibleUpdates) group.appendChild(swPluginCatalogRow(entry, index));
        catalogBox.appendChild(group);
      }
      for (const { entry, index } of visibleFresh) catalogBox.appendChild(swPluginCatalogRow(entry, index));
    }
    rightCol.appendChild(catalogBox);

    const foot = document.createElement('div');
    foot.className = 'sw-plugins-col-foot';
    const custom = swButton('添加自定义插件…', () => {
      const preset = presetOf('jsplugin');
      if (!preset) return;
      state.modal = { mode: 'add', step: 2, preset };
      renderWidgetForm(preset, null);
      showModal();
    });
    custom.classList.add('sw-plugin-custom');
    const links = document.createElement('div');
    links.className = 'sw-plugin-links';
    links.title = registryTitle;
    links.innerHTML = `<span>共 ${all.length} 个 · 未安装 ${fresh.length}${updates.length ? ` · 可更新 ${updates.length}` : ''}${query ? ` · 匹配 ${shown}` : ''} · ${registryLabel}</span>`
      + '<button type="button" class="sw-link" data-plugin-refresh>刷新列表</button>'
      + '<button type="button" class="sw-link" data-plugin-publish>发布插件</button>'
      + `<a class="sw-link" href="${esc(registryUrl)}" target="_blank" rel="noopener noreferrer">plugins.json</a>`;
    foot.append(custom, links);
    rightCol.appendChild(foot);
    layout.appendChild(rightCol);

    wrap.appendChild(layout);
    wrap.appendChild(swMuted('拖右侧插件到左侧「已安装」区域即可安装 · 拖已安装行可排序 拖到最底部垃圾桶卸载 · 插件在 Web Worker 中按声明权限运行'));
  }

  // 单个插件的安装、移除、更新只动它自己的卡片。之前这里统一走
  // renderAll()，会清空网格并重建所有卡片，导致所有插件被一起重新拉数据。
  function disposeWidgetRuntime(id) {
    const timer = state.timers.get(id);
    if (timer) clearTimeout(timer);
    state.timers.delete(id);
    const pl = players.get(id);
    if (pl) {
      try { pl.audio.pause(); } catch (_) { /* ignore */ }
      dropDock(pl);
      players.delete(id);
    }
  }

  function detachWidgetCard(id) {
    disposeWidgetRuntime(id);
    const grid = $('#grid');
    if (!grid) return;
    const card = $(`.card[data-id="${cssEscape(id)}"]`, grid);
    if (card) card.remove();
  }

  function appendWidgetCard(w) {
    const grid = $('#grid');
    if (!grid) return;
    if (grid.querySelector('.page-empty')) grid.innerHTML = '';
    grid.appendChild(buildCard(w));
    loadWidget(w);
  }

  function replaceWidgetCard(w) {
    const grid = $('#grid');
    if (!grid) return;
    disposeWidgetRuntime(w.id);
    const old = $(`.card[data-id="${cssEscape(w.id)}"]`, grid);
    const card = buildCard(w);
    if (old) old.replaceWith(card);
    else grid.appendChild(card);
    loadWidget(w, true);
  }

  function updatePluginCatalogCard(index) {
    const wrap = $('#pluginCatalog');
    // 设置窗口的行式布局没有卡片，直接整体重绘（目录数据已水合，不重新拉取）
    if (state.swReady) { if (wrap) void renderPluginCatalog(); return Boolean(wrap); }
    const list = state.pluginList || BUILTIN_PLUGINS;
    const entry = list[index];
    if (!wrap || !entry) return false;
    const current = wrap.querySelector(`.plugin-card[data-plugin-index="${index}"]`);
    if (!current) return false;
    const holder = document.createElement('div');
    holder.innerHTML = pluginCardHtml(entry, index).trim();
    const next = holder.firstElementChild;
    if (!next) return false;
    current.replaceWith(next);
    const total = list.reduce((n, item) => n + installedPluginWidgets(item).length, 0);
    const count = wrap.querySelector('.plugin-status-line span');
    if (count) count.textContent = `已安装 ${total} 个卡片`;
    return true;
  }

  function encodePluginCachePath(relativePath) {
    return String(relativePath || '')
      .replace(/^\.?\//, '')
      .split('/')
      .filter(Boolean)
      .map(encodeURIComponent)
      .join('/');
  }

  // 验签通过后把注册表条目的远程 CDN 地址换成本地 plugin-cache 同源地址，
  // 这样 plugin.js 及其相对 import/资源也走已校验的落盘副本，而不是继续远程加载。
  function localizeStagedPluginEntry(entry, data) {
    if (!entry || !data?.urlPath || data.trust?.verified !== true) return false;
    const base = String(data.urlPath).endsWith('/') ? data.urlPath : `${data.urlPath}/`;
    const entryFile = encodePluginCachePath(data.entryFile || 'plugin.js');
    const manifestFile = encodePluginCachePath(data.manifestFile || 'plugin.manifest.json');
    if (!entryFile || !manifestFile) return false;
    entry.url = `${base}${entryFile}`;
    entry.manifestUrl = `${base}${manifestFile}`;
    entry.localStaged = true;
    return true;
  }

  async function stageExternalPlugin(entry, manifest, trustResult = null) {
    const isRepo = entry?.source === 'repo' || Boolean(entry?.repo);
    if (!isRepo) return null;
    const hasSidecar = Boolean(manifest?.sidecar);
    const hasAttestation = Boolean(trustResult?.envelope);
    // Python sidecar 必须落盘才能启动；纯 JS 插件只有拿到 Worker 凭证时才本地化，
    // 未签发的 JS 插件保持原有 CDN 远程加载（安装确认框仍会提示未验证）。
    if (!hasSidecar && !hasAttestation) return null;
    const repo = String(entry.repo || '').trim();
    const ref = String(entry.resolvedRef || entry.ref || '').trim();
    if (!repo || !ref || ref === 'latest') {
      throw new Error('外部插件缺少固定版本 tag，无法准备本地插件文件');
    }
    const manifestFile = String(entry.manifest || 'plugin.manifest.json').trim() || 'plugin.manifest.json';
    // envelope 由 Worker 签发、浏览器已拉取；Native Host 会用内置根公钥独立验签并比对落盘哈希。
    const attestation = trustResult?.envelope || null;
    let snapshot = null;
    if (entry.snapshotUrl) {
      try {
        const response = await fetchPluginTrust(entry.snapshotUrl, 7000);
        snapshot = response;
      } catch (_) { /* GitHub 源仍可作为回退 */ }
    }
    let res;
    try {
      res = await fetch('/plugins/stage', {
        method: 'POST',
        cache: 'no-store',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: manifest.id,
          repo,
          ref,
          path: entry.path || '',
          manifest: manifestFile,
          attestation,
          snapshot,
        }),
      });
    } catch (err) {
      throw new Error(`Native Host 未响应：${err.message || err}`);
    }
    let data = null;
    try { data = await res.json(); } catch (_) { /* 非 JSON 错误体 */ }
    if (!res.ok || !data || data.ok !== true) {
      throw new Error((data && data.error) || `HTTP ${res.status}`);
    }
    localizeStagedPluginEntry(entry, data);
    return data;
  }

  async function installPlugin(index) {
    const entry = (state.pluginList || BUILTIN_PLUGINS)[index];
    if (!entry || !state.config) return;
    if (entry.unavailable) {
      toast(`插件不可用：${entry.error || 'manifest 读取失败'}`, 'err');
      return;
    }
    let manifest;
    try {
      manifest = await loadManifestForEntry(entry);
    } catch (err) {
      toast(`插件 manifest 无效：${err.message || err}`, 'err');
      return;
    }
    const version = pluginVersionOf(entry);
    if (!version) {
      toast('插件 manifest 缺少版本号', 'err');
      return;
    }
    const installed = installedPluginWidgets(entry);
    const stale = installed.some((w) => w.options?.pluginVersion && w.options.pluginVersion !== version);
    const previousPermissions = stale
      ? (installed.map((w) => w.options?.pluginPermissions).find(Boolean) || null)
      : null;
    if (!(await confirmPluginInstall(entry, manifest, previousPermissions, stale))) return;
    try {
      // 复用安装确认框已经拉取/验过的凭证结果（内部有缓存）；拿不到时按无凭证处理，不阻断安装。
      let pluginTrust = null;
      try {
        pluginTrust = await loadPluginTrustResult(entry, manifest);
      } catch (_) { /* 凭证缺失不阻止安装，Native Host 会标记 verified=false */ }
      await stageExternalPlugin(entry, manifest, pluginTrust);
    } catch (err) {
      toast(`插件准备失败：${err.message || err}`, 'err');
      return;
    }
    if (stale) {
      installed.forEach((w) => {
        w.options = w.options || {};
        const pluginRef = entry.resolvedRef || entry.ref || entry.commit || '';
        const pluginPath = entry.path || '';
        const pluginAttestationUrl = entry.attestationUrl || entry.attestation || '';
        w.options.pluginId = entry.id;
        w.options.pluginUrl = versionedPluginUrl(entry.url, version);
        w.options.pluginVersion = version;
        w.options.pluginPermissions = pluginPermissionsOf(manifest);
        w.options.manifestUrl = entry.manifestUrl || PluginSecurity.deriveManifestUrl(entry.url, '');
        w.options.pluginSource = entry.source || w.options.pluginSource || 'manifest';
        w.options.pluginRepo = entry.repo || '';
        w.options.pluginRef = pluginRef;
        w.options.pluginPath = pluginPath;
        w.options.pluginAttestationUrl = pluginAttestationUrl;
      });
      await saveConfig({ silent: true });
      await Promise.all(installed.map((w) => loadWidget(w, true)));
      if (!updatePluginCatalogCard(index)) await renderPluginCatalog();
      await syncPluginsWithNativeHost({ apply: true });
      toast(`已更新插件：${entry.name} v${version}`);
      return;
    }
    await addBuiltinPlugin(index, manifest);
  }

  async function removeInstalledPlugin(index) {
    const entry = (state.pluginList || BUILTIN_PLUGINS)[index];
    if (!entry || !state.config) return;
    const matches = installedPluginWidgets(entry);
    if (!matches.length) return;
    if (!(await shellConfirm(`移除「${entry.name}」的 ${matches.length} 个卡片？`, { title: '移除插件', okText: '移除' }))) return;
    const ids = new Set(matches.map((w) => w.id));
    state.config.widgets = state.config.widgets.filter((w) => !ids.has(w.id));
    ids.forEach(detachWidgetCard);
    await saveConfig({ silent: true });
    if (!state.config.widgets.length) renderAll();
    else renderWidgetList();
    if (!updatePluginCatalogCard(index)) await renderPluginCatalog();
    await syncPluginsWithNativeHost({ apply: true });
    toast(`已移除插件：${entry.name}`);
  }

  function createPluginWidget(entry, manifest) {
    return {
      id: uniqueId('jsplugin'),
      type: 'jsplugin',
      title: entry.name,
      size: entry.size || 'medium',
      options: {
        pluginId: entry.id,
        pluginUrl: versionedPluginUrl(entry.url, entry.version || manifest.version),
        manifestUrl: entry.manifestUrl || (PluginSecurity ? PluginSecurity.deriveManifestUrl(entry.url, '') : ''),
        pluginVersion: entry.version || manifest.version || '1.0.0',
        pluginPermissions: pluginPermissionsOf(manifest),
        pluginEnabled: true,
        pluginSource: entry.source || 'manifest',
        pluginRepo: entry.repo || '',
        pluginRef: entry.resolvedRef || entry.ref || entry.commit || '',
        pluginPath: entry.path || '',
        pluginAttestationUrl: entry.attestationUrl || entry.attestation || '',
        pluginDescription: entry.description || manifest.description || '',
        runtime: 'worker',
        timeout: 8000,
        refresh: 60,
        ...(entry.options || {}),
      },
    };
  }

  async function addBuiltinPlugin(index, manifest) {
    const entry = (state.pluginList || BUILTIN_PLUGINS)[index];
    if (!entry || !state.config) return;
    const widget = createPluginWidget(entry, manifest);
    state.config.widgets.push(widget);
    await saveConfig({ silent: true });
    appendWidgetCard(widget);
    renderWidgetList();
    if (!updatePluginCatalogCard(index)) await renderPluginCatalog();
    await syncPluginsWithNativeHost({ apply: true });
    toast(`已安装插件：${entry.name}`);
  }

  function sizeOptions(cur) {
    return SIZES.map(([v, l]) => `<option value="${v}" ${cur === v ? 'selected' : ''}>${l}</option>`).join('');
  }

  function sizeLabel(v) {
    return (SIZES.find(([k]) => k === v) || [v, v])[1];
  }

  function renderWidgetList() {
    const list = $('#widgetList');
    if (!list) return;
    const widgets = state.config?.widgets || [];
    if (!widgets.length) {
      list.innerHTML = '<p class="empty">还没有组件 点击下方按钮添加 </p>';
      return;
    }
    list.innerHTML = widgets
      .map((w, i) => {
        const preset = presetOf(w.type);
        return `
          <div class="w-row" draggable="true" data-id="${esc(w.id)}" style="--row-i:${i}">
            <span class="w-grip" title="拖动排序">${icon('grip')}</span>
            <div class="w-info">
              <div class="w-title">${esc(w.title || w.id)}</div>
              <div class="w-type">${esc(preset?.name || w.type)}</div>
            </div>
            <select class="w-size" data-size="${esc(w.id)}" title="尺寸">
              ${sizeOptions(w.size || 'medium')}
            </select>
            <button class="mini-btn" data-edit="${esc(w.id)}" title="编辑">${icon('edit')}</button>
            <button class="mini-btn" data-del="${esc(w.id)}" title="删除">${icon('close')}</button>
          </div>`;
      })
      .join('');
  }

  // ---------- 拖动排序 ----------
  function bindWidgetList() {
    const list = $('#widgetList');
    if (!list) return;

    list.addEventListener('click', (e) => {
      const edit = e.target.closest('[data-edit]');
      if (edit) { openEditModal(edit.dataset.edit); return; }
      const del = e.target.closest('[data-del]');
      if (del) { removeWidget(del.dataset.del); return; }
    });

    list.addEventListener('change', (e) => {
      const sel = e.target.closest('[data-size]');
      if (!sel) return;
      const w = (state.config.widgets || []).find((x) => x.id === sel.dataset.size);
      if (!w) return;
      w.size = sel.value;
      const d = defaultRect(w, state.cols);
      w.w = d.w; w.h = d.h;
      delete w.x; delete w.y;
      const card = $(`.card[data-id="${cssEscape(w.id)}"]`);
      if (card) card.className = `card size-${w.size}`;
      updateGridCols();
      renderWidgetList();
      persistSoon();
    });

    list.addEventListener('dragstart', (e) => {
      const row = e.target.closest('.w-row');
      if (!row) return;
      state.dragId = row.dataset.id;
      row.classList.add('dragging');
      e.dataTransfer.effectAllowed = 'move';
      try { e.dataTransfer.setData('text/plain', state.dragId); } catch (_) { /* ignore */ }
    });

    list.addEventListener('dragover', (e) => {
      if (!state.dragId) return;
      e.preventDefault();
      const row = e.target.closest('.w-row');
      if (!row || row.dataset.id === state.dragId) return;
      const dragRow = $(`.w-row[data-id="${cssEscape(state.dragId)}"]`, list);
      if (!dragRow) return;
      const rect = row.getBoundingClientRect();
      const before = e.clientY < rect.top + rect.height / 2;
      const parent = row.parentNode;
      if (before) parent.insertBefore(dragRow, row);
      else parent.insertBefore(dragRow, row.nextSibling);
    });

    list.addEventListener('dragend', () => {
      if (!state.dragId) return;
      const order = $$('.w-row', list).map((r) => r.dataset.id);
      const map = new Map((state.config.widgets || []).map((w) => [w.id, w]));
      state.config.widgets = order.map((id) => map.get(id)).filter(Boolean);
      const grid = $('#grid');
      for (const w of state.config.widgets) {
        const card = $(`.card[data-id="${cssEscape(w.id)}"]`, grid);
        if (card) grid.appendChild(card);
      }
      $$('.w-row', list).forEach((r) => r.classList.remove('dragging'));
      state.dragId = null;
      renderWidgetList();
      persistSoon();
    });
  }

  async function removeWidget(id) {
    const w = (state.config.widgets || []).find((x) => x.id === id);
    if (!w) return;
    if (!(await shellConfirm(`删除组件「${w.title || w.id}」？`, { title: '删除组件', okText: '删除' }))) return;
    state.config.widgets = state.config.widgets.filter((x) => x.id !== id);
    detachWidgetCard(id);
    // 先保存再删卡，避免新配置还没落盘就继续拉组件数据导致 404
    await saveConfig({ silent: true });
    if (!state.config.widgets.length) renderAll();
    else renderWidgetList();
  }

  // ---------- 弹窗 ----------
  function showModal() {
    const m = $('#modal');
    m.hidden = false;
    revealIdle();
    resetIdleTimer();
  }

  // ---------- 网易云扫码登录（需要自建 NeteaseCloudMusicApi） ----------
  function stopNcmLogin() {
    if (ncmPoll) { clearInterval(ncmPoll); ncmPoll = null; }
  }

  async function fetchJsonLoose(url, timeout = 8000) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeout);
    try {
      const res = await fetch(url, { headers: { Accept: 'application/json' }, signal: ctrl.signal });
      const text = await res.text();
      let data;
      try { data = JSON.parse(text); }
      catch (_) { throw new Error(`接口返回的不是 JSON（HTTP ${res.status}）`); }
      if (!res.ok) throw new Error((data && (data.message || data.msg)) || `HTTP ${res.status}`);
      return data;
    } finally {
      clearTimeout(timer);
    }
  }

  function ncmCandidates() {
    const out = [];
    const add = (url) => {
      const u = String(url || '').trim().replace(/\/+$/, '');
      if (u && !out.includes(u)) out.push(u);
    };
    const host = location.hostname;
    add('http://127.0.0.1:3000');
    add('http://localhost:3000');
    if (host && host !== '127.0.0.1' && host !== 'localhost' && !host.endsWith('.github.io') && !host.endsWith('.pages.dev')) {
      add(`${location.protocol === 'https:' ? 'https:' : 'http:'}//${host}:3000`);
    }
    return out;
  }

  async function detectNcmApi() {
    for (const base of ncmCandidates()) {
      try {
        const data = await fetchJsonLoose(`${base}/login/qr/key?timestamp=${Date.now()}`, 2500);
        const key = (data && ((data.data && data.data.unikey) || data.unikey)) || '';
        if (key) return base;
      } catch (_) { /* 继续试下一个 */ }
    }
    return '';
  }

  async function detectNcmFromButton(btn) {
    const wrap = btn.closest('.ncm-login');
    const body = $('#modalBody');
    const apiInput = body && body.querySelector('[data-field="api"]');
    const line = wrap && wrap.querySelector('[data-ncm-detect-status]');
    btn.disabled = true;
    if (line) line.textContent = '正在检测 127.0.0.1:3000 / localhost:3000…';
    const api = await detectNcmApi();
    if (api && apiInput) {
      apiInput.value = api;
      apiInput.dispatchEvent(new Event('input', { bubbles: true }));
      if (line) line.textContent = `已发现 ${api} 现在可以扫码登录`;
      toast('已发现本机网易云 API');
    } else if (line) {
      line.textContent = '没有发现 请先启动 NeteaseCloudMusicApi；HTTPS 页面需要 HTTPS 接口地址 ';
    }
    btn.disabled = false;
  }

  async function startNcmLogin(btn) {
    stopNcmLogin();
    const body = $('#modalBody');
    const apiInput = body && body.querySelector('[data-field="api"]');
    const cookieInput = body && body.querySelector('[data-field="cookie"]');
    const playlistInput = body && body.querySelector('[data-field="playlist"]');
    const adapterInput = body && body.querySelector('[data-field="adapter"]');
    const wrap = btn.closest('.ncm-login');
    const box = wrap && wrap.querySelector('[data-ncm-box]');
    let api = String(apiInput?.value || '').trim().replace(/\/+$/, '');
    if (!box) return;
    const status = (text) => {
      box.innerHTML = `<div class="ncm-status">${esc(text)}</div>`;
    };
    btn.disabled = true;
    if (!api || /meting/i.test(api)) {
      status('正在查找本机 NeteaseCloudMusicApi…');
      api = await detectNcmApi();
      if (!api) {
        const httpsHint = location.protocol === 'https:'
          ? '当前页面是 HTTPS 浏览器会拦截 http://127.0.0.1:3000；请用 Go 版同源地址 或给 NCM API 配 HTTPS 反向代理 '
          : '先运行 docker run -d -p 3000:3000 binaryify/netease_cloud_music_api 再点扫码；也可以手动填写接口地址 ';
        status(`没有发现本机 NCM API ${httpsHint}`);
        btn.disabled = false;
        return;
      }
      if (apiInput) {
        apiInput.value = api;
        apiInput.dispatchEvent(new Event('input', { bubbles: true }));
      }
    }
    status('正在获取二维码…');
    try {
      const keyData = await fetchJsonLoose(`${api}/login/qr/key?timestamp=${Date.now()}`, 8000);
      const key = (keyData.data && keyData.data.unikey) || keyData.unikey;
      if (!key) throw new Error('接口没有返回二维码 key');
      const qrData = await fetchJsonLoose(`${api}/login/qr/create?key=${encodeURIComponent(key)}&qrimg=true&timestamp=${Date.now()}`, 8000);
      const qrimg = (qrData.data && qrData.data.qrimg) || qrData.qrimg;
      if (!qrimg) throw new Error('接口没有返回二维码图片');
      box.innerHTML = `<div class="ncm-qr"><img src="${esc(qrimg)}" alt="网易云音乐登录二维码"></div><div class="ncm-status" data-ncm-status>请用网易云音乐 App 扫码</div>`;
      let busy = false;
      ncmPoll = setInterval(async () => {
        if (busy) return;
        busy = true;
        try {
          const check = await fetchJsonLoose(`${api}/login/qr/check?key=${encodeURIComponent(key)}&timestamp=${Date.now()}`, 8000);
          const code = Number(check.code);
          const line = box.querySelector('[data-ncm-status]');
          if (code === 802 && line) line.textContent = '已扫码 请在手机上确认';
          if (code === 800) { stopNcmLogin(); if (line) line.textContent = '二维码已过期 请重新点击扫码'; btn.disabled = false; }
          if (code === 803) {
            stopNcmLogin();
            btn.disabled = false;
            const cookie = String(check.cookie || '');
            if (cookieInput && cookie) cookieInput.value = cookie;
            if (adapterInput) adapterInput.value = 'ncm';
            let msg = cookie ? '登录成功 Cookie 已填入' : '登录成功 但没有拿到 Cookie';
            try {
              const ck = `cookie=${encodeURIComponent(cookie)}`;
              const acc = await fetchJsonLoose(`${api}/user/account?${ck}`, 8000);
              const uid = (acc.profile && acc.profile.userId) || (acc.account && acc.account.id);
              if (uid) {
                const list = await fetchJsonLoose(`${api}/user/playlist?uid=${encodeURIComponent(uid)}&limit=1000&${ck}`, 8000);
                const arr = (list && list.playlist) || [];
                const liked = arr.find((p) => Number(p.specialType) === 5) || arr[0];
                if (liked && playlistInput) {
                  playlistInput.value = String(liked.id || '');
                  msg += ` 已自动绑定「${liked.name || '我的歌单'}」`;
                }
              }
            } catch (_) { msg += '；自动绑定失败 可手动填歌单 ID'; }
            if (box) box.innerHTML = `<div class="ncm-status ok">${esc(msg)} 点击保存生效 </div>`;
          }
        } catch (err) {
          const line = box.querySelector('[data-ncm-status]');
          if (line) line.textContent = `检查登录状态失败：${err.message || err}`;
        } finally { busy = false; }
      }, 2000);
    } catch (err) {
      btn.disabled = false;
      status(`获取二维码失败：${err.message || err}（检查接口地址和 CORS）`);
    }
  }

  function closeModal() {
    stopNcmLogin();
    const m = $('#modal');
    m.hidden = true;
    const card = $('#modalCard');
    if (card) card.classList.remove('sw-plugin-modal', 'sw-widget-modal');
    const cancel = $('#modalCancel');
    if (cancel) cancel.textContent = '取消';
    state.modal = null;
    resetIdleTimer();
  }

  function openAddModal() {
    state.modal = { mode: 'add', step: 1 };
    $('#modalTitle').textContent = '添加组件';
    $('#modalBody').innerHTML = `
      <div class="preset-grid">
        ${state.presets.map((p) => `
          <button class="preset" data-type="${esc(p.type)}">
            <strong>${esc(p.name)}</strong>
            <span>${esc(p.description || '')}</span>
          </button>`).join('')}
      </div>`;
    $('#modalOk').style.display = 'none';
    showModal();
  }

  function openEditModal(id) {
    const w = (state.config.widgets || []).find((x) => x.id === id);
    if (!w) return;
    const preset = presetOf(w.type);
    if (!preset) { toast('未找到该组件类型', 'err'); return; }
    state.modal = { mode: 'edit', step: 2, preset, id };
    renderWidgetForm(preset, w);
    showModal();
  }

  function mountFormHtml(target, html) {
    const holder = document.createElement('div');
    holder.innerHTML = html;
    target.replaceChildren(...holder.childNodes);
  }

  // ---- 设置窗口的 JS 插件二级页面：插件信息头 + 简略/详细 双模式 ----
  // 简略只展示插件 manifest 的 settings 配置项（自定义新建时额外给出 名称 + 插件地址）；
  // 详细展示卡片、来源、运行参数与插件配置。两套字段共用同一批 DOM 节点，切模式只挪位置，
  // 隐藏的字段仍在 DOM 里，collectForm() 不会丢值。
  function swSetPluginEmpty(text) {
    const slot = $('#pluginSettingsSlot');
    if (!slot) return;
    mountFormHtml(slot, `<div class="sw-pm-empty">${icon('code')}<span>${esc(text)}</span></div>`);
  }

  function swUpdatePluginHero(manifest, opts = {}) {
    const root = $('#swPluginEditor');
    if (!root) return;
    const mode = state.modal?.mode;
    const titleInput = $('#fTitle');
    const nameEl = $('#swPmName');
    if (mode === 'add' && titleInput && titleInput.dataset.auto !== '0' && manifest.name) {
      titleInput.value = manifest.name;
    }
    if (nameEl) nameEl.textContent = (titleInput?.value || manifest.name || 'JS 插件').trim() || 'JS 插件';
    const ver = $('#swPmVersion');
    if (ver) {
      const v = String(manifest.version || opts.pluginVersion || '').trim();
      ver.textContent = v ? `v${v}` : '';
      ver.hidden = !v;
    }
    const src = $('#swPmSource');
    if (src) {
      const key = String(opts.pluginSource || (mode === 'add' ? 'custom' : '')).trim();
      const label = { bundled: '内置', repo: '外部仓库', manifest: '远程', url: '地址' }[key] || '自定义';
      src.textContent = label;
    }
    const desc = $('#swPmDesc');
    if (desc) desc.textContent = String(manifest.description || '这个插件没有填写描述');
    const chips = $('#swPmChips');
    if (chips) {
      const risk = String(manifest.risk || 'low');
      const riskLabel = PluginSecurity ? PluginSecurity.riskLabel(risk) : risk;
      const perms = PluginSecurity ? PluginSecurity.permissionText(manifest) : '';
      const permParts = perms ? perms.split('；').map((part) => part.trim()).filter(Boolean) : [];
      const tags = Array.isArray(manifest.tags) ? manifest.tags.slice(0, 4) : [];
      chips.innerHTML = `<span class="sw-pm-chip risk-${esc(risk)}">${esc(riskLabel)}</span>`
        + permParts.map((part) => `<span class="sw-pm-chip">${esc(part)}</span>`).join('')
        + (manifest.author ? `<span class="sw-pm-chip soft">${esc(manifest.author)}</span>` : '')
        + tags.map((tag) => `<span class="sw-pm-chip soft">${esc(tag)}</span>`).join('');
    }
  }

  function swSetPluginMode(mode) {
    const root = $('#swPluginEditor');
    if (!root) return;
    const simple = mode !== 'detail';
    root.dataset.mode = simple ? 'simple' : 'detail';
    $$('.sw-seg-btn', root).forEach((b) => {
      const on = b.dataset.pmMode === (simple ? 'simple' : 'detail');
      b.classList.toggle('active', on);
      b.setAttribute('aria-selected', on ? 'true' : 'false');
    });
    const simplePane = $('#swPmSimple', root);
    const detailPane = $('#swPmDetail', root);
    if (simplePane) simplePane.hidden = !simple;
    if (detailPane) detailPane.hidden = simple;
    const hint = $('#swPmModeHint', root);
    if (hint) hint.textContent = simple ? '只显示插件需要配置的项' : '显示全部字段 包括地址、运行参数与脚本';
    const isAdd = state.modal?.mode === 'add';
    const essentials = $('#swPmEssentials', root);
    const config = $('#swPmConfig', root);
    const titleField = $('#swPmFieldTitle', root);
    const urlField = $('#swPmFieldUrl', root);
    const essGrid = $('#swPmEssGrid', root);
    const cardGrid = $('#swPmCardGrid', root);
    const sourceGrid = $('#swPmSourceGrid', root);
    if (simple) {
      if (essentials) essentials.hidden = !isAdd;
      if (isAdd) {
        if (titleField && essGrid) essGrid.appendChild(titleField);
        if (urlField && essGrid) essGrid.appendChild(urlField);
      } else {
        if (titleField && cardGrid) cardGrid.insertBefore(titleField, cardGrid.firstChild);
        if (urlField && sourceGrid) sourceGrid.insertBefore(urlField, sourceGrid.firstChild);
      }
      const home = $('#swPmSimpleHome', root);
      if (config && home) home.appendChild(config);
    } else {
      if (essentials) essentials.hidden = true;
      if (titleField && cardGrid) cardGrid.insertBefore(titleField, cardGrid.firstChild);
      if (urlField && sourceGrid) sourceGrid.insertBefore(urlField, sourceGrid.firstChild);
      const home = $('#swPmSettingsHome', root);
      if (config && home) home.appendChild(config);
    }
  }

  function renderSwPluginEditor(preset, existing) {
    const opts = { ...(preset.defaultOptions || {}), ...((existing && existing.options) || {}) };
    const isAdd = !existing;
    const title = existing?.title || preset.defaultTitle || preset.name;
    const size = existing?.size || preset.defaultSize || 'medium';
    const card = $('#modalCard');
    card?.classList.add('sw-plugin-modal');
    $('#modalTitle').textContent = isAdd ? '添加 JS 插件' : '插件设置';
    $('#modalOk').textContent = isAdd ? '添加' : '保存';
    $('#modalOk').style.display = '';
    const fields = new Map((preset.fields || []).map((f) => [f.key, f]));
    const fieldHtml = (key) => {
      const f = fields.get(key);
      return f ? renderField(f, opts[key] ?? f.default) : '';
    };
    $('#modalBody').innerHTML = `
      <div class="sw-pm" id="swPluginEditor" data-mode="simple">
        <div class="sw-pm-hero">
          <span class="sw-pm-avatar">${icon('code')}</span>
          <div class="sw-pm-id">
            <div class="sw-pm-titlerow">
              <strong id="swPmName">${esc(title)}</strong>
              <span class="sw-pm-badge" id="swPmVersion" hidden></span>
              <span class="sw-pm-badge src" id="swPmSource">${isAdd ? '自定义' : ''}</span>
            </div>
            <div class="plugin-desc-card sw-pm-desc-card">
              <span class="plugin-desc-tag">简介</span>
              <p class="sw-pm-desc plugin-desc-text" id="swPmDesc">${isAdd ? '填写插件地址后自动读取 manifest 与可配置项' : '正在读取插件信息…'}</p>
            </div>
            <div class="sw-pm-chips" id="swPmChips"></div>
            <div class="sw-pm-trust" id="swPmTrust" hidden></div>
          </div>
        </div>
        <div class="sw-pm-bar">
          <div class="sw-seg" role="tablist" aria-label="显示模式">
            <button type="button" class="sw-seg-btn active" data-pm-mode="simple" role="tab" aria-selected="true">简略</button>
            <button type="button" class="sw-seg-btn" data-pm-mode="detail" role="tab" aria-selected="false">详细</button>
          </div>
          <span class="sw-pm-bar-hint" id="swPmModeHint">只显示插件需要配置的项</span>
        </div>
        <div class="sw-pm-pane" id="swPmSimple">
          <div class="sw-pm-sec" id="swPmEssentials" hidden>
            <div class="sw-pm-sec-head">基本信息</div>
            <div class="sw-pm-grid2" id="swPmEssGrid"></div>
            <p class="sw-pm-note">${icon('info')}<span>填好地址后会自动读取插件的 manifest 与可配置项</span></p>
          </div>
          <div id="swPmSimpleHome"></div>
        </div>
        <div class="sw-pm-pane" id="swPmDetail" hidden>
          <section class="sw-pm-sec">
            <div class="sw-pm-sec-head">卡片</div>
            <div class="sw-pm-grid2" id="swPmCardGrid">
              <label class="field" id="swPmFieldTitle"><span>标题</span><input id="fTitle" type="text" value="${esc(title)}"></label>
              <label class="field" id="swPmFieldSize"><span>尺寸</span><select id="fSize">${sizeOptions(size)}</select></label>
            </div>
            ${fieldHtml('openUrl')}
          </section>
          <section class="sw-pm-sec">
            <div class="sw-pm-sec-head">来源</div>
            <div class="sw-pm-grid2" id="swPmSourceGrid">
              ${fieldHtml('pluginUrl')}
              ${fieldHtml('manifestUrl')}
            </div>
            ${fieldHtml('pluginCode')}
          </section>
          <section class="sw-pm-sec">
            <div class="sw-pm-sec-head">运行</div>
            <div class="sw-pm-grid2" id="swPmRunGrid">
              ${fieldHtml('timeout')}
              ${fieldHtml('refresh')}
            </div>
          </section>
          <section class="sw-pm-sec sw-pm-readme-sec" id="swPmReadmeSec" hidden>
            <div class="sw-pm-sec-head">插件说明</div>
            <div class="plugin-readme" id="swPmReadme"></div>
          </section>
          <div id="swPmSettingsHome"></div>
        </div>
        <div class="sw-pm-sec sw-pm-config" id="swPmConfig">
          <div class="sw-pm-sec-head">插件配置</div>
          <div id="pluginSettingsSlot" class="sw-pm-slot"></div>
        </div>
      </div>`;
    const body = $('#modalBody');
    const urlField = $('[data-field="pluginUrl"]', body)?.closest('.field');
    if (urlField) urlField.id = 'swPmFieldUrl';
    const titleInput = $('#fTitle', body);
    titleInput?.addEventListener('input', () => {
      titleInput.dataset.auto = '0';
      const nameEl = $('#swPmName', body);
      if (nameEl) nameEl.textContent = titleInput.value.trim() || preset.name;
    });
    $$('.sw-seg-btn', body).forEach((btn) => {
      btn.addEventListener('click', () => swSetPluginMode(btn.dataset.pmMode));
    });
    swSetPluginMode('simple');
    hydratePluginSettings(opts);
  }

  // ---- 设置窗口的普通组件二级页面：组件信息头 + 简略/详细 双模式 ----
  // 简略只显示这个组件真正需要配置的项（天气与坐标、接口与提取字段等），
  // 详细再给出卡片标题、尺寸与全部参数。两套视图共用同一批字段 DOM 节点，
  // 切模式只挪位置，收在隐藏容器里的字段仍然会被 collectForm() 收集到。
  const SW_WIDGET_ICONS = {
    weather: 'cloud-sun', custom: 'globe', chart: 'activity', bookmarks: 'bookmark',
    alarm: 'clock', browser: 'terminal', runtime: 'cpu', jsplugin: 'code',
  };
  // 各组件在简略模式下的必要配置项；没有列出的组件按通用规则排除高级参数。
  const SW_WIDGET_ESSENTIALS = {
    weather: ['location', 'latitude', 'longitude', 'unit'],
    custom: ['url', 'method', 'fields'],
    chart: ['url', 'method', 'series', 'kind', 'unit'],
    bookmarks: ['links'],
    alarm: ['time', 'label', 'days'],
    browser: [],
    runtime: ['display', 'showCpu', 'showMemory', 'showDisk', 'showUptime', 'showFps', 'refresh'],
  };
  const SW_WIDGET_ADVANCED = new Set([
    'refresh', 'timeout', 'fixture', 'headers', 'body', 'labelsPath', 'max',
    'columns', 'sound', 'enabled', 'openUrl', 'manifestUrl', 'pluginCode', 'pluginUrl',
  ]);

  function swWidgetEssentials(preset) {
    const fields = preset.fields || [];
    if (Object.prototype.hasOwnProperty.call(SW_WIDGET_ESSENTIALS, preset.type)) {
      const allow = new Set(SW_WIDGET_ESSENTIALS[preset.type]);
      return fields.filter((f) => allow.has(f.key)).map((f) => f.key);
    }
    return fields.filter((f) => !SW_WIDGET_ADVANCED.has(f.key)).map((f) => f.key);
  }

  function swSetWidgetMode(mode) {
    const root = $('#swWidgetEditor');
    if (!root) return;
    const simple = mode !== 'detail';
    const essentials = (root.dataset.essentials || '').split(',').filter(Boolean);
    root.dataset.mode = simple ? 'simple' : 'detail';
    $$('.sw-seg-btn', root).forEach((b) => {
      const on = b.dataset.wmMode === (simple ? 'simple' : 'detail');
      b.classList.toggle('active', on);
      b.setAttribute('aria-selected', on ? 'true' : 'false');
    });
    const simplePane = $('#swWmSimple', root);
    const detailPane = $('#swWmDetail', root);
    if (simplePane) simplePane.hidden = !simple;
    if (detailPane) detailPane.hidden = simple;
    const hint = $('#swWmModeHint', root);
    if (hint) {
      hint.textContent = simple
        ? (essentials.length ? '只显示组件需要配置的项 标题与尺寸在详细里调整' : '这个组件无需额外配置 直接保存即可')
        : '显示全部字段 包括标题 尺寸与高级参数';
    }
    const nodes = $$('.sw-wm-field', root).sort((a, b) => Number(a.dataset.wmOrder) - Number(b.dataset.wmOrder));
    const simpleSec = $('#swWmSimpleSec', root);
    const emptyEl = $('#swWmSimpleEmpty', root);
    const simpleSlot = $('#swWmSimpleFields', root);
    const detailSlot = $('#swWmDetailFields', root);
    const spare = $('#swWmSpare', root);
    if (!simpleSlot || !detailSlot || !spare) return;
    if (simple) {
      const hasEssential = essentials.length > 0;
      if (simpleSec) simpleSec.hidden = !hasEssential;
      if (emptyEl) emptyEl.hidden = hasEssential;
      nodes.forEach((n) => {
        if (essentials.includes(n.dataset.wmField)) simpleSlot.appendChild(n);
        else spare.appendChild(n);
      });
    } else {
      nodes.forEach((n) => detailSlot.appendChild(n));
    }
  }

  function renderSwWidgetEditor(preset, existing) {
    const opts = { ...(preset.defaultOptions || {}), ...((existing && existing.options) || {}) };
    const isAdd = !existing;
    const title = existing?.title || preset.defaultTitle || preset.name;
    const size = existing?.size || preset.defaultSize || 'medium';
    const fields = preset.fields || [];
    const essentials = swWidgetEssentials(preset);
    const essSet = new Set(essentials);
    const iconName = SW_WIDGET_ICONS[preset.type] || 'grid';
    const card = $('#modalCard');
    card?.classList.add('sw-widget-modal');
    $('#modalTitle').textContent = isAdd ? `添加 · ${preset.name}` : '编辑组件';
    $('#modalOk').textContent = isAdd ? '添加' : '保存';
    $('#modalOk').style.display = '';
    const chips = [
      '<span class="sw-pm-chip">内置组件</span>',
      preset.clientOnly ? '<span class="sw-pm-chip">纯前端</span>' : '',
      `<span class="sw-pm-chip soft">${fields.length ? `${fields.length} 项参数` : '无参数'}</span>`,
    ].join('');
    const showType = title !== preset.name;
    $('#modalBody').innerHTML = `
      <div class="sw-pm" id="swWidgetEditor" data-mode="simple" data-essentials="${esc(essentials.join(','))}">
        <div class="sw-pm-hero">
          <span class="sw-pm-avatar">${icon(iconName)}</span>
          <div class="sw-pm-id">
            <div class="sw-pm-titlerow">
              <strong id="swWmName">${esc(title)}</strong>
              <span class="sw-pm-badge src" id="swWmType"${showType ? '' : ' hidden'}>${esc(preset.name)}</span>
            </div>
            <p class="sw-pm-desc" id="swWmDesc">${esc(preset.description || '这个组件没有填写描述')}</p>
            <div class="sw-pm-chips" id="swWmChips">${chips}</div>
          </div>
        </div>
        <div class="sw-pm-bar">
          <div class="sw-seg" role="tablist" aria-label="显示模式">
            <button type="button" class="sw-seg-btn active" data-wm-mode="simple" role="tab" aria-selected="true">简略</button>
            <button type="button" class="sw-seg-btn" data-wm-mode="detail" role="tab" aria-selected="false">详细</button>
          </div>
          <span class="sw-pm-bar-hint" id="swWmModeHint">只显示组件需要配置的项</span>
        </div>
        <div class="sw-pm-pane" id="swWmSimple">
          <div class="sw-pm-sec" id="swWmSimpleSec">
            <div class="sw-pm-sec-head">需要配置</div>
            <div class="sw-pm-settings" id="swWmSimpleFields"></div>
          </div>
          <div class="sw-pm-empty" id="swWmSimpleEmpty" hidden>${icon('check')}<span>这个组件不需要额外配置 直接保存即可</span></div>
        </div>
        <div class="sw-pm-pane" id="swWmDetail" hidden>
          <section class="sw-pm-sec">
            <div class="sw-pm-sec-head">卡片</div>
            <div class="sw-pm-grid2">
              <label class="field"><span>标题</span><input id="fTitle" type="text" value="${esc(title)}"></label>
              <label class="field"><span>尺寸</span><select id="fSize">${sizeOptions(size)}</select></label>
            </div>
          </section>
          <section class="sw-pm-sec">
            <div class="sw-pm-sec-head">组件参数</div>
            <div class="sw-pm-settings" id="swWmDetailFields"></div>
          </section>
        </div>
        <div id="swWmSpare" hidden></div>
      </div>`;
    const body = $('#modalBody');
    const titleInput = $('#fTitle', body);
    titleInput?.addEventListener('input', () => {
      const nameEl = $('#swWmName', body);
      if (nameEl) nameEl.textContent = titleInput.value.trim() || preset.defaultTitle || preset.name;
    });
    $$('.sw-seg-btn', body).forEach((btn) => {
      btn.addEventListener('click', () => swSetWidgetMode(btn.dataset.wmMode));
    });
    // 字段节点先生成到详细容器，再交给 swSetWidgetMode 按模式分流
    const detailSlot = $('#swWmDetailFields', body);
    fields.forEach((f, i) => {
      const holder = document.createElement('div');
      holder.innerHTML = renderField(f, opts[f.key]);
      const el = holder.firstElementChild;
      if (!el || !detailSlot) return;
      el.classList.add('sw-wm-field');
      el.dataset.wmField = f.key;
      el.dataset.wmOrder = String(i);
      detailSlot.appendChild(el);
    });
    swSetWidgetMode('simple');
  }

  function renderWidgetForm(preset, existing) {
    if (preset.type === 'jsplugin') renderSwPluginEditor(preset, existing);
    else renderSwWidgetEditor(preset, existing);
  }

  async function hydratePluginReadme(manifest, opts = {}) {
    const sec = $('#swPmReadmeSec');
    const box = $('#swPmReadme');
    if (!sec || !box || !window.OhmydeskReadme) return;
    sec.hidden = true;
    box.innerHTML = '';
    const pluginUrl = String(opts.pluginUrl || '').trim();
    const manifestUrl = String(manifest?.manifestUrl || opts.manifestUrl || '').trim();
    if (!pluginUrl && !manifestUrl) return;
    const found = await window.OhmydeskReadme.fetchReadme({ pluginUrl, manifestUrl });
    if (!found || !box.isConnected || state.modal?.preset?.type !== 'jsplugin') return;
    box.innerHTML = window.OhmydeskReadme.renderReadmeHtml(found.text);
    sec.hidden = !box.innerHTML.trim();
  }

  // 插件设置只从 manifest 读取，不再 import 插件代码；这样打开设置面板
  // 不会执行第三方插件的顶层代码，也不会在主线程给它 window/fetch。
  async function hydratePluginSettings(opts = {}) {
    const slot = $('#pluginSettingsSlot');
    if (!slot) return;
    const swEditor = $('#swPluginEditor');
    const raw = String(opts.pluginUrl || '').trim();
    const code = String(opts.pluginCode || '').trim();
    if (!raw && !code) {
      if (swEditor) swSetPluginEmpty('填写插件地址后 这里会列出插件需要配置的项');
      return;
    }
    try {
      const manifest = await loadPluginManifest(code ? (opts.manifestUrl || '') : raw, opts);
      const fields = Array.isArray(manifest.settings) ? manifest.settings : [];
      const custom = manifest.settingsHtml
        ? PluginSecurity.sanitizeSettingsHtml(manifest.settingsHtml)
        : '';
      const perms = `
        <div class="plugin-permission-note risk-${esc(manifest.risk)}">
          <b>${esc(PluginSecurity.riskLabel(manifest.risk))}</b>
          <span>${esc(PluginSecurity.permissionText(manifest))}</span>
        </div>`;
      // 设置窗口的插件二级页面：头和权限信息在 hero 里，槽位只渲染插件自己的配置项
      if (swEditor) {
        swUpdatePluginHero(manifest, opts);
        void hydratePluginTrust(manifest, opts);
        void hydratePluginReadme(manifest, opts);
        if (!fields.length && !custom) {
          swSetPluginEmpty('这个插件不需要额外配置 直接保存即可');
          return;
        }
        mountFormHtml(slot, `<div class="plugin-settings sw-pm-settings">${fields.map((f) => renderField(f, opts[f.key] ?? f.default)).join('')}${custom ? `<div class="plugin-settings-html">${custom}</div>` : ''}</div>`);
        void hydrateShortcutPickers(slot, opts);
        return;
      }
      if (!fields.length && !custom) {
        mountFormHtml(slot, `<div class="plugin-settings">${perms}</div>`);
        return;
      }
      mountFormHtml(slot, `
        <div class="plugin-settings">
          <div class="plugin-settings-head">插件设置</div>
          ${manifest.description ? `<p class="plugin-settings-desc">${esc(manifest.description)}</p>` : ''}
          ${Array.isArray(manifest.tags) && manifest.tags.length ? `<div class="plugin-settings-tags">${manifest.tags.map((tag) => `<span class="plugin-tag">${esc(tag)}</span>`).join('')}</div>` : ''}
          ${perms}
          ${fields.map((f) => renderField(f, opts[f.key] ?? f.default)).join('')}
          ${custom ? `<div class="plugin-settings-html">${custom}</div>` : ''}
        </div>`);
      void hydrateShortcutPickers(slot, opts);
    } catch (err) {
      if (swEditor) {
        swSetPluginEmpty(`manifest 加载失败：${err.message || '加载失败'}`);
        return;
      }
      mountFormHtml(slot, `<div class="plugin-settings"><div class="plugin-settings-head">插件设置</div><p class="css-hint">manifest 加载失败：${esc(err.message || '加载失败')}</p></div>`);
    }
  }

  function renderField(f, value) {
    const v = value ?? f.default ?? '';
    const hint = f.hint ? `<em class="hint">${esc(f.hint)}</em>` : '';
    switch (f.type) {
      case 'textarea': {
        const raw = typeof v === 'string' ? v : JSON.stringify(v, null, 2);
        return `<label class="field"><span>${esc(f.label)}${hint}</span><textarea data-field="${esc(f.key)}" spellcheck="false">${esc(raw)}</textarea></label>`;
      }
      case 'select':
        return `<label class="field"><span>${esc(f.label)}</span><select data-field="${esc(f.key)}">${(f.options || []).map((o) => `
          <option value="${esc(o.value)}" ${String(v) === String(o.value) ? 'selected' : ''}>${esc(o.label)}</option>`).join('')}</select></label>`;
      case 'switch':
        return `<label class="field switch-field"><span>${esc(f.label)}${hint}</span><input type="checkbox" data-field="${esc(f.key)}" ${v ? 'checked' : ''}></label>`;
      case 'list':
        return `<div class="field"><span>${esc(f.label)}${hint}</span>${renderListEditor(f, v)}</div>`;
      case 'shortcuts':
        return renderShortcutPicker(f, v);
      default:
        return `<label class="field"><span>${esc(f.label)}${hint}</span><input data-field="${esc(f.key)}" type="${f.secret ? 'password' : (f.type === 'number' ? 'number' : 'text')}" step="any" value="${esc(v)}" placeholder="${esc(f.placeholder || '')}" autocomplete="off" spellcheck="false"></label>`;
    }
  }

  function listGrid(cols) {
    return `grid-template-columns:${cols.map(() => 'minmax(0,1fr)').join(' ')} 22px;`;
  }

  function listRowHtml(cols, row) {
    return cols.map((c) => `<input data-col="${esc(c.key)}" value="${esc(row?.[c.key] ?? '')}" placeholder="${esc(c.placeholder || '')}" autocomplete="off" spellcheck="false">`).join('')
      + `<button type="button" class="list-del" data-del-row>${icon('close')}</button>`;
  }

  function renderListEditor(field, value) {
    const stored = Array.isArray(value) ? value : [];
    // 空列表也先给一行空白输入，避免只看到表头和「添加一行」而不知道能填什么。
    const rows = stored.length ? stored : [null];
    const cols = field.columns || [];
    // 自定义插件设置来自 manifest，不在 state.modal.preset 里；把列定义随编辑器节点带下去，
    // 后续新增行（addListRow）不再依赖 state.modal，设置窗口和弹窗都能正常渲染输入框。
    const colsData = esc(encodeURIComponent(JSON.stringify(cols)));
    return `
      <div class="list-editor" data-list="${esc(field.key)}" data-cols="${colsData}">
        <div class="list-head" style="${listGrid(cols)}">
          ${cols.map((c) => `<span>${esc(c.label)}</span>`).join('')}<span></span>
        </div>
        ${rows.map((row) => `
          <div class="list-row" style="${listGrid(cols)}">
            ${listRowHtml(cols, row)}
          </div>`).join('')}
        <button type="button" class="list-add" data-add-row>${icon('plus')} 添加一行</button>
      </div>`;
  }

  function listEditorColumns(editor) {
    try {
      const cols = JSON.parse(decodeURIComponent(editor.dataset.cols || '[]'));
      if (Array.isArray(cols)) return cols;
    } catch (_) { /* 回退到旧逻辑 */ }
    const key = editor.dataset.list;
    const preset = state.modal?.preset;
    const field = (preset?.fields || []).find((f) => f.key === key);
    return field?.columns || [];
  }

  function addListRow(editor) {
    const cols = listEditorColumns(editor);
    if (!cols.length) return;
    const row = document.createElement('div');
    row.className = 'list-row';
    row.style.cssText = listGrid(cols);
    row.innerHTML = listRowHtml(cols, null);
    const addBtn = editor.querySelector('[data-add-row]');
    editor.insertBefore(row, addBtn);
    row.querySelector('input')?.focus();
  }

  const SHORTCUT_TYPE_DEFS = [
    { key: 'all', label: '全部' },
    { key: 'app', label: '应用', extensions: ['lnk', 'exe', 'msi', 'bat', 'cmd', 'com', 'appref-ms', 'jar', 'ps1'] },
    { key: 'folder', label: '文件夹', extensions: ['folder'] },
    { key: 'document', label: '文档', extensions: ['pdf', 'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'txt', 'md', 'rtf', 'csv', 'json', 'xml', 'yaml', 'yml', 'ini', 'log', 'go', 'js', 'mjs', 'ts', 'py', 'java', 'c', 'cpp', 'h', 'cs'] },
    { key: 'image', label: '图片', extensions: ['jpg', 'jpeg', 'png', 'gif', 'webp', 'bmp', 'svg', 'ico', 'tif', 'tiff', 'heic', 'avif'] },
    { key: 'video', label: '视频', extensions: ['mp4', 'mkv', 'avi', 'mov', 'wmv', 'webm', 'flv', 'm4v', 'mpg', 'mpeg', 'ts'] },
    { key: 'audio', label: '音频', extensions: ['mp3', 'wav', 'flac', 'ogg', 'm4a', 'aac', 'wma', 'opus', 'mid', 'midi'] },
    { key: 'web', label: '网页', extensions: ['url', 'html', 'htm', 'mhtml'] },
    { key: 'other', label: '其他' },
  ];
  const SHORTCUT_TYPE_LABELS = new Map(SHORTCUT_TYPE_DEFS.map((def) => [def.key, def.label]));
  const SHORTCUT_TYPE_BY_EXT = new Map();
  SHORTCUT_TYPE_DEFS.forEach((def) => {
    (def.extensions || []).forEach((ext) => SHORTCUT_TYPE_BY_EXT.set(ext, def.key));
  });

  function shortcutPickerType(item) {
    const kind = String(item?.kind || '').trim().toLowerCase();
    if (kind === 'folder') return 'folder';
    if (kind === 'lnk' || SHORTCUT_TYPE_BY_EXT.get(kind) === 'app') return 'app';
    return SHORTCUT_TYPE_BY_EXT.get(kind) || 'other';
  }

  function shortcutTypeLabel(item) {
    return SHORTCUT_TYPE_LABELS.get(shortcutPickerType(item)) || '其他';
  }

  function normalizeShortcutSearch(value) {
    return String(value || '').toLowerCase()
      .replace(/[\s\-_/.,:;，。：；、·|()\[\]{}'"“”‘’!?！？]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function shortcutSearchTokens(query) {
    return normalizeShortcutSearch(query).split(' ').filter(Boolean);
  }

  function shortcutSubsequence(haystack, needle) {
    if (!needle) return true;
    let at = 0;
    for (const ch of String(haystack || '')) {
      if (ch === needle[at]) at += 1;
      if (at >= needle.length) return true;
    }
    return false;
  }

  // pinyin-search.js 只覆盖插件文案里的汉字；桌面文件名经常出现“项目、
  // 资料、文档、视频”等词，这里补一张小表，缺失的字仍回退原文匹配。
  const SHORTCUT_PINYIN_EXTRA = {
    '目': 'mu', '资': 'zi', '料': 'liao', '夹': 'jia', '屏': 'ping', '乐': 'le',
    '档': 'dang', '游': 'you', '戏': 'xi', '软': 'ruan', '安': 'an', '装': 'zhuang',
    '载': 'zai', '备': 'bei', '份': 'fen', '学': 'xue', '习': 'xi', '作': 'zuo',
    '打': 'da', '开': 'kai', '关': 'guan', '闭': 'bi', '壁': 'bi', '纸': 'zhi',
    '素': 'su', '材': 'cai', '设': 'she', '置': 'zhi', '配': 'pei', '插': 'cha',
    '扩': 'kuo', '展': 'zhan', '镜': 'jing', '像': 'xiang', '标': 'biao', '签': 'qian',
    '记': 'ji', '事': 'shi', '忘': 'wang', '历': 'li', '天': 'tian', '气': 'qi',
    '股': 'gu', '票': 'piao', '汇': 'hui', '率': 'lv', '媒': 'mei', '体': 'ti',
    '链': 'lian', '收': 'shou', '藏': 'cang', '导': 'dao', '航': 'hang', '搜': 'sou',
    '索': 'suo', '翻': 'fan', '译': 'yi', '典': 'dian', '笔': 'bi', '志': 'zhi',
    '稿': 'gao', '幻': 'huan', '灯': 'deng', '剪': 'jian', '辑': 'ji', '程': 'cheng',
    '源': 'yuan', '码': 'ma', '仓': 'cang', '支': 'zhi', '版': 'ban', '测': 'ce',
    '署': 'shu', '服': 'fu', '务': 'wu', '据': 'ju', '脚': 'jiao', '运': 'yun',
    '错': 'cuo', '误': 'wu', '调': 'diao', '断': 'duan', '接': 'jie', '口': 'kou',
    '虚': 'xu', '拟': 'ni', '盘': 'pan', '恢': 'hui', '复': 'fu', '重': 'chong',
    '卸': 'xie', '更': 'geng', '升': 'sheng', '级': 'ji', '截': 'jie', '录': 'lu',
  };

  function shortcutPinyinIndex(text) {
    const matcher = window.OhmydeskPinyin;
    const extra = SHORTCUT_PINYIN_EXTRA;
    let full = '';
    let initials = '';
    for (const ch of String(text || '')) {
      const py = matcher?.chars?.[ch] || (extra[ch] ? [extra[ch]] : null);
      if (py?.length) {
        full += py[0];
        initials += py[0].charAt(0);
      } else if (/[a-z0-9]/i.test(ch)) {
        full += ch.toLowerCase();
        initials += ch.toLowerCase();
      } else if (/[一-鿿]/.test(ch)) {
        full += ch;
        initials += ch;
      }
    }
    return `${full} ${initials}`;
  }

  function shortcutSearchValue(item) {
    return [item?.name, item?.target, item?.url, item?.args, item?.kind, shortcutTypeLabel(item), item?.source]
      .filter((value) => value != null && String(value).trim() !== '')
      .join(' ');
  }

  function shortcutSearchMatch(item, query) {
    const tokens = shortcutSearchTokens(query);
    if (!tokens.length) return true;
    const fields = [item?.name, item?.target, item?.url, item?.args, item?.kind, shortcutTypeLabel(item), item?.source]
      .filter((value) => value != null && String(value).trim() !== '')
      .map((value) => String(value));
    const name = String(item?.name || '');
    const nameRaw = normalizeShortcutSearch(name);
    const namePinyin = normalizeShortcutSearch(shortcutPinyinIndex(name));
    const otherRaw = normalizeShortcutSearch(fields.filter((value) => value !== name).join(' '));
    return tokens.every((token) => {
      // 精确包含可以覆盖名称、路径、类型和来源；跳字匹配只对名称生效，
      // 否则 png 会在 Desktop + 项目资料 的拼音之间跨字段误命中。
      if (nameRaw.includes(token) || otherRaw.includes(token) || namePinyin.includes(token)) return true;
      if (/^[\x00-\x7f]+$/.test(token) && token.length >= 2) {
        return shortcutSubsequence(nameRaw, token) || shortcutSubsequence(namePinyin, token);
      }
      return false;
    });
  }

  function renderShortcutPicker(field, value) {
    const explicit = Array.isArray(value);
    const selected = explicit ? value.map((id) => String(id)) : [];
    const hint = field.hint ? `<em class="hint">${esc(field.hint)}</em>` : '';
    return `
      <div class="field"><span>${esc(field.label)}${hint}</span>
        <div class="shortcut-picker" data-shortcut-picker="${esc(field.key)}" data-explicit="${explicit ? '1' : '0'}" data-selected="${esc(JSON.stringify(selected))}">
          <div class="shortcut-picker-tools">
            <span class="shortcut-picker-count" data-shortcut-count>正在读取…</span>
            <span class="shortcut-picker-tools-actions">
              <button type="button" class="pa-btn" data-shortcut-all>全选当前筛选</button>
              <button type="button" class="pa-btn" data-shortcut-none>清空</button>
            </span>
          </div>
          <div class="shortcut-picker-search-row">
            <div class="shortcut-picker-search">
              <span class="shortcut-picker-search-ico">${icon('search')}</span>
              <input type="search" data-shortcut-search placeholder="搜索名称、路径、类型…" autocomplete="off" spellcheck="false" aria-label="搜索桌面项目">
              <button type="button" class="shortcut-picker-search-clear" data-shortcut-search-clear hidden title="清除搜索">${icon('close')}</button>
            </div>
          </div>
          <div class="shortcut-picker-filters" data-shortcut-filters></div>
          <div class="shortcut-picker-list" data-shortcut-list>
            <p class="css-hint">正在读取桌面项目…</p>
          </div>
          <p class="shortcut-picker-empty" data-shortcut-empty hidden>没有匹配的项目；换个关键词或类型试试。</p>
        </div>
      </div>`;
  }

  function shortcutPickerIcon(item) {
    if (item.icon) {
      return `<img class="shortcut-picker-icon" src="${esc(item.icon)}" alt="" loading="lazy">`;
    }
    const letter = String(item.name || '?').trim().slice(0, 1).toUpperCase() || '?';
    return `<span class="shortcut-picker-icon shortcut-picker-fallback">${esc(letter)}</span>`;
  }

  function shortcutPickerTile(item, selected, order) {
    const meta = [shortcutTypeLabel(item), item.target || item.url || ''].filter(Boolean).join(' · ');
    return `
      <label class="shortcut-picker-tile${selected ? ' is-selected' : ''}" data-id="${esc(item.id)}" data-pick-order="${selected ? Number(order) || '' : ''}" data-shortcut-kind="${esc(shortcutPickerType(item))}" data-shortcut-haystack="${esc(shortcutSearchValue(item))}" title="${esc(meta)}">
        <input type="checkbox" data-shortcut-check ${selected ? 'checked' : ''}>
        <span class="shortcut-picker-order" data-shortcut-order>${selected ? Number(order) || '' : ''}</span>
        ${shortcutPickerIcon(item)}
        <span class="shortcut-picker-name">${esc(item.name)}</span>
        <span class="shortcut-picker-type">${esc(shortcutTypeLabel(item))}</span>
      </label>`;
  }

  function orderShortcutPickerTiles(picker) {
    const list = picker?.querySelector('[data-shortcut-list]');
    if (!list) return;
    const tiles = $$('.shortcut-picker-tile', list);
    if (!tiles.length) return;
    const baseOrder = picker._shortcutOrder || new Map();
    const selected = [];
    const rest = [];
    tiles.forEach((tile, index) => {
      if (tile.querySelector('[data-shortcut-check]')?.checked) {
        selected.push(tile);
      } else {
        const ranked = baseOrder.get(tile.dataset.id);
        rest.push({ tile, rank: Number.isFinite(ranked) ? ranked : index });
      }
    });
    selected.sort((a, b) => (Number(a.dataset.pickOrder) || 0) - (Number(b.dataset.pickOrder) || 0));
    rest.sort((a, b) => a.rank - b.rank);
    const ordered = selected.concat(rest.map((entry) => entry.tile));
    if (tiles.every((tile, index) => tile === ordered[index])) return;
    const fragment = document.createDocumentFragment();
    ordered.forEach((tile) => fragment.appendChild(tile));
    list.appendChild(fragment);
  }

  function updateShortcutPickerCount(picker) {
    if (!picker) return;
    const tiles = $$('.shortcut-picker-tile', picker);
    const checked = tiles.filter((tile) => tile.querySelector('[data-shortcut-check]')?.checked);
    let nextOrder = checked.reduce((max, tile) => Math.max(max, Number(tile.dataset.pickOrder) || 0), 0) + 1;
    checked.forEach((tile) => {
      if (!Number(tile.dataset.pickOrder)) tile.dataset.pickOrder = String(nextOrder++);
    });
    checked
      .sort((a, b) => (Number(a.dataset.pickOrder) || 0) - (Number(b.dataset.pickOrder) || 0))
      .forEach((tile, index) => {
        tile.dataset.pickOrder = String(index + 1);
        const badge = tile.querySelector('[data-shortcut-order]');
        if (badge) badge.textContent = String(index + 1);
        tile.classList.add('is-selected');
      });
    orderShortcutPickerTiles(picker);
    tiles.forEach((tile) => {
      if (tile.querySelector('[data-shortcut-check]')?.checked) return;
      tile.dataset.pickOrder = '';
      const badge = tile.querySelector('[data-shortcut-order]');
      if (badge) badge.textContent = '';
      tile.classList.remove('is-selected');
    });
    const label = picker.querySelector('[data-shortcut-count]');
    if (label) {
      const shown = tiles.filter((tile) => !tile.hidden).length;
      label.textContent = `已选 ${checked.length} 项 · 当前筛选 ${shown} 项 · 共 ${tiles.length} 项`;
    }
  }

  function renderShortcutFilters(picker, items) {
    const wrap = picker.querySelector('[data-shortcut-filters]');
    if (!wrap) return;
    const counts = new Map([['all', items.length]]);
    items.forEach((item) => {
      const key = shortcutPickerType(item);
      counts.set(key, (counts.get(key) || 0) + 1);
    });
    const current = picker.dataset.activeType || 'all';
    const active = current !== 'all' && counts.get(current) ? current : 'all';
    picker.dataset.activeType = active;
    wrap.innerHTML = SHORTCUT_TYPE_DEFS
      .filter((def) => def.key === 'all' || counts.get(def.key))
      .map((def) => `<button type="button" class="shortcut-picker-filter${def.key === active ? ' is-active' : ''}" data-shortcut-type="${esc(def.key)}">${esc(def.label)}<b>${counts.get(def.key) || 0}</b></button>`)
      .join('');
  }

  function applyShortcutPickerView(picker) {
    if (!picker) return;
    const search = picker.querySelector('[data-shortcut-search]');
    const query = String(search?.value || '');
    const active = picker.dataset.activeType || 'all';
    const byId = picker._shortcutById || new Map();
    const tiles = $$('.shortcut-picker-tile', picker);
    let shown = 0;
    tiles.forEach((tile) => {
      const item = byId.get(tile.dataset.id) || { name: tile.dataset.shortcutHaystack || '' };
      const typeOk = active === 'all' || tile.dataset.shortcutKind === active;
      const searchOk = !query.trim() || shortcutSearchMatch(item, query);
      const visible = typeOk && searchOk;
      tile.hidden = !visible;
      if (visible) shown += 1;
    });
    const empty = picker.querySelector('[data-shortcut-empty]');
    if (empty) empty.hidden = !tiles.length || shown > 0;
    const clear = picker.querySelector('[data-shortcut-search-clear]');
    if (clear) clear.hidden = !query.length;
    updateShortcutPickerCount(picker);
  }

  function resetShortcutPickerSearch(picker) {
    if (!picker) return;
    const input = picker.querySelector('[data-shortcut-search]');
    if (!input) return;
    input.value = '';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.focus();
  }

  function applyShortcutPickerItems(picker, items) {
    const list = picker.querySelector('[data-shortcut-list]');
    if (!list) return;
    let saved = [];
    try { saved = JSON.parse(picker.dataset.selected || '[]'); } catch (_) { saved = []; }
    if (!Array.isArray(saved)) saved = [];
    const byId = new Map(items.map((item) => [String(item.id), item]));
    picker._shortcutItems = items;
    picker._shortcutById = byId;
    picker._shortcutOrder = new Map(items.map((item, index) => [String(item.id), index]));
    if (!items.length) {
      list.innerHTML = '<p class="css-hint">没有找到桌面项目；请确认 nativeHost 正在 Windows 桌面运行。</p>';
      picker.dataset.loaded = '1';
      renderShortcutFilters(picker, []);
      updateShortcutPickerCount(picker);
      return;
    }
    const explicit = picker.dataset.explicit === '1';
    let checked = saved.filter((id) => byId.has(String(id)));
    if (!explicit) {
      const limit = Number(picker.dataset.limit);
      checked = Number.isFinite(limit) && limit > 0
        ? items.slice(0, Math.floor(limit)).map((item) => String(item.id))
        : items.map((item) => String(item.id));
    }
    const checkedOrder = new Map();
    checked.forEach((id) => {
      const key = String(id);
      if (byId.has(key) && !checkedOrder.has(key)) checkedOrder.set(key, checkedOrder.size + 1);
    });
    // 已选中的项目排到最前面（按显示顺序），其余保持桌面原顺序；显示顺序由选中角标记录。
    list.innerHTML = items
      .map((item) => {
        const key = String(item.id);
        return shortcutPickerTile(item, checkedOrder.has(key), checkedOrder.get(key));
      })
      .join('');
    picker.dataset.loaded = '1';
    picker.dataset.activeType = 'all';
    const search = picker.querySelector('[data-shortcut-search]');
    if (search) search.value = '';
    renderShortcutFilters(picker, items);
    applyShortcutPickerView(picker);
  }

  async function hydrateShortcutPickers(root, opts = {}) {
    const pickers = $$('[data-shortcut-picker]', root || $('#modalBody'));
    if (!pickers.length) return;
    pickers.forEach((picker) => {
      if (picker.dataset.limit == null) picker.dataset.limit = String(opts.limit ?? '');
    });
    const endpoint = nativeHostEndpoint('/shortcuts');
    if (!endpoint) {
      pickers.forEach((picker) => {
        const list = picker.querySelector('[data-shortcut-list]');
        if (list) list.innerHTML = '<p class="css-hint">未配置 nativeHost 服务，无法读取桌面快捷方式。</p>';
      });
      return;
    }
    try {
      const res = await fetch(endpoint, { cache: 'no-store' });
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(data?.error || `HTTP ${res.status}`);
      const items = Array.isArray(data?.items)
        ? data.items.filter((item) => item && item.id && item.name)
        : [];
      pickers.forEach((picker) => applyShortcutPickerItems(picker, items));
    } catch (err) {
      pickers.forEach((picker) => {
        const list = picker.querySelector('[data-shortcut-list]');
        if (list) list.innerHTML = `<p class="css-hint">读取失败：${esc(err.message || 'Native Host 没有响应')}</p>`;
      });
    }
  }

  function collectForm() {
    const preset = state.modal.preset;
    const opts = {};
    $$('[data-field]', $('#modalBody')).forEach((el) => {
      const key = el.dataset.field;
      if (el.type === 'checkbox') opts[key] = el.checked;
      else if (el.type === 'number') opts[key] = el.value === '' ? '' : Number(el.value);
      else opts[key] = el.value;
    });
    $$('.list-editor', $('#modalBody')).forEach((ed) => {
      const key = ed.dataset.list;
      const rows = $$('.list-row', ed)
        .map((row) => {
          const obj = {};
          $$('[data-col]', row).forEach((inp) => { obj[inp.dataset.col] = inp.value.trim(); });
          return obj;
        })
        .filter((r) => Object.values(r).some((x) => x !== ''));
      opts[key] = rows;
    });
    $$('[data-shortcut-picker]', $('#modalBody')).forEach((picker) => {
      const key = picker.dataset.shortcutPicker;
      if (!key) return;
      if (picker.dataset.loaded !== '1') {
        if (picker.dataset.explicit === '1') {
          try { opts[key] = JSON.parse(picker.dataset.selected || '[]'); } catch (_) { opts[key] = []; }
        }
        return;
      }
      opts[key] = $$('.shortcut-picker-tile', picker)
        .filter((tile) => tile.querySelector('[data-shortcut-check]')?.checked)
        .sort((a, b) => (Number(a.dataset.pickOrder) || 0) - (Number(b.dataset.pickOrder) || 0))
        .map((tile) => tile.dataset.id);
    });
    return {
      title: $('#fTitle').value.trim() || preset.defaultTitle || preset.name,
      size: $('#fSize').value,
      options: opts,
    };
  }

  async function submitModal() {
    const m = state.modal;
    if (!m || m.step !== 2) return;
    const { title, size, options } = collectForm();
    let added = null;
    let edited = null;
    if (m.mode === 'add') {
      added = { id: uniqueId(m.preset.type), type: m.preset.type, title, size, options };
      state.config.widgets.push(added);
    } else {
      edited = state.config.widgets.find((x) => x.id === m.id);
      if (edited) {
        // 编辑卡片时保留插件身份/权限/GUI 启用状态；这些字段不在普通表单里。
        if (edited.type === 'jsplugin') {
          const previous = edited.options || {};
          for (const key of ['pluginId', 'pluginVersion', 'pluginPermissions', 'pluginEnabled', 'pluginRepo', 'pluginDescription', 'pluginSource']) {
            if (options[key] === undefined && previous[key] !== undefined) options[key] = previous[key];
          }
        }
        edited.title = title;
        edited.size = size;
        edited.options = options;
      }
    }
    closeModal();
    // 先落盘再更新卡片，避免组件还没保存就去拉数据导致 404
    await saveConfig({ silent: true });
    if (added) appendWidgetCard(added);
    else if (edited) replaceWidgetCard(edited);
    renderWidgetList();
    if (state.swReady && m.preset?.type === 'jsplugin') void renderPluginCatalog();
  }

  function uniqueId(type) {
    const rand = Math.random().toString(36).slice(2, 6);
    let id = `${type}-${rand}`;
    let i = 1;
    const exists = () => (state.config.pages || []).some((page) => (page.widgets || []).some((w) => w.id === id));
    while (exists()) {
      i += 1;
      id = `${type}-${rand}${i}`;
    }
    return id;
  }

  // =========================================================
  // 保存
  // =========================================================
  async function saveConfig(opts = {}) {
    try {
      persistConfig();
      await flushNativeConfig();
      applyConfig();
      resetIdleTimer();
      if (!opts.silent) {
        toast(window.__OHMYDESK_NATIVE__?.standalone ? '设置已保存到 ohmydesk' : '设置已保存到浏览器');
      }
    } catch (err) {
      toast(`保存失败：${err.message}`, 'err');
    }
  }

  const persistSoon = debounce(() => saveConfig({ silent: true }), 700);

  // =========================================================
  // 自定义 CSS
  // =========================================================
  function applySavedCss() {
    const css = loadSavedCss();
    let el = $('#customCssInline');
    if (!css) {
      if (el) el.textContent = '';
      return;
    }
    if (!el) {
      el = document.createElement('style');
      el.id = 'customCssInline';
      document.head.appendChild(el);
    }
    el.textContent = css;
  }

  async function loadCss() {
    if (state.cssLoaded) return;
    try {
      $('#cssInput').value = loadSavedCss();
      state.cssLoaded = true;
    } catch (err) {
      toast('读取自定义 CSS 失败', 'err');
    }
  }

  function applyCssPreview() {
    let el = $('#customCssInline');
    if (!el) {
      el = document.createElement('style');
      el.id = 'customCssInline';
      document.head.appendChild(el);
    }
    el.textContent = $('#cssInput').value;
    toast('已应用预览（尚未保存）');
  }

  async function exportConfig() {
    try {
      const cfg = state.config;
      const blob = new Blob([JSON.stringify(cfg, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      const d = new Date();
      const stamp = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
      a.href = url;
      a.download = `homepage-config-${stamp}.json`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      toast('配置已导出');
    } catch (err) {
      toast(`导出失败：${err.message}`, 'err');
    }
  }

  async function importConfig(file) {
    if (!file) return;
    try {
      const cfg = JSON.parse(await file.text());
      if (!cfg || !Array.isArray(cfg.widgets)) throw new Error('不是有效的 homepage 配置');
      state.config = normalizeConfig(cfg);
      persistConfig();
      toast('配置已导入 正在刷新');
      setTimeout(() => location.reload(), 600);
    } catch (err) {
      toast(`导入失败：${err.message}`, 'err');
    }
  }

  async function saveCss() {
    const css = $('#cssInput').value;
    try {
      persistCss(css);
      state.cssLoaded = true;
      applySavedCss();
      toast('CSS 已保存到浏览器');
    } catch (err) {
      toast(`CSS 保存失败：${err.message}`, 'err');
    }
  }

  async function saveAll() {
    swSetSaveState('saving');
    await saveConfig();
    await saveCss();
    // 设置跑在独立窗口里，桌面底层不会自己重读配置；显式保存后重建一次覆盖层。
    if (window.__OHMYDESK_NATIVE__?.settingsWindow && window.__OHMYDESK_NATIVE__?.standalone) {
      try {
        await fetch('/desktop/reload', { method: 'POST' });
      } catch (_) { /* 覆盖层可能正在重建，失败不影响配置已落盘 */ }
    }
    swSetSaveState('saved');
  }

  // =========================================================
  // 全局事件
  // =========================================================
  // 远程桌面里鼠标滚轮有时不会落到内部滚动容器。这里统一把 wheel
  // 转发给最近的纵向可滚动祖先，没有内部容器时再滚动页面。
  function bindWheelBridge() {
    if (state.wheelBridgeBound) return;
    state.wheelBridgeBound = true;
    const scrollable = (el) => {
      if (!(el instanceof Element)) return false;
      const cs = getComputedStyle(el);
      const oy = cs.overflowY;
      return /(auto|scroll|overlay)/.test(oy) && el.scrollHeight > el.clientHeight + 1;
    };
    const scrollAmount = (event, el) => {
      const unit = event.deltaMode === 1 ? 18 : event.deltaMode === 2 ? el.clientHeight : 1;
      return { x: event.deltaX * unit, y: event.deltaY * unit };
    };
    const onWheel = (event) => {
      if (event.ctrlKey || event.defaultPrevented) return;
      // 旧 WebView 可能只派发 mousewheel；把 wheelDelta 归一化后再滚动。
      const rawY = Number(event.deltaY) || (event.wheelDelta ? -Number(event.wheelDelta) : 0);
      const rawX = Number(event.deltaX) || 0;
      const target = event.target instanceof Element ? event.target : null;
      if (!target) return;
      if (target.closest('textarea, select, input[type="range"], .code-editor')) return;
      const deltaFor = (el) => {
        const unit = event.deltaMode === 1 ? 18 : event.deltaMode === 2 ? el.clientHeight : 1;
        return { x: rawX * unit, y: rawY * unit };
      };
      let node = target;
      while (node && node !== document.documentElement && node !== document.body) {
        if (scrollable(node)) {
          const d = deltaFor(node);
          const canY = d.y < 0 ? node.scrollTop > 0 : node.scrollTop < node.scrollHeight - node.clientHeight - 1;
          const canX = d.x < 0 ? node.scrollLeft > 0 : node.scrollLeft < node.scrollWidth - node.clientWidth - 1;
          if (canY || canX) {
            if (canY) node.scrollTop += d.y;
            if (canX) node.scrollLeft += d.x;
            event.preventDefault();
            return;
          }
        }
        node = node.parentElement;
      }
      const page = document.scrollingElement || document.documentElement;
      if (!page || page.scrollHeight <= page.clientHeight + 1) return;
      const d = deltaFor(page);
      const canY = d.y < 0 ? page.scrollTop > 0 : page.scrollTop < page.scrollHeight - page.clientHeight - 1;
      if (!canY) return;
      page.scrollTop += d.y;
      event.preventDefault();
    };
    document.addEventListener('wheel', onWheel, { passive: false, capture: true });
    document.addEventListener('mousewheel', onWheel, { passive: false, capture: true });
  }

  // =========================================================
  // 标题栏全局搜索：整个桌面（页面 / 组件 / 桌面应用图标）
  // =========================================================
  function desktopSearchCompact(value) {
    return normalizeShortcutSearch(value).replace(/\s+/g, '');
  }

  function desktopSearchPinyinVariants(text) {
    const key = String(text || '');
    if (desktopSearchPinyinCache.has(key)) return desktopSearchPinyinCache.get(key);
    const matcher = window.OhmydeskPinyin;
    let fulls = [''];
    let initials = [''];
    for (const ch of key) {
      const readings = matcher?.chars?.[ch]
        || (SHORTCUT_PINYIN_EXTRA[ch] ? [SHORTCUT_PINYIN_EXTRA[ch]] : null);
      if (readings?.length) {
        const nextFull = [];
        const nextInitials = [];
        for (const base of fulls) {
          for (const reading of readings.slice(0, 2)) nextFull.push(base + reading);
        }
        for (const base of initials) {
          for (const reading of readings.slice(0, 2)) nextInitials.push(base + reading.charAt(0));
        }
        fulls = nextFull.slice(0, 16);
        initials = nextInitials.slice(0, 16);
      } else if (/[a-z0-9]/i.test(ch)) {
        const c = ch.toLowerCase();
        fulls = fulls.map((v) => v + c);
        initials = initials.map((v) => v + c);
      } else if (/[一-鿿]/.test(ch)) {
        // 字典未覆盖的生僻字保留原文，仍可用汉字精确匹配。
        fulls = fulls.map((v) => v + ch);
        initials = initials.map((v) => v + ch);
      }
    }
    const compactList = (list) => [...new Set(list.map((v) => desktopSearchCompact(v)).filter(Boolean))];
    const result = { full: compactList(fulls), initials: compactList(initials) };
    if (desktopSearchPinyinCache.size > 800) desktopSearchPinyinCache.clear();
    desktopSearchPinyinCache.set(key, result);
    return result;
  }

  function desktopSearchExact(text, token) {
    const raw = desktopSearchCompact(text);
    if (raw.includes(token)) return true;
    const variants = desktopSearchPinyinVariants(text);
    // 一字多音（例如“音乐”的“乐”）保留两种读音，避免全拼搜索漏掉常用词。
    return variants.full.some((v) => v.includes(token))
      || variants.initials.some((v) => v.includes(token));
  }

  function desktopSearchFuzzy(text, token) {
    if (!/^[\x00-\x7f]+$/.test(token) || token.length < 2) return false;
    const raw = desktopSearchCompact(text);
    const variants = desktopSearchPinyinVariants(text);
    // 英文/拼音首字母支持“跳字”模糊匹配，例如 ghub -> GitHub、mrfz -> 明日方舟。
    // 只对名称做跳字，避免 g...h 跨过整段拼音/描述误命中无关组件。
    return shortcutSubsequence(raw, token)
      || variants.initials.some((v) => shortcutSubsequence(v, token));
  }

  function desktopSearchItemMatches(item, token) {
    // 精确包含逐字段判断，避免两个字段拼音首尾相接后产生 “jz” 这类假命中；
    // 跳字匹配只对名称生效。
    const fields = Array.isArray(item.fields) ? item.fields : [item.haystack];
    return fields.some((field) => desktopSearchExact(field, token))
      || desktopSearchExact(item.label, token)
      || desktopSearchFuzzy(item.label, token);
  }

  function desktopSearchScore(item, query) {
    const tokens = shortcutSearchTokens(query);
    if (!tokens.length) return Infinity;
    if (!tokens.every((token) => desktopSearchItemMatches(item, token))) return Infinity;
    const raw = desktopSearchCompact(item.label);
    const pinyin = desktopSearchCompact(shortcutPinyinIndex(item.label));
    const q = desktopSearchCompact(query);
    let score = 12;
    if (raw === q) score = 0;
    else if (raw.startsWith(q)) score = 1;
    else if (raw.includes(q)) score = 2;
    else if (pinyin === q) score = 3;
    else if (pinyin.startsWith(q)) score = 4;
    else if (pinyin.includes(q)) score = 5;
    // 同名/同拼音时优先桌面应用与桌面文件，其次组件，最后页面导航。
    const isDesktopItem = item.kind === 'shortcut' || item.kind === 'folder' || item.kind === 'file';
    const kindWeight = isDesktopItem ? 0 : item.kind === 'widget' ? 1 : 2;
    return score * 10 + kindWeight;
  }

  function desktopSearchShortcutType(item) {
    const typeKey = shortcutPickerType(item);
    const label = shortcutTypeLabel(item);
    const kind = typeKey === 'app' ? 'shortcut' : typeKey === 'folder' ? 'folder' : 'file';
    return { typeKey, label, kind };
  }

  async function refreshDesktopSearchShortcuts(force = false) {
    if (desktopSearchState.shortcutsLoading) return;
    const endpoint = nativeHostEndpoint('/shortcuts', force ? { refresh: '1' } : {});
    if (!endpoint) return;
    desktopSearchState.shortcutsLoading = true;
    try {
      const res = await fetch(endpoint, { cache: 'no-store' });
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(data?.error || `HTTP ${res.status}`);
      desktopSearchState.shortcuts = Array.isArray(data?.items)
        ? data.items.filter((item) => item && item.id && item.name)
        : [];
    } catch (_) {
      // 保留上次成功的桌面快照；Native Host 未就绪时仍可搜索页面配置和已渲染图标。
    } finally {
      desktopSearchState.shortcutsAt = Date.now();
      desktopSearchState.shortcutsLoading = false;
    }
    const input = $('#desktopSearchInput');
    if (input && document.activeElement === input && input.value.trim()) renderDesktopSearchResults();
  }

  function buildDesktopSearchIndex() {
    const items = [];
    if (!state.config) return items;
    const activePageId = String(state.config.activePage || '');
    const pages = Array.isArray(state.config.pages) && state.config.pages.length
      ? state.config.pages
      : [{ id: activePageId || 'home', name: '主页', widgets: state.config.widgets || [] }];
    const seenWidgets = new Set();

    for (const page of pages) {
      const pageId = String(page?.id || '');
      const pageName = String(page?.name || '主页');
      const pageWidgets = Array.isArray(page?.widgets) ? page.widgets : [];
      if (pageId) {
        items.push({
          kind: 'page',
          label: pageName,
          meta: `${pageWidgets.length} 个组件`,
          pageId,
          widgetId: '',
          targetId: '',
          fields: [pageName, '页面', 'page', `${pageWidgets.length} 个组件`],
          haystack: [pageName, '页面', 'page', `${pageWidgets.length} 个组件`].join(' '),
        });
      }
      for (const w of pageWidgets) {
        if (!w || !w.id || seenWidgets.has(`${pageId}:${w.id}`)) continue;
        seenWidgets.add(`${pageId}:${w.id}`);
        const preset = presetOf(w.type);
        const title = String(w.title || preset?.name || w.type || '未命名组件').trim();
        const typeName = String(preset?.name || w.type || '').trim();
        const options = w.options && typeof w.options === 'object' ? w.options : {};
        const extra = [title, typeName, pageName, w.type, options.pluginName, options.pluginUrl, options.openUrl];
        if (Array.isArray(options.links)) {
          for (const link of options.links) {
            if (!link || typeof link !== 'object') continue;
            extra.push(link.title, link.group, link.url);
          }
        }
        items.push({
          kind: 'widget',
          label: title,
          meta: [pageName, typeName].filter(Boolean).join(' · '),
          pageId,
          widgetId: String(w.id),
          targetId: '',
          fields: extra.filter((v) => v != null && String(v).trim() !== ''),
          haystack: extra.filter((v) => v != null && String(v).trim() !== '').join(' '),
        });
        if (w.type === 'bookmarks' && Array.isArray(options.links)) {
          const seenLinks = new Set();
          for (const link of options.links) {
            if (!link || typeof link !== 'object') continue;
            const linkTitle = String(link.title || link.url || '').trim();
            if (!linkTitle || seenLinks.has(linkTitle)) continue;
            seenLinks.add(linkTitle);
            items.push({
              kind: 'link',
              label: linkTitle,
              meta: [pageName, '导航书签', link.group].filter(Boolean).join(' · '),
              pageId,
              widgetId: String(w.id),
              targetId: '',
              selector: `[data-search-link="${cssEscape(linkTitle)}"]`,
              fields: [linkTitle, link.group, link.url, '书签', '导航', 'link'].filter(Boolean),
              haystack: [linkTitle, link.group, link.url, '书签', '导航', 'link'].filter(Boolean).join(' '),
            });
          }
        }
      }
    }

    // 桌面应用卡片只渲染当前页勾选的图标；Ctrl+K 要覆盖整张桌面，
    // 所以以 Native Host 的桌面快照为主索引，DOM 只用来判断某个图标是否就在当前页。
    const shortcutDom = new Map();
    $$('.card-shortcuts .plugin-list-item').forEach((el) => {
      const card = el.closest('.card');
      const cardId = card?.dataset.id || '';
      if (!cardId) return;
      const title = (el.querySelector('.plugin-list-title')?.textContent || el.getAttribute('title') || '').trim();
      if (!title) return;
      const meta = (el.querySelector('.plugin-list-meta')?.textContent || '').trim();
      const targetId = String(el.dataset.pluginTarget || '');
      const key = targetId || `${cardId}:${title}`;
      if (shortcutDom.has(key)) return;
      shortcutDom.set(key, { cardId, title, meta, targetId });
    });

    const pageName = String(activePage()?.name || '主页');
    const seenShortcuts = new Set();
    const snapshotItems = Array.isArray(desktopSearchState.shortcuts) ? desktopSearchState.shortcuts : [];
    for (const snap of snapshotItems) {
      const id = String(snap?.id || '').trim();
      const title = String(snap?.name || '').trim();
      if (!id || !title || seenShortcuts.has(id)) continue;
      seenShortcuts.add(id);
      const dom = shortcutDom.get(id) || null;
      const { typeKey, label: typeLabel, kind } = desktopSearchShortcutType(snap);
      const pathText = String(snap.path || snap.target || snap.url || '').trim();
      const keywords = typeKey === 'folder'
        ? ['文件夹', '目录', 'folder']
        : typeKey === 'app'
          ? ['桌面应用', '应用', '快捷方式', 'shortcut']
          : typeKey === 'document'
            ? ['文件', '文档', typeLabel, 'file']
            : ['文件', typeLabel, 'file'];
      const fields = [title, snap.target, snap.url, snap.path, snap.kind, typeLabel, snap.source, ...keywords]
        .filter((v) => v != null && String(v).trim() !== '');
      const visibleKind = typeKey === 'app' ? '桌面应用' : typeLabel;
      items.push({
        kind,
        kindLabel: typeLabel,
        label: title,
        meta: dom
          ? [visibleKind, pageName].filter(Boolean).join(' · ')
          : [typeLabel, snap.source, pathText].filter(Boolean).join(' · '),
        pageId: activePageId,
        widgetId: dom ? dom.cardId : '',
        targetId: dom ? (dom.targetId || id) : '',
        launchId: dom ? '' : id,
        fields,
        haystack: fields.join(' '),
      });
    }
    // 快照尚未返回或不可用时，回退到已渲染的桌面应用图标，保证 Ctrl+K 始终可用。
    shortcutDom.forEach((dom, key) => {
      if (seenShortcuts.has(key)) return;
      seenShortcuts.add(key);
      items.push({
        kind: 'shortcut',
        label: dom.title,
        meta: ['桌面应用', pageName, dom.meta].filter(Boolean).join(' · '),
        pageId: activePageId,
        widgetId: dom.cardId,
        targetId: dom.targetId,
        fields: [dom.title, dom.meta, '桌面应用', '快捷方式', 'shortcut', pageName, dom.cardId].filter(Boolean),
        haystack: [dom.title, dom.meta, '桌面应用', '快捷方式', 'shortcut', pageName, dom.cardId].join(' '),
      });
    });

    return items;
  }

  function desktopSearchResultHtml(item, index, active) {
    const kindLabel = item.kindLabel
      || (item.kind === 'shortcut' ? '应用' : item.kind === 'folder' ? '文件夹' : item.kind === 'file' ? '文件' : item.kind === 'page' ? '页面' : item.kind === 'link' ? '链接' : '组件');
    return `<button type="button" class="tb-search-result${active ? ' is-active' : ''}" data-search-index="${index}" role="option" aria-selected="${active ? 'true' : 'false'}">
      <span class="tb-search-kind" data-kind="${esc(item.kind)}">${esc(kindLabel)}</span>
      <span class="tb-search-body">
        <span class="tb-search-title">${esc(item.label)}</span>
        <span class="tb-search-meta">${esc(item.meta || '')}</span>
      </span>
    </button>`;
  }

  function closeDesktopSearchResults() {
    const panel = $('#desktopSearchResults');
    const input = $('#desktopSearchInput');
    if (panel) panel.hidden = true;
    if (input) input.setAttribute('aria-expanded', 'false');
    desktopSearchState.active = -1;
  }

  function setDesktopSearchActive(index) {
    const panel = $('#desktopSearchResults');
    if (!panel || !desktopSearchState.results.length) return;
    const max = desktopSearchState.results.length;
    const next = Math.max(0, Math.min(max - 1, Number(index) || 0));
    desktopSearchState.active = next;
    $$('.tb-search-result', panel).forEach((el, i) => {
      const active = i === next;
      el.classList.toggle('is-active', active);
      el.setAttribute('aria-selected', active ? 'true' : 'false');
      if (active) el.scrollIntoView({ block: 'nearest' });
    });
  }

  function renderDesktopSearchResults() {
    const input = $('#desktopSearchInput');
    const panel = $('#desktopSearchResults');
    const list = $('[data-search-list]', panel);
    const empty = $('[data-search-empty]', panel);
    const count = $('[data-search-count]', panel);
    const clear = $('#desktopSearchClear');
    if (!input || !panel || !list || !empty || !count) return;
    const query = input.value.trim();
    if (clear) clear.hidden = !query;
    if (!query) {
      closeDesktopSearchResults();
      return;
    }
    desktopSearchState.items = buildDesktopSearchIndex();
    const scored = desktopSearchState.items
      .map((item) => ({ item, score: desktopSearchScore(item, query) }))
      .filter((row) => Number.isFinite(row.score))
      .sort((a, b) => a.score - b.score || a.item.label.localeCompare(b.item.label, 'zh-CN'))
      .slice(0, 14);
    desktopSearchState.results = scored.map((row) => row.item);
    desktopSearchState.active = -1;
    list.innerHTML = desktopSearchState.results
      .map((item, index) => desktopSearchResultHtml(item, index, index === 0))
      .join('');
    empty.hidden = desktopSearchState.results.length > 0;
    empty.textContent = `没有找到与「${query}」匹配的组件、页面、应用或桌面文件`;
    count.textContent = desktopSearchState.results.length
      ? `${desktopSearchState.results.length} 个结果`
      : '';
    panel.hidden = false;
    input.setAttribute('aria-expanded', 'true');
    if (desktopSearchState.results.length) setDesktopSearchActive(0);
  }

  function focusDesktopSearchTarget(item, tries = 0) {
    const card = item.widgetId
      ? $(`.card[data-id="${cssEscape(item.widgetId)}"]`)
      : null;
    if (!card) {
      if (tries < 24) setTimeout(() => focusDesktopSearchTarget(item, tries + 1), 90);
      return;
    }
    const target = item.targetId
      ? $(`[data-plugin-target="${cssEscape(item.targetId)}"]`, card)
      : item.selector
        ? $(item.selector, card)
        : card;
    if (!target) {
      if (tries < 24) setTimeout(() => focusDesktopSearchTarget(item, tries + 1), 90);
      else focusDesktopSearchTarget({ ...item, targetId: '', selector: '' }, tries + 1);
      return;
    }
    try {
      target.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'smooth' });
    } catch (_) { /* 旧版 WebView 不支持平滑滚动时忽略 */ }
    const hit = target === card ? card : target;
    hit.classList.remove('is-search-hit');
    void hit.offsetWidth;
    hit.classList.add('is-search-hit');
    setTimeout(() => hit.classList.remove('is-search-hit'), 1900);
  }

  async function launchDesktopSearchShortcut(item) {
    const endpoint = nativeHostEndpoint('/launch');
    if (!endpoint) {
      toast(`无法打开：${item.label}（仅支持 Ohmydesk 桌面宿主）`, 'err', 2600);
      return;
    }
    const progress = toast(`正在打开：${item.label}…`, 'progress', 0);
    try {
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: item.launchId }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || data?.ok === false) throw new Error(data?.error || `HTTP ${res.status}`);
      progress?.update?.(`已打开：${item.label}`, 'ok', 1800);
      // Explorer / 应用启动会让桌面宿主短暂失焦。完成启动后清除旧的
      // 搜索词并恢复输入焦点，使键盘转发器重新绑定到桌面前台窗口。
      const input = $('#desktopSearchInput');
      if (input) {
        input.value = '';
        input.focus({ preventScroll: true });
      }
    } catch (err) {
      progress?.close?.();
      toast(`打开失败：${err?.message || 'Native Host 没有响应'}`, 'err', 2600);
    }
  }

  function activateDesktopSearchResult(index = desktopSearchState.active) {
    const item = desktopSearchState.results[index];
    if (!item) return;
    closeDesktopSearchResults();
    if (item.kind === 'page') {
      switchPage(item.pageId);
      return;
    }
    // 未显示在当前页桌面卡片里的文件/文件夹/应用直接交给 Native Host 打开。
    if (item.launchId) {
      void launchDesktopSearchShortcut(item);
      return;
    }
    if (state.config && state.config.activePage !== item.pageId) switchPage(item.pageId);
    setTimeout(() => focusDesktopSearchTarget(item), 0);
  }

  function initDesktopSearch() {
    if (desktopSearchState.bound) return;
    const wrap = $('#desktopSearchWrap');
    const form = $('#desktopSearchForm');
    const input = $('#desktopSearchInput');
    const panel = $('#desktopSearchResults');
    const clear = $('#desktopSearchClear');
    if (!wrap || !form || !input || !panel) return;
    desktopSearchState.bound = true;
    void refreshDesktopSearchShortcuts(false);

    input.addEventListener('input', renderDesktopSearchResults);
    input.addEventListener('focus', () => {
      if (Date.now() - desktopSearchState.shortcutsAt > 5000) void refreshDesktopSearchShortcuts(true);
      if (input.value.trim()) renderDesktopSearchResults();
    });
    // 失焦（点桌面空白由宿主清焦点、点到插件 iframe、切走窗口等）时收起结果面板。
    input.addEventListener('blur', () => {
      closeDesktopSearchResults();
    });
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        if (!panel.hidden) {
          e.preventDefault();
          closeDesktopSearchResults();
        }
        return;
      }
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        if (panel.hidden || !desktopSearchState.results.length) return;
        e.preventDefault();
        const delta = e.key === 'ArrowDown' ? 1 : -1;
        const max = desktopSearchState.results.length;
        setDesktopSearchActive((desktopSearchState.active + delta + max) % max);
        return;
      }
      if (e.key === 'Enter') {
        if (!panel.hidden && desktopSearchState.results.length) {
          e.preventDefault();
          activateDesktopSearchResult();
        } else if (input.value.trim()) {
          e.preventDefault();
          renderDesktopSearchResults();
          if (desktopSearchState.results.length) activateDesktopSearchResult(0);
        }
      }
    });
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      if (!desktopSearchState.results.length) renderDesktopSearchResults();
      activateDesktopSearchResult(desktopSearchState.active >= 0 ? desktopSearchState.active : 0);
    });
    clear?.addEventListener('click', () => {
      input.value = '';
      clear.hidden = true;
      closeDesktopSearchResults();
      input.focus();
    });
    panel.addEventListener('pointerdown', (e) => {
      const btn = e.target.closest('[data-search-index]');
      if (!btn) return;
      e.preventDefault();
      activateDesktopSearchResult(Number(btn.dataset.searchIndex));
    });
    document.addEventListener('pointerdown', (e) => {
      if (wrap.contains(e.target)) return;
      closeDesktopSearchResults();
      // 有些卡片控件会在 pointerdown 里 preventDefault，原生默认失焦不会发生，这里显式清掉。
      if (document.activeElement === input) input.blur();
    }, true);
    document.addEventListener('keydown', (e) => {
      if ((e.ctrlKey || e.metaKey) && String(e.key).toLowerCase() === 'k') {
        e.preventDefault();
        if (Date.now() - desktopSearchState.shortcutsAt > 5000) void refreshDesktopSearchShortcuts(true);
        input.focus();
        input.select();
      }
    });
  }

  function bindGlobal() {
    // 搜索
    const form = $('#searchForm');
    form.addEventListener('submit', doSearch);
    bindWheelBridge();
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && confirmResolver) {
        settleConfirm(false);
        return;
      }
      if (e.key === '/' && !/input|textarea|select/i.test(document.activeElement?.tagName || '') && !document.activeElement?.isContentEditable) {
        e.preventDefault();
        $('#searchInput')?.focus();
      }
      if (e.key === 'Escape') {
        if (closeCtxMenu()) return;
        if (!$('#modal').hidden) closeModal();
        else if (state.editing) closeEditor();
      }
    });

    const confirmModal = $('#ghConfirm');
    if (confirmModal) {
      confirmModal.addEventListener('click', (e) => {
        const action = e.target.closest?.('[data-gh-confirm]')?.dataset.ghConfirm;
        if (action === 'ok') settleConfirm(true);
        else if (action === 'cancel' || e.target === confirmModal) settleConfirm(false);
      });
    }

    // 桌面覆盖层的手动滚轮兜底：部分 WebView 版本不会把滚轮事件交给设置面板的滚动容器
    const editorBody = $('.editor-body');
    if (editorBody) {
      editorBody.addEventListener('wheel', (event) => {
        if (!isDesktopOverlay() || event.ctrlKey || event.defaultPrevented) return;
        if (event.target?.closest?.('textarea, select, input[type="range"], .code-editor')) return;
        const max = editorBody.scrollHeight - editorBody.clientHeight;
        if (max <= 1) return;
        const step = event.deltaMode === 1
          ? event.deltaY * 18
          : event.deltaMode === 2
            ? event.deltaY * editorBody.clientHeight
            : event.deltaY;
        const next = clamp(editorBody.scrollTop + step, 0, max);
        if (next !== editorBody.scrollTop) {
          editorBody.scrollTop = next;
          event.preventDefault();
        }
      }, { passive: false });
    }

    // 桌面覆盖层只向页面转发鼠标移动/点击，
    // 不转发滚轮；这里给一个
    // 点击可用的替代滚动入口，避免设置页下半部分无法到达。
    const settingsScrollTarget = () => {
      const modal = $('#modal');
      if (modal && !modal.hidden) return $('#modalBody');
      return $('.editor-body');
    };
    const stepSettingsScroll = (direction) => {
      const el = settingsScrollTarget();
      if (!el) return;
      const max = el.scrollHeight - el.clientHeight;
      if (max <= 1) return;
      const step = Math.max(120, Math.round(el.clientHeight * 0.72));
      el.scrollTop = clamp(el.scrollTop + direction * step, 0, max);
    };
    $('#editorScrollUp')?.addEventListener('click', () => stepSettingsScroll(-1));
    $('#editorScrollDown')?.addEventListener('click', () => stepSettingsScroll(1));

    // 顶栏
    $('#themeBtn').addEventListener('click', () => {
      const order = ['auto', 'dark', 'light'];
      const cur = state.config?.theme || 'auto';
      state.config.theme = order[(order.indexOf(cur) + 1) % order.length];
      applyTheme();
      syncEditorFields();
      persistSoon();
    });
    $('#editBtn').addEventListener('click', () => {
      if (state.editing) closeEditor();
      else openEditor();
    });

    // 设置面板
    $('#editorClose').addEventListener('click', closeEditor);
    $('#addWidgetBtn').addEventListener('click', openAddModal);
    const addJsPluginBtn = $('#addJsPluginBtn');
    if (addJsPluginBtn) {
      addJsPluginBtn.addEventListener('click', () => {
        const preset = presetOf('jsplugin');
        if (!preset) return;
        state.modal = { mode: 'add', step: 2, preset };
        renderWidgetForm(preset, null);
        showModal();
      });
    }

    $$('.tab').forEach((tab) => {
      tab.addEventListener('click', () => switchTab(tab.dataset.tab));
    });

    bindWidgetList();
    bindWindowInteractions();
    bindContextMenus();

    const pluginCatalog = $('#pluginCatalog');
    if (pluginCatalog) {
      const focusPluginSearch = (pos = 0) => {
        requestAnimationFrame(() => {
          const native = $('#pluginSearch');
          if (!native) return;
          native.focus({ preventScroll: true });
          const at = Math.min(Math.max(0, pos), native.value.length);
          try { native.setSelectionRange(at, at); } catch (_) { /* ignore */ }
        });
      };
      pluginCatalog.addEventListener('input', (e) => {
        const input = e.target.closest('[data-plugin-search]');
        if (!input) return;
        const pos = input.selectionStart == null ? input.value.length : input.selectionStart;
        state.pluginQuery = input.value;
        clearTimeout(state.pluginSearchTimer);
        state.pluginSearchTimer = window.setTimeout(() => {
          void renderPluginCatalog().then(() => focusPluginSearch(pos));
        }, 80);
      });
      pluginCatalog.addEventListener('keydown', (e) => {
        if (e.key !== 'Escape') return;
        const native = e.target.closest('[data-plugin-search]');
        if (!native) return;
        state.pluginQuery = '';
        clearTimeout(state.pluginSearchTimer);
        void renderPluginCatalog().then(() => focusPluginSearch(0));
      });
      pluginCatalog.addEventListener('click', (e) => {
        const tagBtn = e.target.closest('[data-plugin-tag]');
        if (tagBtn) {
          state.pluginTag = tagBtn.getAttribute('data-plugin-tag') || '';
          void renderPluginCatalog();
          return;
        }
        const clearBtn = e.target.closest('[data-plugin-search-clear]');
        if (clearBtn) {
          state.pluginQuery = '';
          clearTimeout(state.pluginSearchTimer);
          void renderPluginCatalog().then(() => focusPluginSearch(0));
          return;
        }
        const retryBtn = e.target.closest('[data-plugin-retry]');
        if (retryBtn) { void renderPluginCatalog({ refreshStore: true }); return; }
        const refreshBtn = e.target.closest('[data-plugin-refresh]');
        if (refreshBtn) {
          if (refreshBtn.disabled) return;
          refreshBtn.disabled = true;
          refreshBtn.textContent = '刷新中…';
          void renderPluginCatalog({ refreshStore: true });
          return;
        }
        if (e.target.closest('[data-plugin-publish]')) { openPluginPublishDialog(); return; }
        const btn = e.target.closest('[data-add-plugin]');
        if (btn) { installPlugin(Number(btn.dataset.addPlugin)); return; }
        const updateBtn = e.target.closest('[data-update-plugin]');
        if (updateBtn) { installPlugin(Number(updateBtn.dataset.updatePlugin)); return; }
        const removeBtn = e.target.closest('[data-remove-plugin]');
        if (removeBtn) { removeInstalledPlugin(Number(removeBtn.dataset.removePlugin)); return; }
      });

      // ---- 设置窗口插件页：拖动排序 / 拖入已安装安装 / 拖到卸载区卸载 ----
      const dragCls = () => pluginCatalog.classList;
      pluginCatalog.addEventListener('dragstart', (e) => {
        if (!state.swReady) return;
        const installedRow = e.target.closest?.('.sw-installed-row');
        if (installedRow) {
          state.swPluginDrag = { kind: 'installed', id: installedRow.dataset.swPluginId, pageId: installedRow.dataset.swPluginPage };
          installedRow.classList.add('dragging');
          dragCls().add('sw-dragging-installed');
          try { e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', `sw-installed:${installedRow.dataset.swPluginId}`); } catch (_) { /* ignore */ }
          return;
        }
        const catRow = e.target.closest?.('.sw-plugin-row');
        if (catRow && catRow.dataset.pluginIndex != null && !e.target.closest?.('button')) {
          state.swPluginDrag = { kind: 'catalog', index: Number(catRow.dataset.pluginIndex) };
          catRow.classList.add('dragging');
          dragCls().add('sw-dragging-catalog');
          try { e.dataTransfer.effectAllowed = 'copyMove'; e.dataTransfer.setData('text/plain', `sw-catalog:${catRow.dataset.pluginIndex}`); } catch (_) { /* ignore */ }
        }
      });
      pluginCatalog.addEventListener('dragover', (e) => {
        const drag = state.swPluginDrag;
        if (!drag) return;
        if (drag.kind === 'catalog') {
          const over = e.target.closest?.('#swPluginInstalled, .sw-plugins-col-installed');
          const zone = $('#swPluginInstalled', pluginCatalog);
          $$('.sw-plugin-drop-over', pluginCatalog).forEach((el) => { if (!over || el !== zone) el.classList.remove('sw-plugin-drop-over'); });
          if (over && zone) { e.preventDefault(); zone.classList.add('sw-plugin-drop-over'); }
          return;
        }
        const trash = e.target.closest?.('#swPluginTrash');
        $$('#swPluginTrash.over', pluginCatalog).forEach((el) => { if (el !== trash) el.classList.remove('over'); });
        if (trash) { e.preventDefault(); trash.classList.add('over'); return; }
        if (e.target.closest?.('#swPluginInstalled, .sw-plugins-col-installed')) e.preventDefault();
        const overRow = e.target.closest?.('.sw-installed-row');
        if (!overRow || overRow.dataset.swPluginId === drag.id) return;
        if (overRow.dataset.swPluginPage !== drag.pageId) return;
        e.preventDefault();
        const dragRow = $(`.sw-installed-row[data-sw-plugin-id="${cssEscape(drag.id)}"]`, pluginCatalog);
        if (!dragRow) return;
        const rect = overRow.getBoundingClientRect();
        const before = e.clientY < rect.top + rect.height / 2;
        overRow.parentNode.insertBefore(dragRow, before ? overRow : overRow.nextSibling);
      });
      pluginCatalog.addEventListener('drop', (e) => {
        const drag = state.swPluginDrag;
        if (!drag) return;
        if (drag.kind === 'catalog') {
          if (!e.target.closest?.('#swPluginInstalled, .sw-plugins-col-installed')) return;
          e.preventDefault();
          const index = drag.index;
          swEndPluginDrag();
          void installPlugin(index);
          return;
        }
        if (e.target.closest?.('#swPluginTrash')) {
          e.preventDefault();
          const w = swFindPluginById(drag.id);
          swEndPluginDrag();
          if (w) void swUninstallPlugin(w);
        }
      });
      pluginCatalog.addEventListener('dragend', () => {
        const drag = state.swPluginDrag;
        if (!drag) return;
        if (drag.kind === 'installed') {
          const ids = $$('.sw-installed-row', pluginCatalog)
            .filter((r) => r.dataset.swPluginPage === drag.pageId)
            .map((r) => r.dataset.swPluginId);
          swCommitPluginOrder(drag.pageId, ids);
        }
        swEndPluginDrag();
      });
    }

    // 插件地址/脚本变了就重新拉一次插件声明的设置项
    document.addEventListener('change', (e) => {
      const field = e.target?.dataset?.field;
      if (field !== 'pluginUrl' && field !== 'pluginCode') return;
      if (state.modal?.preset?.type !== 'jsplugin') return;
      try { hydratePluginSettings(collectForm().options); } catch (_) { /* 表单还没就绪 */ }
    });

    // 侧栏：收缩、页面切换、设置
    $('#railCollapse')?.addEventListener('click', toggleSidebar);
    $('#sidebarToggle')?.addEventListener('click', toggleSidebar);
    $('#railPages')?.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-page]');
      if (btn) switchPage(btn.dataset.page);
    });
    $('#sidebarSettings')?.addEventListener('click', () => {
      if (!state.editing) openEditor();
      switchTab('pages');
    });
    $('#addPageBtn')?.addEventListener('click', createPage);
    $('#pageAddQuick')?.addEventListener('click', createPage);
    $('#addPageBtn2')?.addEventListener('click', createPage);
    $('#cfgRailCollapsed')?.addEventListener('change', (e) => {
      if (!state.config) return;
      state.config.ui = state.config.ui || {};
      state.config.ui.sidebarCollapsed = Boolean(e.target.checked);
      applySidebarState();
      updateGridCols();
      persistSoon();
    });
    $('#pageEditorList')?.addEventListener('input', (e) => {
      const row = e.target.closest('[data-page-id]');
      const page = state.config?.pages?.find((p) => p.id === row?.dataset.pageId);
      if (!page) return;
      if (e.target.matches('[data-page-name]')) page.name = e.target.value.slice(0, 28) || '未命名';
      renderRailPages();
      renderPageChrome();
      persistSoon();
    });
    $('#pageEditorList')?.addEventListener('click', (e) => {
      const iconBtn = e.target.closest('[data-page-icon]');
      if (iconBtn) {
        const row = iconBtn.closest('[data-page-id]');
        const page = state.config?.pages?.find((p) => p.id === row?.dataset.pageId);
        if (!page) return;
        const raw = String(page.icon || '');
        const bare = raw.replace(/\uFE0F/g, '');
        const current = ICON_NAMES.has(raw) ? raw : (GLYPH_ICONS[raw] || GLYPH_ICONS[bare] || 'grid');
        const index = PAGE_ICON_CYCLE.indexOf(current);
        page.icon = PAGE_ICON_CYCLE[(index + 1) % PAGE_ICON_CYCLE.length];
        renderPageEditor();
        renderRailPages();
        persistSoon();
        return;
      }
      const del = e.target.closest('[data-page-del]');
      if (!del) return;
      const row = del.closest('[data-page-id]');
      if (row) deletePage(row.dataset.pageId);
    });

    // 外观设置
    $('#cfgTitle').addEventListener('input', (e) => {
      state.config.title = e.target.value;
      const tbName = $('#tbName');
      if (tbName) tbName.textContent = e.target.value || 'Ohmydesk（UI）';
      renderPageChrome();
      persistSoon();
    });
    $('#cfgSubtitle').addEventListener('input', (e) => {
      state.config.subtitle = e.target.value;
      tick();
      persistSoon();
    });
    $('#cfgTheme').addEventListener('change', (e) => {
      state.config.theme = e.target.value;
      applyTheme();
      syncEditorFields();
      persistSoon();
    });

    $('#skinGrid').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-skin]');
      if (!btn) return;
      state.config.skin = btn.dataset.skin;
      applySkin();
      renderSkinGrid();
      persistSoon();
    });

    $('#cfgMotion').addEventListener('change', (e) => {
      state.config.motion = e.target.value;
      applyMotion();
      persistSoon();
    });
    const idleFade = $('#cfgIdleFade');
    if (idleFade) {
      idleFade.addEventListener('change', (e) => {
        state.config.idleFade = e.target.checked;
        syncIdleControls();
        resetIdleTimer();
        persistSoon();
      });
    }
    const idleSecondsInput = $('#cfgIdleSeconds');
    if (idleSecondsInput) {
      idleSecondsInput.addEventListener('input', (e) => {
        state.config.idleSeconds = clamp(Number(e.target.value) || 60, 5, 3600);
        const val = $('#idleSecondsVal');
        if (val) val.textContent = `${state.config.idleSeconds} 秒`;
        resetIdleTimer();
      });
      idleSecondsInput.addEventListener('change', persistSoon);
    }
    const lyricsIndependent = $('#cfgLyricsIndependent');
    if (lyricsIndependent) {
      lyricsIndependent.addEventListener('change', (e) => {
        state.config.lyrics = state.config.lyrics || {};
        state.config.lyrics.independent = e.target.checked;
        syncLyricsControls();
        window.dispatchEvent(new CustomEvent('gh:lyrics-config', { detail: state.config.lyrics }));
        persistSoon();
      });
    }
    const lyricsAmbient = $('#cfgLyricsAmbient');
    if (lyricsAmbient) {
      lyricsAmbient.addEventListener('change', (e) => {
        state.config.lyrics = state.config.lyrics || {};
        state.config.lyrics.ambient = e.target.checked;
        syncLyricsControls();
        window.dispatchEvent(new CustomEvent('gh:lyrics-config', { detail: state.config.lyrics }));
        persistSoon();
      });
    }
    const lyricsAmbientSeconds = $('#cfgLyricsAmbientSeconds');
    if (lyricsAmbientSeconds) {
      lyricsAmbientSeconds.addEventListener('input', (e) => {
        state.config.lyrics = state.config.lyrics || {};
        state.config.lyrics.ambientSeconds = clamp(Number(e.target.value) || 10, 3, 120);
        const val = $('#lyricsAmbientSecondsVal');
        if (val) val.textContent = `${state.config.lyrics.ambientSeconds} 秒`;
        window.dispatchEvent(new CustomEvent('gh:lyrics-config', { detail: state.config.lyrics }));
      });
      lyricsAmbientSeconds.addEventListener('change', persistSoon);
    }
    const taskbarInsetInput = $('#cfgTaskbarInset');
    if (taskbarInsetInput) {
      taskbarInsetInput.addEventListener('input', (e) => {
        state.config.taskbarInset = clamp(Number(e.target.value) || 0, 0, 120);
        applyTaskbarInset();
      });
      taskbarInsetInput.addEventListener('change', persistSoon);
    }
    $('#cfgFont').addEventListener('change', (e) => {
      state.config.font = e.target.value;
      $('#fontCustomField').hidden = e.target.value !== 'custom';
      if (e.target.value === 'custom' && !validFontStack(state.config.fontCustom)) {
        state.config.fontCustom = '"LXGW WenKai", "Noto Serif SC", serif';
        $('#cfgFontCustom').value = state.config.fontCustom;
      }
      applyFont();
      persistSoon();
      if (e.target.value === 'custom') $('#cfgFontCustom')?.focus();
    });
    $('#cfgFontCustom').addEventListener('input', (e) => {
      state.config.fontCustom = e.target.value.trim();
      applyFont();
      if (state.config.fontCustom === '' || validFontStack(state.config.fontCustom)) persistSoon();
    });
    $('#cfgFontReset').addEventListener('click', () => {
      state.config.font = 'sans';
      state.config.fontCustom = '';
      state.config.fontSize = 14;
      syncEditorFields();
      applyFont();
      persistSoon();
      toast('已恢复默认字体');
    });
    $('#cfgFontSize').addEventListener('input', (e) => {
      state.config.fontSize = Number(e.target.value);
      $('#fontSizeVal').textContent = e.target.value;
      applyFont();
      persistSoon();
    });
    $('#cfgAccent').addEventListener('input', (e) => {
      state.config.accent = e.target.value;
      $('#cfgAccentText').value = e.target.value;
      applyAccent(e.target.value);
      persistSoon();
    });
    $('#cfgAccentText').addEventListener('input', (e) => {
      const v = e.target.value.trim();
      if (validHex(v)) {
        state.config.accent = v;
        $('#cfgAccent').value = v;
        applyAccent(v);
      } else if (v === '') {
        state.config.accent = '';
        applyAccent('');
      }
      persistSoon();
    });
    $('#cfgAccentReset').addEventListener('click', () => {
      state.config.accent = '';
      $('#cfgAccentText').value = '';
      applyAccent('');
      syncEditorFields();
      persistSoon();
    });
    $('#cfgColumns').addEventListener('input', (e) => {
      state.config.columns = Number(e.target.value);
      $('#colsVal').textContent = e.target.value;
      updateGridCols();
      persistSoon();
    });
    const freeToggle = $('#cfgFreeLayout');
    if (freeToggle) {
      freeToggle.addEventListener('change', (e) => {
        setLayoutMode(e.target.checked ? 'free' : 'grid');
      });
    }
    const uiOpacity = $('#cfgUiOpacity');
    if (uiOpacity) {
      uiOpacity.addEventListener('input', (e) => {
        state.config.componentOpacity = Number(e.target.value);
        const val = $('#uiOpacityVal');
        if (val) val.textContent = `${Math.round(Number(e.target.value) * 100)}%`;
        applyComponentOpacity();
      });
      uiOpacity.addEventListener('change', persistSoon);
    }

    // 背景
    const bgMode = $('#cfgBgMode');
    if (bgMode) {
      bgMode.addEventListener('change', (e) => {
        state.config.background = state.config.background || {};
        state.config.background.mode = e.target.value;
        state.config.background.source = 'url';
        syncBackgroundFields();
        applyBackground();
        persistSoon();
      });
    }
    const bgUrl = $('#cfgBgUrl');
    if (bgUrl) {
      const applyUrl = () => {
        state.config.background = state.config.background || {};
        state.config.background.url = bgUrl.value.trim();
        state.config.background.source = 'url';
        applyBackground();
        persistSoon();
      };
      bgUrl.addEventListener('change', applyUrl);
      bgUrl.addEventListener('input', debounce(applyUrl, 400));
    }
    const bgOpacity = $('#cfgBgOpacity');
    if (bgOpacity) {
      bgOpacity.addEventListener('input', (e) => {
        state.config.background = state.config.background || {};
        state.config.background.opacity = Number(e.target.value);
        const val = $('#bgOpacityVal');
        if (val) val.textContent = `${Math.round(Number(e.target.value) * 100)}%`;
        applyBackground();
      });
      bgOpacity.addEventListener('change', persistSoon);
    }
    const bgBlur = $('#cfgBgBlur');
    if (bgBlur) {
      bgBlur.addEventListener('input', (e) => {
        state.config.background = state.config.background || {};
        state.config.background.blur = Number(e.target.value);
        const val = $('#bgBlurVal');
        if (val) val.textContent = `${e.target.value} px`;
        applyBackground();
      });
      bgBlur.addEventListener('change', persistSoon);
    }
    const bgDim = $('#cfgBgDim');
    if (bgDim) {
      bgDim.addEventListener('change', (e) => {
        state.config.background = state.config.background || {};
        state.config.background.dim = e.target.checked ? 0.28 : 0;
        applyBackground();
        persistSoon();
      });
    }

    // CSS
    $('#cssApplyBtn').addEventListener('click', applyCssPreview);
    $('#cfgExportBtn').addEventListener('click', exportConfig);
    $('#cfgImportBtn').addEventListener('click', () => $('#cfgImportFile').click());
    $('#cfgImportFile').addEventListener('change', async (e) => {
      const file = e.target.files?.[0];
      e.target.value = '';
      await importConfig(file);
    });
    $('#cssSaveBtn').addEventListener('click', saveCss);
    // 独立设置窗口里没有“浏览器”这回事，按钮直接说保存；保存后必须让桌面底层重建才能看到效果。
    const saveAllBtn = $('#saveAllBtn');
    if (saveAllBtn && window.__OHMYDESK_NATIVE__?.settingsWindow) saveAllBtn.textContent = '保存设置';
    saveAllBtn.addEventListener('click', saveAll);

    // 弹窗
    $('#modalClose').addEventListener('click', closeModal);
    $('#modalCancel').addEventListener('click', closeModal);
    $('#modalOk').addEventListener('click', submitModal);
    $('#modal').addEventListener('click', (e) => {
      if (e.target.closest('[data-close]')) closeModal();
    });

    // 弹窗内部：选择组件 / 列表增删
    $('#modalBody').addEventListener('change', (e) => {
      const check = e.target.closest('[data-shortcut-check]');
      if (!check) return;
      updateShortcutPickerCount(check.closest('[data-shortcut-picker]'));
    });
    $('#modalBody').addEventListener('input', (e) => {
      const search = e.target.closest?.('[data-shortcut-search]')
        || e.target.closest?.('.shortcut-picker-search')?.querySelector('[data-shortcut-search]');
      if (!search) return;
      const picker = search.closest('[data-shortcut-picker]');
      // 中文输入法合成期间不要拿半截拼音过滤，等 compositionend 再刷新。
      if (picker?.dataset.composing === '1') return;
      applyShortcutPickerView(picker);
    });
    $('#modalBody').addEventListener('compositionstart', (e) => {
      const search = e.target.closest?.('[data-shortcut-search]')
        || e.target.closest?.('.shortcut-picker-search')?.querySelector('[data-shortcut-search]');
      const picker = search?.closest('[data-shortcut-picker]');
      if (picker) picker.dataset.composing = '1';
    });
    $('#modalBody').addEventListener('compositionend', (e) => {
      const search = e.target.closest?.('[data-shortcut-search]')
        || e.target.closest?.('.shortcut-picker-search')?.querySelector('[data-shortcut-search]');
      const picker = search?.closest('[data-shortcut-picker]');
      if (!picker) return;
      delete picker.dataset.composing;
      applyShortcutPickerView(picker);
    });
    $('#modalBody').addEventListener('click', (e) => {
      const copyEntry = e.target.closest('[data-plugin-copy-entry]');
      if (copyEntry) {
        const text = $('#pluginPublishCode')?.textContent || '';
        copyText(text, '注册表条目已复制').catch((err) => toast(err.message || '复制失败', 'err'));
        return;
      }
      if (e.target.closest('[data-plugin-open-template]')) {
        openExternalViaNativeHost('https://github.com/Heartestrella/Plugin-Template').catch(() => {});
        return;
      }
      if (e.target.closest('[data-plugin-open-spec]')) {
        openExternalViaNativeHost('https://github.com/Heartestrella/Ohmydesk/blob/ohmydesk/docs/PLUGIN-PUBLISHING.md').catch(() => {});
        return;
      }
      const ncmBtn = e.target.closest('[data-ncm-login]');
      if (ncmBtn) { startNcmLogin(ncmBtn); return; }
      const detectBtn = e.target.closest('[data-ncm-detect]');
      if (detectBtn) { detectNcmFromButton(detectBtn); return; }
      const presetBtn = e.target.closest('.preset');
      if (presetBtn) {
        const preset = presetOf(presetBtn.dataset.type);
        if (!preset) return;
        state.modal = { mode: 'add', step: 2, preset };
        renderWidgetForm(preset, null);
        return;
      }
      const shortcutPicker = e.target.closest('[data-shortcut-picker]');
      if (shortcutPicker) {
        if (e.target.closest('[data-shortcut-search-clear]')) {
          resetShortcutPickerSearch(shortcutPicker);
          return;
        }
        const typeBtn = e.target.closest('[data-shortcut-type]');
        if (typeBtn) {
          shortcutPicker.dataset.activeType = typeBtn.dataset.shortcutType || 'all';
          $$('.shortcut-picker-filter', shortcutPicker).forEach((btn) => {
            btn.classList.toggle('is-active', btn === typeBtn);
          });
          applyShortcutPickerView(shortcutPicker);
          return;
        }
        if (e.target.closest('[data-shortcut-all]') || e.target.closest('[data-shortcut-none]')) {
          // 全选只作用于当前筛选结果；清空永远清空全部，避免隐藏项残留。
          const selectAll = !!e.target.closest('[data-shortcut-all]');
          $$('.shortcut-picker-tile', shortcutPicker).forEach((tile) => {
            if (selectAll && tile.hidden) return;
            const input = tile.querySelector('[data-shortcut-check]');
            if (input) input.checked = selectAll;
          });
          updateShortcutPickerCount(shortcutPicker);
          return;
        }
      }
      if (e.target.closest('[data-add-row]')) {
        addListRow(e.target.closest('.list-editor'));
        return;
      }
      const del = e.target.closest('[data-del-row]');
      if (del) {
        const row = del.closest('.list-row');
        if (row) row.remove();
      }
    });
  }

  function bindExternalLinkGuard() {
    if (state.linkGuardBound) return;
    state.linkGuardBound = true;
    document.addEventListener('click', (event) => {
      const link = event.target?.closest?.('a[href]');
      if (!link) return;
      const href = link.getAttribute('href') || '';
      // 壁纸里的 target=_blank 也要拦截：相对路径（例如 plugins.json）同样会把壁纸导走
      if (!/^(https?:)?\/\//i.test(href) && link.target !== '_blank') return;
      if (!isDesktopOverlay()) return;
      event.preventDefault();
      event.stopPropagation();
      let absolute = '';
      try { absolute = new URL(href, location.href).href; } catch (_) { absolute = ''; }
      if (!/^https?:\/\//i.test(absolute)) return;
      // 先在桌面模式里尝试 nativeHost；连接不上再提示用户启动它。
      // 不能在这里直接 window.open，否则 CEF 会把壁纸自己导航走。
      void openExternalFromOverlay(absolute);
    }, true);
    const nativeOpen = window.open.bind(window);
    window.open = (url, ...args) => {
      if (isDesktopOverlay()) {
        if (url) void openExternalFromOverlay(url);
        return null;
      }
      return nativeOpen(url, ...args);
    };
  }

  function doSearch(e) {
    e.preventDefault();
    const input = $('#searchInput');
    const q = input.value.trim();
    if (!q) return;
    let target = '';
    if (/^https?:\/\//i.test(q)) target = q;
    else if (!/\s/.test(q) && /^[\w.-]+\.[a-z]{2,}(:\d+)?(\/.*)?$/i.test(q)) target = `https://${q}`;
    else {
      const key = $('#searchEngine').value;
      const engines = state.config?.search?.engines || [];
      const engine = engines.find((x) => x.key === key) || engines[0];
      if (!engine) return;
      target = engine.url.replace('{q}', encodeURIComponent(q));
    }
    if (isDesktopOverlay()) {
      // 搜索也走 nativeHost，不再提示“桌面模式无法搜索”。
      void openExternalFromOverlay(target);
      return;
    }
    window.location.href = target;
  }

  // =========================================================
  // 独立设置窗口：WinUI3 式布局
  // 顶栏（品牌 + 搜索 + 宿主状态 + 保存）/ 分类导航 / 高密度设置行。
  // 只在 settingsWindow 模式启用；壁纸覆盖层的设置浮窗保持原样。
  // =========================================================
  const SW_NAV = [
    { key: 'general', label: '常规', icon: 'settings' },
    { key: 'style', label: '外观', icon: 'theme' },
    { key: 'pages', label: '页面', icon: 'menu' },
    { key: 'widgets', label: '组件', icon: 'grid' },
    { key: 'plugins', label: '插件', icon: 'code' },
    { key: 'lyrics', label: '歌词', icon: 'music' },
    { key: 'search', label: '搜索', icon: 'search' },
    { key: 'advanced', label: '高级', icon: 'storage' },
  ];

  // 既有 .field 控件 id → 行图标
  const SW_FIELD_ICONS = {
    cfgTitle: 'edit', cfgSubtitle: 'edit', cfgTheme: 'theme', cfgFont: 'quote',
    cfgFontCustom: 'quote', cfgFontSize: 'edit', cfgAccent: 'circle', cfgMotion: 'zap',
    cfgColumns: 'grid', cfgFreeLayout: 'grip', cfgIdleFade: 'clock', cfgIdleSeconds: 'timer',
    cfgLyricsIndependent: 'music', cfgLyricsAmbient: 'moon', cfgLyricsAmbientSeconds: 'timer',
    cfgTaskbarInset: 'menu', cfgUiOpacity: 'sun', cfgRailCollapsed: 'menu',
  };

  function swHeader(text) {
    const el = document.createElement('div');
    el.className = 'sw-header';
    el.textContent = text;
    return el;
  }

  function swMuted(text) {
    const el = document.createElement('p');
    el.className = 'sw-muted';
    el.textContent = text;
    return el;
  }

  function swRow({ icon: ico = 'circle', title, desc = '', ctrl = null, keywords = '' }) {
    const row = document.createElement('div');
    row.className = 'sw-row';
    row.dataset.swTitle = title;
    row.dataset.swKeywords = `${title} ${desc} ${keywords}`.toLowerCase();
    row.innerHTML = `<span class="sw-ico">${icon(ico)}</span>`
      + `<div class="sw-text"><span class="sw-title">${esc(title)}</span>`
      + (desc ? `<span class="sw-desc">${esc(desc)}</span>` : '') + '</div>';
    const wrap = document.createElement('div');
    wrap.className = 'sw-ctrl';
    if (ctrl) (Array.isArray(ctrl) ? ctrl : [ctrl]).forEach((node) => wrap.appendChild(node));
    row.appendChild(wrap);
    return row;
  }

  function swToggle(checked, changed) {
    const el = document.createElement('input');
    el.type = 'checkbox';
    el.className = 'sw-toggle';
    el.checked = Boolean(checked);
    el.addEventListener('change', () => changed(el.checked));
    return el;
  }

  function swSelect(options, selected, changed, width = 150) {
    const el = document.createElement('select');
    el.className = 'sw-select';
    el.style.width = `${width}px`;
    options.forEach(([value, label]) => {
      const opt = document.createElement('option');
      opt.value = value;
      opt.textContent = label;
      el.appendChild(opt);
    });
    el.value = selected;
    el.addEventListener('change', () => changed(el.value));
    return el;
  }

  function swText(value, placeholder, changed, width = 220) {
    const el = document.createElement('input');
    el.type = 'text';
    el.className = 'sw-input';
    el.style.width = `${width}px`;
    el.value = value || '';
    el.placeholder = placeholder || '';
    el.spellcheck = false;
    el.addEventListener('input', () => changed(el.value));
    return el;
  }

  function swButton(label, click, kind = '') {
    const el = document.createElement('button');
    el.type = 'button';
    el.className = `sw-btn${kind ? ` ${kind}` : ''}`;
    el.textContent = label;
    el.addEventListener('click', click);
    return el;
  }

  function swIconButton(ico, title, click) {
    const el = document.createElement('button');
    el.type = 'button';
    el.className = 'sw-icon-btn';
    el.title = title;
    el.setAttribute('aria-label', title);
    el.innerHTML = icon(ico);
    el.addEventListener('click', click);
    return el;
  }

  let swInfoTimer = null;
  function swNotify(text, kind = 'ok') {
    const bar = $('#swInfobar');
    if (!bar) { toast(text, kind === 'err' ? 'err' : undefined); return; }
    bar.className = `sw-infobar ${kind}`;
    const ico = $('.sw-infobar-ico', bar);
    if (ico) ico.innerHTML = icon(kind === 'ok' ? 'check' : 'warning');
    $('.sw-infobar-text', bar).textContent = text;
    bar.hidden = false;
    clearTimeout(swInfoTimer);
    swInfoTimer = setTimeout(() => { bar.hidden = true; }, 4200);
  }

  // WinUI Slider 的填充轨道：把当前值写成 CSS 变量，轨道用渐变画出已选部分
  function swPaintRange(input) {
    const min = Number(input.min) || 0;
    const max = Number(input.max) || 100;
    const value = Number(input.value);
    const pct = max > min ? ((value - min) / (max - min)) * 100 : 0;
    input.style.setProperty('--sw-range-fill', `${Math.max(0, Math.min(100, pct))}%`);
  }

  function swPaintRanges() {
    if (!state.swReady) return;
    $$('#editor input[type="range"]').forEach(swPaintRange);
  }

  async function swHostJson(path, method = 'GET', body = null) {
    const opts = { method, cache: 'no-store', headers: {} };
    if (body != null) {
      opts.headers['Content-Type'] = 'application/json';
      opts.body = JSON.stringify(body);
    }
    const res = await fetch(path, opts);
    const data = await res.json().catch(() => ({}));
    if (!res.ok || data.ok === false) throw new Error(data.error || `HTTP ${res.status}`);
    return data;
  }

  async function swRefreshHost() {
    const dot = $('#swHostDot');
    if (!dot) return;
    const text = $('#swHostText');
    const rowText = $('#swHostStatus');
    try {
      const data = await swHostJson('/health');
      dot.className = 'sw-host-dot ok';
      const label = `已连接 · v${data.version || '?'}`;
      if (text) text.textContent = label;
      if (rowText) rowText.textContent = label;
    } catch (_) {
      dot.className = 'sw-host-dot err';
      if (text) text.textContent = '未连接';
      if (rowText) rowText.textContent = '未连接';
    }
  }

  async function swLoadLayer() {
    const sel = $('#swLayerSelect');
    if (!sel || state.swLayerLoading) return;
    state.swLayerLoading = true;
    try {
      const status = await swHostJson('/desktop/status');
      if (status.layer) sel.value = status.layer;
    } catch (_) { /* 宿主未就绪时保持默认 */ }
    state.swLayerLoading = false;
  }

  async function swLoadConfigPath() {
    const el = $('#swConfigPath');
    if (!el) return;
    try {
      const data = await swHostJson('/config');
      el.textContent = data.root ? `${data.root}\\${data.main || 'main.json'}` : (data.main || 'main.json');
      el.title = el.textContent;
    } catch (_) { el.textContent = 'main.json'; }
  }

  function swSetSaveState(mode) {
    const btn = $('#saveAllBtn');
    if (!btn || !state.swReady) return;
    clearTimeout(state.swSaveTimer);
    btn.classList.remove('dirty', 'saved');
    btn.disabled = false;
    if (mode === 'dirty') { btn.classList.add('dirty'); btn.textContent = '保存设置'; }
    else if (mode === 'saving') { btn.disabled = true; btn.textContent = '保存中…'; }
    else if (mode === 'saved') {
      btn.classList.add('saved');
      btn.textContent = '已保存';
      state.swSaveTimer = setTimeout(() => swSetSaveState('idle'), 2200);
    } else { btn.textContent = '保存设置'; }
  }

  function swLyricsCfg() {
    const c = state.config;
    if (!c.lyrics || typeof c.lyrics !== 'object') c.lyrics = {};
    const l = c.lyrics;
    if (!l.mediaSource || typeof l.mediaSource !== 'object') l.mediaSource = { mode: 'auto', apps: [], only: false };
    if (!Array.isArray(l.mediaSource.apps)) l.mediaSource.apps = [];
    return l;
  }

  function syncSwLyrics() {
    if (!state.swReady || !state.config) return;
    const l = swLyricsCfg();
    const bilingual = $('#swLyricsBilingual');
    if (bilingual) bilingual.checked = l.bilingual !== false;
    const mode = $('#swMediaMode');
    if (mode) mode.value = ['auto', 'playing', 'keyword'].includes(l.mediaSource.mode) ? l.mediaSource.mode : 'auto';
    const apps = $('#swMediaApps');
    if (apps && document.activeElement !== apps) apps.value = (l.mediaSource.apps || []).join(', ');
    const only = $('#swMediaOnly');
    if (only) only.checked = Boolean(l.mediaSource.only);
    const keyword = mode && mode.value === 'keyword';
    if (apps) apps.disabled = !keyword;
    if (only) only.disabled = !keyword;
  }

  function renderSwSearch() {
    if (!state.swReady || !state.config) return;
    const pane = $('[data-pane="search"]');
    if (!pane) return;
    const search = state.config.search = state.config.search || {};
    const engines = search.engines = Array.isArray(search.engines) ? search.engines : [];
    const commit = () => { persistSoon(); buildSearchEngines(); };

    const defaultWrap = $('#swDefaultEngine');
    if (defaultWrap) {
      defaultWrap.replaceChildren();
      const options = engines.map((e) => [e.key, e.name || e.key]).filter(([k]) => k);
      defaultWrap.appendChild(swSelect(options.length ? options : [['bing', '必应']],
        search.engine || 'bing', (v) => { search.engine = v; commit(); }, 150));
    }

    const list = $('#swEngineList');
    if (!list) return;
    const rebuild = () => {
      list.replaceChildren();
      if (!engines.length) { list.appendChild(swMuted('没有引擎 点下方 添加引擎')); return; }
      engines.forEach((engine) => {
        const row = document.createElement('div');
        row.className = 'sw-engine-row';
        row.appendChild(swText(engine.name, '名称', (v) => { engine.name = v.trim(); commit(); }, 110));
        row.appendChild(swText(engine.key, 'key', (v) => { engine.key = v.trim(); commit(); }, 90));
        row.appendChild(swText(engine.url, 'https://…{q}', (v) => { engine.url = v.trim(); commit(); }));
        row.appendChild(swIconButton('trash', '删除引擎', () => {
          engines.splice(engines.indexOf(engine), 1);
          commit();
          rebuild();
        }));
        list.appendChild(row);
      });
    };
    rebuild();
    const add = $('#swEngineAdd');
    if (add && !add.dataset.swBound) {
      add.dataset.swBound = '1';
      add.addEventListener('click', () => {
        engines.push({ name: '新引擎', key: `engine-${engines.length + 1}`, url: 'https://example.com/search?q={q}' });
        commit();
        rebuild();
      });
    }
  }

  function swRefreshJsonPreview() {
    const box = $('#swJsonText');
    const details = $('#swJsonDetails');
    if (box && details && details.open) {
      try { box.value = JSON.stringify(state.config, null, 2); } catch (_) { /* ignore */ }
    }
  }

  // ---- 搜索：跨分区过滤设置行 ----
  function swBuildSearchCatalog() {
    const entries = [];
    const body = $('#editor .editor-body');
    $$('.tab-pane', body).forEach((pane) => {
      const key = pane.dataset.pane;
      if (['pages', 'widgets', 'plugins', 'swsearch'].includes(key)) return;
      $$('.sw-field, .sw-row', pane).forEach((el) => {
        let title = el.dataset.swTitle || '';
        let keywords = el.dataset.swKeywords || '';
        if (!title) {
          const span = el.querySelector(':scope > span:not(.sw-ico)');
          if (span) {
            const clone = span.cloneNode(true);
            clone.querySelectorAll('em').forEach((em) => em.remove());
            title = clone.textContent.trim();
          }
          const hints = Array.from(el.querySelectorAll('.hint, .sw-desc')).map((n) => n.textContent).join(' ');
          const ids = Array.from(el.querySelectorAll('[id]')).map((n) => n.id).join(' ');
          keywords = `${title} ${hints} ${ids}`.toLowerCase();
        }
        // 分区名也进关键词：搜“歌词”能列出整个歌词分区，和 WinUI3 搜索一致
        const sectionLabel = SW_NAV.find((n) => n.key === key)?.label || '';
        entries.push({ el, keywords: `${keywords} ${sectionLabel}`.toLowerCase(), section: key });
      });
    });
    // 页面 / 组件 / 插件管理入口（与 WinUI3 搜索目录一致）
    const stash = document.createElement('div');
    [['pages', '页面管理', '新建 排序 改名 删除页面', 'page 页面 新建 排序 侧栏'],
      ['widgets', '组件管理', '添加 编辑 排序桌面组件', 'widget 组件 天气 书签 闹钟 添加'],
      ['plugins', '插件管理', '安装 停用 删除 JS 插件', 'plugin 插件 安装 目录 js']].forEach(([key, title, desc, kw]) => {
      const row = swRow({
        icon: 'arrow-up-right', title, desc, keywords: kw,
        ctrl: swButton('前往', () => { swClearSearch(); switchTab(key); }),
      });
      stash.appendChild(row);
      entries.push({ el: row, keywords: `${title} ${desc} ${kw}`.toLowerCase(), section: key });
    });
    state.swCatalog = entries;
  }

  function swRestoreSearch(keepActive = false) {
    const entries = state.swCatalog || [];
    // 逆序还原：后移走的先回家，insertBefore 的锚点才在原父节点里
    for (let i = entries.length - 1; i >= 0; i -= 1) {
      const { el } = entries[i];
      const home = el._swHome;
      if (!home) continue;
      const anchor = home.next && home.next.parentNode === home.parent ? home.next : null;
      home.parent.insertBefore(el, anchor);
      delete el._swHome;
    }
    if (!keepActive && state.swSearchActive) {
      state.swSearchActive = false;
      switchTab(state.swSearchPrevTab || 'general');
    }
  }

  function swClearSearch() {
    const input = $('#swSearchInput');
    if (input) input.value = '';
    swRestoreSearch();
  }

  function swApplySearch(raw) {
    const q = String(raw || '').trim().toLowerCase();
    if (!q) { swRestoreSearch(); return; }
    if (!state.swSearchActive) {
      state.swSearchPrevTab = $('#editor .tab.active')?.dataset.tab || 'general';
      state.swSearchActive = true;
    }
    swRestoreSearch(true);
    const results = $('#swSearchResults');
    const empty = $('#swSearchEmpty');
    if (!results) return;
    const matches = (state.swCatalog || []).filter((entry) => entry.keywords.includes(q));
    matches.forEach(({ el }) => {
      el._swHome = { parent: el.parentNode, next: el.nextSibling };
      results.appendChild(el);
    });
    if (empty) empty.hidden = matches.length > 0;
    $$('#editor .tab').forEach((t) => t.classList.remove('active'));
    $$('#editor .tab-pane').forEach((p) => p.classList.toggle('active', p.dataset.pane === 'swsearch'));
    requestAnimationFrame(syncTabIndicators);
  }

  // ---- 主装配 ----
  function setupSettingsWindow() {
    const ed = $('#editor');
    if (!ed || state.swReady) return;
    state.swReady = true;
    ed.classList.add('settings-shell');
    document.body.classList.add('sw-mode');

    // 顶栏：品牌 + 居中（搜索 / 宿主状态 / 保存）
    const head = $('.editor-head', ed);
    const saveBtn = $('#saveAllBtn');
    const closeBtn = $('#editorClose');
    const brand = document.createElement('div');
    brand.className = 'sw-brand';
    brand.innerHTML = `<span class="sw-logo">${icon('grid')}</span><span>Ohmydesk</span>`;
    const cluster = document.createElement('div');
    cluster.className = 'sw-top-cluster';
    cluster.innerHTML = `<label class="sw-search">${icon('search')}`
      + '<input id="swSearchInput" type="text" placeholder="搜索设置…  Ctrl+F" spellcheck="false"></label>'
      + '<span class="sw-host"><i class="sw-host-dot" id="swHostDot"></i><span id="swHostText">连接中</span></span>';
    saveBtn.className = 'sw-save';
    saveBtn.textContent = '保存设置';
    saveBtn.title = '保存全部修改并重载桌面 (Ctrl+S)';
    cluster.appendChild(saveBtn);
    head.replaceChildren(brand, cluster);
    if (closeBtn) head.appendChild(closeBtn);

    // 分类导航
    const tabs = $('.tabs', ed);
    tabs.replaceChildren(...SW_NAV.map((n) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'tab';
      btn.dataset.tab = n.key;
      btn.setAttribute('role', 'tab');
      btn.innerHTML = `${icon(n.icon)}<span>${esc(n.label)}</span>`;
      return btn;
    }));
    tabs.addEventListener('click', (e) => {
      const btn = e.target.closest('.tab');
      if (!btn) return;
      swRestoreSearch();
      switchTab(btn.dataset.tab);
    });

    const body = $('.editor-body', ed);
    const stylePane = $('[data-pane="style"]', body);
    const aboutPane = $('[data-pane="about"]', body);
    const pane = (key) => {
      const el = document.createElement('div');
      el.className = 'tab-pane';
      el.dataset.pane = key;
      body.appendChild(el);
      return el;
    };
    const fieldOf = (id) => $(`#${id}`)?.closest('.field') || null;
    const blockOf = (el, title) => {
      // 按 css-head 标题找 css-block
      return $$('.css-block', el).find((b) => $('.css-head span', b)?.textContent.trim() === title) || null;
    };

    // ---- 插件：行式目录由 renderSwPlugins 渲染，收掉卡片页的提示与旧新建块 ----
    const pluginsPane = $('[data-pane="plugins"]', body);
    if (pluginsPane) {
      $('.pane-tip', pluginsPane)?.remove();
      blockOf(pluginsPane, '自定义插件')?.remove();
    }

    // ---- 常规 ----
    const general = pane('general');
    general.appendChild(swHeader('桌面'));
    const hostStatus = document.createElement('span');
    hostStatus.className = 'sw-version';
    hostStatus.id = 'swHostStatus';
    hostStatus.textContent = '检测中…';
    general.appendChild(swRow({
      icon: 'activity', title: '桌面宿主', desc: '设置通过宿主进程读写配置并控制桌面',
      keywords: 'host status version 连接 状态 版本',
      ctrl: [hostStatus, swIconButton('refresh', '重新检测', () => swRefreshHost())],
    }));
    const layerSelect = swSelect([['bottom', '桌面底层'], ['desktop', '桌面层'], ['floating', '悬浮窗']],
      'bottom', async (layer) => {
        if (state.swLayerLoading) return;
        try {
          await swHostJson('/desktop/layer', 'POST', { layer });
          swNotify('桌面层级已切换');
        } catch (err) { swNotify(`切换层级失败 ${err.message}`, 'err'); }
      }, 132);
    layerSelect.id = 'swLayerSelect';
    general.appendChild(swRow({
      icon: 'grid', title: '桌面层级', desc: '桌面底层在图标下方 桌面层在图标上方 悬浮窗置顶',
      keywords: 'layer desktop floating 底层 悬浮', ctrl: layerSelect,
    }));
    general.appendChild(swRow({
      icon: 'zap', title: '桌面组件', desc: '立即生效 无需保存',
      keywords: 'toggle reload 显示 隐藏 重载 刷新',
      ctrl: [
        swButton('显示 / 隐藏', async () => {
          try { await swHostJson('/desktop/toggle', 'POST'); swNotify('已切换桌面显示'); }
          catch (err) { swNotify(`切换失败 ${err.message}`, 'err'); }
        }),
        swButton('重载', async () => {
          try { await swHostJson('/desktop/reload', 'POST'); swNotify('桌面组件已重载'); }
          catch (err) { swNotify(`重载失败 ${err.message}`, 'err'); }
        }),
      ],
    }));
    [fieldOf('cfgTitle'), fieldOf('cfgSubtitle')].forEach((el) => { if (el) general.appendChild(el); });
    const interactionBlock = blockOf(stylePane, '桌面交互');
    if (interactionBlock) {
      general.appendChild(swMuted($('.css-hint', interactionBlock)?.textContent.trim() || ''));
      interactionBlock.remove();
    }

    // ---- 外观（沿用 style 分区，按 WinUI3 顺序重排）----
    const lyricsBlock = blockOf(stylePane, '歌词组件');
    const backupBlock = blockOf(stylePane, '配置备份');
    const cssBlock = blockOf(stylePane, '自定义 CSS');
    const idleBlock = blockOf(stylePane, '待机隐藏');
    const taskbarBlock = blockOf(stylePane, '任务栏安全区');
    // replaceChildren 会把歌词条块 / 备份条块从文档里摘掉，
    // 之后按 id 全局查询就找不到了，必须先把要搬的节点引用拿在手里。
    const lyricsFields = ['cfgLyricsIndependent', 'cfgLyricsAmbient', 'cfgLyricsAmbientSeconds']
      .map((id) => fieldOf(id)).filter(Boolean);
    const exportBtn = $('#cfgExportBtn');
    const importBtn = $('#cfgImportBtn');
    const importFile = $('#cfgImportFile');
    const idleHint = $('.css-hint', idleBlock)?.textContent.trim() || '';
    const taskbarHint = $('.css-hint', taskbarBlock)?.textContent.trim() || '';
    const idleFadeField = fieldOf('cfgIdleFade');
    const idleSecondsField = fieldOf('cfgIdleSeconds');
    const taskbarField = fieldOf('cfgTaskbarInset');
    [idleFadeField, idleSecondsField, taskbarField].forEach((el) => { if (el) stylePane.appendChild(el); });
    idleBlock?.remove();
    taskbarBlock?.remove();

    const glassRow = swRow({
      icon: 'cloud', title: '桌面毛玻璃', desc: '桌面底层背景加模糊', keywords: 'glass blur 毛玻璃 透明',
      ctrl: swToggle(state.config?.desktopGlass, (v) => {
        state.config.desktopGlass = v; applyDesktopGlass(); persistSoon();
      }),
    });
    const pauseMaxRow = swRow({
      icon: 'pause', title: '最大化时暂停', desc: '其他窗口最大化或全屏时暂停桌面渲染', keywords: 'pause maximized fullscreen 全屏 暂停',
      ctrl: swToggle(state.config?.pauseOnMaximized !== false, (v) => { state.config.pauseOnMaximized = v; persistSoon(); }),
    });
    const pauseFocusRow = swRow({
      icon: 'pause', title: '失焦时暂停', desc: '其他软件获得焦点时也暂停渲染', keywords: 'pause focus 焦点 暂停',
      ctrl: swToggle(state.config?.pauseOnFocus, (v) => { state.config.pauseOnFocus = v; persistSoon(); }),
    });
    stylePane.replaceChildren(
      swHeader('外观与行为'),
      fieldOf('cfgTheme'), $('.skin-field', stylePane), fieldOf('cfgAccent'),
      fieldOf('cfgFont'), $('#fontCustomField'), $('.font-preview', stylePane), $('.font-actions', stylePane),
      fieldOf('cfgFontSize'), fieldOf('cfgColumns'), fieldOf('cfgFreeLayout'), glassRow,
      fieldOf('cfgUiOpacity'), taskbarField, fieldOf('cfgMotion'),
      idleFadeField, idleSecondsField, swMuted(idleHint), pauseMaxRow, pauseFocusRow,
      swMuted(taskbarHint),
    );

    // ---- 歌词 ----
    const lyrics = pane('lyrics');
    lyrics.appendChild(swHeader('桌面歌词'));
    const lyricsHint = $('.css-hint', lyricsBlock)?.textContent.trim() || '';
    lyricsFields.forEach((el) => lyrics.appendChild(el));
    lyricsBlock?.remove();
    const bilingualToggle = swToggle(swLyricsCfg().bilingual !== false, (v) => { swLyricsCfg().bilingual = v; persistSoon(); });
    bilingualToggle.id = 'swLyricsBilingual';
    lyrics.appendChild(swRow({
      icon: 'quote', title: '双语字幕', desc: '同时显示原文与翻译', keywords: 'bilingual 翻译 双语', ctrl: bilingualToggle,
    }));
    const mediaMode = swSelect([['auto', '自动'], ['playing', '正在播放'], ['keyword', '按关键词']],
      swLyricsCfg().mediaSource.mode || 'auto', (v) => { swLyricsCfg().mediaSource.mode = v; persistSoon(); syncSwLyrics(); }, 132);
    mediaMode.id = 'swMediaMode';
    lyrics.appendChild(swRow({
      icon: 'play', title: '媒体来源', desc: '自动选择 / 只取正在播放 / 按关键词匹配', keywords: 'media source smtc 来源 播放器', ctrl: mediaMode,
    }));
    const mediaApps = swText((swLyricsCfg().mediaSource.apps || []).join(', '), '如 网易云, QQ音乐', (v) => {
      const list = v.split(/[,，;；\n\r]+/).map((s) => s.trim()).filter(Boolean);
      swLyricsCfg().mediaSource.apps = Array.from(new Set(list));
      persistSoon();
    }, 260);
    mediaApps.id = 'swMediaApps';
    lyrics.appendChild(swRow({
      icon: 'search', title: '来源关键词', desc: '媒体来源选 按关键词 时生效 逗号分隔', keywords: 'media apps keyword 关键词 应用', ctrl: mediaApps,
    }));
    const mediaOnly = swToggle(swLyricsCfg().mediaSource.only, (v) => { swLyricsCfg().mediaSource.only = v; persistSoon(); });
    mediaOnly.id = 'swMediaOnly';
    lyrics.appendChild(swRow({
      icon: 'search', title: '仅关键词来源', desc: '忽略不匹配关键词的播放器', keywords: 'media only 过滤 仅限', ctrl: mediaOnly,
    }));
    if (lyricsHint) lyrics.appendChild(swMuted(lyricsHint));

    // ---- 搜索 ----
    const searchPane = pane('search');
    searchPane.appendChild(swHeader('默认引擎'));
    const defaultEngine = document.createElement('div');
    defaultEngine.className = 'sw-ctrl';
    defaultEngine.id = 'swDefaultEngine';
    searchPane.appendChild(swRow({
      icon: 'search', title: '默认搜索引擎', desc: '桌面搜索框使用的引擎', keywords: 'engine 引擎 默认 bing baidu google', ctrl: defaultEngine,
    }));
    searchPane.appendChild(swHeader('引擎列表'));
    const engineList = document.createElement('div');
    engineList.id = 'swEngineList';
    searchPane.appendChild(engineList);
    const engineAdd = swButton('添加引擎', () => {});
    engineAdd.id = 'swEngineAdd';
    engineAdd.classList.add('sw-engine-add');
    searchPane.appendChild(engineAdd);
    searchPane.appendChild(swMuted('URL 中的 {q} 会替换为搜索词'));

    // ---- 高级 ----
    const advanced = pane('advanced');
    advanced.appendChild(swHeader('数据与维护'));
    const configPath = document.createElement('span');
    configPath.className = 'sw-path';
    configPath.id = 'swConfigPath';
    configPath.textContent = 'main.json';
    advanced.appendChild(swRow({
      icon: 'storage', title: '配置目录', desc: 'main.json 所在位置', keywords: 'config folder path 目录 路径 打开',
      ctrl: [configPath, swButton('打开目录', async () => {
        try { await swHostJson('/config/reveal', 'POST'); swNotify('已打开配置目录'); }
        catch (err) { swNotify(`打开失败 ${err.message}`, 'err'); }
      })],
    }));
    advanced.appendChild(swRow({
      icon: 'arrow-up-right', title: '导出配置', desc: '把当前配置保存为 JSON 文件', keywords: 'export backup 导出 备份', ctrl: exportBtn,
    }));
    advanced.appendChild(swRow({
      icon: 'refresh', title: '导入配置', desc: '从 JSON 文件恢复 会覆盖现有配置', keywords: 'import restore 导入 恢复', ctrl: [importBtn, importFile].filter(Boolean),
    }));
    backupBlock?.remove();
    if (cssBlock) advanced.appendChild(cssBlock);
    const jsonBlock = document.createElement('div');
    jsonBlock.className = 'sw-row sw-block sw-json-block';
    jsonBlock.dataset.swTitle = '配置 JSON';
    jsonBlock.dataset.swKeywords = '配置 json preview 预览 源码';
    jsonBlock.innerHTML = '<span>配置 JSON<em class="hint">只读预览当前配置</em></span>';
    const jsonDetails = document.createElement('details');
    jsonDetails.className = 'sw-json';
    jsonDetails.id = 'swJsonDetails';
    jsonDetails.innerHTML = '<summary>查看配置 JSON（含未保存修改）</summary><textarea id="swJsonText" readonly spellcheck="false"></textarea>';
    jsonDetails.addEventListener('toggle', swRefreshJsonPreview);
    jsonBlock.appendChild(jsonDetails);
    advanced.appendChild(jsonBlock);
    advanced.appendChild(swRow({
      icon: 'close', title: '退出桌面宿主', desc: '桌面组件会消失 直到下次启动', keywords: 'exit quit 退出 关闭',
      ctrl: swButton('退出…', async () => {
        if (!window.confirm('退出桌面宿主？桌面组件会消失，直到下次启动。')) return;
        try { await swHostJson('/app/exit', 'POST'); swNotify('已请求退出桌面宿主'); }
        catch (err) { swNotify(`退出失败 ${err.message}`, 'err'); }
      }, 'danger'),
    }));
    advanced.appendChild(swHeader('关于'));
    const version = document.createElement('span');
    version.className = 'sw-version';
    version.textContent = `v${state.version || ''}`;
    advanced.appendChild(swRow({
      icon: 'github', title: 'Ohmydesk', desc: '开源桌面起始页', keywords: 'about version github 版本 开源',
      ctrl: [version, swButton('GitHub', () => window.open('https://github.com/Heartestrella/Ohmydesk', '_blank', 'noopener'))],
    }));
    const aboutGrid = $('#aboutGrid');
    if (aboutGrid) advanced.appendChild(aboutGrid);
    const aboutSource = aboutPane ? $('.css-block', aboutPane) : null;
    if (aboutSource) advanced.appendChild(aboutSource);
    aboutPane?.remove();

    // ---- 搜索结果页 ----
    const searchResultsPane = pane('swsearch');
    searchResultsPane.appendChild(swHeader('搜索结果'));
    const searchEmpty = swMuted('没有匹配的设置项');
    searchEmpty.id = 'swSearchEmpty';
    searchEmpty.hidden = true;
    searchResultsPane.appendChild(searchEmpty);
    const searchResults = document.createElement('div');
    searchResults.id = 'swSearchResults';
    searchResultsPane.appendChild(searchResults);

    // ---- 底部消息条 ----
    const infobar = document.createElement('div');
    infobar.className = 'sw-infobar';
    infobar.id = 'swInfobar';
    infobar.hidden = true;
    infobar.innerHTML = `<span class="sw-infobar-ico">${icon('check')}</span><span class="sw-infobar-text"></span><button type="button" class="sw-infobar-close" aria-label="关闭">${icon('close')}</button>`;
    $('.sw-infobar-close', infobar).addEventListener('click', () => { infobar.hidden = true; });
    ed.appendChild(infobar);

    // ---- 既有 .field 装饰：图标 + 滑杆数值右移 ----
    $$('.tab-pane .field', body).forEach((field) => {
      field.classList.add('sw-field');
      const control = field.querySelector('[id]');
      const ico = SW_FIELD_ICONS[control?.id] || 'circle';
      const iconWrap = document.createElement('span');
      iconWrap.className = 'sw-ico';
      iconWrap.innerHTML = icon(ico);
      field.prepend(iconWrap);
      // 散落在控件后面的 hint 收进标题列
      Array.from(field.children).forEach((child) => {
        if (child.matches('em.hint')) field.querySelector(':scope > span')?.appendChild(child);
      });
      const range = field.querySelector('input[type="range"]');
      const valueEm = field.querySelector(':scope > span em[id]');
      if (range && valueEm) {
        const wrap = document.createElement('div');
        wrap.className = 'sw-range';
        range.replaceWith(wrap);
        wrap.append(range, valueEm);
      }
      if (field.classList.contains('skin-field')) field.classList.add('sw-block');
    });
    // 页面分区里的侧栏开关块保持块级
    $$('.tab-pane .css-block', body).forEach((block) => block.classList.add('sw-block'));

    swBuildSearchCatalog();

    // ---- 交互 ----
    const searchInput = $('#swSearchInput');
    searchInput.addEventListener('input', () => swApplySearch(searchInput.value));
    searchInput.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') { swClearSearch(); searchInput.blur(); }
    });
    ed.addEventListener('input', (e) => {
      if (e.target === searchInput) return;
      if (e.target.matches('input[type="range"]')) swPaintRange(e.target);
      if (e.target.matches('input, select, textarea')) swSetSaveState('dirty');
    });
    ed.addEventListener('change', (e) => {
      if (e.target.matches('input, select, textarea')) swSetSaveState('dirty');
    });
    document.addEventListener('keydown', (e) => {
      if (!(e.ctrlKey || e.metaKey)) return;
      const key = String(e.key).toLowerCase();
      if (key === 'f') { e.preventDefault(); searchInput.focus(); searchInput.select(); }
      else if (key === 's') { e.preventDefault(); saveBtn.click(); }
    });

    switchTab('general');
    swRefreshHost();
    swLoadLayer();
    swLoadConfigPath();
    syncSwLyrics();
    renderSwSearch();
    swPaintRanges();
  }

  // =========================================================
  // 启动
  // =========================================================
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();
