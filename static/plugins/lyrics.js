/*
 * 歌词 · 内置 JS 插件
 *
 * 取词顺序：本地 LRC → companion 多源聚合（/lyrics?resolve=1）→ 纯前端 LRCLIB。
 * 连接了 companion 时优先用它：QQ 音乐逐字 + 翻译优先，网易云/酷狗/LRCLIB
 * 并发兜底，统一 Jaro-Winkler 评分；没有 companion 或它没启动时，插件自己
 * 直连 LRCLIB 用同一套评分挑一条。策略参考 AF Media Bar（MIT），实现独立完成。
 */

const LRCLIB_SEARCH = 'https://lrclib.net/api/search';
const INSTRUMENTAL_RE = /(纯音乐|纯享|伴奏|演奏版|钢琴版|吉他版|八音盒|轻音乐|白噪音|雨声|助眠|冥想|instrumental|inst\.?\b|off\s*vocal|karaoke|backing\s*track|\bbgm\b|music\s*box|piano\s*(version|cover)|lofi|lo-fi|ambient)/i;
const BRACKET_RE = /[\(（\[【][^\)）\]】]*[\)）\]】]/g;
const CREDIT_RE = /^(?:作词|作曲|编曲|制作人|监制|混音|母带|录音|和声|吉他|贝斯|鼓|键盘|弦乐|OP|SP|出品|发行|统筹|企划|封面|人声|制作助理|艺人统筹|宣传|文案|导演|剪辑|摄影|美术|造型|化妆|发型|舞蹈|编舞|乐队队长|词|曲)\s*[:：]/;

/* @ohmydesk-manifest */
export const manifest = {
  "schema": 1,
  "id": "lyrics",
  "name": "歌词",
  "version": "1.0.1",
  "author": "wallpaper_ohmydesk",
  "description": "本地 LRC / Native Host 多源聚合（QQ、酷狗、网易云、LRCLIB）/ 纯前端 LRCLIB 三级取词，统一评分",
  "tags": [
    "媒体与播放",
    "歌词"
  ],
  "entry": "./plugins/lyrics.js",
  "cors": [
    "https://lrclib.net"
  ],
  "apis": [
    "http",
    "storage"
  ],
  "companion": [
    "lyrics"
  ],
  "weapi": [],
  "settings": [
    {
      "key": "title",
      "label": "歌名",
      "type": "text",
      "hint": "留空时由壁纸媒体条 / 播放器自动填入"
    },
    {
      "key": "artist",
      "label": "歌手",
      "type": "text"
    },
    {
      "key": "album",
      "label": "专辑",
      "type": "text"
    },
    {
      "key": "duration",
      "label": "时长（秒）",
      "type": "number",
      "default": 0
    },
    {
      "key": "providers",
      "label": "本机歌词来源",
      "type": "select",
      "default": "",
      "hint": "只在 Native Host 可用时生效",
      "options": [
        {
          "value": "",
          "label": "全部（LRCLIB / 网易云优先，QQ 兜底）"
        },
        {
          "value": "qqmusic,lrclib",
          "label": "QQ 音乐 + LRCLIB"
        },
        {
          "value": "netease,lrclib",
          "label": "网易云 + LRCLIB"
        },
        {
          "value": "lrclib",
          "label": "仅 LRCLIB"
        }
      ]
    },
    {
      "key": "showTranslation",
      "label": "显示译文",
      "type": "switch",
      "default": true
    },
    {
      "key": "maxLines",
      "label": "最多行数",
      "type": "number",
      "default": 0,
      "hint": "0 表示全部显示"
    },
    {
      "key": "localLrc",
      "label": "本地 LRC",
      "type": "textarea",
      "hint": "粘贴 LRC 文本后优先使用，不联网"
    }
  ],
  "settingsHtml": "",
  "risk": "low"
};

