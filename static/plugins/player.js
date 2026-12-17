/*
 * 通用播放器 · 内置 JS 插件
 *
 * 不依赖网易云或任何接口 直接播放同源/CORS 可读的音频直链 
 * 交给首页统一的 audio 视图渲染 因此自动复用底部播放条、歌词面板和
 * 播放进度同步 歌词可填 LRC 文本或 CORS 可读的 LRC URL 
 */

const SETTINGS = [
  {
    key: 'url',
    label: '音频地址',
    type: 'text',
    placeholder: 'https://你的服务器/song.mp3',
    hint: 'MP3 / M4A / OGG / WAV 直链；跨域地址需要对方允许 CORS',
  },
  {
    key: 'title',
    label: '曲名',
    type: 'text',
    placeholder: '不填则使用音频文件名',
  },
  {
    key: 'artist',
    label: '歌手',
    type: 'text',
    placeholder: '可选',
  },
  {
    key: 'cover',
    label: '封面地址',
    type: 'text',
    placeholder: '可选 图片直链',
  },
  {
    key: 'playlist',
    label: '多曲目列表',
    type: 'textarea',
    placeholder: '每行一个音频直链\n可选：标题 | 歌手 | 封面地址',
    hint: '填了列表就忽略上面的单曲地址；歌词只对单曲生效',
  },
  {
    key: 'lrc',
    label: '歌词 LRC',
    type: 'textarea',
    placeholder: '[00:00.00]第一句\n[00:03.20]第二句',
    hint: '可直接粘贴 LRC 也可填 CORS 可读的 LRC URL',
  },
  {
    key: 'tlrc',
    label: '翻译 LRC',
    type: 'textarea',
    placeholder: '可选；格式同歌词',
    hint: '有翻译时自动显示双语',
  },
  {
    key: 'list',
    label: '显示曲目列表',
    type: 'switch',
    default: false,
  },
];

function fileName(raw) {
  const text = String(raw || '').trim();
  if (!text) return '';
  try {
    const path = new URL(text).pathname;
    return decodeURIComponent(path.split('/').pop() || '');
  } catch (_) {
    return text.split('/').pop() || '';
  }
}

function parsePlaylist(raw) {
  return String(raw || '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith('#'))
    .map((line) => {
      const parts = line.split('|').map((part) => part.trim());
      const url = parts.shift() || '';
      return {
        url,
        name: parts[0] || fileName(url) || '未命名音频',
        artist: parts[1] || '',
        cover: parts[2] || '',
      };
    })
    .filter((track) => track.url);
}

/* @ohmydesk-manifest */
export const manifest = {
  "schema": 1,
  "id": "player",
  "name": "播放器",
  "version": "1.0.0",
  "author": "wallpaper_ohmydesk",
  "description": "通用音频播放器：填直链即可播放 支持 LRC 歌词、双语歌词和底部播放条",
  "tags": [
    "媒体与播放",
    "播放器"
  ],
  "entry": "./plugins/player.js",
  "cors": [],
  "apis": [
    "media"
  ],
  "companion": [],
  "weapi": [],
  "settings": [
    {
      "key": "url",
      "label": "音频地址",
      "type": "text",
      "placeholder": "https://你的服务器/song.mp3",
      "hint": "MP3 / M4A / OGG / WAV 直链；跨域地址需要对方允许 CORS"
    },
    {
      "key": "title",
      "label": "曲名",
      "type": "text",
      "placeholder": "不填则使用音频文件名"
    },
    {
      "key": "artist",
      "label": "歌手",
      "type": "text",
      "placeholder": "可选"
    },
    {
      "key": "cover",
      "label": "封面地址",
      "type": "text",
      "placeholder": "可选 图片直链"
    },
    {
      "key": "playlist",
      "label": "多曲目列表",
      "type": "textarea",
      "placeholder": "每行一个音频直链\n可选：标题 | 歌手 | 封面地址",
      "hint": "填了列表就忽略上面的单曲地址；歌词只对单曲生效"
    },
    {
      "key": "lrc",
      "label": "歌词 LRC",
      "type": "textarea",
      "placeholder": "[00:00.00]第一句\n[00:03.20]第二句",
      "hint": "可直接粘贴 LRC 也可填 CORS 可读的 LRC URL"
    },
    {
      "key": "tlrc",
      "label": "翻译 LRC",
      "type": "textarea",
      "placeholder": "可选；格式同歌词",
      "hint": "有翻译时自动显示双语"
    },
    {
      "key": "list",
      "label": "显示曲目列表",
      "type": "switch",
      "default": false
    }
  ],
  "settingsHtml": "",
  "risk": "low"
};

export default {
  id: 'player',
  name: '播放器',
  settings: SETTINGS,

  async run(ctx) {
    const opt = ctx.options || {};
    const playlist = parsePlaylist(opt.playlist);
    const singleUrl = String(opt.url || '').trim();
    const tracks = playlist.length
      ? playlist
      : (singleUrl ? [{
          url: singleUrl,
          name: String(opt.title || '').trim() || fileName(singleUrl) || '未命名音频',
          artist: String(opt.artist || '').trim(),
          cover: String(opt.cover || '').trim(),
        }] : []);

    if (!tracks.length) {
      return {
        view: 'audio',
        tracks: [],
        hint: '在组件设置里填音频直链 或每行一个地址填到多曲目列表',
      };
    }

    const lrc = String(opt.lrc || '').trim();
    const tlrc = String(opt.tlrc || '').trim();
    if (tracks.length === 1) {
      tracks[0].lrc = lrc;
      tracks[0].tlrc = tlrc;
    }
    return {
      view: 'audio',
      tracks,
      list: opt.list === true || tracks.length > 1,
    };
  },
};
