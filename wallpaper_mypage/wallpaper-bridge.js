/*
 * wallpaper_mypage · Wallpaper Engine bridge
 *
 * 这个文件只在构建出的壁纸项目里加载 它做四件事：
 * 1. 把 Wallpaper Engine 的用户属性/通用属性映射到页面；
 * 2. 提供系统媒体信息、音频可视化和暂停/帧率适配；
 * 3. 提供一个可选的桌面快捷方式 Dock；
 * 4. 在没有 Wallpaper Engine 的普通浏览器里也能安全降级 
 */
(() => {
  'use strict';

  const root = document.documentElement;
  const body = document.body;
  root.classList.add('we-wallpaper');

  const uiIcon = (name) =>
    `<svg class="ui-icon" aria-hidden="true" focusable="false"><use href="#i-${name}"></use></svg>`;

  const DEFAULTS = {
    showclock: true,
    showwidgets: true,
    accentcolor: '0.96 0.96 0.96',
    cardopacity: 0.78,
    visualizer: true,
    nowplaying: true,
    lyricsindependent: true,
    lyricsambient: true,
    lyricsambientseconds: 10,
    shortcuts: true,
    shortcutsurl: 'http://127.0.0.1:17321',
    shortcutstoken: '',
    shortcutlimit: 12,
    showstatus: true,
    theme: 'dark',
    backgroundtype: 'theme',
    backgroundurl: '',
    backgroundfile: '',
    backgroundopacity: 0.72,
    backgroundblur: 0,
    backgrounddim: 0.28,
  };

  const CONFIG_KEY = 'wallpaper_mypage-config-v1';
  const LEGACY_CONFIG_KEY = 'go-homepage-static-config-v1';
  const DEFAULT_LYRICS_VIEW = {
    independent: true,
    ambient: true,
    ambientSeconds: 10,
  };

  const state = {
    props: { ...DEFAULTS },
    fps: 0,
    paused: false,
    audio: new Array(128).fill(0),
    audioAt: 0,
    media: {
      enabled: true,
      title: '',
      artist: '',
      album: '',
      thumbnail: '',
      state: -1,
      position: 0,
      positionAt: 0,
      duration: 0,
      primaryColor: '',
      // 拖动进度后，WE 的 Timeline 可能还会补发一帧旧位置；在这个窗口内
      // 只接受接近期望位置的帧，避免歌词被旧值拉回去后再等下一次刷新。
      seekGuardUntil: 0,
      seekGuardTarget: 0,
      seekGuardAt: 0,
      // 连接 companion 后，媒体信息、播放状态和进度优先从 SMTC 直读；
      // Wallpaper Engine 只保留封面事件，避免两份时间轴互相覆盖。
      companion: false,
      companionAt: 0,
      companionError: '',
      source: 'we',
      canSeek: true,
      timelineKnown: false,
    },
    lyrics: {
      key: '',
      lines: [],
      status: 'idle',
      requestSeq: 0,
      timer: 0,
      controller: null,
      source: '',
      // SMTC 不一定提供 duration；LRCLIB 命中项的时长可以兜底，
      // 这样即使没有逐行歌词，进度条也有可用的时间基准。
      duration: 0,
    },
    lyricsView: { ...DEFAULT_LYRICS_VIEW },
    ambientTimer: 0,
    ambientSignature: '',
    shortcuts: [],
    shortcutsError: '',
    shortcutsLoading: false,
    mediaControlsBound: false,
    dockTimer: 0,
    audioRaf: 0,
    lastAudioFrame: 0,
    audioReady: false,
    mediaReady: false,
    companionMedia: {
      timer: 0,
      inFlight: false,
      failures: 0,
      emptyPolls: 0,
      capable: true,
      lastPollAt: 0,
      urlKey: '',
    },
  };

  // Wallpaper Engine 要求监听器尽早挂到 window 上 不能等 onload 
  window.wallpaperPropertyListener = {
    applyUserProperties(properties) {
      if (!properties) return;
      Object.keys(properties).forEach((key) => {
        if (properties[key] && Object.prototype.hasOwnProperty.call(properties[key], 'value')) {
          state.props[key] = properties[key].value;
        }
      });
      applyProperties();
      applyLyricsView(readLyricsView());
    },
    applyGeneralProperties(properties) {
      if (properties && Number.isFinite(Number(properties.fps))) {
        state.fps = Math.max(0, Number(properties.fps));
      }
      emitHost();
    },
    setPaused(isPaused) {
      state.paused = Boolean(isPaused);
      root.classList.toggle('we-paused', state.paused);
      window.dispatchEvent(new CustomEvent('gh-wallpaper-pause', { detail: { paused: state.paused } }));
      if (!state.paused) startAudioLoop();
      emitHost();
    },
  };

  function isOn(value) {
    return value !== false && value !== 'false' && value !== 0 && value !== '0';
  }

  function cssColorFromWe(value) {
    const parts = String(value || '').trim().split(/\s+/).map(Number);
    if (parts.length !== 3 || parts.some((n) => !Number.isFinite(n))) return '';
    const rgb = parts.map((n) => Math.max(0, Math.min(255, Math.round(n * 255))));
    return `rgb(${rgb.join(', ')})`;
  }

  // 把 Wallpaper Engine 的运行时数据交给页面；页面据此渲染“关于”和运行状态组件 
  function emitHost() {
    const detail = {
      isWallpaper: isWallpaperEngine(),
      props: { ...state.props },
      fps: state.fps,
      paused: state.paused,
      media: { ...state.media },
      audio: state.audio.slice(0, 128),
      at: Date.now(),
    };
    window.__ghWallpaperHost = detail;
    window.dispatchEvent(new CustomEvent('gh-wallpaper-host', { detail }));
    return detail;
  }

  function applyProperties() {
    const p = state.props;

    const theme = String(p.theme || 'dark');
    if (theme === 'dark' || theme === 'light') root.dataset.theme = theme;

    root.classList.toggle('we-hide-hero', !isOn(p.showclock));
    root.classList.toggle('we-hide-widgets', !isOn(p.showwidgets));
    root.classList.toggle('we-hide-status', !isOn(p.showstatus));

    const accent = cssColorFromWe(p.accentcolor);
    if (accent) {
      root.style.setProperty('--we-accent', accent);
      root.style.setProperty('--accent', accent);
    }
    const opacity = Number(p.cardopacity);
    if (Number.isFinite(opacity)) {
      root.style.setProperty('--we-card-pct', `${Math.round(Math.max(0.2, Math.min(1, opacity)) * 100)}%`);
    }

    const visualizer = document.getElementById('we-audio');
    if (visualizer) visualizer.hidden = !isOn(p.visualizer);
    if (isOn(p.visualizer) && !state.paused) startAudioLoop();
    const now = document.getElementById('we-nowplaying');
    if (now) now.hidden = !isOn(p.nowplaying) || !state.media.title;
    body.classList.toggle('we-has-media', isOn(p.nowplaying) && state.media.enabled && Boolean(state.media.title));
    const dock = document.getElementById('we-dock');
    if (dock) dock.hidden = !isOn(p.shortcuts);

    if (isOn(p.shortcuts)) {
      scheduleShortcuts(0);
    } else {
      window.clearTimeout(state.dockTimer);
    }

    startCompanionMediaWatch();
    emitHost();
  }

  function isWallpaperEngine() {
    return typeof window.wallpaperRegisterAudioListener === 'function'
      || typeof window.wallpaperRegisterMediaPropertiesListener === 'function'
      || /Wallpaper Engine/i.test(navigator.userAgent || '');
  }

  // ---------------------------------------------------------
  // 系统媒体信息：标题 / 艺术家 / 封面 / 播放进度
  // ---------------------------------------------------------
  function setupMedia() {
    if (state.mediaReady) return;
    state.mediaReady = true;
    if (typeof window.wallpaperRegisterMediaPropertiesListener === 'function') {
      window.wallpaperRegisterMediaPropertiesListener((event) => {
        // companion 增强模式接管标题/歌手/专辑，避免 WE 的慢回调把新值覆盖。
        if (companionMediaActive()) return;
        const nextTitle = event.title || '';
        if (nextTitle !== state.media.title) {
          state.media.position = 0;
          state.media.positionAt = performance.now();
          state.media.duration = 0;
          state.media.seekGuardUntil = 0;
        }
        state.media.title = nextTitle;
        state.media.artist = event.artist || event.subTitle || '';
        state.media.album = event.albumTitle || '';
        renderNowPlaying();
      });
    }
    if (typeof window.wallpaperRegisterMediaThumbnailListener === 'function') {
      window.wallpaperRegisterMediaThumbnailListener((event) => {
        state.media.thumbnail = event.thumbnail || '';
        state.media.primaryColor = event.primaryColor || '';
        const cover = document.getElementById('we-cover');
        if (cover && state.media.thumbnail) cover.src = state.media.thumbnail;
        if (state.media.primaryColor) {
          root.style.setProperty('--we-media-primary', state.media.primaryColor);
        }
        renderNowPlaying();
      });
    }
    if (typeof window.wallpaperRegisterMediaPlaybackListener === 'function') {
      window.wallpaperRegisterMediaPlaybackListener((event) => {
        if (companionMediaActive()) return;
        const nextState = Number(event.state);
        const playback = playbackConstants();
        const frozenPosition = getPlaybackPosition();
        state.media.state = nextState;
        if (nextState === playback.stopped) {
          state.media.position = 0;
          state.media.positionAt = performance.now();
          state.media.duration = 0;
        } else if (nextState === playback.paused) {
          // 暂停时把当前位置冻结在暂停时刻 恢复播放后继续插值 
          state.media.position = frozenPosition;
          state.media.positionAt = performance.now();
        } else if (nextState === playback.playing) {
          // 有些播放器不推送 Timeline；从当前冻结位置重新开始插值 
          state.media.position = frozenPosition;
          state.media.positionAt = performance.now();
        }
        renderNowPlaying();
      });
    }
    if (typeof window.wallpaperRegisterMediaTimelineListener === 'function') {
      window.wallpaperRegisterMediaTimelineListener((event) => {
        if (companionMediaActive()) return;
        const now = performance.now();
        const incoming = Number(event.position) || 0;
        state.media.duration = Number(event.duration) || 0;
        if (state.media.seekGuardUntil > now) {
          const expected = state.media.seekGuardTarget
            + (mediaIsPlaying() ? (now - state.media.seekGuardAt) / 1000 : 0);
          // 旧 Timeline 帧通常与拖动目标差几十秒；忽略它，但继续更新
          // duration 和 UI，别让进度条看起来完全没反应。
          if (Math.abs(incoming - expected) > 1.2) {
            renderNowPlaying();
            return;
          }
          state.media.seekGuardUntil = 0;
        }
        state.media.position = incoming;
        state.media.positionAt = now;
        renderNowPlaying();
      });
    }
    if (typeof window.wallpaperRegisterMediaStatusListener === 'function') {
      window.wallpaperRegisterMediaStatusListener((event) => {
        state.media.enabled = event.enabled !== false;
        renderNowPlaying();
      });
    }
  }

  // ---------------------------------------------------------
  // companion SMTC 增强模式
  // ---------------------------------------------------------
  const COMPANION_MEDIA_POLL_MS = 500;

  function companionMediaActive() {
    return state.media.companion === true;
  }

  function companionPlaybackState(raw) {
    const value = String(raw || '').toLowerCase();
    const playback = playbackConstants();
    if (value === 'playing') return playback.playing;
    if (value === 'paused') return playback.paused;
    if (value === 'stopped' || value === 'closed') return playback.stopped;
    return playback.paused;
  }

  function startCompanionMediaWatch() {
    const watch = state.companionMedia;
    const endpoint = companionURL('/media/status');
    if (!endpoint) return;
    const key = endpoint.toString();
    // companion 地址/token 变了就重新探测；旧版 companion 的 404 不能让新地址
    // 永久停在 WE 模式。
    if (watch.urlKey !== key) {
      watch.urlKey = key;
      watch.capable = true;
      watch.failures = 0;
    }
    if (!watch.capable) return;
    if (!watch.timer) {
      watch.timer = window.setInterval(pollCompanionMedia, COMPANION_MEDIA_POLL_MS);
    }
    // 后台标签页会节流 setInterval；属性变化时补一次立即轮询，避免刚连上
    // companion 后要等几十秒才切到增强模式。
    const now = Date.now();
    if (!watch.lastPollAt || now - watch.lastPollAt > 1000) {
      watch.lastPollAt = now;
      void pollCompanionMedia();
    }
  }

  function stopCompanionMediaWatch() {
    const watch = state.companionMedia;
    if (watch.timer) {
      window.clearInterval(watch.timer);
      watch.timer = 0;
    }
  }

  function companionMediaFailure(message) {
    const watch = state.companionMedia;
    watch.failures += 1;
    state.media.companionError = String(message || 'companion 不可用');
    // 前两次失败先保留 companion 状态，避免偶发超时把歌词时间轴切回 WE；
    // 连续失败才回退，等下一次成功轮询会自动恢复增强模式。
    if (watch.failures >= 3 && state.media.companion) {
      state.media.companion = false;
      state.media.source = 'we';
      state.media.companionAt = 0;
      renderNowPlaying();
    }
  }

  function companionMediaEmpty() {
    const watch = state.companionMedia;
    watch.emptyPolls += 1;
    if (watch.emptyPolls < 2 || !state.media.companion) return;
    const m = state.media;
    const playback = playbackConstants();
    m.title = '';
    m.artist = '';
    m.album = '';
    m.thumbnail = '';
    m.state = playback.stopped;
    m.position = 0;
    m.positionAt = performance.now();
    m.duration = 0;
    m.seekGuardUntil = 0;
    m.timelineKnown = false;
    m.source = 'companion';
    renderNowPlaying();
  }

  function applyCompanionMedia(data) {
    const m = state.media;
    const watch = state.companionMedia;
    const nextTitle = String(data.title || '').trim();
    const nextArtist = String(data.artist || '').trim();
    const nextAlbum = String(data.album || '').trim();
    if (!nextTitle && !nextArtist) {
      companionMediaEmpty();
      return;
    }

    const nextState = companionPlaybackState(data.state);
    const now = performance.now();
    const incoming = Math.max(0, Number(data.position) || 0);
    const duration = Math.max(0, Number(data.duration) || 0);
    const hasTimeline = duration > 0 || incoming > 0;
    const previousState = m.state;
    const previousPosition = getPlaybackPosition();
    const titleChanged = nextTitle !== m.title || nextArtist !== m.artist;

    if (titleChanged) {
      m.title = nextTitle;
      m.artist = nextArtist;
      m.album = nextAlbum;
      m.thumbnail = '';
      m.primaryColor = '';
      m.position = incoming;
      m.positionAt = now;
      m.duration = duration;
      m.timelineKnown = hasTimeline;
      m.seekGuardUntil = 0;
    } else {
      m.album = nextAlbum;
      m.duration = duration;
      m.state = nextState;
      if (hasTimeline) m.timelineKnown = true;
      else m.timelineKnown = false;
      if (m.timelineKnown) {
        if (m.seekGuardUntil > now) {
          const expected = m.seekGuardTarget
            + (mediaIsPlaying() ? (now - m.seekGuardAt) / 1000 : 0);
          // 播放器真正完成 seek 之前，轮询仍会读到旧位置；只接受已经追上目标的值。
          if (Math.abs(incoming - expected) <= 1.2) {
            m.seekGuardUntil = 0;
            m.position = incoming;
            m.positionAt = now;
          }
        } else {
          m.position = incoming;
          m.positionAt = now;
        }
      } else if (nextState !== previousState) {
        // 网易云等播放器不向 SMTC 提供 timeline：不能每 500ms 把 position 重置成 0，
        // 否则歌词会永远停在第 1 句。播放状态变化时只冻结/重启本地插值。
        m.position = previousPosition;
        m.positionAt = now;
      }
    }

    m.state = nextState;
    m.canSeek = data.canSeek !== false;
    m.companion = true;
    m.companionAt = now;
    m.companionError = '';
    m.source = 'companion';
    m.enabled = true;
    watch.failures = 0;
    watch.emptyPolls = 0;
    renderNowPlaying();
  }

  async function pollCompanionMedia() {
    const watch = state.companionMedia;
    if (watch.inFlight) return;
    const url = companionURL('/media/status');
    if (!url) return;
    watch.lastPollAt = Date.now();
    watch.inFlight = true;
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), 1200);
    try {
      const res = await fetch(url.toString(), { cache: 'no-store', signal: controller.signal });
      if (res.status === 404 || res.status === 501) {
        // 旧版 companion 没有这个接口；保持 WE 模式，并隔一段时间重试，
        // 以便用户只更新 companion 而不重载壁纸时也能自动切到增强模式。
        watch.capable = false;
        stopCompanionMediaWatch();
        if (state.media.companion) {
          state.media.companion = false;
          state.media.source = 'we';
          state.media.companionError = 'companion 版本不支持 SMTC 状态';
          renderNowPlaying();
        }
        window.setTimeout(() => {
          watch.capable = true;
          startCompanionMediaWatch();
        }, 10000);
        return;
      }
      if (!res.ok) {
        companionMediaFailure(`companion HTTP ${res.status}`);
        return;
      }
      const data = await res.json();
      if (!data || data.ok !== true) {
        const error = String(data && data.error || '');
        if (/no media session/i.test(error)) {
          companionMediaEmpty();
          return;
        }
        companionMediaFailure(error || 'SMTC 不可用');
        return;
      }
      applyCompanionMedia(data);
    } catch (error) {
      companionMediaFailure(error && error.name === 'AbortError' ? 'companion 超时' : 'companion 未连接');
    } finally {
      window.clearTimeout(timeout);
      watch.inFlight = false;
    }
  }

  const LRCLIB_SEARCH_URL = 'https://lrclib.net/api/search';
  const LYRICS_CACHE_LIMIT = 24;
  const lyricsCache = new Map();
  const LRC_CREDIT_LABELS = /^(?:作词|作曲|编曲|制作人|监制|混音|母带|录音|和声|吉他|贝斯|鼓|键盘|弦乐|OP|SP|出品|发行|统筹|企划|封面|人声|制作助理|艺人统筹|宣传|文案|导演|剪辑|摄影|美术|造型|化妆|发型|舞蹈|编舞|乐队队长)\s*[:：]/i;

  function clampValue(value, min, max) {
    return Math.max(min, Math.min(max, value));
  }

  function normalizeLyricText(value) {
    return String(value || '')
      .normalize('NFKC')
      .toLowerCase()
      .replace(/[\s\-_/\\·•,，.。!！?？:：;；'"“”‘’()（）\[\]【】<>《》]/g, '');
  }

  // SMTC 的 artist 可能是日文/中文，而 LRCLIB 同一首歌常用罗马字；
  // 这不是“歌手对不上”，不能按普通不一致重罚。
  function lyricScript(value) {
    const s = String(value || '');
    if (/[\u3040-\u30ff\u3400-\u9fff]/.test(s)) return 'cjk';
    if (/[a-z]/i.test(s)) return 'latin';
    if (/[\u0400-\u04ff]/.test(s)) return 'cyrillic';
    if (/[\uac00-\ud7af]/.test(s)) return 'hangul';
    return 'other';
  }

  function mediaIsPlaying() {
    const playback = playbackConstants();
    return state.media.state === playback.playing || state.media.state === -1;
  }

  // 有 duration 时画确定进度；没有 duration 时不要卡死在 0%，
  // 用一条“正在播放”的流动条表示进度未知。
  function syncNowPlayingProgress(fill, position, duration) {
    if (!fill) return;
    const bar = fill.parentElement;
    const live = !(duration > 0) && Boolean(state.media.title) && mediaIsPlaying() && !state.paused;
    if (bar) bar.classList.toggle('is-live', live);
    if (duration > 0) {
      fill.style.width = `${clampValue((position / duration) * 100, 0, 100)}%`;
    } else {
      fill.style.width = live ? '' : '0%';
    }
  }

  function shortMediaText(value, max = 42) {
    const s = String(value || '').replace(/\s+/g, ' ').trim();
    if (!s) return '';
    const n = Math.max(8, Number(max) || 42);
    return s.length > n ? `${s.slice(0, n - 1)}…` : s;
  }

  const MEDIA_SITE_NAMES = 'YouTube|Bilibili|哔哩哔哩|网易云音乐|QQ音乐|Spotify|Netflix|Chrome|Edge|Microsoft';

  function cleanMediaTitle(value) {
    return String(value || '')
      .replace(new RegExp(`^(?:${MEDIA_SITE_NAMES})\\s*[-—|]\\s*`, 'i'), '')
      .replace(new RegExp(`\\s*[-—|]\\s*(?:${MEDIA_SITE_NAMES}).*$`, 'i'), '')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function isLikelyMusicTitle(value) {
    const s = String(value || '').trim();
    if (!s || s.length > 120) return false;
    if (/^https?:\/\//i.test(s) || /<[^>]+>/.test(s)) return false;
    // SMTC 会被浏览器/视频网站占用，这些标题通常带站点后缀或“正在播放”；
    // 不把整段网页标题当作歌曲名去搜歌词。
    const withSitePrefix = new RegExp(`^(?:${MEDIA_SITE_NAMES})\\s*[-—|]`, 'i').test(s);
    const withSiteSuffix = new RegExp(`[-—|]\\s*(?:${MEDIA_SITE_NAMES})\\s*$`, 'i').test(s);
    if (withSitePrefix || withSiteSuffix) return false;
    if (new RegExp(`^(?:${MEDIA_SITE_NAMES})$`, 'i').test(s)) return false;
    if (/(?:Microsoft Edge|Google Chrome|新标签页|新建标签页|正在播放|播放列表|推荐视频)/.test(s)) return false;
    return true;
  }

  function formatClock(value) {
    const total = Math.max(0, Math.floor(Number(value) || 0));
    const minutes = Math.floor(total / 60);
    const seconds = total % 60;
    return `${minutes}:${String(seconds).padStart(2, '0')}`;
  }

  function playbackConstants() {
    const api = window.wallpaperMediaIntegration || {};
    // WE 实际常量：STOPPED=0、PLAYING=1、PAUSED=2（不同版本可能暴露不同字段，
    // 这里用实际 API 优先，普通浏览器预览按同一顺序兜底）。
    return {
      playing: Number(api.PLAYBACK_PLAYING ?? 1),
      paused: Number(api.PLAYBACK_PAUSED ?? 2),
      stopped: Number(api.PLAYBACK_STOPPED ?? 0),
    };
  }

  function effectiveMediaDuration() {
    const real = Number(state.media.duration) || 0;
    if (real > 0) return real;
    // LRCLIB 命中项即使没有逐行歌词，也常带 duration；先用它兜底。
    const lyricDuration = Number(state.lyrics.duration) || 0;
    if (lyricDuration > 0) return lyricDuration;
    // 部分播放器不向 SMTC 提供 duration；用最后一句歌词估一个可拖动范围，
    // 至少让进度条和歌词跟随可见，总比永远 0% 好。
    const lines = state.lyrics.lines || [];
    if (state.lyrics.status === 'ready' && lines.length) {
      return Math.max(1, Number(lines[lines.length - 1].time) + 8);
    }
    return 0;
  }

  function getPlaybackPosition() {
    const m = state.media;
    const playback = playbackConstants();
    const duration = effectiveMediaDuration();
    let position = Number(m.position) || 0;
    // 状态未知（-1）时也允许按时间插值 避免没有 Timeline 的实现停住
    if ((m.state === playback.playing || m.state === -1) && !state.paused && Number.isFinite(m.positionAt) && m.positionAt > 0) {
      position += (performance.now() - m.positionAt) / 1000;
    }
    return duration > 0 ? clampValue(position, 0, duration) : Math.max(0, position);
  }

  function findLyricIndex(lines, position) {
    let index = -1;
    for (let i = 0; i < lines.length; i += 1) {
      if (lines[i].time <= position + 0.06) index = i;
      else break;
    }
    return index;
  }

  function setLyricLine(el, text, animate = true) {
    if (!el) return;
    const value = String(text || '').trim();
    el.hidden = !value;
    if (el.textContent === value) return;
    el.textContent = value;
    if (value && animate) {
      el.classList.remove('is-line-in');
      void el.offsetWidth;
      el.classList.add('is-line-in');
    }
  }

  // ---------------------------------------------------------
  // 歌词独立显示 + 待机环境歌词
  // ---------------------------------------------------------
  function normalizeLyricsView(raw) {
    const v = raw && typeof raw === 'object' ? raw : {};
    const seconds = Math.round(Number(v.ambientSeconds));
    return {
      independent: v.independent !== false && v.independent !== 'false',
      ambient: v.ambient !== false && v.ambient !== 'false',
      ambientSeconds: Number.isFinite(seconds) ? Math.min(120, Math.max(3, seconds)) : 10,
    };
  }

  function readLyricsView() {
    try {
      const cfg = JSON.parse(localStorage.getItem(CONFIG_KEY) || localStorage.getItem(LEGACY_CONFIG_KEY) || '{}');
      const saved = cfg && cfg.lyrics;
      if (saved && typeof saved === 'object') return normalizeLyricsView(saved);
    } catch (_) { /* localStorage 不可用时退回 WE 属性 */ }
    return normalizeLyricsView({
      independent: state.props.lyricsindependent,
      ambient: state.props.lyricsambient,
      ambientSeconds: state.props.lyricsambientseconds,
    });
  }

  function clearAmbientTimer() {
    if (state.ambientTimer) {
      window.clearTimeout(state.ambientTimer);
      state.ambientTimer = 0;
    }
  }

  function ambientAvailable() {
    const m = state.media;
    return state.lyricsView.ambient
      && isOn(state.props.nowplaying)
      && m.enabled
      && Boolean(m.title)
      && !document.hidden;
  }

  function scheduleAmbient() {
    clearAmbientTimer();
    body.classList.remove('lyrics-ambient');
    if (!ambientAvailable()) return;
    state.ambientTimer = window.setTimeout(() => {
      state.ambientTimer = 0;
      if (!ambientAvailable()) return;
      body.classList.add('lyrics-ambient');
    }, state.lyricsView.ambientSeconds * 1000);
  }

  function noteAmbientActivity() {
    clearAmbientTimer();
    body.classList.remove('lyrics-ambient');
    scheduleAmbient();
  }

  function applyLyricsView(raw) {
    state.lyricsView = normalizeLyricsView(raw);
    const independent = state.lyricsView.independent;
    body.classList.toggle('lyrics-independent', independent);
    body.classList.toggle('lyrics-ambient-enabled', state.lyricsView.ambient);
    scheduleAmbient();
  }

  // ---------------------------------------------------------
  // 媒体控制：Web 壁纸不能直接调 SMTC 转给本地 companion 发送媒体键
  // ---------------------------------------------------------
  function companionURL(pathname) {
    const raw = String(state.props.shortcutsurl || '').trim();
    if (!raw) return null;
    let u;
    try { u = new URL(raw, location.href); } catch (_) { return null; }
    if (!/^https?:$/.test(u.protocol)) return null;
    if (!/^(127\.0\.0\.1|localhost|\[::1\])$/.test(u.hostname)) return null;
    const token = String(state.props.shortcutstoken || '').trim() || u.searchParams.get('token') || '';
    u.pathname = pathname;
    u.search = '';
    u.hash = '';
    if (token) u.searchParams.set('token', token);
    return u;
  }

  function mediaControl(action) {
    const u = companionURL('/media');
    if (!u) return;
    fetch(u.toString(), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action }),
    }).catch(() => { /* companion 未启动时静默 */ });
  }

  async function mediaSeek(seconds, previous) {
    const now = performance.now();
    // 先做乐观更新：拖动松手后歌词立即按目标时间重排；随后忽略
    // 播放器/WE 回传的旧 Timeline，直到真实位置追上或守卫超时。
    const fallback = previous && Number.isFinite(previous.position) ? previous : null;
    state.media.position = Math.max(0, Number(seconds) || 0);
    state.media.positionAt = now;
    state.media.seekGuardTarget = state.media.position;
    state.media.seekGuardAt = now;
    state.media.seekGuardUntil = now + 4000;
    renderNowPlaying();
    const u = companionURL('/media/seek');
    if (!u) {
      if (fallback) {
        state.media.position = fallback.position;
        state.media.positionAt = fallback.positionAt || now;
      }
      state.media.seekGuardUntil = 0;
      state.media.seekError = '请先启动 companion 后拖动';
      renderLyricsPreview();
      return false;
    }
    try {
      const res = await fetch(u.toString(), {
        method: 'POST',
        mode: 'cors',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ seconds }),
      });
      if (!res.ok) {
        state.media.seekGuardUntil = 0;
        if (fallback) {
          state.media.position = fallback.position;
          state.media.positionAt = fallback.positionAt || now;
        }
        let msg = `HTTP ${res.status}`;
        try { const data = await res.json(); if (data && data.error) msg = data.error; } catch (_) { /* ignore */ }
        state.media.seekError = `无法拖动：${msg}`;
        window.setTimeout(() => { state.media.seekError = ''; renderLyricsPreview(); }, 3200);
        renderLyricsPreview();
        return false;
      }
      state.media.seekError = '';
      return true;
    } catch (_) {
      state.media.seekGuardUntil = 0;
      if (fallback) {
        state.media.position = fallback.position;
        state.media.positionAt = fallback.positionAt || now;
      }
      state.media.seekError = '无法连接 companion，拖动未生效';
      window.setTimeout(() => { state.media.seekError = ''; renderLyricsPreview(); }, 3200);
      renderLyricsPreview();
      return false;
    }
  }

  function bindMediaSeek() {
    if (state.mediaSeekBound) return;
    state.mediaSeekBound = true;
    document.addEventListener('pointerdown', (event) => {
      const bar = event.target.closest?.('.we-np-progress');
      if (!bar) return;
      const m = state.media;
      const duration = effectiveMediaDuration();
      if (!duration) return;
      const beforeSeek = { position: getPlaybackPosition(), positionAt: performance.now() };
      const rect = bar.getBoundingClientRect();
      if (!rect.width) return;
      event.preventDefault();
      event.stopPropagation();
      let dragging = true;
      const setRatio = (clientX) => {
        const ratio = clampValue((clientX - rect.left) / rect.width, 0, 1);
        m.position = ratio * duration;
        m.positionAt = performance.now();
        renderLyricsPreview();
        return m.position;
      };
      setRatio(event.clientX);
      try { bar.setPointerCapture(event.pointerId); } catch (_) { /* ignore */ }
      const onMove = (ev) => {
        if (!dragging) return;
        setRatio(ev.clientX);
        ev.preventDefault();
      };
      const onUp = (ev) => {
        if (!dragging) return;
        dragging = false;
        const seconds = setRatio(ev.clientX);
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        window.removeEventListener('pointercancel', onUp);
        void mediaSeek(seconds, beforeSeek);
      };
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
      window.addEventListener('pointercancel', onUp);
    });
  }

  function bindMediaControls() {
    if (state.mediaControlsBound) return;
    state.mediaControlsBound = true;
    document.addEventListener('click', (event) => {
      const btn = event.target.closest?.('[data-we-media]');
      if (!btn) return;
      event.preventDefault();
      event.stopPropagation();
      mediaControl(btn.dataset.weMedia);
    });
  }

  function renderNowPlaying() {
    const el = document.getElementById('we-nowplaying');
    if (!el) return;
    const m = state.media;
    const visible = isOn(state.props.nowplaying) && m.enabled && Boolean(m.title);
    el.hidden = !visible;
    body.classList.toggle('we-has-media', visible);
    const ambientSignature = `${visible}|${m.title}|${m.state}|${isOn(state.props.nowplaying)}`;
    if (ambientSignature !== state.ambientSignature) {
      state.ambientSignature = ambientSignature;
      scheduleAmbient();
    }
    const title = el.querySelector('.we-np-title');
    const artist = el.querySelector('.we-np-artist');
    const cover = el.querySelector('.we-np-cover');
    const fill = el.querySelector('.we-np-progress > i');
    if (title) {
      title.textContent = shortMediaText(cleanMediaTitle(m.title) || '正在播放', 30);
      title.title = m.title || '';
    }
    if (artist) {
      artist.textContent = shortMediaText(cleanMediaTitle(m.artist || m.album) || '系统媒体', 20);
      artist.title = m.artist || m.album || '';
    }
    if (cover) {
      if (m.thumbnail) {
        cover.src = m.thumbnail;
        cover.hidden = false;
      } else {
        cover.removeAttribute('src');
        cover.hidden = true;
      }
    }
    if (fill) {
      syncNowPlayingProgress(fill, getPlaybackPosition(), effectiveMediaDuration());
    }
    if (visible) ensureLyricsForMedia();
    renderLyricsPreview();
    const toggle = el.querySelector('[data-we-media="toggle"]');
    if (toggle) {
      const playing = m.state === playbackConstants().playing || m.state === -1;
      toggle.innerHTML = uiIcon(playing ? 'pause' : 'play');
      toggle.title = playing ? '暂停' : '播放';
      toggle.setAttribute('aria-label', playing ? '暂停' : '播放');
    }
    el.classList.toggle('is-paused', m.state === playbackConstants().paused || state.paused);
    emitHost();
  }

  // ---------------------------------------------------------
  // 系统媒体歌词：LRCLIB 同步歌词 → 长条双行预览
  // ---------------------------------------------------------
  function ensureLyricsForMedia() {
    const m = state.media;
    const title = String(m.title || '').trim();
    const artist = String(m.artist || '').trim();
    if (!title) return;
    if (!isLikelyMusicTitle(title)) {
      state.lyrics.key = `${title}\u0000${artist}`;
      state.lyrics.lines = [];
      state.lyrics.status = 'none';
      state.lyrics.source = '';
      state.lyrics.duration = 0;
      renderLyricsPreview();
      return;
    }
    const key = `${title}\u0000${artist}`;
    if (state.lyrics.key === key) return;

    const seq = state.lyrics.requestSeq + 1;
    state.lyrics.requestSeq = seq;
    window.clearTimeout(state.lyrics.timer);
    if (state.lyrics.controller) {
      try { state.lyrics.controller.abort(); } catch (_) { /* ignore */ }
    }
    state.lyrics.controller = null;
    state.lyrics.key = key;
    state.lyrics.lines = [];
    state.lyrics.status = 'loading';
    state.lyrics.source = '';
    state.lyrics.duration = 0;

    const cached = lyricsCache.get(lyricsCacheKey(title, artist));
    if (cached) {
      state.lyrics.lines = cached.lines.slice();
      state.lyrics.status = cached.status;
      state.lyrics.source = cached.source;
      state.lyrics.duration = Number(cached.duration) || 0;
      renderLyricsPreview();
      return;
    }

    // 等元数据稳定一点再请求 避免标题/歌手分两次到达时发出两条请求 
    state.lyrics.timer = window.setTimeout(() => {
      loadLyrics(seq, title, artist, Number(m.duration) || 0);
    }, 420);
    renderLyricsPreview();
  }

  async function loadLyrics(seq, title, artist, duration) {
    if (seq !== state.lyrics.requestSeq) return;
    state.lyrics.status = 'loading';
    renderLyricsPreview();

    const controller = new AbortController();
    state.lyrics.controller = controller;
    const timeout = window.setTimeout(() => controller.abort(), 15000);
    try {
      const hit = await findLyrics(title, artist, duration, controller.signal);
      if (seq !== state.lyrics.requestSeq) return;
      if (!hit) {
        state.lyrics.lines = [];
        state.lyrics.status = 'none';
        state.lyrics.duration = 0;
        cacheLyrics(title, artist, 'none', [], 0);
        renderLyricsPreview();
        return;
      }
      const hitDuration = Number(hit.duration) || 0;
      state.lyrics.duration = hitDuration;
      const parsed = parseSyncedLyrics(hit.syncedLyrics);
      // LRCLIB 对纯音乐通常只返回 instrumental:true + duration，
      // 不一定有 syncedLyrics；不能因为歌词为空就当成“未匹配”。
      if (hit.instrumental) parsed.instrumental = true;
      if (seq !== state.lyrics.requestSeq) return;
      if (parsed.instrumental) {
        state.lyrics.lines = [];
        state.lyrics.status = 'instrumental';
        cacheLyrics(title, artist, 'instrumental', [], hitDuration);
      } else if (!parsed.lines.length) {
        state.lyrics.lines = [];
        state.lyrics.status = 'none';
        cacheLyrics(title, artist, 'none', [], hitDuration);
      } else {
        state.lyrics.lines = parsed.lines;
        state.lyrics.source = 'LRCLIB';
        state.lyrics.status = 'ready';
        cacheLyrics(title, artist, 'ready', parsed.lines, hitDuration);
      }
      renderLyricsPreview();
    } catch (err) {
      if (seq !== state.lyrics.requestSeq) return;
      state.lyrics.lines = [];
      state.lyrics.status = 'error';
      state.lyrics.duration = 0;
      renderLyricsPreview();
    } finally {
      window.clearTimeout(timeout);
      if (state.lyrics.controller === controller) state.lyrics.controller = null;
    }
  }

  async function findLyrics(title, artist, duration, signal) {
    // 清洗/多查询/评分规则集中在 js/lyrics-engine.js，主页播放器也共用。
    if (window.MypageLyrics && typeof window.MypageLyrics.findLyrics === 'function') {
      try {
        const proxy = companionURL('/lyrics');
        window.MypageLyricsProxy = proxy ? proxy.toString() : '';
      } catch (_) { /* ignore */ }
      return window.MypageLyrics.findLyrics(title, artist, duration, signal);
    }
    return findLyricsLegacy(title, artist, duration, signal);
  }

  async function findLyricsLegacy(title, artist, duration, signal) {
    const queries = [];
    const seen = new Set();
    const addQuery = (queryTitle, queryArtist, queryText = '') => {
      const cleanTitle = String(queryTitle || '').trim();
      const cleanArtist = String(queryArtist || '').trim();
      const cleanText = String(queryText || '').trim();
      if (!cleanTitle && !cleanText) return;
      const key = `${cleanTitle.toLowerCase()}\u0000${cleanArtist.toLowerCase()}\u0000${cleanText.toLowerCase()}`;
      if (seen.has(key)) return;
      seen.add(key);
      queries.push({ title: cleanTitle, artist: cleanArtist, text: cleanText });
    };

    addQuery(title, artist);
    if (artist) addQuery(title, '');
    const stripped = String(title || '').replace(/\s*[\(\[（【].*?[\)\]）】]\s*/g, ' ').trim();
    if (stripped && stripped !== title) {
      addQuery(stripped, artist);
      if (artist) addQuery(stripped, '');
    }
    // 部分 Unicode 曲名用 track_name 精确查询会返回空，但 LRCLIB 的 q
    // 全文检索能命中；把它作为最后兜底，不替代精确查询。
    addQuery('', '', title);

    let best = null;
    let bestScore = -Infinity;
    let hadResponse = false;
    let lastError = null;
    for (const query of queries) {
      const url = new URL(LRCLIB_SEARCH_URL);
      if (query.text) {
        url.searchParams.set('q', query.text);
      } else {
        url.searchParams.set('track_name', query.title);
        if (query.artist) url.searchParams.set('artist_name', query.artist);
      }
      let results;
      try {
        results = await fetchLyricsJson(url.toString(), signal);
      } catch (err) {
        if (err && err.name === 'AbortError') throw err;
        lastError = err;
        continue;
      }
      hadResponse = true;
      if (!Array.isArray(results)) continue;
      for (const item of results) {
        if (!item) continue;
        const score = scoreLyricCandidate(item, title, artist, duration);
        if (score > bestScore) {
          best = item;
          bestScore = score;
        }
      }
      if (best && bestScore >= 165) break;
    }
    if (!best && !hadResponse && lastError) throw lastError;
    // 只接受标题高度相似、且歌手基本对得上的结果；模糊包含（45 分）
    // 在歌手为空时很容易把视频/播客/其他 SMTC 内容当成歌曲，宁可不显示。
    return bestScore > 100 ? best : null;
  }

  function scoreLyricCandidate(candidate, title, artist, duration) {
    const targetTitle = normalizeLyricText(title);
    const candidateTitle = normalizeLyricText(candidate.trackName || candidate.name);
    if (!targetTitle || !candidateTitle) return -Infinity;

    let score = 0;
    const exactTitle = candidateTitle === targetTitle;
    if (exactTitle) score += 120;
    else if (candidateTitle.includes(targetTitle) || targetTitle.includes(candidateTitle)) score += 45;
    else score -= 60;

    if (artist) {
      const targetArtist = normalizeLyricText(artist);
      const candidateArtist = normalizeLyricText(candidate.artistName);
      const scriptMismatch = targetArtist && candidateArtist
        && lyricScript(targetArtist) !== lyricScript(candidateArtist)
        && lyricScript(candidateArtist) !== 'other';
      if (candidateArtist && candidateArtist === targetArtist) score += 80;
      else if (candidateArtist && (candidateArtist.includes(targetArtist) || targetArtist.includes(candidateArtist))) score += 30;
      // 日文歌名 + 罗马字歌手（或反过来）是同一首歌的常见写法；
      // 只在标题完全一致时放行，避免模糊标题被错误匹配。
      else if (exactTitle && scriptMismatch) score += 5;
      else score -= 55;
    }

    if (duration > 0 && Number(candidate.duration) > 0) {
      const diff = Math.abs(Number(candidate.duration) - duration);
      if (diff <= 2) score += 50;
      else if (diff <= 6) score += 20;
      else if (diff > 20) score -= 20;
    }
    if (candidate.instrumental) score -= 30;
    if (candidate.syncedLyrics) score += 10;
    return score;
  }

  async function fetchLyricsJson(url, signal) {
    const res = await fetch(url, { mode: 'cors', cache: 'no-store', signal });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.json();
  }

  function lyricsCacheKey(title, artist) {
    return `${normalizeLyricText(title)}\u0000${normalizeLyricText(artist)}`;
  }

  function cacheLyrics(title, artist, status, lines, duration = 0) {
    const key = lyricsCacheKey(title, artist);
    if (!key) return;
    lyricsCache.set(key, { status, lines: lines.slice(), source: status === 'ready' ? 'LRCLIB' : '', duration: Number(duration) || 0 });
    while (lyricsCache.size > LYRICS_CACHE_LIMIT) {
      const oldest = lyricsCache.keys().next().value;
      if (oldest === undefined) break;
      lyricsCache.delete(oldest);
    }
  }

  function parseSyncedLyrics(raw) {
    const source = String(raw || '').replace(/\r/g, '');
    const offsetMatch = source.match(/\[offset:([+-]?\d+)\]/i);
    const offset = offsetMatch ? Number(offsetMatch[1]) / 1000 : 0;
    const entries = [];

    for (const line of source.split('\n')) {
      const stamps = [...line.matchAll(/\[(\d{1,3}):(\d{2})(?:[.:](\d{1,3}))?\]/g)];
      if (!stamps.length) continue;
      const text = line.replace(/\[[^\]]*\]/g, '').trim();
      if (!text || LRC_CREDIT_LABELS.test(text)) continue;
      for (const stamp of stamps) {
        const fraction = stamp[3] ? Number(`0.${stamp[3].padEnd(3, '0').slice(0, 3)}`) : 0;
        const time = Number(stamp[1]) * 60 + Number(stamp[2]) + fraction + offset;
        entries.push({ time: Math.max(0, time), text });
      }
    }

    if (/纯音乐|instrumental/i.test(source) && !entries.length) {
      return { lines: [], instrumental: true };
    }
    if (!entries.length) return { lines: [], instrumental: false };

    entries.sort((a, b) => a.time - b.time || a.text.localeCompare(b.text));
    const seen = new Set();
    const lines = [];
    for (const entry of entries) {
      if (/纯音乐/i.test(entry.text)) return { lines: [], instrumental: true };
      const key = `${entry.time.toFixed(2)}\u0000${entry.text}`;
      if (seen.has(key)) continue;
      seen.add(key);
      lines.push(entry);
    }
    return { lines, instrumental: false };
  }

  function renderLyricsPreview() {
    const el = document.getElementById('we-nowplaying');
    if (!el) return;
    const currentEl = el.querySelector('.we-np-current');
    const nextEl = el.querySelector('.we-np-next');
    const elapsedEl = el.querySelector('.we-np-elapsed');
    const durationEl = el.querySelector('.we-np-duration');
    const fill = el.querySelector('.we-np-progress > i');
    if (!currentEl || !nextEl) return;

    const m = state.media;
    const lyrics = state.lyrics;
    let current = '';
    let next = '';

    if (lyrics.status === 'ready' && lyrics.lines.length) {
      const index = findLyricIndex(lyrics.lines, getPlaybackPosition());
      if (index < 0) {
        current = '前奏';
        next = lyrics.lines[0]?.text || '';
      } else {
        current = lyrics.lines[index]?.text || '';
        next = lyrics.lines[index + 1]?.text || '';
      }
    } else if (lyrics.status === 'loading' || lyrics.status === 'idle') {
      current = '正在匹配歌词…';
      next = m.artist ? `${m.artist} · LRCLIB` : 'LRCLIB';
    } else if (lyrics.status === 'instrumental') {
      current = '纯音乐 请欣赏';
      next = '';
    } else if (lyrics.status === 'error') {
      current = '未匹配到歌曲';
      next = 'LRCLIB 暂不可用，可稍后重试';
    } else if (m.title) {
      // 已拿到 LRCLIB 元数据（可能只有时长）时，不要再说“未匹配到歌曲”；
      // 没有逐行歌词和没有找到歌曲是两件事。
      current = lyrics.duration > 0 ? '暂无逐行歌词' : '未匹配到歌曲';
      next = lyrics.duration > 0
        ? (m.artist ? `${m.artist} · LRCLIB 未提供逐行歌词` : 'LRCLIB 未提供逐行歌词')
        : 'LRCLIB 未找到逐行歌词';
    }

    if (m.seekError) next = m.seekError;
    setLyricLine(currentEl, current);
    setLyricLine(nextEl, next, true);
    const position = getPlaybackPosition();
    if (elapsedEl) elapsedEl.textContent = formatClock(position);
    const visualDuration = effectiveMediaDuration();
    if (durationEl) durationEl.textContent = visualDuration ? `${m.duration ? '' : '~'}${formatClock(visualDuration)}` : '--:--';
    if (fill) syncNowPlayingProgress(fill, position, visualDuration);
  }

  // ---------------------------------------------------------
  // 音频可视化：128 个频段 左 0-63 右 64-127
  // ---------------------------------------------------------
  function setupAudio() {
    if (!state.audioReady) {
      state.audioReady = true;
      if (typeof window.wallpaperRegisterAudioListener === 'function') {
        window.wallpaperRegisterAudioListener((audioArray) => {
          if (!Array.isArray(audioArray)) return;
          state.audio = audioArray;
          state.audioAt = performance.now();
        });
      }
    }
    const canvas = document.getElementById('we-audio');
    if (!canvas) return;
    const resize = () => {
      const dpr = Math.max(1, Math.min(2, window.devicePixelRatio || 1));
      canvas.width = Math.floor(window.innerWidth * dpr);
      canvas.height = Math.floor(140 * dpr);
      canvas.style.width = '100%';
      canvas.style.height = '140px';
      const ctx = canvas.getContext('2d');
      if (ctx) ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };
    window.addEventListener('resize', resize, { passive: true });
    resize();
    startAudioLoop();
  }

  function startAudioLoop() {
    if (state.audioRaf) return;
    if (state.paused || !isOn(state.props.visualizer)) return;
    const tick = (now) => {
      if (state.paused || !isOn(state.props.visualizer)) {
        state.audioRaf = 0;
        return;
      }
      state.audioRaf = requestAnimationFrame(tick);
      // Wallpaper Engine 在音乐停止后不一定会补发全零数组；超过 1.2 秒
      // 没有新的音频帧 就把最后一帧视为过期 避免永远按 15fps 画柱 
      const audioFresh = state.audioAt > 0 && now - state.audioAt < 1200;
      const hasSignal = audioFresh && state.audio.some((value) => Number(value) > 0.002);
      // 系统媒体静音/没有播放时按 2fps 清理即可 避免空转 15fps 画 64 根柱子 
      const targetFps = hasSignal ? Math.min(30, Math.max(8, Number(state.fps) || 15)) : 2;
      const minFrame = 1000 / targetFps;
      if (now - state.lastAudioFrame < minFrame) return;
      state.lastAudioFrame = now;
      drawAudio(hasSignal);
    };
    state.audioRaf = requestAnimationFrame(tick);
  }

  function drawAudio(hasSignal) {
    const canvas = document.getElementById('we-audio');
    if (!canvas || canvas.hidden) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const w = window.innerWidth;
    const h = 140;
    ctx.clearRect(0, 0, w, h);
    if (!hasSignal) return;
    const accent = getComputedStyle(root).getPropertyValue('--we-accent').trim() || '#f5f5f5';
    const bars = 64;
    const gap = Math.max(1, w / bars * 0.22);
    const barW = Math.max(1, w / bars - gap);
    const half = bars / 2;
    // 每帧只建一个渐变 而不是在 64 根柱子的循环里建 64 个 
    const gradient = ctx.createLinearGradient(0, h, 0, 0);
    gradient.addColorStop(0, accent);
    gradient.addColorStop(1, 'rgba(255,255,255,0.08)');
    ctx.fillStyle = gradient;
    for (let i = 0; i < bars; i += 1) {
      const left = i < half;
      const srcIndex = left ? i : 64 + (i - half);
      const level = Math.max(0, Math.min(1, Number(state.audio[srcIndex]) || 0));
      const bh = Math.max(2, level * h * 0.78);
      const x = i * (barW + gap) + gap / 2;
      const y = h - bh;
      ctx.globalAlpha = left ? 0.55 : 0.35;
      ctx.fillRect(x, y, barW, bh);
    }
    ctx.globalAlpha = 1;
  }

  // ---------------------------------------------------------
  // 桌面快捷方式 Dock（本地伴生服务）
  // ---------------------------------------------------------
  function shortcutsBase() {
    const raw = String(state.props.shortcutsurl || '').trim();
    if (!raw) return null;
    try {
      const u = new URL(raw);
      if (!/^https?:$/.test(u.protocol)) return null;
      if (!/^(127\.0\.0\.1|localhost|\[::1\])$/.test(u.hostname)) return null;
      return u;
    } catch (_) {
      return null;
    }
  }

  function shortcutsEndpoint(pathname) {
    const base = shortcutsBase();
    if (!base) return null;
    const u = new URL(base.toString());
    u.pathname = `${u.pathname.replace(/\/+$/, '')}${pathname}`;
    const token = String(state.props.shortcutstoken || '').trim() || u.searchParams.get('token') || '';
    if (token) u.searchParams.set('token', token);
    return u.toString();
  }

  function scheduleShortcuts(delay = 60000) {
    window.clearTimeout(state.dockTimer);
    if (!isOn(state.props.shortcuts)) return;
    state.dockTimer = window.setTimeout(loadShortcuts, delay);
  }

  async function loadShortcuts() {
    const dock = document.getElementById('we-dock');
    // 桌面快捷方式已经迁移到标准 jsplugin 卡片；旧 Dock 不再创建/
    // 请求 companion，避免同一份快捷方式在壁纸上出现两次。
    if (!dock || state.shortcutsLoading) return;
    const url = shortcutsEndpoint('/shortcuts');
    if (!url) {
      state.shortcutsError = '地址不是本机 HTTP 服务';
      renderDock();
      return;
    }
    state.shortcutsLoading = true;
    try {
      const res = await fetch(url, { cache: 'no-store', mode: 'cors' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      state.shortcuts = Array.isArray(data.items) ? data.items : [];
      state.shortcutsError = data.error || '';
      renderDock();
    } catch (err) {
      state.shortcuts = [];
      state.shortcutsError = '快捷方式助手未启动';
      renderDock();
    } finally {
      state.shortcutsLoading = false;
      scheduleShortcuts(60000);
    }
  }

  function renderDock() {
    const dock = document.getElementById('we-dock');
    if (!dock) return;
    dock.hidden = !isOn(state.props.shortcuts);
    const list = dock.querySelector('.we-dock-list');
    const note = dock.querySelector('.we-dock-note');
    if (!list || !note) return;
    const limit = Math.max(1, Math.min(24, Number(state.props.shortcutlimit) || 12));
    const items = state.shortcuts.slice(0, limit);
    list.textContent = '';
    items.forEach((item) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'we-shortcut';
      btn.dataset.id = item.id;
      btn.title = [item.name, item.target || item.url || item.path].filter(Boolean).join('\n');

      const icon = document.createElement('span');
      icon.className = 'we-shortcut-icon';
      if (item.icon && /^data:image\//.test(item.icon)) {
        const img = document.createElement('img');
        img.src = item.icon;
        img.alt = '';
        icon.appendChild(img);
      } else {
        icon.textContent = (item.name || '?').slice(0, 1).toUpperCase();
      }

      const label = document.createElement('span');
      label.className = 'we-shortcut-name';
      label.textContent = item.name || '快捷方式';
      btn.append(icon, label);
      btn.addEventListener('click', () => launchShortcut(item.id));
      list.appendChild(btn);
    });
    note.textContent = state.shortcutsError
      ? state.shortcutsError
      : items.length
        ? `${items.length} 个桌面快捷方式`
        : '没有找到快捷方式';
    note.hidden = Boolean(items.length && !state.shortcutsError);
    dock.classList.toggle('we-dock-empty', !items.length);
  }

  async function launchShortcut(id) {
    const url = shortcutsEndpoint('/launch');
    if (!url) return;
    try {
      const res = await fetch(url, {
        method: 'POST',
        mode: 'cors',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const dock = document.getElementById('we-dock');
      if (dock) {
        dock.classList.add('is-launching');
        window.setTimeout(() => dock.classList.remove('is-launching'), 360);
      }
    } catch (_) {
      state.shortcutsError = '启动失败 检查助手是否运行';
      renderDock();
    }
  }

  // ---------------------------------------------------------
  // DOM / 启动
  // ---------------------------------------------------------
  function buildUi() {
    if (!document.getElementById('we-status')) {
      const status = document.createElement('div');
      status.id = 'we-status';
      status.className = 'we-status';
      status.innerHTML = '<i></i><span>wallpaper_mypage · wallpaper</span>';
      document.body.appendChild(status);
    }

    if (!document.getElementById('we-audio')) {
      const canvas = document.createElement('canvas');
      canvas.id = 'we-audio';
      canvas.className = 'we-audio';
      canvas.setAttribute('aria-hidden', 'true');
      document.body.appendChild(canvas);
    }

    if (!document.getElementById('we-nowplaying')) {
      const np = document.createElement('div');
      np.id = 'we-nowplaying';
      np.className = 'we-nowplaying';
      np.hidden = true;
      np.innerHTML = `
        <div class="we-np-art">
          <img class="we-np-cover" id="we-cover" alt="" hidden>
          <span class="we-np-placeholder" aria-hidden="true">${uiIcon('music')}</span>
        </div>
        <div class="we-np-body">
          <div class="we-np-head">
            <span class="we-np-title"></span>
            <span class="we-np-artist"></span>
            <span class="we-np-clock"><span class="we-np-elapsed">0:00</span><span class="we-np-sep">/</span><span class="we-np-duration">--:--</span></span>
          </div>
          <div class="we-np-lyrics" aria-live="polite">
            <div class="we-np-line we-np-current"></div>
            <div class="we-np-line we-np-next"></div>
          </div>
          <div class="we-np-progress"><i></i></div>
        </div>
        <div class="we-np-controls">
          <button type="button" class="we-np-btn" data-we-media="prev" title="上一首" aria-label="上一首">${uiIcon('prev')}</button>
          <button type="button" class="we-np-btn" data-we-media="toggle" title="播放 暂停" aria-label="播放或暂停">${uiIcon('play')}</button>
          <button type="button" class="we-np-btn" data-we-media="next" title="下一首" aria-label="下一首">${uiIcon('next')}</button>
        </div>`;
      document.body.appendChild(np);
    }

    // 旧 #we-dock 已移除：快捷方式现在由 plugins/shortcuts.js 卡片渲染。
  }

  function init() {
    buildUi();
    bindMediaControls();
    bindMediaSeek();
    setupMedia();
    setupAudio();
    applyProperties();
    startCompanionMediaWatch();
    applyLyricsView(readLyricsView());
    ['pointerdown', 'pointermove', 'keydown', 'wheel', 'touchstart', 'scroll'].forEach((name) => {
      window.addEventListener(name, noteAmbientActivity, { passive: true, capture: true });
    });
    document.addEventListener('visibilitychange', scheduleAmbient);
    window.addEventListener('gh:lyrics-config', (event) => applyLyricsView(event.detail));
    renderNowPlaying();
    renderDock();
    // 先标记预览环境再 emitHost：app.js 收到 host 事件时会据此决定
    // 是否自动补“桌面应用”标准插件，普通浏览器不能补。
    const browserPreview = !isWallpaperEngine();
    if (browserPreview) root.classList.add('we-browser-preview');
    emitHost();
    window.setInterval(renderLyricsPreview, 250);
    window.setInterval(emitHost, 2000);
    if (browserPreview) loadShortcuts();
  }

  // Wallpaper Engine 的媒体事件可能在 DOMContentLoaded 前就到达 
  // 必须在脚本执行时立即注册监听器；UI 稍后由 init() 接管渲染 
  setupMedia();
  setupAudio();

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init, { once: true });
  } else {
    init();
  }
})();
