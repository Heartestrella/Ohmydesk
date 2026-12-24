# 插件协议 · manifest 与安全边界

Ohmydesk 的插件是**同源 ES module**，默认在 `static/js/plugin-worker.js` 的 Web Worker 中执行。插件必须同时提供：

- `<id>.js`：默认导出 `run(ctx)`；
- `<id>.manifest.json`：声明 CORS 域、宿主 API、Native Host 能力和设置项。

官方插件还会在 JS 里 `export const manifest = {...}`，方便单文件分发；运行时以 sidecar JSON 为准，二者不一致时拒绝加载。

## manifest 示例

```json
{
  "schema": 1,
  "id": "github",
  "name": "GitHub 仓库",
  "version": "1.0.0",
  "author": "Ohmydesk",
  "description": "读取 GitHub 公共 API",
  "tags": ["数据与行情", "GitHub"],
  "entry": "./plugins/github.js",
  "cors": ["https://api.github.com"],
  "apis": ["http"],
  "settings": [],
  "settingsHtml": "",
  "risk": "low"
}
```

- `tags`：插件标签，字符串数组，最多 8 个；第一个标签决定安装页的主分区，其余标签用于筛选和展示。每个标签 1–16 个字符，允许中文、字母、数字、空格和 `._+#-`。
- `cors`：允许 `ctx.fetchJson()` 访问的 **origin**，例如 `https://api.github.com`。可以写 `"*"`，但会被标记为高危并在安装时弹窗。
- `apis`：宿主能力，当前支持 `http`、`storage`、`media`、`openExternal`、`clipboard`、`notify`、`*`。其中 `media` 只控制 `view: 'audio'` 是否允许加载外部音视频，不是播放器控制 API；播放/暂停/切歌请用 Native Host 媒体接口。
- `nativeHost`：**历史字段名**，现在表示 Native Host 能力声明，不是外部伴生进程。需要 `sysinfo`、`shortcuts`、`launch`、`lyrics`、`media`、`convert` 等宿主操作时，在数组里声明实际用到的 op。
- 旧版桌面属性快照字段已移除，需要媒体信息时使用 `ctx.nativeHost.get('media')`。
- `settings` / `settingsHtml`：插件设置面板的声明。首页不再为了读设置而 import 插件代码。
- `risk`：构建时由权限计算，安装器也会重新计算；不要手写 `low` 规避检查。

未声明能力的调用会直接失败，错误形如：

```text
CORS 拒绝：manifest.cors 未声明 https://example.com
插件未在 manifest 声明 API：storage
插件未在 manifest 声明 Native Host：sysinfo
插件未在 manifest 声明 Native Host：media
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
await ctx.nativeHost.get('sysinfo');                     // Native Host：系统信息
await ctx.nativeHost.post('convert', { body: {...} });   // Native Host：转码
await ctx.api.call('nativeHost.call', { op: 'media' });  // 等价底层调用
```

宿主侧 `PluginHostApi.dispatch(manifest, method, params)` 统一做权限检查、CORS 校验、响应大小限制、重定向后再次校验和凭据清理。插件拿不到 Native Host 的原始 token。

`ctx.nativeHost` 是历史命名，但仍然是当前 Native Host 的调用入口；它不会启动任何外部进程，也不会访问 localhost 端口。

### 可用 Native Host op

| op | 路径 | 用途 |
| --- | --- | --- |
| `health` | `/health` | 宿主健康状态 |
| `sysinfo` | `/sysinfo` | CPU、内存、磁盘、开机时长 |
| `shortcuts` | `/shortcuts` | 桌面快捷方式、文件夹和文件 |
| `launch` | `/launch` | 启动已登记条目 |
| `lyrics` | `/lyrics` | 歌词匹配 |
| `media` | `/media` | 播放、暂停、切歌 |
| `clipboard` | `/clipboard` | 读取剪贴板 |
| `open-url` | `/open-url` | 系统浏览器打开链接 |
| `convert` | `/convert` | 上传文件转码 |
| `convert-status` | `/convert/status` | 转码进度 |
| `convert-file` | `/convert/file` | 转码结果下载 |
| `media-file` | `/media-file` | 本地媒体流式读取 |

新增强的边界：

