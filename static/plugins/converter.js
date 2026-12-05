/* @mypage-manifest */
export const manifest = {
  "schema": 1,
  "id": "converter",
  "name": "格式转换",
  "version": "1.1.0",
  "author": "wallpaper_mypage",
  "description": "标准 upload 插件：拖入视频 / 音频 / 图片，本机 companion 调 ffmpeg 转 MP4 / WebM / MP3 / GIF 等 15 种格式，带进度与下载",
  "tags": [
    "工具与效率",
    "文件"
  ],
  "entry": "./plugins/converter.js",
  "cors": [],
  "apis": [],
  "companion": [
    "convert"
  ],
  "weapi": [],
  "settings": [
    {
      "key": "format",
      "label": "默认输出格式",
      "type": "select",
      "default": "webm",
      "options": [
        {
          "value": "webm",
          "label": "WebM · VP9 / Opus"
        },
        {
          "value": "mp4",
          "label": "MP4 · H.264 / AAC"
        },
        {
          "value": "mkv",
          "label": "MKV · H.264 / AAC"
        },
        {
          "value": "mov",
          "label": "MOV · H.264 / AAC"
        },
        {
          "value": "avi",
          "label": "AVI · MPEG-4 / MP3"
        },
        {
          "value": "gif",
          "label": "GIF · 动图"
        },
        {
          "value": "mp3",
          "label": "MP3 · 音频"
        },
        {
          "value": "wav",
          "label": "WAV · 无损音频"
        },
        {
          "value": "flac",
          "label": "FLAC · 无损音频"
        },
        {
          "value": "m4a",
          "label": "M4A · AAC"
        },
        {
          "value": "ogg",
          "label": "OGG · Vorbis"
        },
        {
          "value": "opus",
          "label": "OPUS · 音频"
        },
        {
          "value": "png",
          "label": "PNG · 视频首帧"
        },
        {
          "value": "jpg",
          "label": "JPG · 视频首帧"
        },
        {
          "value": "webp",
          "label": "WebP · 视频首帧"
        }
      ]
    },
    {
      "key": "crf",
      "label": "画质 CRF（越小越清晰）",
      "type": "number",
      "default": 34
    },
    {
      "key": "gpu",
      "label": "允许硬件编码",
      "type": "switch",
      "default": true
    },
    {
      "key": "refresh",
      "label": "刷新间隔（秒）",
      "type": "number",
      "default": 3600
    }
  ],
  "settingsHtml": "",
  "risk": "medium"
};

export default {
  id: 'converter',
  name: '格式转换',
  settings: [
    {
      key: 'format',
      label: '默认输出格式',
      type: 'select',
      default: 'webm',
      options: [
        { value: 'webm', label: 'WebM · VP9 / Opus' },
        { value: 'mp4', label: 'MP4 · H.264 / AAC' },
        { value: 'mkv', label: 'MKV · H.264 / AAC' },
        { value: 'mov', label: 'MOV · H.264 / AAC' },
        { value: 'avi', label: 'AVI · MPEG-4 / MP3' },
        { value: 'gif', label: 'GIF · 动图' },
        { value: 'mp3', label: 'MP3 · 音频' },
        { value: 'wav', label: 'WAV · 无损音频' },
        { value: 'flac', label: 'FLAC · 无损音频' },
        { value: 'm4a', label: 'M4A · AAC' },
        { value: 'ogg', label: 'OGG · Vorbis' },
        { value: 'opus', label: 'OPUS · 音频' },
        { value: 'png', label: 'PNG · 视频首帧' },
        { value: 'jpg', label: 'JPG · 视频首帧' },
        { value: 'webp', label: 'WebP · 视频首帧' },
      ],
    },
    { key: 'crf', label: '画质 CRF（越小越清晰）', type: 'number', default: 34 },
    { key: 'gpu', label: '允许硬件编码', type: 'switch', default: true },
    { key: 'refresh', label: '刷新间隔（秒）', type: 'number', default: 3600 },
  ],

  async run(ctx) {
    const formats = [
      { value: 'webm', label: 'WebM · VP9 / Opus', kind: '视频' },
      { value: 'mp4', label: 'MP4 · H.264 / AAC', kind: '视频' },
      { value: 'mkv', label: 'MKV · H.264 / AAC', kind: '视频' },
      { value: 'mov', label: 'MOV · H.264 / AAC', kind: '视频' },
      { value: 'avi', label: 'AVI · MPEG-4 / MP3', kind: '视频' },
      { value: 'gif', label: 'GIF · 动图', kind: '视频' },
      { value: 'mp3', label: 'MP3 · 音频', kind: '音频' },
      { value: 'wav', label: 'WAV · 无损音频', kind: '音频' },
      { value: 'flac', label: 'FLAC · 无损音频', kind: '音频' },
      { value: 'm4a', label: 'M4A · AAC', kind: '音频' },
      { value: 'ogg', label: 'OGG · Vorbis', kind: '音频' },
      { value: 'opus', label: 'OPUS · 音频', kind: '音频' },
      { value: 'png', label: 'PNG · 视频首帧', kind: '图片' },
      { value: 'jpg', label: 'JPG · 视频首帧', kind: '图片' },
      { value: 'webp', label: 'WebP · 视频首帧', kind: '图片' },
    ];
    const format = String(ctx.options.format || 'webm');
    const crf = Number(ctx.options.crf);
    return {
      view: 'upload',
      upload: {
        companion: 'convert',
        submitPath: '/convert',
        statusPath: '/convert/status',
        filePath: '/convert/file',
        accept: 'video/*,audio/*,image/*,.mkv,.avi,.mov,.webm,.mp4,.m4v,.wmv,.flv,.ts,.mp3,.wav,.flac,.m4a,.ogg,.opus,.png,.jpg,.jpeg,.webp,.gif',
        maxBytes: 4 * 1024 * 1024 * 1024,
        formats,
        format,
        crf: Number.isFinite(crf) ? crf : 34,
        gpu: ctx.options.gpu !== false,
        labels: {
          dropTitle: '拖入文件，或点击选择',
          dropHint: '视频 / 音频 / 图片 · 最大 4 GB · 本机 ffmpeg 处理（首次会自动下载）',
          start: '开始转换',
          reset: '重新选择',
          download: '下载结果',
        },
      },
      latencyMs: 0,
      updatedAt: Math.floor(Date.now() / 1000),
    };
  },
};