export default {
  id: 'lyrics',
  name: '歌词',

  settings: [
    { key: 'title', label: '歌名', type: 'text', hint: '留空时由壁纸媒体条 / 播放器自动填入' },
    { key: 'artist', label: '歌手', type: 'text' },
    { key: 'album', label: '专辑', type: 'text' },
    { key: 'duration', label: '时长（秒）', type: 'number', default: 0 },
    {
      key: 'providers',
      label: '本机歌词来源',
      type: 'select',
      default: '',
      hint: '只在 Native Host 可用时生效',
      options: [
        { value: '', label: '全部（LRCLIB / 网易云优先，QQ 兜底）' },
        { value: 'qqmusic,lrclib', label: 'QQ 音乐 + LRCLIB' },
        { value: 'netease,lrclib', label: '网易云 + LRCLIB' },
        { value: 'lrclib', label: '仅 LRCLIB' },
      ],
    },
    { key: 'showTranslation', label: '显示译文', type: 'switch', default: true },
    { key: 'maxLines', label: '最多行数', type: 'number', default: 0, hint: '0 表示全部显示' },
    { key: 'localLrc', label: '本地 LRC', type: 'textarea', hint: '粘贴 LRC 文本后优先使用，不联网' },
  ],

  async run(ctx) {
    const started = Date.now();
    const o = ctx.options || {};
    const title = str(o.title).trim();
    const artist = str(o.artist).trim();
    const album = str(o.album).trim();
    const duration = Math.max(0, Number(o.duration) || 0);
    const local = str(o.localLrc).trim();
    const result = {
      lines: [], lrc: '', source: '', score: 0, wordLevel: false,
      tried: [], status: 'idle', duration: 0, instrumental: false,
    };

    if (!title && !local) {
      result.hint = '等待媒体信息或填写本地 LRC';
      return finish(result, o, started);
    }

    // 1. 本地 LRC 永远优先
    if (local) {
      const lines = parseLRC(local, '', '');
      if (lines.length) {
        result.lines = lines;
        result.lrc = local;
        result.source = 'local';
        result.score = 100;
        result.status = 'ready';
        result.tried.push({ source: 'local', score: 100, state: 'hit' });
        return finish(result, o, started);
      }
    }

    const wantTrans = await translationEnabled(ctx, o);

    // 2. companion 聚合
    try {
      const data = await ctx.companion.get('lyrics', {
        query: {
          resolve: '1',
          title, artist, album,
          duration: duration ? String(duration) : '',
          providers: str(o.providers).trim(),
          refresh: o.__action === 'refresh' ? '1' : '',
        },
      });
      // 0.5.10 及更早的 companion 没有 resolve 参数，只返回候选数组；
      // 这时用同一套评分在前端裁决，不让老版本直接掉到“没有歌词”。
      if (Array.isArray(data)) {
        const hit = pickFromHits(data, title, artist, duration);
        if (hit) {
          result.lines = parseLRC(hit.syncedLyrics, '', '');
          result.lrc = hit.syncedLyrics;
          result.source = hit.source || 'companion';
          result.score = hit.score;
          result.status = result.lines.length ? 'ready' : 'none';
          result.duration = Number(hit.duration) || 0;
          result.tried.push({ source: 'companion-legacy', score: hit.score, state: result.status === 'ready' ? 'hit' : 'miss' });
        } else {
          result.status = 'none';
          result.hint = 'Native Host 没有找到歌词';
        }
        if (!wantTrans) result.lines = result.lines.map((l) => ({ ...l, trans: '' }));
        return finish(result, o, started);
      }
      if (data && typeof data === 'object') {
        if (Array.isArray(data.lines)) result.lines = normalizeLines(data.lines);
        result.lrc = str(data.lrc) || toLRC(result.lines);
        result.source = str(data.source) || 'companion';
        result.score = Number(data.score) || 0;
        result.wordLevel = Boolean(data.wordLevel);
        result.tried = Array.isArray(data.tried) ? data.tried : [];
        result.status = data.found && result.lines.length ? 'ready' : 'none';
        result.latencyMs = Number(data.latencyMs) || 0;
        result.duration = Number(data.duration) || 0;
        result.instrumental = Boolean(data.instrumental);
        if (result.status === 'none') result.hint = str(data.hint) || 'Native Host 没有找到歌词';
        if (!wantTrans) result.lines = result.lines.map((l) => ({ ...l, trans: '' }));
        return finish(result, o, started);
      }
    } catch (err) {
      result.tried.push({ source: 'companion', score: 0, state: 'error' });
      result.warning = `Native Host 不可用，回退 LRCLIB：${messageOf(err)}`;
    }

    // 3. 纯前端 LRCLIB
    try {
      const hit = await findLRCLIB(title, artist, duration, ctx);
      if (hit) {
        result.duration = Number(hit.duration) || 0;
        if (hit.instrumental) {
          result.status = 'none';
          result.instrumental = true;
          result.source = 'LRCLIB';
          result.hint = '纯音乐';
        } else {
          result.lines = parseLRC(hit.syncedLyrics, '', '');
          result.lrc = hit.syncedLyrics;
          result.source = 'LRCLIB';
          result.score = hit.score;
          result.status = result.lines.length ? 'ready' : 'none';
          if (!result.lines.length) result.hint = 'LRCLIB 没有逐行歌词';
        }
        result.tried.push({ source: 'lrclib', score: hit.score, state: result.status === 'ready' ? 'hit' : 'miss' });
      } else {
        result.status = 'none';
        result.tried.push({ source: 'lrclib', score: 0, state: 'miss' });
        result.hint = 'LRCLIB 没有找到同步歌词';
      }
    } catch (err) {
      result.status = 'error';
      result.hint = `LRCLIB 请求失败：${messageOf(err)}`;
    }
    if (!wantTrans) result.lines = result.lines.map((l) => ({ ...l, trans: '' }));
    // 所有源都没有歌词时，按标题/歌手/专辑判断是否纯音乐，
    // 避免界面显示“未匹配歌词”这种没有信息量的结论。
    if (!result.lines.length && !result.instrumental) {
      if (INSTRUMENTAL_RE.test(`${title} ${artist} ${album}`)) {
        result.instrumental = true;
        result.hint = '纯音乐';
      } else if (result.status === 'none') {
        result.hint = '暂无歌词';
      }
    }
    return finish(result, o, started);
  },
};

