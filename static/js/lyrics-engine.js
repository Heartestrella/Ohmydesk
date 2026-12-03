/*
 * Mypage shared lyrics matcher.
 *
 * LRCLIB 的 track_name 精确查询对 SMTC 标题很敏感：同一首歌可能带
 * (Official Video)、feat.、- Topic、站点前后缀，或者根本没有 artist。
 * 这里把“清洗 → 多查询 → 标题/歌手/时长评分”做成一个无 DOM 的小模块，
 * 主页播放器和 wallpaper-bridge 的系统媒体歌词共用同一套规则。
 */
(() => {
  'use strict';

  const LRCLIB_SEARCH_URL = 'https://lrclib.net/api/search';
  const VERSION_MARKERS = /(?:official|music|lyric|lyrics|video|audio|visualizer|mv|m\/v|hd|hq|4k|8k|remaster(?:ed)?|remix|live|performance|acoustic|demo|edit|version|现场|官方|完整版|高清|无损|伴奏|纯音乐|动态歌词|歌词版|原唱|翻唱|cover| mv| official)/i;
  const SITE_NAMES = 'YouTube|Bilibili|哔哩哔哩|网易云音乐|QQ音乐|Spotify|Netflix|Chrome|Edge|Microsoft|Apple Music|SoundCloud|TikTok|抖音';

  function text(value) {
    return String(value || '').replace(/\s+/g, ' ').trim();
  }

  function normalize(value) {
    return text(value)
      .normalize('NFKD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/&/g, 'and')
      .replace(/[\s\-_/\\·•,，.。!！?？:：;；'"“”‘’()（）\[\]【】<>《》]/g, '');
  }

  function stripSite(value) {
    return text(value)
      .replace(new RegExp(`^(?:${SITE_NAMES})\\s*[-—|]\\s*`, 'i'), '')
      .replace(new RegExp(`\\s*[-—|]\\s*(?:${SITE_NAMES}).*$`, 'i'), '')
      .replace(/\s*[-—|]\s*Topic\s*$/i, '')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function stripVersion(value) {
    let s = text(value);
    // 先去掉成对的括号内容；只删除包含版本/宣传词的括号，保留 (Live at ...) 之类的
    // 具体版本名，避免把真正用于区分的版本信息全部抹掉。
    s = s.replace(/[\(\[（【]([^\)\]）】]{0,80})[\)\]）】]/g, (all, inner) => (
      VERSION_MARKERS.test(inner) ? ' ' : all
    ));
    s = s.replace(/\s+(?:feat\.?|ft\.?|featuring)\s+.+$/i, ' ');
    s = s.replace(/\s*[-—|]\s*(?:official|music video|lyric video|audio|visualizer|mv)\s*$/i, ' ');
    s = s.replace(/\s*[-—|]\s*(?:from|from the)\s+.+$/i, ' ');
    return text(s);
  }

  function cleanTitle(value) {
    return stripVersion(stripSite(value));
  }

  function cleanArtist(value) {
    return text(stripSite(value))
      .replace(/\s*[-—|]\s*(?:VEVO|Topic)\s*$/i, '')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function splitArtists(value) {
    return cleanArtist(value)
      .split(/\s*(?:,|，|、|\/|;|；|\+|&|＆|\bfeat\.?\b|\bft\.?\b|\bfeaturing\b|\s+x\s+)\s*/i)
      .map((s) => s.trim())
      .filter(Boolean);
  }

  function titleVariants(title, artist) {
    const raw = text(title);
    const cleaned = cleanTitle(raw);
    const out = [];
    const seen = new Set();
    const add = (value) => {
      const v = cleanTitle(value);
      if (!v) return;
      const key = normalize(v);
      if (!key || seen.has(key)) return;
      seen.add(key);
      out.push(v);
    };
    // 先查清洗后的标题：SMTC / 网页标题经常带 “(Official Video)” 等后缀，
    // LRCLIB 对带后缀的 track_name 基本是 0 命中。旧顺序把清洗版排在
    // 第二条之后，代理模式只查 2 条时正好永远查不到它。
    add(cleaned);
    add(raw);
    // SMTC 常见 "Artist - Song" / "Song - Artist"：两种解释都试一次，
    // 由歌手和时长评分决定哪个是真的，不在这里硬猜。
    if (!artist && /\s[-—|]\s/.test(raw)) {
      const parts = raw.split(/\s*[-—|]\s*/).filter(Boolean);
      if (parts.length >= 2) {
        add(parts[0]);
        add(parts.slice(1).join(' - '));
      }
    }
    return out;
  }

  function bigrams(value) {
    const s = normalize(value);
    if (!s) return [];
    if (s.length < 2) return [s];
    const out = [];
    for (let i = 0; i < s.length - 1; i += 1) out.push(s.slice(i, i + 2));
    return out;
  }

  function similarity(a, b) {
    const na = normalize(a);
    const nb = normalize(b);
    if (!na || !nb) return 0;
    if (na === nb) return 1;
    if (na.includes(nb) || nb.includes(na)) {
      return Math.min(1, 0.72 + Math.min(na.length, nb.length) / Math.max(na.length, nb.length) * 0.25);
    }
    const aa = bigrams(na);
    const bb = bigrams(nb);
    if (!aa.length || !bb.length) return 0;
    const counts = new Map();
    for (const x of aa) counts.set(x, (counts.get(x) || 0) + 1);
    let overlap = 0;
    for (const x of bb) {
      const n = counts.get(x) || 0;
      if (n > 0) { overlap += 1; counts.set(x, n - 1); }
    }
    return (2 * overlap) / (aa.length + bb.length);
  }

  function buildQueries(title, artist) {
    const rawTitle = text(title);
    const cleanArt = cleanArtist(artist);
    const titles = titleVariants(rawTitle, artist);
    const artists = splitArtists(artist);
    const primaryArtist = artists[0] || cleanArt;
    const queries = [];
    const seen = new Set();
    const add = (trackName, artistName, q = '') => {
      const t = text(trackName);
      const a = text(artistName);
      const textQuery = text(q);
      if (!t && !textQuery) return;
      const key = `${normalize(t)}\u0000${normalize(a)}\u0000${normalize(textQuery)}`;
      if (seen.has(key)) return;
      seen.add(key);
      queries.push({ title: t, artist: a, q: textQuery });
    };

    // SMTC 常见 “Artist - Song” 且 artist 为空：先把两边分别当作
    // 歌名/歌手试一次，再试完整标题，避免命中同名但版本不对的上传稿。
    if (!cleanArt && /\s[-—|]\s/.test(rawTitle)) {
      const parts = rawTitle.split(/\s*[-—|]\s*/).filter(Boolean);
      if (parts.length >= 2) {
        const left = parts[0];
        const right = parts.slice(1).join(' - ');
        add(right, left);
        add(left, right);
        add(right, '');
        add(left, '');
      }
    }

    for (const variant of titles) {
      add(variant, primaryArtist);
      add(variant, '');
      add('', '', [variant, primaryArtist].filter(Boolean).join(' '));
    }
    // 多歌手时逐个试，特别适合 "A & B" / "A feat. B" 的 SMTC 元数据。
    if (artists.length > 1) {
      for (const a of artists.slice(1, 4)) add(titles[0] || rawTitle, a);
    }
    // 有些播放器把完整标题塞进 title，artist 只有站点名；用清洗后的
    // 完整标题做一次 q 查询，LRCLIB 会按全文检索。
    if (rawTitle) add('', '', rawTitle);
    return queries.slice(0, 8);
  }

  function scoreCandidate(candidate, title, artist, duration) {
    if (!candidate || !(candidate.trackName || candidate.name)) return { score: -Infinity, titleSim: 0, artistSim: 0 };
    const candidateTitle = candidate.trackName || candidate.name || '';
    const candidateArtist = candidate.artistName || candidate.artist || '';
    const targetTitles = titleVariants(title, artist);
    let titleSim = 0;
    for (const variant of targetTitles) {
      titleSim = Math.max(titleSim, similarity(cleanTitle(variant), cleanTitle(candidateTitle)));
    }
    titleSim = Math.max(titleSim, similarity(title, candidateTitle));

    const artistTargets = splitArtists(artist);
    const artistCandidates = splitArtists(candidateArtist);
    let artistSim = 0;
    if (!artistTargets.length) artistSim = 0.65;
    else if (!artistCandidates.length) artistSim = 0.35;
    else {
      for (const a of artistTargets) {
        for (const b of artistCandidates) {
          artistSim = Math.max(artistSim, similarity(a, b));
        }
      }
    }

    let score = titleSim * 70 + artistSim * 30;
    if (titleSim >= 0.97) score += 12;
    else if (titleSim >= 0.86) score += 4;
    else if (titleSim < 0.55) score -= 55;

    if (artistTargets.length && artistCandidates.length && artistSim < 0.38 && titleSim < 0.94) score -= 22;

    const candidateDuration = Number(candidate.duration) || 0;
    if (duration > 0 && candidateDuration > 0) {
      const diff = Math.abs(candidateDuration - duration);
      if (diff <= 2) score += 15;
      else if (diff <= 6) score += 7;
      else if (diff > 25) score -= 18;
    }
    // “Artist - Song” 且 artist 为空的 SMTC 里，LRCLIB 常同时返回
    // 正式曲目和把歌手写进标题的上传稿。两者标题都能命中时，优先
    // 不把歌手塞进标题的正式条目，避免选到 200 秒的剪辑版/翻录版。
    if (!cleanArtist(artist) && /\s[-—|]\s/.test(text(title))) {
      const parts = text(title).split(/\s*[-—|]\s*/).filter(Boolean);
      if (parts.length >= 2) {
        const left = normalize(parts[0]);
        const right = normalize(parts.slice(1).join(' - '));
        const nCandidate = normalize(candidateTitle);
        if (left && nCandidate.includes(left) && !nCandidate.includes(right)) score -= 10;
        else if (nCandidate === normalize(text(title))) score -= 4;
      }
    }
    if (candidate.instrumental) score -= 8;
    if (candidate.syncedLyrics) score += 4;
    return { score, titleSim, artistSim };
  }

  async function fetchJson(url, signal, timeout = 5200) {
    const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    let timer = 0;
    let timedOut = false;
    const abort = () => { try { ctrl?.abort(); } catch (_) { /* ignore */ } };
    if (signal) {
      if (signal.aborted) throw new DOMException('Aborted', 'AbortError');
      signal.addEventListener('abort', abort, { once: true });
    }
    if (ctrl) timer = setTimeout(() => { timedOut = true; abort(); }, timeout);
    try {
      const res = await fetch(url, { mode: 'cors', cache: 'no-store', signal: ctrl ? ctrl.signal : signal });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return res.json();
    } catch (err) {
      // 用户切歌/关闭歌词导致的取消要原样抛出；本次超时则降级成普通错误，
      // 让上层继续尝试 companion/直连，而不是把整次匹配判成 Abort。
      if (err && err.name === 'AbortError' && !timedOut) throw err;
      throw new Error('lyrics timeout');
    } finally {
      clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', abort);
    }
  }

  function proxyUrl(query) {
    const raw = text(window.MypageLyricsProxy || '');
    if (!raw) return '';
    try {
      const u = new URL(raw, location.href);
      if (query.q) u.searchParams.set('q', query.q);
      else {
        u.searchParams.set('title', query.title);
        if (query.artist) u.searchParams.set('artist', query.artist);
      }
      return u.toString();
    } catch (_) {
      return '';
    }
  }

  /**
   * @returns {Promise<object|null>} 歌词命中项；无命中返回 null。
   * 有 companion 代理时先走代理（LRCLIB + 网易云），代理失败或没有
   * 结果时再直连 LRCLIB，兼顾国内网络和 CEF 的 CORS 限制。
   */
  async function findLyrics(title, artist, duration, signal) {
    const queries = buildQueries(title, artist);
    let best = null;
    let bestScore = -Infinity;
    let bestTitleSim = 0;
    let hadResponse = false;
    let lastError = null;
    const seen = new Set();
    const proxy = text(window.MypageLyricsProxy || '');

    const consume = (results) => {
      if (!Array.isArray(results)) return;
      hadResponse = true;
      for (const item of results) {
        if (!item) continue;
        const id = `${item.id || ''}\u0000${item.trackName || ''}\u0000${item.artistName || ''}`;
        if (seen.has(id)) continue;
        seen.add(id);
        const scored = scoreCandidate(item, title, artist, duration);
        if (scored.score > bestScore) {
          best = item;
          bestScore = scored.score;
          bestTitleSim = scored.titleSim;
        }
      }
    };

    const highConfidence = () => Boolean(best && bestScore >= 88 && bestTitleSim >= 0.96);

    const runQuery = async (query, source) => {
      if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
      let raw = '';
      if (source === 'proxy') {
        raw = proxyUrl(query);
        if (!raw) return;
      } else {
        const u = new URL(LRCLIB_SEARCH_URL);
        if (query.q) u.searchParams.set('q', query.q);
        else {
          u.searchParams.set('track_name', query.title);
          if (query.artist) u.searchParams.set('artist_name', query.artist);
        }
        raw = u.toString();
      }
      try {
        const results = await fetchJson(raw, signal, source === 'proxy' ? 4500 : 4200);
        consume(results);
      } catch (err) {
        if (err && err.name === 'AbortError') throw err;
        lastError = err;
      }
    };

    const sources = proxy ? ['proxy', 'direct'] : ['direct'];
    outer:
    for (const source of sources) {
      const limit = Math.min(4, queries.length);
      for (const query of queries.slice(0, limit)) {
        await runQuery(query, source);
        if (highConfidence()) break outer;
        // 没有代理且第一次直连就网络失败时，后面的查询只会重复超时。
        if (!proxy && !hadResponse && lastError) break outer;
      }
    }

    if (!best && !hadResponse && lastError) throw lastError;
    if (!best) return null;
    // 标题必须足够像；单纯歌手相同不足以把别的歌匹配进来。
    if (bestScore < 55 || bestTitleSim < 0.72) return null;
    return best;
  }

  window.MypageLyrics = {
    LRCLIB_SEARCH_URL,
    normalize,
    cleanTitle,
    cleanArtist,
    splitArtists,
    buildQueries,
    similarity,
    scoreCandidate,
    findLyrics,
  };
})();
