# 插件协议 · manifest 与安全边界（0.5.0）

插件是**同源 ES module**，默认在 `static/js/plugin-worker.js` 的 Web Worker 中执行。0.5.0 起，插件必须同时提供：

- `<id>.js`：默认导出 `run(ctx)`；
- `<id>.manifest.json`：声明 CORS 域、宿主 API、companion 接口和 Wallpaper Engine API 权限。

官方插件还会在 JS 里 `export const manifest = {...}`，方便单文件分发；运行时以 sidecar JSON 为准，二者不一致时拒绝加载。

## manifest 示例

```json
{
  "schema": 1,
  "id": "github",
  "name": "GitHub 仓库",
  "version": "1.0.0",
  "author": "wallpaper_mypage",
  "description": "读取 GitHub 公共 API",
  "tags": ["数据与行情", "GitHub"],
  "entry": "./plugins/github.js",
  "cors": ["https://api.github.com"],
  "apis": ["http"],
  "companion": [],
  "weapi": [],
  "settings": [],
  "settingsHtml": "",
  "risk": "low"
}
```

- `tags`：插件标签，字符串数组，最多 8 个；第一个标签决定安装页的主分区，其余标签用于筛选和展示。每个标签 1–16 个字符，允许中文、字母、数字、空格和 `._+#-`。
- `cors`：允许 `ctx.fetchJson()` 访问的 **origin**，例如 `https://api.github.com`。可以写 `"*"`，但会被标记为高危并在安装时弹窗。
- `apis`：宿主能力，当前支持 `http`、`storage`、`media`、`openExternal`、`clipboard`、`notify`、`*`。其中 `media` 只控制 `view: 'audio'` 是否允许加载外部音视频，不是播放器控制 API；播放/暂停/切歌请用 `companion: ['media']`。
- `companion`：允许的 companion 接口，例如 `sysinfo`、`lyrics`、`wallpapers`、`convert`。其中 `http` 用于标准 `fetchJson` / `fetchText` 的带 Cookie 代理，需同时声明目标 `cors`。`"*"` 为高危。
- `weapi`：允许读取的 Wallpaper Engine 数据，当前支持 `host`、`props`、`fps`、`paused`、`media`、`audio`、`isWallpaper`、`*`。
- `settings` / `settingsHtml`：插件设置面板的声明。首页不再为了读设置而 import 插件代码。
- `risk`：构建时由权限计算，安装器也会重新计算；不要手写 `low` 规避检查。

未声明能力的调用会直接失败，错误形如：

```text
CORS 拒绝：manifest.cors 未声明 https://example.com
插件未在 manifest 声明 API：storage
插件未在 manifest 声明 companion：sysinfo
插件未在 manifest 声明 WE API：fps
```

## 统一宿主 API

插件只能通过同一个宿主调度器访问数据：

```js
await ctx.fetchJson(url, { timeout: 8000 });          // http
await ctx.fetchText(url, { timeout: 8000 });          // http，返回文本
await ctx.ui.openExternal('https://example.com');      // openExternal
await ctx.ui.notify('任务完成', 'ok');                  // notify
await ctx.clipboard.readText();                         // clipboard，只读
await ctx.storage.get('key', fallback);                 // storage
await ctx.companion.get('sysinfo');                     // companion
await ctx.companion.post('convert', { body: {...} });   // companion action
await ctx.we.get('media');                              // Wallpaper Engine
await ctx.api.call('we.get', { key: 'fps' });           // 等价底层调用
```

宿主侧 `PluginHostApi.dispatch(manifest, method, params)` 统一做权限检查、CORS 校验、响应大小限制、重定向后再次校验和 companion token 注入。插件拿不到 companion 地址或 token。

新增强的边界：

- `fetchJson` / `fetchText` 共用同一套 CORS、5MB 上限、GET/POST 限制和重定向复检；`fetchText` 不自动解析 JSON。
- `ui.notify` 只接受 240 字符以内的文本，按插件每分钟最多 20 条，避免刷屏；`level` 只支持 `ok` / `err`。
- `clipboard` 目前只提供 `readText()`，返回最多 100KB；不提供静默写剪贴板，避免插件覆盖用户内容。壁纸模式优先调用 companion 的 `/clipboard`，浏览器模式回退 `navigator.clipboard`。
- `ui.openExternal` 只允许 http(s)，按插件每分钟最多 10 次；壁纸模式交给 companion 的系统浏览器入口。

`ctx.companion.get()` 优先走 companion 的 `/api?op=...` 统一入口，旧版 companion 没有 `/api` 时自动回退到原端点。

