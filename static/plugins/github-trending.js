/* GitHub 近期热门：Search API 按创建时间筛选，再按 star 排序。 */
export default {
  id: 'github-trending',
  name: 'GitHub 趋势',
  settings: [
    { key: 'days', label: '最近天数', type: 'number', default: 7, min: 1, max: 30 },
    { key: 'limit', label: '条数', type: 'number', default: 6, min: 1, max: 10 },
  ],
  async run(ctx) {
    const started = performance.now();
    const days = Math.min(30, Math.max(1, Number(ctx.options.days) || 7));
    const limit = Math.min(10, Math.max(1, Number(ctx.options.limit) || 6));
    const since = new Date(Date.now() - days * 86400000).toISOString().slice(0, 10);
    const data = await ctx.fetchJson(`https://api.github.com/search/repositories?q=created:%3E${since}&sort=stars&order=desc&per_page=${limit}`, {
      headers: { Accept: 'application/vnd.github+json' },
    });
    const items = (data.items || []).map((repo) => ({
      title: repo.full_name,
      meta: `★ ${Number(repo.stargazers_count || 0).toLocaleString('zh-CN')} · ${repo.language || '未知语言'} · ${String(repo.description || '暂无描述').slice(0, 120)}`,
      url: repo.html_url,
    }));
    return {
      view: 'list',
      items,
      hint: items.length ? '' : '最近没有符合条件的仓库',
      latencyMs: Math.round(performance.now() - started),
      updatedAt: Math.floor(Date.now() / 1000),
    };
  },
};