function finish(result, o, started) {
  result.latencyMs = result.latencyMs || Math.round(Date.now() - started);
  result.updatedAt = Math.floor(Date.now() / 1000);
  result.actions = [
    { key: 'refresh', label: '重新匹配' },
    { key: 'toggleTrans', label: '译文' },
  ];
  const max = Math.max(0, Number(o.maxLines) || 0);
  const shown = max ? result.lines.slice(0, max) : result.lines;
  result.view = 'html';
  result.html = renderLines(shown, result);
  return result;
}

function renderLines(lines, result) {
  if (!lines.length) {
    const tip = result.status === 'error'
      ? esc(result.hint || '歌词服务连接失败')
      : (result.instrumental ? '纯音乐 · 请欣赏' : esc(result.hint || '暂无歌词'));
    return `<div class="lx-card"><div class="lx-empty">${tip}</div>${triedHtml(result.tried)}</div>`;
  }
  const rows = lines.map((l) => {
    const trans = l.trans ? `<div class="lx-tr">${esc(l.trans)}</div>` : '';
    return `<div class="lx-line"><div class="lx-zh">${esc(l.text)}</div>${trans}</div>`;
  }).join('');
  const meta = `${esc(result.source || '')}${result.score ? ` · ${result.score} 分` : ''}${result.wordLevel ? ' · 逐字' : ''}`;
  return `<div class="lx-card"><div class="lx-meta">${meta}</div><div class="lx-body">${rows}</div>${triedHtml(result.tried)}</div>`;
}

function triedHtml(tried) {
  if (!Array.isArray(tried) || !tried.length) return '';
  const rows = tried.map((t) => `${esc(t.source)} ${t.state === 'hit' ? '命中' : t.state === 'error' ? '失败' : '未命中'}${t.score ? ` ${t.score}` : ''}`).join(' · ');
  return `<div class="lx-tried">${rows}</div>`;
}