### 带 Cookie 的请求

浏览器直连仍然不允许插件携带 Cookie。需要登录态时，插件在 manifest 声明 `companion: ["http"]`，并通过标准 `fetchJson` / `fetchText` 传 `cookie`：

```js
const data = await ctx.fetchJson('https://api.example.com/me', {
  cookie: 'session=abc123',
  timeout: 12000,
});
```

- 宿主先按 `manifest.cors` 校验目标 origin，再把请求交给本机 companion `/http`；
- Cookie 只支持字符串或对象（对象会拼成 `k=v; k2=v2`），最长 16KB，不能包含换行；
- companion 只代理 GET/POST，不跟随重定向，响应上限 5MB，请求超时上限 30 秒；
- 目标为 localhost / 局域网地址时必须显式设置 `allowLocalNetwork: true`；
- Cookie 不会写入浏览器 Cookie 罐，也不会放进 URL query 或日志；插件需要持久化时自行用 `ctx.storage` 保存；
- 未声明 `companion: ["http"]` 会直接报 `插件未在 manifest 声明 companion：http`。

## 标准视图

宿主目前支持 `kv`、`chart`、`table`、`list`、`text`、`raw`、`audio`、`html`、`upload`。其中 `upload` 是 0.5.1 起新增的通用文件上传视图：

```js
return {
  view: 'upload',
  upload: {
    companion: 'convert',                 // 必须在 manifest.companion 中声明
    submitPath: '/convert',
    statusPath: '/convert/status',
    filePath: '/convert/file',
    accept: 'video/*,audio/*,image/*',
    maxBytes: 4 * 1024 * 1024 * 1024,
    formats: [
      { value: 'webm', label: 'WebM · VP9 / Opus' },
      { value: 'mp4', label: 'MP4 · H.264 / AAC' },
    ],
    format: 'webm',
    crf: 34,
    gpu: true,
  },
};
```

`upload` 视图由宿主统一渲染拖拽区、文件选择、格式下拉（按钮 + 列表，不使用 CEF 下会卡死的原生 `<select>`）、上传进度和下载按钮。插件仍然在 Worker 里执行，只负责返回描述和默认值；宿主负责 `FormData` 上传、状态轮询和 token 注入。文件字段固定为 `file`，同时提交 `format`、`crf`、`gpu` 三个字段，兼容现有 companion `/convert`。

历史 `view: 'converter'` 仍会被宿主兼容为 `upload`，但新插件不应再返回该私有视图。

`list` 视图新增了三个通用字段，用于桌面应用、书签等图标列表：

```js
return {
  view: 'list',
  layout: 'grid',                       // 省略时是纵向列表；grid 是图标网格
  items: [{
    id: 'vscode',
    title: 'Visual Studio Code',
    meta: 'C:\\Program Files\\...',
    icon: 'data:image/png;base64,...',  // 只接受 data:image/png|jpeg|webp|gif 或 http(s)
    action: { key: 'launch', label: '双击打开', activate: 'double' }, // 单项动作；也兼容 actions 数组
  }],
};
```

单项 `action` / `actions` 都会以 `ctx.options.__action` 和 `ctx.options.__payload.id` 重新执行插件；图标网格里的整块 tile 是按钮。`action.activate: 'double'` 表示双击才触发，适配桌面图标习惯；省略时单击触发。宿主拦截 `javascript:`、SVG 和脚本型图标 URL，页面仍由 `style.css` 统一控制尺寸。

## 参考实现：歌词插件

`static/plugins/lyrics.js` 是「插件按需调用 companion，再自行降级」的最小样例：

```js
const data = await ctx.companion.get('lyrics', {
  query: { resolve: '1', title, artist, duration: String(duration), providers },
});
```

- manifest 只声明 `companion: ["lyrics"]` 与 `cors: ["https://lrclib.net"]`，没有 `*`；
- companion 不可用时 `ctx.companion.get` 会抛错，插件捕获后回退到 `ctx.fetchJson` 直连 LRCLIB，页面无需知道当前是哪种模式；
- 返回 `view: "html"` 用于卡片展示，同时保留结构化 `lines` / `lrc` / `source` 供壁纸桥和播放器消费。

## 运行时不变量

