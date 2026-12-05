# JS 插件协议

正式规范见 [`docs/PLUGIN-SPEC.md`](../../docs/PLUGIN-SPEC.md)，本文是快速上手版。

插件是**同源 ES module**，默认在 `static/js/plugin-worker.js` 的 Web Worker 中执行。插件不操作 DOM，只返回结构化数据，由首页统一渲染。

`tags` 是安装页分区与筛选依据：第一个标签作为主分区，其余标签显示在卡片上。

> 0.5.0 起每个插件还必须提供 `<id>.manifest.json`，声明 `cors`、`apis`、`companion`、`weapi`。未声明的能力会被宿主拒绝；`*` 会在安装时弹高危提示。

```js
export const manifest = {
  schema: 1,
  id: 'example',
  name: '示例插件',
  version: '1.0.0',
  author: 'you',
  tags: ['示例', '入门'],
  cors: ['https://api.example.com'],
  apis: ['http'],
  companion: [],
  weapi: [],
};

export default {
  id: 'example',
  name: '示例插件',

  async run(ctx) {
    return {
      view: 'kv',            // kv | chart | table | list | text | audio | html | raw
      values: [
        { label: '版本', value: ctx.env.language },
      ],
      latencyMs: 1,
      updatedAt: Math.floor(Date.now() / 1000),
    };
  },
};
```

## ctx

| 字段 | 说明 |
| --- | --- |
| `ctx.env.worker` | 是否在 Worker 中执行 |
| `ctx.env.timezone` / `language` / `pageUrl` | 浏览器环境 |
| `ctx.options` | 卡片编辑器里的选项 |
| `await ctx.fetchJson(url, options)` | 统一宿主 HTTP，要求 JSON，受 manifest.cors 限制；传 `cookie` 时需要 `companion: ['http']` |
| `await ctx.fetchText(url, options)` | 统一宿主 HTTP，返回文本，受 manifest.cors 限制；传 `cookie` 时同样走 companion |
| `await ctx.companion.get(op)` | 统一 companion 读接口，受 manifest.companion 限制 |
| `await ctx.companion.post(op, params)` | 统一 companion 动作接口，受 manifest.companion 限制 |
| `await ctx.we.get(key)` | 统一 Wallpaper Engine 数据，受 manifest.weapi 限制 |
| `await ctx.ui.openExternal(url)` | 用系统浏览器打开 http(s)，需 `apis: ['openExternal']`，每分钟最多 10 次 |
| `await ctx.ui.notify(message, level)` | 右上角 Toast，level 为 `ok` / `err`，需 `apis: ['notify']`，每分钟最多 20 条 |
| `await ctx.clipboard.readText()` | 读取剪贴板（最多 100KB），需 `apis: ['clipboard']`；壁纸模式优先走 companion |
| `await ctx.storageEstimate()` | `navigator.storage.estimate()` 结果 |
| `await ctx.storage.get(key, fallback)` | 读取插件存储，按 JSON 解析 |
| `await ctx.storage.set(key, value)` | 写入插件存储，单值上限 100KB |
| `await ctx.storage.remove(key)` | 删除一个插件存储键 |
| `await ctx.storage.keys(prefix)` | 列出插件存储键 |
| `ctx.pickPath(obj, 'a.b.0.c')` | 点路径取值，`#` 取数组/对象长度 |
| `ctx.fmtBytes(n)` | 字节格式化 |
| `ctx.sleep(ms)` | Promise 延时 |

需要登录 Cookie 的接口，先声明 `companion: ['http']`，再在标准请求里传 `cookie`：

```js
const me = await ctx.fetchJson('https://api.example.com/me', {
  cookie: 'session=abc123',
});
```

宿主仍会按 `manifest.cors` 校验域名，然后把请求交给本机 companion；浏览器直连不会携带 Cookie。

## 内置插件

除 GitHub、农历、网易云、npm、汇率、加密货币等条目外，新增 `market.js`：Twelve Data 股票 + Frankfurter 外汇，返回归一化涨跌幅 `view: 'chart'`。

## 返回格式

- `view: 'kv'`：`values: [{ label, value, unit }]`
- `view: 'chart'`：`series: [{ name, values, color }]`、`labels`、`kind: 'area' | 'line' | 'bar'`、`unit`、`max`
- `view: 'table'`：`columns`、`rows`
- `view: 'list'`：`items: [{ title, meta, url }]`
- `view: 'text'`：`text`
- `view: 'audio'`：`tracks: [{ name, artist, url, cover, lrc, tlrc }]`、`list`（是否显示歌单）、`hint`；`lrc` / `tlrc` 可以是 LRC 文本或 CORS 可读的 URL
- `view: 'html'`：`html`，原样插入卡片，只有自己写的插件才用
- 不传 `view` 时按 `values` / `series` / `rows` / `items` / `tracks` / `html` / `text` 自动判断。