function esc(v) {
  return String(v == null ? '' : v)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

async function translationEnabled(ctx, o) {
  if (o.showTranslation === false || o.showTranslation === 'false') return false;
  if (o.__action === 'toggleTrans') {
    const next = !(await ctx.storage.get('showTranslation', true));
    await ctx.storage.set('showTranslation', next);
    return next;
  }
  if (typeof o.showTranslation === 'boolean') return o.showTranslation;
  return Boolean(await ctx.storage.get('showTranslation', true));
}

// pickFromHits 给旧版 companion 的候选数组打分，取最高分的一条。
function pickFromHits(items, title, artist, duration) {
  let best = null;
  for (const it of items) {
    if (!it || !it.syncedLyrics) continue;
    const score = metadataScore(title, artist, duration, {
      title: it.trackName || it.trackTitle || it.name || '',
      artist: it.artistName || it.artist || '',
      duration: it.duration || 0,
    });
    if (!best || score > best.score) {
      best = { score, syncedLyrics: it.syncedLyrics, source: it.source || 'companion', duration: it.duration || 0 };
    }
  }
  return best && best.score >= 55 ? best : null;
}

// toLRC 把结构化行还原成 LRC 文本：播放器用 Lyrica 渲染需要原始文本，
// 译文按同一时间戳追加第二行，和 companion 合并译文的约定一致。
function toLRC(lines) {
  const rows = [];
  for (const l of lines) {
    const stamp = `[${pad2(Math.floor(l.start / 60))}:${pad2(Math.floor(l.start % 60))}.${String(Math.round((l.start % 1) * 1000)).padStart(3, '0')}]`;
    rows.push(`${stamp}${l.text}`);
    if (l.trans) rows.push(`${stamp}${l.trans}`);
  }
  return rows.join('\n');
}

function pad2(n) { return String(n).padStart(2, '0'); }

// ---------- companion 载荷归一化 ----------

function normalizeLines(rows) {
  return rows.map((l) => ({
    // 原生宿主历史版本只回 time 字段，纯前端来源回 start，两个都接。
    start: Math.max(0, Number(l.start != null ? l.start : l.time) || 0),
    end: Math.max(0, Number(l.end) || 0),
    text: str(l.text),
    trans: str(l.trans),
    roma: str(l.roma),
    // 逐字时间轴有可能是 [起,止,文本] 的紧凑数组，也兼容 {start,end,text}
    words: Array.isArray(l.words) && l.words.length ? l.words : null,
  })).filter((l) => l.text);
}

// ---------- 纯前端 LRCLIB ----------

async function findLRCLIB(title, artist, duration, ctx) {
  let best = null;
  for (const q of queryVariants(title, artist)) {
    const u = new URL(LRCLIB_SEARCH);
    u.searchParams.set('track_name', q.title);
    if (q.artist) u.searchParams.set('artist_name', q.artist);
    let items;
    try { items = await ctx.fetchJson(u.toString(), { timeout: 10 }); } catch (_) { continue; }
    if (!Array.isArray(items)) continue;
    for (const it of items) {
      if (!it) continue;
      // LRCLIB 同时出现 name / trackName 两种字段；缺失时按“未知”处理。
      const cand = {
        title: it.trackName || it.trackTitle || it.name || '',
        artist: it.artistName || it.artist || '',
        duration: it.duration || 0,
      };
      if (!it.syncedLyrics && !it.plainLyrics && !it.instrumental) continue;
      const score = metadataScore(title, artist, duration, cand);
      if (score < 60) continue;
      if (it.instrumental) {
        if (!best || score > best.score) best = { score, instrumental: true, syncedLyrics: '', duration: cand.duration };
        continue;
      }
      if (!it.syncedLyrics) continue;
      if (!best || score > best.score || best.instrumental) {
        best = { score, syncedLyrics: it.syncedLyrics, duration: cand.duration };
      }
    }
    if (best && best.score >= 80 && !best.instrumental) break;
  }
  return best;
}

function queryVariants(title, artist) {
  const stripped = str(title).replace(BRACKET_RE, ' ').replace(/\s+/g, ' ').trim();
  const seen = new Set();
  const out = [];
  const add = (t, a) => {
    t = str(t).trim(); a = str(a).trim();
    if (!t) return;
    const k = `${t.toLowerCase()}\u0000${a.toLowerCase()}`;
    if (seen.has(k)) return;
    seen.add(k);
    out.push({ title: t, artist: a });
  };
  add(title, artist);
  add(stripped, artist);
  add(title, '');
  add(stripped, '');
  // 纯音乐在 LRCLIB 里通常以 “曲名 (Instrumental)” 收录，补一次定向搜索。
  add(`${stripped || title} instrumental`, '');
  return out;
}

// 与 companion 同口径：标题 0.40 歌手 0.40 专辑 0.10 时长 0.10。
function metadataScore(title, artist, duration, it) {
  let t = similarity(title, it.title);
  // 候选没有标题视为“未知”而不是“不匹配”，给中性分交给歌手+时长判定。
  if (!t && norm(title) && !norm(it.title)) t = 0.5;
  const a = artist ? similarity(artist, it.artist) : 0;
  const d = duration > 0 && Number(it.duration) > 0 ? durationScore(duration, Number(it.duration)) : 0;
  return Math.round(100 * (0.4 * t + 0.4 * a + 0.1 * 0 + 0.1 * d));
}

function durationScore(a, b) {
  const d = Math.abs(a - b);
  if (d <= 1) return 1;
  if (d >= 10) return 0;
  return 1 - (d - 1) / 9;
}

function similarity(a, b) {
  const x = norm(a); const y = norm(b);
  if (!x || !y) return 0;
  if (x === y) return 1;
  return jaroWinkler(x, y);
}

function norm(v) { return str(v).normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu, ''); }