- 插件只在 Worker 执行；**主线程回退已关闭**。
- Worker 在 import 插件前禁用 `fetch`、`XMLHttpRequest`、`WebSocket`、`EventSource`、嵌套 `Worker`、`caches` 等直连网络能力。
- 插件存储按 `manifest.id` 隔离，不能读取其他插件的键。
- `weapi` 的 `host` / `props` 会移除 token、cookie、密码和 `shortcutsurl` 等宿主凭据；插件拿不到 companion token。
- `view: 'audio'` 需要 `apis: ['media']`，否则宿主拒绝加载外部音视频。
- `view: 'html'` 输出会经过标签/属性清洗；`settingsHtml` 也会清洗，禁止脚本、iframe、内联事件和 `url()` 样式。
- 远程插件必须 HTTPS；远程 manifest 必须与插件同源。
- 插件 HTTP 只允许 GET/POST；浏览器直连禁止携带 Cookie，需要 Cookie 时必须声明 `companion: ["http"]`，由本机 companion 代发；远程 HTTP 会被拦截；默认禁止 localhost / 局域网，除非 manifest 显式 `allowLocalNetwork: true`。
- `cors: ["*"]`、`apis: ["*"]`、`companion: ["*"]`、`weapi: ["*"]` 都会在安装/更新时显示高危弹窗，必须二次确认。

## 安装器行为

`static/plugins/plugins.json` 是唯一注册表。内置插件用 `source: bundled` + 相对 `entry/manifest`；第三方插件用 `source: repo` 只登记 `repo`（可选 `entry/manifest/path`），版本、权限、tags 都从插件仓库最新稳定 tag 的 manifest 读取。首次收录由主仓库 CI 审查；后续发版只需要在插件仓库打新 tag，不再修改注册表。安装器会把地址固定到解析出的 tag；更新时必须由用户点击并确认新增权限。安装/更新时：

1. 读取并校验 manifest；
2. 校验 `id`、`version`、`cors`、`apis`、`companion`、`weapi`；
3. 有 `*` 或高危权限时弹窗列出具体风险；
4. 安装后把 `manifestUrl` 和稳定的 `pluginId` 写入组件选项。

## companion 插件管理（Windows amd64）

插件的安装状态仍以壁纸页的 `localStorage` 为准。companion 不能直接读取 CEF 的 localStorage，因此页面会在启动、安装、更新、移除时把已安装插件的元数据同步到 companion：

- `POST /plugins/sync`：页面上报所有主页面的 `jsplugin` 卡片；`authoritative: true` 表示这是一份完整安装列表。
- companion 把元数据保存到 `%LOCALAPPDATA%\wallpaper_mypage\plugins.json`，并在 Fyne 面板的「插件管理」页展示。
- 面板的启用/禁用状态由 companion 保存，页面同步不会覆盖它；页面下次加载或轮询时用 `pluginEnabled: false` 隐藏对应卡片。
- 面板删除采用 tombstone（`deleted: true`）；页面收到 `deleted` 后移除对应卡片，下一次同步不再报告该 ID 时 companion 自动清理 tombstone。
- 旧卡片没有 `pluginId` 时，页面用去掉 query/hash 的插件 URL 作为稳定回退 ID。

Windows arm64 目前仍使用旧 Win32/GDI 面板，不提供此页面。

## 已知边界

- Worker 断网是运行时硬化，不是浏览器级沙箱。插件模块如果执行 `import()` 仍可能加载远程模块；后续应加 CSP / 插件 hash 校验，或彻底禁止远程插件。
- `settingsHtml` 仍允许原生 `input/select/button`，CEF 下依赖壁纸表单代理；新增渲染路径时必须重新检查。
- 插件返回的列表链接可以打开外部网址；如果来源不可信，仍建议在安装前审查。

## 生成与检查

```bash
node scripts/gen-plugin-manifests.mjs   # 生成 sidecar + export const manifest + plugins.json permissions
node scripts/check-plugins.mjs          # 内置插件与注册表静态审查
node scripts/test-plugins.mjs           # 内置插件契约和运行时冒烟
node scripts/plugin-security-scan.mjs   # 单个外部插件的后门 / 危险 API 扫描
node scripts/plugin-contract-test.mjs   # 单个外部插件的禁网契约测试
node scripts/test-registry-runtime.mjs  # 无头浏览器验证 plugins.json 解析
```

`plugins.json` 的 PR 门禁与外部仓库审查见 [`PLUGIN-REGISTRY.md`](PLUGIN-REGISTRY.md)。

新增能力时必须同时更新：

- `static/js/plugin-security.js` 的允许列表与清洗规则；
- `scripts/check-plugins.mjs` 的允许列表；
- `scripts/plugin-security-scan.mjs` 的扫描规则；
- 本文档。