- `fetchJson` / `fetchText` 共用同一套 CORS、5MB 上限、GET/POST 限制和重定向复检；`fetchText` 不自动解析 JSON。
- `ui.notify` 只接受 240 字符以内的文本，按插件每分钟最多 20 条，避免刷屏；`level` 只支持 `ok` / `err`。
- `clipboard` 目前只提供 `readText()`，返回最多 100KB；不提供静默写剪贴板，避免插件覆盖用户内容。
- `ui.openExternal` 只允许 http(s)，按插件每分钟最多 10 次。

## Python sidecar（T2 可信扩展）

标准 API 覆盖不到的设备、文件和本地命令，可以交给插件自带的 Python 脚本。宿主内置一份
embeddable Python 3.12（win-x64），按需为每个插件拉起独立进程，插件脚本通过 stdin/stdout
的私有协议收发 JSON，不占端口、不经过 HTTP。

```json
{
  "id": "peripheral-battery",
  "sidecar": { "entry": "sidecar/main.py", "timeoutMs": 15000 }
}
```

```js
const data = await ctx.sidecar.call('battery.scan', { includeSystem: true });
```

```python
# sidecar/main.py
from sidecar_rt import serve

def scan(ctx, params):
    return {"devices": [{"name": "鼠标", "percent": 62, "kind": "ble"}]}

serve({"battery.scan": scan})
```

协议：4 字节小端长度前缀 + UTF-8 JSON（JSON-RPC 2.0 子集）。宿主先发 `init`
（`pluginId` / `dataDir` / `tmpDir` / `trust`），之后每次 `ctx.sidecar.call(method, params)`
就是一帧请求；插件用 `serve({...})` 注册方法即可，`stdout` 被协议独占，`print` 自动转到 stderr。

约束与边界：

- **sidecar 不是沙箱**：脚本以当前用户身份运行，能读写文件、调用任意系统接口；manifest 声明
  `sidecar` 一律判定为 `high` 风险，安装/启用时必须让用户看到「外部脚本」警告。
- sidecar 插件必须是**目录形式**：官方内置位于 `static/plugins/<id>/`；外部 `source: repo`
  插件在安装/更新时由宿主把固定 tag 的插件目录落到 `%LOCALAPPDATA%\OhmydeskDesktop\plugin-cache\<id>/`。
  入口必须是插件目录内的 `.py`，越界路径、符号链接、绝对路径和 `/` 开头的路径全部拒绝；
  目录里堆着别人的 manifest 也会拒绝。
- 进程由 Job Object 兜底（宿主退出即整棵进程树结束），单次调用超时立即强杀并回收会话，
  下一次调用重新拉起；连续 5 分钟无调用自动退出。
- 每个插件同一时刻只有一个请求在飞，避免插件自己把协议写乱；响应帧上限 8MB。
- 插件数据目录是 `%LOCALAPPDATA%\OhmydeskDesktop\plugin-data\<pluginId>`，`tmp` 子目录用于临时文件。
- embeddable 发行版没有 pip。纯 Python 依赖放插件自己的 `sidecar/vendor/` 并插入 `sys.path`；
  需要编译扩展的包请改走宿主 API，或随插件附带已编译的 `.pyd`。
- 宿主只保证「进程隔离 + 路径校验 + 超时回收」，不承诺防住恶意脚本；第三方插件仍然靠代码审查，
  这也是它只能作为 T2 可信扩展、不能替代标准 API 的原因。

### 带 Cookie 的请求

浏览器直连仍然不允许插件携带 Cookie。需要登录态时，插件在 manifest 声明 `nativeHost: ["http"]`，并通过标准 `fetchJson` / `fetchText` 传 `cookie`：

```js
const data = await ctx.fetchJson('https://api.example.com/me', {
  cookie: 'session=abc123',
  timeout: 12000,
});
```

- 宿主先按 `manifest.cors` 校验目标 origin，再把请求交给 Native Host 的 `/http`；
- Cookie 只支持字符串、数组或对象（对象会拼成 `k=v; k2=v2`），最长 16KB，不能包含换行；
- Native Host 只代理 GET/POST，不跟随重定向，响应上限 5MB，请求超时上限 30 秒；
- 目标为 localhost / 局域网地址时必须显式设置 `allowLocalNetwork: true`；即使直接调用 `ctx.nativeHost.post('http', { body: { allowLocalNetwork: true } })`，宿主也会按 manifest 的 `allowLocalNetwork` 强制覆盖，不能由插件自报提权；
- Cookie 不会写入浏览器 Cookie 罐，也不会放进 URL query 或日志；插件需要持久化时自行用 `ctx.storage` 保存；
- 未声明 `nativeHost: ["http"]` 会直接报 `插件未在 manifest 声明 nativeHost：http`。