function jaroWinkler(a, b) {
  const j = jaro(a, b);
  if (j < 0.7) return j;
  let p = 0;
  while (p < 4 && p < a.length && p < b.length && a[p] === b[p]) p++;
  return j + 0.1 * p * (1 - j);
}

function jaro(a, b) {
  if (!a.length || !b.length) return 0;
  const w = Math.max(0, Math.floor(Math.max(a.length, b.length) / 2) - 1);
  const ax = new Array(a.length).fill(false);
  const ay = new Array(b.length).fill(false);
  let m = 0;
  for (let i = 0; i < a.length; i++) {
    for (let j = Math.max(0, i - w); j < Math.min(b.length, i + w + 1); j++) {
      if (ay[j] || a[i] !== b[j]) continue;
      ax[i] = ay[j] = true; m++; break;
    }
  }
  if (!m) return 0;
  let t = 0; let k = 0;
  for (let i = 0; i < a.length; i++) {
    if (!ax[i]) continue;
    while (!ay[k]) k++;
    if (a[i] !== b[k]) t++;
    k++;
  }
  t /= 2;
  return (m / a.length + m / b.length + (m - t) / m) / 3;
}

// ---------- LRC 解析 ----------

const TIME_RE = /\[(\d{1,3}):(\d{2})(?:[.:](\d{1,3}))?\]/g;

export function parseLRC(main, trans, roma) {
  const tr = timedMap(trans);
  const rm = timedMap(roma);
  let offset = 0;
  const om = str(main).match(/\[offset:([+-]?\d+)\]/i);
  if (om) offset = Number(om[1]) / 1000;
  const out = [];
  const seen = new Set();
  for (const row of str(main).replace(/\r/g, '').split('\n')) {
    TIME_RE.lastIndex = 0;
    const stamps = [...row.matchAll(TIME_RE)];
    if (!stamps.length) continue;
    const text = row.replace(/\[[^\]]*\]/g, '').trim();
    if (!text || CREDIT_RE.test(text)) continue;
    for (const st of stamps) {
      const time = Math.max(0, Number(st[1]) * 60 + Number(st[2]) + frac(st[3]) + offset);
      const k = `${time.toFixed(2)}\u0000${text}`;
      if (seen.has(k)) continue;
      seen.add(k);
      out.push({ start: time, end: 0, text, trans: nearest(tr, time), roma: nearest(rm, time) });
    }
  }
  out.sort((a, b) => a.start - b.start);
  out.forEach((l, i) => { l.end = i + 1 < out.length ? out[i + 1].start : l.start + 5; });
  return out;
}

function frac(s) { return s ? Number(`0.${s.padEnd(3, '0').slice(0, 3)}`) : 0; }

function timedMap(raw) {
  const m = new Map();
  for (const row of str(raw).replace(/\r/g, '').split('\n')) {
    TIME_RE.lastIndex = 0;
    const stamps = [...row.matchAll(TIME_RE)];
    if (!stamps.length) continue;
    const text = row.replace(/\[[^\]]*\]/g, '').trim();
    if (!text) continue;
    for (const st of stamps) m.set(Number(st[1]) * 60 + Number(st[2]) + frac(st[3]), text);
  }
  return m;
}

function nearest(m, t) {
  let best = ''; let bd = 0.5;
  for (const [k, v] of m) {
    const d = Math.abs(k - t);
    if (d <= bd) { bd = d; best = v; }
  }
  return best;
}

function str(v) { return v == null ? '' : String(v); }

function messageOf(err) { return err && err.message ? err.message : String(err || '未知错误'); }
