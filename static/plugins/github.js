/* GitHub 仓库卡片：公共 API 支持 CORS，浏览器可直接取。 */
/* @mypage-manifest */
export const manifest = {
  "schema": 1,
  "id": "github",
  "name": "GitHub 仓库",
  "version": "1.0.0",
  "author": "wallpaper_mypage",
  "description": "stars / fork / issue / 最近提交 / 最新 Release 公共 API 免登录",
  "tags": [
    "数据与行情",
    "GitHub"
  ],
  "entry": "./plugins/github.js",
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
      "key": "repo",
      "label": "仓库",
      "type": "text",
      "placeholder": "Heartestrella/Wallpaper-mypage",
      "hint": "owner/repo 格式"
    },
    {
      "key": "token",
      "label": "GitHub Token",
      "type": "text",
      "secret": true,
      "hint": "可选 只读公共仓库不需要；会存在浏览器里"
    },
    {
      "key": "release",
      "label": "显示最新 Release",
      "type": "switch",
      "default": true
    }
  ],
  "settingsHtml": "",
  "risk": "low"
};

export default {
  id: 'github',
  name: 'GitHub 仓库',
  settings: [
    { key: 'repo', label: '仓库', type: 'text', placeholder: 'Heartestrella/Wallpaper-mypage', hint: 'owner/repo 格式' },
    { key: 'token', label: 'GitHub Token', type: 'text', secret: true, hint: '可选 只读公共仓库不需要；会存在浏览器里' },
    { key: 'release', label: '显示最新 Release', type: 'switch', default: true },
  ],

  async run(ctx) {
    const opt = ctx.options || {};
    const repo = String(opt.repo || '').trim().replace(/^\/+|\/+$/g, '');
    if (!repo) {
      return { view: 'kv', values: [{ label: '仓库', value: '在设置里填 owner/repo' }] };
    }
    const headers = { Accept: 'application/vnd.github+json' };
    if (opt.token) headers.Authorization = `Bearer ${String(opt.token).trim()}`;

    let data;
    try {
      data = await ctx.fetchJson(`https://api.github.com/repos/${repo}`, { headers, timeout: 10000 });
    } catch (err) {
      return { view: 'kv', values: [{ label: repo, value: '读取失败' }], hint: err.message || String(err) };
    }

    const ago = (iso) => {
      const t = new Date(iso).getTime();
      if (!Number.isFinite(t)) return '';
      const diff = (Date.now() - t) / 1000;
      if (diff < 3600) return `${Math.max(1, Math.round(diff / 60))} 分钟前`;
      if (diff < 86400) return `${Math.round(diff / 3600)} 小时前`;
      return `${Math.round(diff / 86400)} 天前`;
    };

    const values = [];
    if (data.description) values.push({ label: '简介', value: data.description });
    values.push({ label: 'Stars', value: data.stargazers_count ?? 0 });
    values.push({ label: 'Forks', value: data.forks_count ?? 0 });
    values.push({ label: 'Issues', value: data.open_issues_count ?? 0 });
    values.push({ label: '最近提交', value: ago(data.pushed_at) });
    values.push({ label: '语言', value: data.language || '—' });

    if (opt.release !== false) {
      try {
        const rel = await ctx.fetchJson(`https://api.github.com/repos/${repo}/releases/latest`, { headers, timeout: 10000 });
        values.push({ label: '最新版本', value: rel.tag_name || '—' });
      } catch (_) { /* 没有 release 就跳过 */ }
    }
    return { view: 'kv', values };
  },
};
