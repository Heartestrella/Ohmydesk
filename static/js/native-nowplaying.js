/*
 * 桌面系统媒体歌词卡。
 *
 * 数据源：宿主进程里的 SMTC 读取器（/media/status、/media/cover）。
 * 歌词：页面现有的 lyrics.js（window.OhmydeskLyricsLookup）。
 *
 * 卡片结构：封面 + 歌名 + 双行歌词 + 进度 + 上一首/播放暂停/下一首。
 */
(function () {
  'use strict';

  var native = window.__OHMYDESK_NATIVE__ || {};
  if (!native.desktopOverlay) return;

  var body = document.body;
  var CONFIG_KEY = 'ohmydesk-config-v1';
  // 旧版存储 key，仅用于迁移。
  var LEGACY_CONFIG_KEY = 'wallpaper_' + 'ohmydesk-config-v1';

  var state = {
    media: {
      title: '',
      artist: '',
      album: '',
      state: '',
      position: 0,
      duration: 0,
      source: '',
      canSeek: false,
      thumbnail: ''
    },
    statusAt: 0,
    trackKey: '',
    // 行号滞回：SMTC 的 timeline 一两秒才刷新一次，直接用会在相邻歌词行
    // 之间来回跳，所以位置统一由 statusAt 单时钟外推 + 行号滞回。
    lyricIndex: -2,
    karaokeRaf: 0,
    coverUrl: '',
    coverVersion: '',
    coverData: '',
    coverLoading: false,
    coverFailed: '',
    lyrics: {
      key: '',
      status: 'idle',
      lines: [],
      duration: 0,
      seq: 0,
      retryAt: 0,
      retryCount: 0
    },
    config: { independent: true, ambient: true, ambientSeconds: 10, bilingual: true },
    ambientTimer: 0,
    paused: false,
    pauseStartedAt: 0,
    pollTimer: 0,
    renderTimer: 0,
    busy: false,
    failures: 0,
    seekGuardUntil: 0,
    lastActivityAt: Date.now(),
    lastActivityNote: 0
  };

  var card = null;
  var titleEl = null;
  var artistEl = null;
  var coverEl = null;
  var placeholderEl = null;
  var currentEl = null;
  var transEl = null;
  var nextEl = null;
  var ghostEl = null;
  var progressEl = null;
  var progressFill = null;
  var elapsedEl = null;
  var durationEl = null;
  var toggleBtn = null;

  function icon(name) {
    return '<svg class="ui-icon" aria-hidden="true" focusable="false"><use href="#i-' + name + '"></use></svg>';
  }

  function clamp(value, min, max) {
    return Math.max(min, Math.min(max, value));
  }

  function numberOr(value, fallback) {
    var n = Number(value);
    return Number.isFinite(n) ? n : fallback;
  }

  function normalizeLyricsConfig(raw) {
    raw = raw && typeof raw === 'object' ? raw : {};
    var independent = raw.independent !== false && raw.independent !== 'false';
    var ambient = raw.ambient !== false && raw.ambient !== 'false';
    var bilingual = raw.bilingual !== false && raw.bilingual !== 'false';
    var seconds = clamp(numberOr(raw.ambientSeconds, 10), 3, 120);
    return { independent: independent, ambient: ambient, ambientSeconds: seconds, bilingual: bilingual };
  }

  function readLyricsConfig() {
    try {
      var raw = localStorage.getItem(CONFIG_KEY) || localStorage.getItem(LEGACY_CONFIG_KEY);
      var cfg = raw ? JSON.parse(raw) : null;
      return normalizeLyricsConfig(cfg && cfg.lyrics);
    } catch (_) {
      return normalizeLyricsConfig(null);
    }
  }

  function buildUi() {
    if (document.getElementById('ohmydesk-nowplaying')) {
      card = document.getElementById('ohmydesk-nowplaying');
    } else {
      card = document.createElement('div');
      card.id = 'ohmydesk-nowplaying';
      card.className = 'ohmydesk-nowplaying';
      card.hidden = true;
      card.setAttribute('role', 'region');
      card.setAttribute('aria-label', '正在播放与歌词');
      card.innerHTML =
        '<div class="ohmydesk-np-art">' +
          '<img class="ohmydesk-np-cover" alt="" hidden>' +
          '<span class="ohmydesk-np-placeholder" aria-hidden="true">' + icon('music') + '</span>' +
        '</div>' +
        '<div class="ohmydesk-np-body">' +
          '<div class="ohmydesk-np-head">' +
            '<span class="ohmydesk-np-title"></span>' +
            '<span class="ohmydesk-np-artist"></span>' +
            '<span class="ohmydesk-np-clock"><span class="ohmydesk-np-elapsed">0:00</span><span class="ohmydesk-np-sep">/</span><span class="ohmydesk-np-duration">--:--</span></span>' +
          '</div>' +
          '<div class="ohmydesk-np-lyrics" aria-live="polite">' +
            '<div class="ohmydesk-np-roll">' +
              '<div class="ohmydesk-np-slot is-current"><div class="ohmydesk-np-line ohmydesk-np-current"><span class="ohmydesk-np-line-inner"></span></div></div>' +
              '<div class="ohmydesk-np-slot is-next"><div class="ohmydesk-np-line ohmydesk-np-next"><span class="ohmydesk-np-line-inner"></span></div></div>' +
              '<div class="ohmydesk-np-slot is-ghost" aria-hidden="true"><div class="ohmydesk-np-line ohmydesk-np-current"><span class="ohmydesk-np-line-inner"></span></div></div>' +
            '</div>' +
            '<div class="ohmydesk-np-line ohmydesk-np-trans" hidden><span class="ohmydesk-np-line-inner"></span></div>' +
          '</div>' +
          '<div class="ohmydesk-np-progress" role="slider" aria-label="播放进度" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0"><i></i></div>' +
        '</div>' +
        '<div class="ohmydesk-np-controls">' +
          '<button type="button" class="ohmydesk-np-btn" data-ohmydesk-media="prev" title="上一首" aria-label="上一首">' + icon('prev') + '</button>' +
          '<button type="button" class="ohmydesk-np-btn" data-ohmydesk-media="toggle" title="播放 / 暂停" aria-label="播放或暂停">' + icon('play') + '</button>' +
          '<button type="button" class="ohmydesk-np-btn" data-ohmydesk-media="next" title="下一首" aria-label="下一首">' + icon('next') + '</button>' +
        '</div>';
      document.body.appendChild(card);
    }

    titleEl = card.querySelector('.ohmydesk-np-title');
    artistEl = card.querySelector('.ohmydesk-np-artist');
    coverEl = card.querySelector('.ohmydesk-np-cover');
    placeholderEl = card.querySelector('.ohmydesk-np-placeholder');
    currentEl = card.querySelector('.ohmydesk-np-slot.is-current .ohmydesk-np-current');
    transEl = card.querySelector('.ohmydesk-np-trans');
    nextEl = card.querySelector('.ohmydesk-np-slot.is-next .ohmydesk-np-next');
    ghostEl = card.querySelector('.ohmydesk-np-slot.is-ghost');
    progressEl = card.querySelector('.ohmydesk-np-progress');
    progressFill = progressEl.querySelector('i');
    elapsedEl = card.querySelector('.ohmydesk-np-elapsed');
    durationEl = card.querySelector('.ohmydesk-np-duration');
    toggleBtn = card.querySelector('[data-ohmydesk-media="toggle"]');

    coverEl.addEventListener('load', function () {
      coverEl.hidden = false;
      placeholderEl.hidden = true;
    });
    coverEl.addEventListener('error', function () {
      if (state.coverUrl) state.coverFailed = state.coverUrl;
      coverEl.hidden = true;
      placeholderEl.hidden = false;
    });
  }

  // 读取当前播放位置。纯函数：不在读取时修改锚点。锚点只在
  // applyStatus / seekTo 更新，中间由单一时钟外推，避免 250ms 定时器
  // 与每帧卡拉OK互相改写同一个平滑器造成进度来回抖。
  function currentPosition() {
    var m = state.media;
    var raw = numberOr(m.position, 0);
    if (m.state === 'Playing' && state.statusAt) {
      raw += (performance.now() - state.statusAt) / 1000;
    }
    var duration = numberOr(m.duration, 0) || numberOr(state.lyrics.duration, 0) || 0;
    if (duration > 0) raw = Math.min(raw, duration);
    return Math.max(0, raw);
  }

  function effectiveDuration() {
    return numberOr(state.media.duration, 0) || numberOr(state.lyrics.duration, 0);
  }

  function formatTime(seconds) {
    seconds = Math.max(0, Math.floor(numberOr(seconds, 0)));
    var minutes = Math.floor(seconds / 60);
    var rest = seconds % 60;
    return minutes + ':' + String(rest).padStart(2, '0');
  }

  function lyricIndex(lines, position) {
    if (!lines || !lines.length) return -1;
    var lo = 0;
    var hi = lines.length - 1;
    var found = -1;
    while (lo <= hi) {
      var mid = (lo + hi) >> 1;
      if (numberOr(lines[mid].time, 0) <= position + 0.05) {
        found = mid;
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }
    return found;
  }

  // 行号滞回：进下一行要真的越过起点 0.12s，退回上一行要早于起点 0.45s。
  // 这样 SMTC 位置抖动时不会在相邻两行之间反复切换。
  function resolveLyricIndex(lines, position, force) {
    var idx = lyricIndex(lines, position);
    var prev = state.lyricIndex;
    if (!force && prev >= 0 && prev < lines.length) {
      if (idx > prev && position < numberOr(lines[Math.min(prev + 1, lines.length - 1)].time, 0) + 0.12) idx = prev;
      else if (idx < prev && position > numberOr(lines[prev].time, 0) - 0.45) idx = prev;
      else if (idx > prev + 1) idx = prev + 1;
    }
    state.lyricIndex = idx;
    return idx;
  }

  var INSTRUMENTAL_RE = /(纯音乐|纯享|伴奏|演奏版|钢琴版|吉他版|八音盒|轻音乐|白噪音|雨声|助眠|冥想|instrumental|inst\.?\b|off\s*vocal|karaoke|backing\s*track|\bbgm\b|music\s*box|piano\s*(version|cover)|lofi|lo-fi|ambient)/i;

  function looksInstrumental(title, artist) {
    return INSTRUMENTAL_RE.test(String(title || '') + ' ' + String(artist || ''));
  }

  function refreshMarquee(el) {
    if (!el || !el.classList.contains('ohmydesk-np-current')) return;
    var inner = el.querySelector('.ohmydesk-np-line-inner');
    if (!inner) return;
    el.classList.remove('is-marquee');
    el.style.removeProperty('--ohmydesk-np-shift');
    el.style.removeProperty('--ohmydesk-np-marquee-duration');
    var available = el.clientWidth;
    var content = inner.scrollWidth;
    if (content <= available + 8) return;
    el.style.setProperty('--ohmydesk-np-shift', '-' + (content - available) + 'px');
    el.style.setProperty('--ohmydesk-np-marquee-duration', Math.max(4, (content - available) / 26).toFixed(1) + 's');
    void el.offsetWidth;
    el.classList.add('is-marquee');
  }

  function setInner(el, text) {
    if (!el) return;
    var inner = el.querySelector('.ohmydesk-np-line-inner');
    if (!inner) return;
    var value = String(text == null ? '' : text);
    if (inner.textContent !== value) inner.textContent = value;
  }

  function lineText(el) {
    var inner = el && el.querySelector('.ohmydesk-np-line-inner');
    return inner ? inner.textContent : '';
  }

  function prefersReducedMotion() {
    return !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  }

  // 换行滚动：旧行上滑淡出，下一格那行升到当前格并放大到当前行字号；
  // 只有「播放中顺次进入下一行」才滚，seek / 换歌 / 跳行直接落位。
  var ROLL_MS = 460;
  var rollTimer = 0;
  var pendingLines = null;
  var lastLines = { text: '', next: '', trans: '' };
  var nextEntryTimer = 0;
  var transTimer = 0;
  var transGeneration = 0;

  function commitLines(text, next, trans, animateNext) {
    if (currentEl) {
      if (currentEl.classList.contains('is-rising')) {
        currentEl.style.transition = 'none';
        currentEl.classList.remove('is-rising');
        void currentEl.offsetWidth;
        currentEl.style.transition = '';
      }
    }
    setInner(currentEl, text);
    if (currentEl) currentEl.style.opacity = '';
    if (nextEl) {
      if (nextEntryTimer) {
        window.clearTimeout(nextEntryTimer);
        nextEntryTimer = 0;
      }
      // 先关掉过渡再摘掉升格类，否则它会自己再滑回去一次
      nextEl.style.transition = 'none';
      nextEl.classList.remove('is-promoting');
      nextEl.style.removeProperty('--p');
      setInner(nextEl, next);
      void nextEl.offsetWidth;
      nextEl.style.transition = '';
      if (animateNext && next) {
        nextEl.classList.remove('is-entering');
        void nextEl.offsetWidth;
        nextEl.classList.add('is-entering');
        nextEntryTimer = window.setTimeout(function () {
          nextEntryTimer = 0;
          nextEl.classList.remove('is-entering');
        }, 440);
      }
    }
    if (transEl) {
      transEl.classList.remove('is-leaving', 'is-entering');
      setInner(transEl, trans);
      transEl.hidden = !trans;
      transEl.style.opacity = '';
    }
    if (ghostEl) {
      ghostEl.classList.remove('is-on', 'is-leaving');
      ghostEl.style.removeProperty('--p');
      setInner(ghostEl, '');
    }
    pendingLines = null;
    if (rollTimer) { window.clearTimeout(rollTimer); rollTimer = 0; }
    refreshMarquee(currentEl);
    paintKaraoke();
  }

  function finishRoll() {
    if (!pendingLines) return;
    var target = pendingLines;
    pendingLines = null;
    if (rollTimer) { window.clearTimeout(rollTimer); rollTimer = 0; }
    commitLines(target.text, target.next, target.trans, true);
  }

  function applyLines(text, next, trans, animate) {
    text = String(text || '');
    next = String(next || '');
    trans = String(trans || '');
    if (text === lastLines.text && next === lastLines.next && trans === lastLines.trans) return;
    lastLines = { text: text, next: next, trans: trans };

    var previousTrans = lineText(transEl);
    var currentTransGeneration = ++transGeneration;
    if (transTimer) {
      window.clearTimeout(transTimer);
      transTimer = 0;
    }

    if (!animate || !text || !currentEl || !nextEl || prefersReducedMotion()) {
      finishRoll();
      commitLines(text, next, trans);
      return;
    }

    finishRoll();

    setInner(ghostEl, lineText(currentEl));
    if (ghostEl) {
      // 旧行带着它唱到哪的进度淡出，别在离场瞬间整行变亮
      ghostEl.style.setProperty('--p', currentEl.style.getPropertyValue('--p') || '1');
      ghostEl.classList.remove('is-leaving');
      ghostEl.classList.add('is-on');
    }
    // 下一行（副歌词）先隐去，新行直接以当前行的字号从它的位置升上来，
    // 全程不做字号补间，避免过渡中字体忽大忽小。
    if (nextEl) {
      nextEl.classList.remove('is-entering');
      nextEl.classList.add('is-promoting');
    }
    if (currentEl) {
      currentEl.style.opacity = '';
      // 先关掉过渡瞬间落到副歌词那行，再恢复过渡让它在下一帧滑上去
      currentEl.style.transition = 'none';
      currentEl.classList.remove('is-rising');
      setInner(currentEl, text);
      void currentEl.offsetWidth;
      currentEl.classList.add('is-rising');
      void currentEl.offsetWidth;
      currentEl.style.transition = '';
    }

    if (transEl) {
      transEl.classList.remove('is-leaving', 'is-entering');
      if (trans !== previousTrans) {
        transEl.hidden = false;
        if (previousTrans) transEl.classList.add('is-leaving');
        transTimer = window.setTimeout(function () {
          if (currentTransGeneration !== transGeneration) return;
          transTimer = 0;
          setInner(transEl, trans);
          transEl.hidden = !trans;
          transEl.classList.remove('is-leaving');
          if (trans) {
            transEl.classList.add('is-entering');
            window.setTimeout(function () {
              if (currentTransGeneration === transGeneration) transEl.classList.remove('is-entering');
            }, 340);
          }
        }, previousTrans ? 180 : 0);
      } else {
        transEl.style.opacity = '0.18';
      }
    }

    pendingLines = { text: text, next: next, trans: trans };
    window.requestAnimationFrame(function () {
      if (ghostEl) ghostEl.classList.add('is-leaving');
      if (currentEl) currentEl.classList.remove('is-rising');
    });
    rollTimer = window.setTimeout(finishRoll, ROLL_MS + 30);
  }

  function renderLyrics() {
    var lyrics = state.lyrics;
    var current = '';
    var trans = '';
    var next = '';
    var animate = false;

    if (lyrics.status === 'ready' && lyrics.lines.length) {
      var previous = state.lyricIndex;
      var index = resolveLyricIndex(lyrics.lines, currentPosition(), false);
      var currentLine;
      var nextLine;
      if (index < 0) {
        currentLine = lyrics.lines[0] || null;
        nextLine = lyrics.lines[1] || null;
      } else {
        currentLine = lyrics.lines[index] || null;
        nextLine = lyrics.lines[index + 1] || null;
      }
      current = currentLine ? currentLine.text : '';
      trans = state.config.bilingual && currentLine
        ? String(currentLine.trans || currentLine.translation || '').trim()
        : '';
      next = nextLine ? nextLine.text : '';
      animate = previous >= 0 && index === previous + 1 && state.media.state === 'Playing';
    } else if (lyrics.status === 'loading') {
      current = '正在匹配歌词…';
      next = state.media.artist || state.media.album || '';
    } else if (lyrics.status === 'instrumental') {
      current = '纯音乐 · 请欣赏';
      next = state.media.artist || '';
    } else if (lyrics.status === 'error' || lyrics.status === 'timeout') {
      current = '歌词加载失败';
      next = '右键桌面可以重新打开设置';
    } else if (lyrics.status === 'none') {
      current = looksInstrumental(state.media.title, state.media.artist) ? '纯音乐 · 请欣赏' : '暂无歌词';
      next = state.media.artist || state.media.album || '';
    } else {
      current = state.media.title || '';
      next = state.media.artist || '';
    }

    applyLines(current, next, trans, animate);
    paintKaraoke();
  }

  // 音节的视觉宽度：中文一个字占一个字宽，拉丁字母算半个。
  // 用它而不是 text.length 做权重，英文歌才不会「一个长单词顶掉半行」。
  function visualWidth(text) {
    var value = String(text || '');
    var width = 0;
    for (var i = 0; i < value.length; i += 1) {
      width += value.charCodeAt(i) < 0x2e80 ? 0.5 : 1;
    }
    return width;
  }

  // 逐字进度：完全按来源给的音节时间轴推进，音节内部按视觉宽度线性插值。
  // 不做任何时长压缩/猜测 —— 网易云客户端就是这么画的，改了只会和人声错开。
  // 没有真实逐字时间轴时返回 null（整行常亮，不拿整行时长去猜）。
  function wordProgress(line, position) {
    var words = line && line.words;
    if (!words || !words.length) return null;
    var total = 0;
    var i;
    for (i = 0; i < words.length; i += 1) total += visualWidth(words[i].text);
    if (total <= 0) return null;
    if (position <= words[0].start) return 0;
    if (position >= words[words.length - 1].end) return 1;

    var sung = 0;
    for (i = 0; i < words.length; i += 1) {
      var word = words[i];
      var width = visualWidth(word.text);
      if (position >= word.end) { sung += width; continue; }
      if (position > word.start) {
        sung += width * (position - word.start) / Math.max(0.001, word.end - word.start);
      }
      break;
    }
    return clamp(sung / total, 0, 1);
  }

  function paintKaraoke() {
    if (!currentEl) return;
    var lyrics = state.lyrics;
    if (lyrics.status !== 'ready' || !lyrics.lines.length) {
      currentEl.style.removeProperty('--p');
      if (nextEl) nextEl.style.removeProperty('--p');
      return;
    }
    var index = state.lyricIndex;
    if (index < 0) {
      currentEl.style.removeProperty('--p');
      if (nextEl) nextEl.style.removeProperty('--p');
      return;
    }
    var progress = wordProgress(lyrics.lines[index], currentPosition());
    // 只有行级时间轴：整行常亮，不做假擦亮
    var value = progress === null ? '1' : progress.toFixed(4);
    // 换行滚动期间新行直接挂在 currentEl 上（从副歌词位置升上来），
    // 逐字进度始终画在 currentEl 上，不会等滚完才突然进入卡拉OK。
    currentEl.style.setProperty('--p', value);
    if (nextEl) nextEl.style.removeProperty('--p');
  }

  function karaokeTick() {
    state.karaokeRaf = 0;
    if (state.paused || !card || card.hidden) return;
    // 播放中用每帧位置比一次行号，换行滚动不会拖到下一次 1s 轮询才发生
    if (state.lyrics.status === 'ready' && state.lyrics.lines.length &&
        lyricIndex(state.lyrics.lines, currentPosition()) !== state.lyricIndex) {
      renderLyrics();
    }
    paintKaraoke();
    if (state.media.state === 'Playing') {
      state.karaokeRaf = window.requestAnimationFrame(karaokeTick);
    }
  }

  function ensureKaraokeLoop() {
    if (state.paused) return;
    if (!state.karaokeRaf) {
      state.karaokeRaf = window.requestAnimationFrame(karaokeTick);
    }
  }

  function renderProgress() {
    var duration = effectiveDuration();
    var position = currentPosition();
    var ratio = duration > 0 ? clamp(position / duration, 0, 1) : 0;
    if (progressFill) progressFill.style.width = (ratio * 100).toFixed(2) + '%';
    if (elapsedEl) elapsedEl.textContent = formatTime(position);
    if (durationEl) durationEl.textContent = duration > 0 ? formatTime(duration) : '--:--';
    if (progressEl) {
      progressEl.classList.toggle('is-readonly', !state.media.canSeek || duration <= 0);
      progressEl.setAttribute('aria-valuenow', String(Math.round(ratio * 100)));
    }
  }

  function coverVersion(url) {
    if (!url) return '';
    try {
      var parsed = new URL(url, location.href);
      return parsed.searchParams.get('v') || parsed.pathname;
    } catch (_) {
      return url;
    }
  }

  function applyCover(url) {
    var version = coverVersion(url);
    if (!version) {
      state.coverVersion = '';
      state.coverData = '';
      state.coverLoading = false;
      if (coverEl) coverEl.hidden = true;
      if (placeholderEl) placeholderEl.hidden = false;
      return;
    }

    if (version === state.coverVersion) {
      if (state.coverData) {
        if (coverEl && coverEl.getAttribute('src') !== state.coverData) coverEl.src = state.coverData;
        if (coverEl) coverEl.hidden = false;
        if (placeholderEl) placeholderEl.hidden = true;
      }
      return;
    }

    state.coverVersion = version;
    state.coverData = '';
    state.coverFailed = '';
    if (coverEl) coverEl.hidden = true;
    if (placeholderEl) placeholderEl.hidden = false;
    if (state.coverLoading) return;
    state.coverLoading = true;

    fetch('/media/cover-base64?v=' + encodeURIComponent(version), { cache: 'no-store' })
      .then(function (res) { return res.json(); })
      .then(function (data) {
        if (!data || !data.ok || !data.data) throw new Error('cover unavailable');
        var src = 'data:' + (data.type || 'image/jpeg') + ';base64,' + data.data;
        if (version !== state.coverVersion) return;
        state.coverData = src;
        if (coverEl) {
          coverEl.src = src;
          coverEl.hidden = false;
        }
        if (placeholderEl) placeholderEl.hidden = true;
      })
      .catch(function () {
        if (version === state.coverVersion) {
          state.coverFailed = version;
          state.coverData = '';
          if (coverEl) coverEl.hidden = true;
          if (placeholderEl) placeholderEl.hidden = false;
        }
      })
      .finally(function () {
        state.coverLoading = false;
      });
  }

  function render() {
    if (!card) return;
    if (!state.media.title) {
      card.hidden = true;
      body.classList.remove('ohmydesk-has-media');
      return;
    }

    card.hidden = false;
    body.classList.add('ohmydesk-has-media');

    if (titleEl) titleEl.textContent = state.media.title;
    if (artistEl) {
      var artist = state.media.artist || state.media.album || '';
      artistEl.textContent = artist;
      artistEl.hidden = !artist;
    }

    if (toggleBtn) {
      var playing = state.media.state === 'Playing';
      toggleBtn.innerHTML = icon(playing ? 'pause' : 'play');
      toggleBtn.setAttribute('aria-label', playing ? '暂停' : '播放');
      toggleBtn.title = playing ? '暂停' : '播放';
    }
    card.classList.toggle('is-paused', state.media.state !== 'Playing');

    var cover = state.media.thumbnail || '';
    applyCover(cover);

    renderLyrics();
    renderProgress();
  }

  function clearAmbient() {
    if (state.ambientTimer) {
      clearTimeout(state.ambientTimer);
      state.ambientTimer = 0;
    }
    body.classList.remove('lyrics-ambient');
  }

  function ambientAvailable() {
    return state.config.ambient &&
      Boolean(state.media.title) &&
      !state.paused &&
      !document.hidden;
  }

  function scheduleAmbient() {
    if (state.ambientTimer) return;
    if (!ambientAvailable()) return;
    body.classList.remove('lyrics-ambient');
    state.ambientTimer = window.setTimeout(function () {
      state.ambientTimer = 0;
      if (ambientAvailable()) body.classList.add('lyrics-ambient');
    }, state.config.ambientSeconds * 1000);
  }

  function refreshAmbient() {
    if (!ambientAvailable()) {
      clearAmbient();
      return;
    }
    if (!state.ambientTimer && !body.classList.contains('lyrics-ambient')) scheduleAmbient();
  }

  function noteActivity() {
    var now = Date.now();
    if (now - state.lastActivityNote < 120) return;
    state.lastActivityNote = now;
    state.lastActivityAt = now;
    clearAmbient();
    if (ambientAvailable()) scheduleAmbient();
  }

  function applyLyricsConfig(raw) {
    state.config = normalizeLyricsConfig(raw);
    body.classList.toggle('lyrics-independent', state.config.independent);
    body.classList.toggle('lyrics-ambient-enabled', state.config.ambient);
    clearAmbient();
    if (ambientAvailable()) scheduleAmbient();
  }

  function setLyrics(status, lines, duration) {
    state.lyrics.status = status;
    state.lyrics.lines = lines || [];
    state.lyrics.duration = numberOr(duration, 0);
    render();
  }

  function scheduleLyricsRetry() {
    if (state.lyrics.retryCount >= 1) return;
    state.lyrics.retryCount += 1;
    state.lyrics.retryAt = Date.now() + 4000;
  }

  function maybeRetryLyrics() {
    if (!state.media.title || !state.lyrics.retryAt) return;
    if (Date.now() < state.lyrics.retryAt) return;
    if (['error', 'timeout', 'none'].indexOf(state.lyrics.status) < 0) return;
    state.lyrics.retryAt = 0;
    loadLyrics(state.media.title, state.media.artist, state.media.duration, true);
  }

  // 原生宿主旧版载荷只有 time，没有 start；统一成 time，并按时间排序。
  function appendTrans(target, value) {
    value = String(value || '').trim();
    if (!value) return;
    if (!target.trans) {
      target.trans = value;
      return;
    }
    if (target.trans.indexOf(value) < 0) target.trans += ' / ' + value;
  }

  function normalizeMappedLines(rows) {
    var mapped = (Array.isArray(rows) ? rows : []).map(function (line) {
      var words = [];
      var rawWords = line && line.words;
      if (Array.isArray(rawWords)) {
        rawWords.forEach(function (word) {
          var wStart = Array.isArray(word) ? word[0] : word && word.start;
          var wEnd = Array.isArray(word) ? word[1] : word && word.end;
          var wText = Array.isArray(word) ? word[2] : (word && word.text);
          wStart = numberOr(wStart, NaN);
          wEnd = numberOr(wEnd, NaN);
          wText = String(wText == null ? '' : wText);
          if (!isFinite(wStart) || !isFinite(wEnd) || wEnd <= wStart || !wText) return;
          words.push({ start: wStart, end: wEnd, text: wText });
        });
      }
      return {
        time: Math.max(0, numberOr(line && (line.start != null ? line.start : line.time), 0)),
        text: String((line && (line.text || line.line)) || '').trim(),
        trans: String((line && (line.trans || line.translation)) || '').trim(),
        words: words.length ? words : null
      };
    }).filter(function (line) { return !!line.text; }).sort(function (a, b) {
      return a.time - b.time;
    });

    // 同一时间戳的第二行是翻译，不是下一句。旧载荷可能把原文和翻译
    // 拆成两条；这里合并成 text + trans，副字幕就不会再顶到下一句。
    var result = [];
    for (var i = 0; i < mapped.length; i++) {
      var line = mapped[i];
      var prev = result[result.length - 1];
      if (prev && Math.abs(prev.time - line.time) < 0.12) {
        if (line.text !== prev.text) appendTrans(prev, line.text);
        appendTrans(prev, line.trans);
        continue;
      }
      result.push(line);
    }
    return result;
  }

  // 有些来源 lines 全是 0，但 lrc 本身带时间轴；用它兜底，避免歌词永远停在最后一行。
  function parseLrcText(lrc) {
    var rows = [];
    String(lrc || '').split(/\r?\n/).forEach(function (raw) {
      var line = String(raw || '').trim();
      if (!line) return;
      var times = [];
      var re = /\[(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?\]/g;
      var match;
      while ((match = re.exec(line))) {
        var minutes = parseInt(match[1], 10) || 0;
        var seconds = parseInt(match[2], 10) || 0;
        var fraction = match[3] ? parseInt((match[3] + '00').slice(0, 3), 10) / 1000 : 0;
        times.push(minutes * 60 + seconds + fraction);
      }
      var text = line.replace(re, '').trim();
      if (!text || !times.length) return;
      times.forEach(function (time) { rows.push({ time: time, text: text }); });
    });
    return rows;
  }

  function normalizeLyricPayload(rows, lrc) {
    var mapped = normalizeMappedLines(rows);
    if (mapped.length && mapped.every(function (line) { return line.time <= 0.001; })) {
      var parsed = normalizeMappedLines(parseLrcText(lrc));
      if (parsed.some(function (line) { return line.time > 0.001; })) mapped = parsed;
    }
    return mapped;
  }

  function loadLyrics(title, artist, duration, isRetry) {
    var key = title + '\u0000' + artist;
    var seq = ++state.lyrics.seq;
    if (!isRetry) {
      state.lyrics.retryAt = 0;
      state.lyrics.retryCount = 0;
    }
    state.lyrics.key = key;
    state.lyrics.status = 'loading';
    state.lyrics.lines = [];
    state.lyrics.duration = 0;
    state.lyricIndex = -2;
    lastLines = { text: '', next: '', trans: '' };
    pendingLines = null;
    if (rollTimer) { window.clearTimeout(rollTimer); rollTimer = 0; }
    render();

    var timer = window.setTimeout(function () {
      if (seq !== state.lyrics.seq) return;
      if (state.lyrics.status === 'loading') {
        setLyrics('timeout', [], 0);
        scheduleLyricsRetry();
      }
    }, 15000);

    (async function () {
      try {
        var lookup = window.OhmydeskLyricsLookup;
        for (var i = 0; i < 20 && typeof lookup !== 'function'; i++) {
          await new Promise(function (resolve) { setTimeout(resolve, 150); });
          lookup = window.OhmydeskLyricsLookup;
        }
        if (typeof lookup !== 'function') throw new Error('lyrics lookup unavailable');

        var data = await lookup({ title: title, artist: artist, duration: duration });
        if (seq !== state.lyrics.seq) return;

        var lines = data && Array.isArray(data.lines) ? data.lines : [];
        if (data && data.status === 'ready' && lines.length) {
          var mapped = normalizeLyricPayload(lines, data.lrc);
          state.lyrics.retryAt = 0;
          setLyrics(mapped.length ? 'ready' : 'none', mapped, data.duration);
          if (!mapped.length) scheduleLyricsRetry();
        } else if (data && data.instrumental) {
          state.lyrics.retryAt = 0;
          setLyrics('instrumental', [], data.duration);
        } else if (data && data.status === 'error') {
          setLyrics('error', [], 0);
          scheduleLyricsRetry();
        } else {
          setLyrics('none', [], data && data.duration);
          scheduleLyricsRetry();
        }
      } catch (_) {
        if (seq === state.lyrics.seq) {
          setLyrics('error', [], 0);
          scheduleLyricsRetry();
        }
      } finally {
        clearTimeout(timer);
      }
    })();
  }

  function hideCard() {
    state.media.title = '';
    state.trackKey = '';
    state.coverUrl = '';
    state.seekGuardUntil = 0;
    state.coverVersion = '';
    state.coverData = '';
    state.coverLoading = false;
    state.coverFailed = '';
    state.lyrics.seq++;
    state.lyrics.status = 'idle';
    state.lyrics.lines = [];
    state.lyrics.retryAt = 0;
    state.lyrics.retryCount = 0;
    clearAmbient();
    body.classList.remove('ohmydesk-has-media');
    if (card) card.hidden = true;
  }

  function applyStatus(data) {
    if (!data || typeof data !== 'object') return;
    var title = String(data.title || '').trim();
    if (!title) {
      hideCard();
      return;
    }

    var artist = String(data.artist || '').trim();
    var album = String(data.album || '').trim();
    var next = {
      title: title,
      artist: artist,
      album: album,
      state: String(data.state || ''),
      position: numberOr(data.position, 0),
      duration: numberOr(data.duration, 0),
      source: String(data.source || ''),
      canSeek: Boolean(data.canSeek),
      thumbnail: String(data.thumbnail || '')
    };
    // 上报的 position 是服务端「生成快照那一刻」的值，ageMs 是那一刻到
    // 本次响应的间隔（缓存最长 2.5s）。不补这段，锚点就系统性落后一个
    // 轮询周期，逐字擦亮整体比人声慢。本机回环网络延迟可忽略。
    if (next.state === 'Playing') {
      var ageSec = numberOr(data.ageMs, 0) / 1000;
      if (ageSec > 0 && ageSec < 2.5) next.position += ageSec;
    }
    // 曲目标识不把 album 算进去：网易云的 SMTC 在多个会话/刷新阶段
    // 会交替给出空专辑和非空专辑，带上 album 会让同一首歌被误判为换歌，
    // 歌词和时间轴也跟着反复重置。
    var nextKey = title + '\u0000' + artist;
    var previous = state.media;
    var predicted = currentPosition();
    var seeking = performance.now() < state.seekGuardUntil;

    // 播放位置：以 SMTC 上报为准，只做抖动过滤。旧逻辑「上报比预测小就丢掉、
    // 领先不到 0.4s 也丢掉」等于只准时钟往前跑，而 SMTC 的 timeline 普遍比
    // 真实播放慢，于是外推一路超前，歌词整体提前。这里改成：小偏差（<0.25s）
    // 视为抖动、沿用预测；超过就直接采用上报值重新锚定，让时钟贴着播放器。
    if (next.state === 'Playing' && previous.state === 'Playing' && nextKey === state.trackKey) {
      var delta = next.position - predicted;
      if (seeking) {
        if (Math.abs(delta) > 0.5) next.position = predicted;
      } else if (delta < -2.0) {
        // 明显回退：播放器重置 timeline 或换歌，忽略这次上报
        next.position = predicted;
      } else if (Math.abs(delta) < 0.25) {
        next.position = predicted;
      }
    }

    state.media = next;
    // 暂停期间收到的在途响应固定到暂停起点，恢复时按暂停时长平移时钟，歌词不会跳。
    state.statusAt = state.paused ? state.pauseStartedAt : performance.now();
    state.failures = 0;

    var key = nextKey;
    if (key !== state.trackKey) {
      state.trackKey = key;
      state.coverFailed = '';
      loadLyrics(title, artist, next.duration);
    }

    render();
    refreshAmbient();
    maybeRetryLyrics();
  }

  async function poll(force) {
    if (state.busy || (state.paused && !force)) return;
    state.busy = true;
    try {
      var res = await fetch('/media/status', { cache: 'no-store' });
      if (!res.ok) throw new Error('media status ' + res.status);
      var data = await res.json();
      applyStatus(data);
    } catch (_) {
      state.failures += 1;
      if (state.failures >= 5) hideCard();
    } finally {
      state.busy = false;
    }
  }

  async function mediaControl(action) {
    try {
      await fetch('/media', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: action, app: state.media.source || '' })
      });
      window.setTimeout(poll, 160);
    } catch (_) { /* 媒体键不可用时静默 */ }
  }

  async function seekTo(seconds) {
    if (!state.media.canSeek || effectiveDuration() <= 0) return;
    try {
      await fetch('/media/seek', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ seconds: seconds, app: state.media.source || '' })
      });
      state.media.position = seconds;
      state.statusAt = performance.now();
      state.seekGuardUntil = performance.now() + 2500;
      render();
      window.setTimeout(poll, 160);
    } catch (_) { /* 播放器不支持定位时保持原状 */ }
  }

  function bindControls() {
    card.addEventListener('click', function (event) {
      var btn = event.target && event.target.closest ? event.target.closest('[data-ohmydesk-media]') : null;
      if (!btn) return;
      event.preventDefault();
      event.stopPropagation();
      mediaControl(btn.getAttribute('data-ohmydesk-media'));
    });

    progressEl.addEventListener('click', function (event) {
      if (!state.media.canSeek || effectiveDuration() <= 0) return;
      event.preventDefault();
      event.stopPropagation();
      var rect = progressEl.getBoundingClientRect();
      if (rect.width <= 0) return;
      var ratio = clamp((event.clientX - rect.left) / rect.width, 0, 1);
      seekTo(ratio * effectiveDuration());
    });
  }

  function startPollingTimers() {
    if (state.paused) return;
    if (!state.pollTimer) state.pollTimer = window.setInterval(function () { poll(); }, 1000);
    if (!state.renderTimer) {
      state.renderTimer = window.setInterval(function () {
        if (!state.paused && !card.hidden) {
          renderLyrics();
          renderProgress();
          ensureKaraokeLoop();
        }
      }, 250);
    }
  }

  function stopPollingTimers() {
    if (state.pollTimer) { window.clearInterval(state.pollTimer); state.pollTimer = 0; }
    if (state.renderTimer) { window.clearInterval(state.renderTimer); state.renderTimer = 0; }
  }

  function enterPause() {
    if (state.paused) return;
    state.paused = true;
    state.pauseStartedAt = performance.now();
    stopPollingTimers();
    if (state.karaokeRaf) { window.cancelAnimationFrame(state.karaokeRaf); state.karaokeRaf = 0; }
    // 正在换行滚动时先落到目标行，避免定时器被清掉后 pendingLines 卡住。
    finishRoll();
    clearAmbient();
    body.classList.remove('lyrics-ambient');
  }

  function leavePause() {
    if (!state.paused) return;
    state.paused = false;
    var delta = performance.now() - state.pauseStartedAt;
    state.pauseStartedAt = 0;
    if (state.statusAt) state.statusAt += delta;
    if (state.seekGuardUntil) state.seekGuardUntil += delta;
    startPollingTimers();
    poll();
    refreshAmbient();
    render();
    if (card && !card.hidden) ensureKaraokeLoop();
  }

  function bindPauseEvents() {
    window.addEventListener('ohmydesk:autopause', function (event) {
      var detail = event && event.detail || {};
      if (detail.paused) enterPause();
      else leavePause();
    });
    if (window.__ohmydeskAutoPaused) {
      state.paused = true;
      state.pauseStartedAt = performance.now();
    }
  }

  function init() {
    buildUi();
    applyLyricsConfig(readLyricsConfig());
    bindControls();
    bindPauseEvents();

    ['pointerdown', 'pointermove', 'keydown', 'wheel', 'touchstart', 'scroll'].forEach(function (name) {
      window.addEventListener(name, noteActivity, { passive: true, capture: true });
    });

    document.addEventListener('visibilitychange', function () {
      if (document.hidden) clearAmbient();
      else refreshAmbient();
    });

    window.addEventListener('gh:lyrics-config', function (event) {
      applyLyricsConfig(event.detail);
    });

    window.addEventListener('storage', function (event) {
      if (event.key === CONFIG_KEY) applyLyricsConfig(readLyricsConfig());
    });

    if (state.paused) {
      // 启动时宿主已处于最大化暂停：只拉一次当前媒体状态，不启动轮询/rAF。
      poll(true);
      return;
    }
    poll();
    startPollingTimers();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init, { once: true });
  } else {
    init();
  }
})();