## 标准视图

宿主目前支持 `kv`、`chart`、`table`、`list`、`text`、`raw`、`audio`、`html`、`upload`。

### upload

```js
return {
  view: 'upload',
  upload: {
    nativeHost: 'convert',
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

`upload` 视图由宿主统一渲染拖拽区、文件选择、格式下拉、上传进度和下载按钮。插件仍然在 Worker 里执行，只负责返回描述和默认值；宿主负责 `FormData` 上传、状态轮询和凭据注入。文件字段固定为 `file`，同时提交 `format`、`crf`、`gpu` 三个字段，兼容 Native Host 的 `/convert`。`nativeHost` 与三个路径只能取宿主固定端点表中的组合（目前仅有 `convert` ↔ `/convert`、`/convert/status`、`/convert/file`），自定义路径会被拒绝，避免插件借用宿主同源请求访问 `/app/exit` 等未授权接口。

历史 `view: 'converter'` 仍会被宿主兼容为 `upload`，但新插件不应再返回该私有视图。

### list

`list` 视图支持图标网格，用于桌面应用、书签等列表：

```js
return {
  view: 'list',
  layout: 'grid',
  items: [{
    id: 'vscode',
    title: 'Visual Studio Code',
    meta: 'C:\\Program Files\\...',
    icon: 'data:image/png;base64,...',
    action: { key: 'launch', label: '双击打开', activate: 'double' },
  }],
};
```

单项 `action` / `actions` 都会以 `ctx.options.__action` 和 `ctx.options.__payload.id` 重新执行插件；图标网格里的整块 tile 是按钮。`action.activate: 'double'` 表示双击才触发，适配桌面图标习惯；省略时单击触发。宿主拦截 `javascript:`、SVG 和脚本型图标 URL，远端图标还必须通过 `manifest.cors` 与 `allowLocalNetwork` 校验（未声明的外链会被丢弃，避免 `<img>` 绕过网络权限），页面仍由 `style.css` 统一控制尺寸。

## 参考实现：歌词插件

`static/plugins/lyrics.js` 是“先调 Native Host，再自行降级”的最小样例：

```js
const data = await ctx.nativeHost.get('lyrics', {
  query: { resolve: '1', title, artist, duration: String(duration), providers },
});
```

- manifest 只声明 `nativeHost: ["lyrics"]` 与 `cors: ["https://lrclib.net"]`，没有 `*`；
- Native Host 不可用时 `ctx.nativeHost.get` 会抛错，插件捕获后回退到 `ctx.fetchJson` 直连 LRCLIB，页面无需知道当前是哪种模式；
- 返回 `view: "html"` 用于卡片展示，同时保留结构化 `lines` / `lrc` / `source` 供媒体条和歌词卡消费。

## 运行时不变量

- 插件只在 Worker 执行；**主线程回退已关闭**。
- Worker 在 import 插件前禁用 `fetch`、`XMLHttpRequest`、`WebSocket`、`EventSource`、嵌套 `Worker`、`caches` 等直连网络能力；同时禁用 `WebAssembly`、`eval`、`Function`，以及 `navigator.usb` / `hid` / `serial` / `bluetooth` / `gpu` 等设备命名空间。需要外设能力时必须走宿主声明，而不是直接访问浏览器设备 API。
- 插件存储按 `manifest.id` 隔离，不能读取其他插件的键。
- 插件拿不到 Native Host token、内部地址等宿主凭据。
- `view: 'audio'` 需要 `apis: ['media']`，否则宿主拒绝加载外部音视频。
- `view: 'html'` 输出会经过标签/属性清洗；`settingsHtml` 也会清洗，禁止脚本、iframe、内联事件，以及 `url()` / `image-set()` / CSS 转义等内联样式外链方式。
- 远程插件必须 HTTPS；远程 manifest 必须与插件同源。
- 插件 HTTP 只允许 GET/POST；浏览器直连禁止携带 Cookie，需要 Cookie 时必须声明 `nativeHost: ["http"]`，由 Native Host 代发；远程 HTTP 会被拦截；默认禁止 localhost / 局域网，除非 manifest 显式 `allowLocalNetwork: true`。私网判断覆盖 IPv4 回环/私网/CGNAT/0.0.0.0/8 以及 IPv6 ULA、link-local、IPv4-mapped、NAT64 等地址；即使允许局域网或声明 `cors: ["self"]`，插件通用 HTTP 也不能访问页面同源的 Native Host 内部接口（如 `/config`、`/settings`、`/plugins/*`、`/media-file`、`/convert`）。
- `cors: ["*"]`、`apis: ["*"]`、`nativeHost: ["*"]` 都会在安装/更新时显示高危弹窗，必须二次确认。
- `sidecar` 声明的脚本不在 Worker 里，也不受上面的断网限制；它和宿主同权限，只能靠 manifest 审查和用户确认兜底。带凭证安装时，解压目录必须与凭证文件清单完全一致，任何未签名额外文件都会被拒绝落盘；已落盘缓存启动前也会复核文件清单。

## 安装器行为

`static/plugins/plugins.json` 是唯一注册表。内置插件用 `source: bundled` + 相对 `entry/manifest`；第三方插件用 `source: repo` 只登记 `repo`（可选 `entry/manifest/path`），版本、权限、tags 都从插件仓库最新稳定 tag 的 manifest 读取。首次收录由主仓库 CI 审查；后续发版只需要在插件仓库打新 tag，不再修改注册表。

安装/更新时：

1. 读取并校验 manifest；
2. 校验 `id`、`version`、`cors`、`apis`、`nativeHost`；声明 `sidecar` 时按高危处理并校验入口路径；
3. 有 `*`、`sidecar` 或高危权限时弹窗列出具体风险；
4. 自动探测插件目录的 `README.md`（内置单文件插件为 `static/plugins/<id>/README.md`）；
   存在时在确认框内安全渲染 Markdown（原始 HTML 转义并清洗），不存在则不显示说明区；
5. `source: repo` 且声明 `sidecar` 的插件，宿主按固定 tag 下载仓库压缩包，校验 manifest.id 与
   sidecar 入口后解压到 `plugin-cache/<id>/`；下载或校验失败时中止安装/更新；
6. 安装后把 `manifestUrl` 和稳定的 `pluginId` 写入组件选项；
7. Native Host 把安装状态写入本机插件注册表，设置页通过 `/plugins/*` 读取、启停和删除。

插件状态以页面配置和 Native Host 注册表为准；页面同步不会覆盖宿主侧的启用/禁用状态。

## 已知边界

- Worker 断网是运行时硬化，不是浏览器级沙箱。`static/index.html` 通过 CSP meta 限制脚本源（`script-src 'self' 'unsafe-inline' blob:; object-src 'none'; base-uri 'none'`）；`app.js` 先 `fetch` `plugin-worker.js` 再用 Blob URL 创建 module worker，让 Worker 继承页面 CSP，并把插件入口脚本也先由页面 `fetch` 成源码后以 Blob module 交给 Worker，因此 `import('data:...')`、外部 URL 与 `https://cdn.jsdelivr.net` 动态导入都会被拦截。注意 Chromium 中直接用同源 URL 创建 Worker 不会继承页面 meta CSP，必须保留 Blob URL 这一层，或改为给 Worker 脚本响应头配置 CSP。插件入口脚本按单文件 ES module 加载；依赖相对路径子模块导入的插件不在支持范围内。
- `settingsHtml` 仍允许原生 `input/select/button`，新增渲染路径时必须重新检查清洗规则。
- 插件返回的列表链接可以打开外部网址；如果来源不可信，仍建议在安装前审查。
- 桌面覆盖层不是安全边界；不要给插件直接暴露文件系统路径或宿主 token。

## 生成与检查

```bash
node scripts/gen-plugin-manifests.mjs   # 生成 sidecar + export const manifest + plugins.json permissions
node scripts/check-plugins.mjs          # 内置插件与注册表静态审查
node scripts/test-plugins.mjs           # 内置插件契约和运行时冒烟
node scripts/plugin-security-scan.mjs   # 单个外部插件的后门 / 危险 API 扫描
node scripts/plugin-contract-test.mjs   # 单个外部插件的禁网契约测试
node scripts/test-plugin-sidecar.mjs   # sidecar manifest 校验 + 外设电量插件回归
node scripts/test-registry-runtime.mjs  # 无头浏览器验证 plugins.json 解析
```

`plugins.json` 的 PR 门禁与外部仓库审查见 [PLUGIN-REGISTRY.md](PLUGIN-REGISTRY.md)。

新增能力时必须同时更新：

- `static/js/plugin-security.js` 的允许列表与清洗规则；
- `scripts/check-plugins.mjs` 的允许列表；
- `scripts/plugin-security-scan.mjs` 的扫描规则；
- 本文档。
