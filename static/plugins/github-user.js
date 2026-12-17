/* GitHub 用户：公共 API 支持 CORS，token 可选。 */
/* @ohmydesk-manifest */
export const manifest = {
  "schema": 1,
  "id": "github-user",
  "name": "GitHub 用户",
  "version": "1.0.0",
  "author": "wallpaper_ohmydesk",
  "description": "仓库数、关注者、简介和加入时间 公共 API 免登录",
  "tags": [
    "数据与行情",
    "GitHub"
  ],
  "entry": "./plugins/github-user.js",
  "cors": [
    "https://api.github.com"
  ],
  "apis": [
    "http"
  ],
  "companion": [],
  "weapi": [],
  "settings": [
    {
      "key": "user",
      "label": "用户名",
      "type": "text",
      "placeholder": "torvalds",
      "hint": "GitHub login"
    },
    {
      "key": "token",
      "label": "GitHub Token",
      "type": "text",
      "secret": true,
      "hint": "可选 提高 API 限额；只读即可"
    }
  ],
  "settingsHtml": "",
  "risk": "low"
};

export default {
  id: 'github-user',
  name: 'GitHub 用户',
  settings: [
    { key: 'user', label: '用户名', type: 'text', placeholder: 'torvalds', hint: 'GitHub login' },
    { key: 'token', label: 'GitHub Token', type: 'text', secret: true, hint: '可选 提高 API 限额；只读即可' },
  ],

  async run(ctx) {
    const opt = ctx.options || {};
    const user = String(opt.user || '').trim().replace(/^@/, '');
    if (!user) return { view: 'kv', values: [{ label: 'GitHub 用户', value: '在设置里填用户名' }] };
    const headers = { Accept: 'application/vnd.github+json' };
    if (opt.token) headers.Authorization = `Bearer ${String(opt.token).trim()}`;
    let data;
    try {
      data = await ctx.fetchJson(`https://api.github.com/users/${encodeURIComponent(user)}`, { headers, timeout: 12000 });
    } catch (err) {
      return { view: 'kv', values: [{ label: user, value: '读取失败' }], hint: err.message || String(err) };
    }
    const values = [
      { label: '用户', value: data.login || user },
      { label: '仓库', value: data.public_repos ?? 0 },
      { label: '关注者', value: data.followers ?? 0 },
      { label: '正在关注', value: data.following ?? 0 },
      { label: '加入', value: String(data.created_at || '').slice(0, 10) || '—' },
    ];
    if (data.bio) values.unshift({ label: '简介', value: data.bio });
    if (data.location) values.push({ label: '位置', value: data.location });
    return { view: 'kv', values, hint: data.html_url || '' };
  },
};
