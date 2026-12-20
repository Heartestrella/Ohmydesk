/* 桌面应用：读取 Windows 桌面快捷方式，作为标准 jsplugin 卡片渲染和启动。 */
/* @ohmydesk-manifest */
export const manifest = {
  "schema": 1,
  "id": "shortcuts",
  "name": "桌面应用",
  "version": "1.3.3",
  "author": "Ohmydesk",
  "description": "读取 Windows 桌面快捷方式、文件夹和文件，支持搜索与类型筛选；双击图标启动或打开",
  "tags": [
    "桌面与组件",
    "应用"
  ],
  "entry": "./plugins/shortcuts.js",
  "cors": [],
  "apis": [],
  "nativeHost": [
    "shortcuts",
    "launch"
  ],
  "settings": [
    {
      "key": "selection",
      "label": "显示与排序",
      "type": "shortcuts",
      "default": null,
      "hint": "点击图标选中/取消，左上角数字是显示顺序；支持搜索和按类型筛选，卡片内可直接拖动图标排序"
    },
    {
      "key": "limit",
      "label": "未选择时显示数量",
      "type": "number",
      "default": 0,
      "hint": "0 表示全部；手动勾选后此设置不再生效"
    },
    {
      "key": "refresh",
      "label": "刷新间隔（秒）",
      "type": "number",
      "default": 300
    }
  ],
  "settingsHtml": "",
  "risk": "medium"
};

export default {
  id: 'shortcuts',
  name: '桌面应用',
  settings: [
    { key: 'selection', label: '显示与排序', type: 'shortcuts', default: null, hint: '点击图标选中/取消，左上角数字是显示顺序；支持搜索和按类型筛选，卡片内可直接拖动图标排序' },
    { key: 'limit', label: '未选择时显示数量', type: 'number', default: 0, hint: '0 表示全部；手动勾选后此设置不再生效' },
    { key: 'refresh', label: '刷新间隔（秒）', type: 'number', default: 300 },
  ],

  async run(ctx) {
    const started = performance.now();
    const action = String(ctx.options.__action || '');
    const target = String(ctx.options.__payload?.id || '');
    let launchError = '';
    let launchName = '';
    let launched = false;

    if (action === 'launch') {
      if (!target) {
        launchError = '缺少快捷方式 ID';
      } else {
        try {
          const result = await ctx.nativeHost.post('launch', { body: { id: target } });
          launched = true;
          // 宿主在后台线程执行 ShellExecute，立即返回 launchId；
          // 轮询状态直到应用真正启动完成，避免阻塞页面 UI，同时保留失败提示。
          const launchId = String(result?.launchId || '');
          if (launchId) {
            const deadline = performance.now() + 6500;
            while (performance.now() < deadline) {
              await ctx.sleep(120);
              let state;
              try {
                state = await ctx.nativeHost.get('launch', { query: { launchId } });
              } catch (_) {
                break;
              }
              const status = String(state?.status || '');
              if (status === 'ok') break;
              if (status === 'error') {
                launched = false;
                launchError = `启动失败：${state?.error || 'ShellExecute 失败'}`;
                break;
              }
            }
          }
        } catch (err) {
          launchError = `启动失败：${err && err.message ? err.message : 'Native Host 没有响应'}`;
        }
      }
    }

    let snapshot = null;
    try {
      // 正常情况 nativeHost 直接返回磁盘缓存；首次安装没有缓存时，
      // 后台扫描会带 refreshing=true，这里短暂轮询，避免首次安装时卡片先空着。
      snapshot = await ctx.nativeHost.get('shortcuts');
      for (let i = 0; i < 10; i += 1) {
        const items = Array.isArray(snapshot?.items) ? snapshot.items : [];
        if (items.length || !snapshot?.refreshing) break;
        await ctx.sleep(400);
        snapshot = await ctx.nativeHost.get('shortcuts');
      }
    } catch (err) {
      return {
        view: 'list',
        layout: 'grid',
        items: [],
        ...(action === 'launch' ? { launched, launchError } : {}),
        hint: launchError || `Native Host 未连接：${err && err.message ? err.message : '请先启动 Ohmydesk Desktop'}`,
        latencyMs: Math.round(performance.now() - started),
        updatedAt: Math.floor(Date.now() / 1000),
      };
    }

    const rawItems = Array.isArray(snapshot?.items) ? snapshot.items : [];
    const valid = rawItems.filter((item) => item && item.id && item.name);
    const selection = Array.isArray(ctx.options.selection)
      ? ctx.options.selection.map((id) => String(id || '').trim()).filter(Boolean)
      : null;
    let visible = valid;
    if (selection) {
      const byId = new Map(valid.map((item) => [String(item.id), item]));
      visible = selection.map((id) => byId.get(id)).filter(Boolean);
    } else {
      const rawLimit = Number(ctx.options.limit);
      const limit = Number.isFinite(rawLimit) && rawLimit > 0
        ? Math.min(200, Math.floor(rawLimit))
        : 0;
      if (limit) visible = valid.slice(0, limit);
    }
    const items = visible.map((item) => {
      if (item.id === target) launchName = item.name;
      const meta = item.target || item.url || item.kind || '';
      return {
        id: item.id,
        title: item.name,
        meta,
        icon: item.icon || '',
        action: { key: 'launch', label: '双击打开', activate: 'double' },
      };
    });

    const error = launchError || String(snapshot?.error || '');
    return {
      view: 'list',
      layout: 'grid',
      items,
      ...(action === 'launch' ? { launched, launchError } : {}),
      hint: error
        ? error
        : items.length
          ? ''
          : selection
            ? '当前组件没有可显示的桌面图标；请在组件设置里重新勾选'
            : '没有找到桌面快捷方式；请确认 Ohmydesk Desktop 正在运行',
      latencyMs: Math.round(performance.now() - started),
      updatedAt: Math.floor(Date.now() / 1000),
    };
  },
};