## 插件自己的设置项

插件可以声明 `settings`，首页会把它们渲染进「编辑组件」表单，值直接写进 `widget.options`：

```js
export default {
  id: 'music',
  name: '网易云歌单',
  settings: [
    { key: 'playlist', label: '歌单链接 / ID', type: 'text', placeholder: 'https://music.163.com/#/playlist?id=24381616' },
    { key: 'adapter', label: '接口', type: 'select', default: 'meting', options: [{ value: 'meting', label: 'Meting' }] },
    { key: 'list', label: '显示歌单', type: 'switch', default: true },
  ],
  settingsHtml: '<p class="css-hint">需要说明时写在这里</p>',
  async run(ctx) { /* ctx.options.playlist ... */ },
};
```

字段类型和内置组件一致：`text` / `number` / `textarea` / `select` / `switch` / `list` / `shortcuts`。

`shortcuts` 用于选择并排序 companion 枚举出的桌面快捷方式，值是按显示顺序保存的 ID 数组；每个组件实例各自保存，互不影响。改插件地址或脚本内容后，设置面板会重新读取一遍声明。

现成例子：`music.js`，填歌单 ID 就能播；浏览器直连接口要求对方允许 CORS，私密歌单建议用 Go 版。

## 动作按钮

返回里带 `actions`，卡片底部会出现按钮；列表项也可以带：

```js
return {
  view: 'list',
  items: [{ title: '任务 A', id: 'a1', actions: [{ key: 'pause', label: '暂停' }] }],
  actions: [{ key: 'pause_all', label: '全部暂停' }],
};
```

点击后会用 `ctx.options.__action` 和 `ctx.options.__payload` 重新执行 `run(ctx)`，插件自己处理动作并返回新视图：

```js
const action = ctx.options.__action; // 'pause'
const target = ctx.options.__payload?.id;
```

## 插件注册表

设置里的插件目录读取同目录的 `plugins.json`，没有就用内置列表。清单是 **schema 1**：

```json
{
  "schema": 1,
  "name": "wallpaper_mypage 插件注册表",
  "updated": "2026-12-05",
  "plugins": [
    {
      "id": "github",
      "source": "bundled",
      "entry": "./plugins/github.js",
      "manifest": "./plugins/github.manifest.json",
      "name": "GitHub 仓库",
      "description": "…",
      "icon": "⌥",
      "size": "medium",
      "version": "1.0.0",
      "author": "wallpaper_mypage",
      "official": true,
      "engine": "js",
      "permissions": { "cors": ["https://api.github.com"], "apis": ["http"], "companion": [], "weapi": [], "risk": "low" },
      "tags": ["数据与行情", "GitHub"]
    },
    {
      "id": "my-clock",
      "source": "repo",
      "repo": "your-name/wallpaper-plugin-my-clock",
      "ref": "v0.1.0",
      "commit": "0123456789abcdef0123456789abcdef01234567",
      "path": "",
      "entry": "plugin.js",
      "manifest": "plugin.manifest.json",
      "name": "我的时钟",
      "version": "0.1.0",
      "author": "your-name",
      "official": false,
      "permissions": { "cors": [], "apis": [], "companion": [], "weapi": [], "risk": "low" },
      "tags": ["工具"]
    }
  ]
}
```

`source: repo` 会被解析成 jsDelivr 地址：

`https://cdn.jsdelivr.net/gh/<owner>/<repo>@<commit>/<path>/<entry>`

jsDelivr 会给 `.js` 正确的 `application/javascript`，raw.githubusercontent.com 不行（`text/plain`，动态 import 会被浏览器拒绝）。第三方插件必须公开仓库，并固定到 commit，不能写分支。

安装器会按 `pluginId` / `pluginUrl` 识别已安装卡片，写入 `pluginVersion`，并在 URL 后追加 `?v=<version>`；清单版本变高时按钮变成「更新」，不会重复添加卡片。

完整注册表与 PR 规范见 `docs/PLUGIN-REGISTRY.md`。

## 边界

- 浏览器端没有 `subprocess`、`psutil`、系统磁盘、系统进程；这些需要 Go 版或宿主桥接。
- 插件可以发网络请求，只加载你信任的本地插件；不要自动加载远程脚本。
- 插件返回内容会经过现有渲染器转义，但插件仍能读取页面同源资源和发起请求，Worker 不是网络安全边界。
