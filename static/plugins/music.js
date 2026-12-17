/*
 * 网易云歌单 · 内置 JS 插件
 *
 * 设置项由插件自己声明（settings 数组） 首页会把它们渲染进「编辑组件」面板 
 * 值直接写进 widget.options run(ctx) 里通过 ctx.options 读取 
 *
 * 免登录：Meting 公共接口（需接口允许 CORS）
 * 私密歌单：指向自建 NeteaseCloudMusicApi 并把 MUSIC_U 塞进 cookie（同样需要 CORS）
 */

const DEFAULT_API = 'https://api.injahow.cn/meting/';
const FALLBACK_LRC = 'https://api.injahow.cn/meting/?server=netease&type=lrc&id=';

const SETTINGS = [
  {
    key: 'playlist',
    label: '歌单链接 / ID',
    type: 'text',
    placeholder: 'https://music.163.com/#/playlist?id=24381616',
    hint: '分享链接或纯数字 ID 都行',
  },
  {
    key: 'adapter',
    label: '接口类型',
    type: 'select',
    default: 'meting',
    options: [
      { value: 'meting', label: 'Meting（免登录）' },
      { value: 'ncm', label: 'NeteaseCloudMusicApi（可带 cookie）' },
    ],
  },
  {
    key: 'api',
    label: '接口地址',
    type: 'text',
    placeholder: DEFAULT_API,
    hint: '公共 Meting 挂了就换自建实例',
  },
  {
    key: 'cookie',
    label: '网易云 Cookie',
    type: 'text',
    placeholder: 'MUSIC_U=...',
    hint: '仅 ncm 模式；可扫码自动填 浏览器直连要求接口开了 CORS',
  },
  {
    key: 'autoBind',
    label: '自动绑定歌单',
    type: 'switch',
    default: true,
    hint: '填了 Cookie 且歌单留空时 自动读取「我喜欢的音乐」',
  },
  {
    key: 'bilingual',
    label: '双语歌词',
    type: 'switch',
    default: true,
    hint: 'NCM 接口会读取网易云翻译；Meting 公共接口没有翻译数据',
  },
  {
    key: 'level',
    label: '音质',
    type: 'select',
    default: 'standard',
    options: [
      { value: 'standard', label: '标准' },
      { value: 'higher', label: '较高' },
      { value: 'exhigh', label: '极高' },
    ],
  },
  { key: 'limit', label: '最多曲目', type: 'number', default: 50 },
  { key: 'list', label: '显示歌单列表', type: 'switch', default: true },
];

const SETTINGS_HTML = `<div class="ncm-login">
  <p class="css-hint">只填歌单 ID 也能用 要读账号歌单 把接口地址换成自建 NeteaseCloudMusicApi 然后扫码登录：自动写入 Cookie 并绑定「我喜欢的音乐」 </p>
  <div class="ncm-tools">
    <button type="button" class="btn tiny" data-ncm-login>扫码登录网易云</button>
    <button type="button" class="btn tiny ghost" data-ncm-detect>检测本机接口</button>
  </div>
  <div class="ncm-status" data-ncm-detect-status></div>
  <div class="ncm-box" data-ncm-box></div>
</div>`;

function playlistId(raw) {
  const text = String(raw || '').trim();
  if (!text) return '';
  if (/^\d+$/.test(text)) return text;
  const m = text.match(/[?&#]id=(\d+)/) || text.match(/\/playlist\/(\d+)/);
  return m ? m[1] : '';
}

async function fromMeting(ctx, api, id) {
  const url = `${String(api).replace(/\/+$/, '')}/?type=playlist&id=${encodeURIComponent(id)}`;
  const data = await ctx.fetchJson(url, { timeout: 15000 });
  const list = Array.isArray(data) ? data : (data && (data.data || data.songs)) || [];
  return list
    .filter((it) => it && typeof it === 'object')
    .map((it) => {
      const m = String(it.url || '').match(/[?&]id=([^&]+)/);
      const sid = it.id || (m && decodeURIComponent(m[1])) || '';
      return {
        id: sid,
        name: it.name || it.title || '',
        artist: it.artist || it.author || '',
        url: it.url || '',
        cover: it.pic || it.cover || '',
        lrc: it.lrc || (sid ? FALLBACK_LRC + encodeURIComponent(sid) : ''),
        tlrc: it.tlyric || '',
      };
    });
}

async function fromNcm(ctx, api, id, cookie, level, limit, bilingual) {
  const base = String(api).replace(/\/+$/, '');
  const ck = cookie ? `&cookie=${encodeURIComponent(cookie)}` : '';
  const detail = await ctx.fetchJson(`${base}/playlist/detail?id=${encodeURIComponent(id)}${ck}`, { timeout: 15000 });
  const songs = (detail && detail.playlist && detail.playlist.tracks) || [];
  if (!songs.length) return [];
  const ids = songs.slice(0, limit).map((s) => s.id).filter(Boolean);
  const urls = await ctx.fetchJson(
    `${base}/song/url/v1?id=${ids.join(',')}&level=${encodeURIComponent(level || 'standard')}${ck}`,
    { timeout: 15000 },
  );
  const byId = new Map(((urls && urls.data) || []).map((row) => [String(row.id), row.url || '']));
  const picked = songs.slice(0, limit);
  const lyricMap = new Map();
  const transMap = new Map();
  await Promise.all(picked.slice(0, 12).map(async (s) => {
    if (!s.id) return;
    try {
      const lyr = await ctx.fetchJson(`${base}/lyric?id=${encodeURIComponent(s.id)}&lv=-1&kv=-1&tv=-1${ck}`, { timeout: 8000 });
      const text = lyr && lyr.lrc && lyr.lrc.lyric;
      if (text) lyricMap.set(String(s.id), text);
      if (bilingual !== false) {
        const trans = lyr && lyr.tlyric && lyr.tlyric.lyric;
        if (trans) transMap.set(String(s.id), trans);
      }
    } catch (_) { /* 歌词失败不影响播放 */ }
  }));
  return picked.map((s) => {
    const album = s.al || s.album || {};
    const artists = s.ar || s.artists || [];
    return {
      id: s.id,
      name: s.name || '',
      artist: artists.map((a) => a && a.name).filter(Boolean).join(' / '),
      url: byId.get(String(s.id)) || '',
      cover: album.picUrl || '',
      lrc: lyricMap.get(String(s.id)) || (s.id ? FALLBACK_LRC + encodeURIComponent(s.id) : ''),
      tlrc: transMap.get(String(s.id)) || (bilingual !== false && s.id
        ? `${base}/lyric?id=${encodeURIComponent(s.id)}&lv=-1&kv=-1&tv=-1${ck}`
        : ''),
    };
  });
}

async function resolvePlaylist(ctx, base, cookie) {
  if (!cookie) return { id: '', name: '' };
  const ck = `cookie=${encodeURIComponent(cookie)}`;
  const acc = await ctx.fetchJson(`${base}/user/account?${ck}`, { timeout: 12000 });
  const uid = (acc && ((acc.profile && acc.profile.userId) || (acc.account && acc.account.id))) || '';
  if (!uid) return { id: '', name: '' };
  const data = await ctx.fetchJson(`${base}/user/playlist?uid=${encodeURIComponent(uid)}&limit=1000&${ck}`, { timeout: 15000 });
  const list = (data && data.playlist) || [];
  if (!list.length) return { id: '', name: '' };
  const liked = list.find((p) => Number(p.specialType) === 5) || list[0];
  return { id: String(liked.id || ''), name: liked.name || '' };
}

/* @ohmydesk-manifest */
export const manifest = {
  "schema": 1,
  "id": "music",
  "name": "网易云歌单",
  "version": "1.1.0",
  "author": "wallpaper_ohmydesk",
  "description": "填歌单链接或 ID 就能播放 Meting 免登录；设置项由插件自己声明",
  "tags": [
    "媒体与播放",
    "网易云"
  ],
  "entry": "./plugins/music.js",
  "cors": [
    "https://api.injahow.cn"
  ],
  "apis": [
    "http",
    "media"
  ],
  "companion": [],
  "weapi": [],
  "settings": [
    {
      "key": "playlist",
      "label": "歌单链接 / ID",
      "type": "text",
      "placeholder": "https://music.163.com/#/playlist?id=24381616",
      "hint": "分享链接或纯数字 ID 都行"
    },
    {
      "key": "adapter",
      "label": "接口类型",
      "type": "select",
      "default": "meting",
      "options": [
        {
          "value": "meting",
          "label": "Meting（免登录）"
        },
        {
          "value": "ncm",
          "label": "NeteaseCloudMusicApi（可带 cookie）"
        }
      ]
    },
    {
      "key": "api",
      "label": "接口地址",
      "type": "text",
      "placeholder": "https://api.injahow.cn/meting/",
      "hint": "公共 Meting 挂了就换自建实例"
    },
    {
      "key": "cookie",
      "label": "网易云 Cookie",
      "type": "text",
      "placeholder": "MUSIC_U=...",
      "hint": "仅 ncm 模式；可扫码自动填 浏览器直连要求接口开了 CORS"
    },
    {
      "key": "autoBind",
      "label": "自动绑定歌单",
      "type": "switch",
      "default": true,
      "hint": "填了 Cookie 且歌单留空时 自动读取「我喜欢的音乐」"
    },
    {
      "key": "bilingual",
      "label": "双语歌词",
      "type": "switch",
      "default": true,
      "hint": "NCM 接口会读取网易云翻译；Meting 公共接口没有翻译数据"
    },
    {
      "key": "level",
      "label": "音质",
      "type": "select",
      "default": "standard",
      "options": [
        {
          "value": "standard",
          "label": "标准"
        },
        {
          "value": "higher",
          "label": "较高"
        },
        {
          "value": "exhigh",
          "label": "极高"
        }
      ]
    },
    {
      "key": "limit",
      "label": "最多曲目",
      "type": "number",
      "default": 50
    },
    {
      "key": "list",
      "label": "显示歌单列表",
      "type": "switch",
      "default": true
    }
  ],
  "settingsHtml": "<div class=\"ncm-login\">\n  <p class=\"css-hint\">只填歌单 ID 也能用 要读账号歌单 把接口地址换成自建 NeteaseCloudMusicApi 然后扫码登录：自动写入 Cookie 并绑定「我喜欢的音乐」 </p>\n  <div class=\"ncm-tools\">\n    <button type=\"button\" class=\"btn tiny\" data-ncm-login>扫码登录网易云</button>\n    <button type=\"button\" class=\"btn tiny ghost\" data-ncm-detect>检测本机接口</button>\n  </div>\n  <div class=\"ncm-status\" data-ncm-detect-status></div>\n  <div class=\"ncm-box\" data-ncm-box></div>\n</div>",
  "risk": "low"
};

export default {
  id: 'music',
  name: '网易云歌单',
  settings: SETTINGS,
  settingsHtml: SETTINGS_HTML,

  async run(ctx) {
    const opt = ctx.options || {};
    const adapter = String(opt.adapter || 'meting').toLowerCase();
    const api = String(opt.api || '').trim() || DEFAULT_API;
    const limit = Math.max(1, Math.min(200, Number(opt.limit) || 50));
    const cookie = String(opt.cookie || '').trim();
    let id = playlistId(opt.playlist);
    let boundName = '';
    if (!id && adapter === 'ncm' && cookie && opt.autoBind !== false) {
      try {
        const bound = await resolvePlaylist(ctx, api, cookie);
        if (bound.id) { id = bound.id; boundName = bound.name; }
      } catch (_) { /* 自动绑定失败时继续给出提示 */ }
    }
    if (!id) {
      return { view: 'audio', tracks: [], hint: adapter === 'ncm' && cookie ? 'Cookie 已填 但没有读到歌单 请检查接口或手动填歌单 ID' : '在组件设置里填歌单链接或 ID' };
    }

    let tracks = [];
    try {
      tracks = adapter === 'ncm'
        ? await fromNcm(ctx, api, id, cookie, opt.level, limit, opt.bilingual)
        : await fromMeting(ctx, api, id);
    } catch (err) {
      return { view: 'audio', tracks: [], hint: `抓取歌单失败：${err.message || err}` };
    }

    const playable = tracks.filter((t) => t.url);
    const skipped = tracks.length - playable.length;
    let hint = boundName ? `已自动绑定「${boundName}」` : '';
    if (skipped && playable.length) hint = `${hint ? `${hint} · ` : ''}${skipped} 首没有播放地址（VIP/版权限制）`;
    if (!playable.length) hint = hint || '接口没返回播放地址 可能是版权限制或需要 cookie';

    return {
      view: 'audio',
      tracks: playable.slice(0, limit),
      list: opt.list !== false,
      hint,
    };
  },
};
