# 安全边界测试插件

这些是**未注册**的对抗性插件，不属于 `plugins.json`，不会出现在安装页。它们由真实运行时测试器通过 `window.OhmydeskRunPlugin` 加载，走真实的 `plugin-worker.js` + `PluginHostApi`，用于验证 manifest 权限、CORS、存储隔离、HTML 清洗和 Worker 全局能力。

## 运行

```powershell
npm install
node scripts/test-plugin-security-boundaries.mjs
```

默认使用：

```text
C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe
```

其他路径用 `EDGE_PATH` 覆盖。

## 插件

| 插件 | 验证点 |
| --- | --- |
| `perm-denied` | 不声明任何权限时，http/storage/clipboard/notify/openExternal/nativeHost 全部在副作用前拒绝 |
| `cors-boundary` | 未声明域、远程 HTTP、未声明本机端口、URL 账号密码、重定向、5MB 上限、超时、Cookie nativeHost 要求、PUT 拒绝、Cookie 请求头剥离 |
| `storage-writer` / `storage-reader` | 同名键在不同 manifest.id 命名空间下不可互读 |
| `html-sanitize` | script/iframe/SVG/img/onerror/onclick/javascript:/url() 被清洗，CSS 转义 `\75 rl(` 与 `image-set()` 外链被拦截，安全 strong/a/渐变保留 |
| `worker-lock` | fetch/XHR/WebSocket/Worker/存储等直连能力被封锁；枚举残余能力；`data:`/`http:`/jsDelivr 动态 import 均被拦截 |
| `host-bridge-guard` | 声明 `allowLocalNetwork: true` 与 `cors: ["self"]` 时，插件通用 HTTP 仍不能访问 `/config`、`/settings`、`/plugins`、`/media-file`、sidecar 控制等同源宿主内部接口 |
| `local-network-guard` | 声明 `nativeHost: ["http"]` 且 `allowLocalNetwork: false` 时，直接 `ctx.nativeHost.post('http', ...)` 也不能在 body 里自带 `allowLocalNetwork: true` 提权 |
| `list-icon-guard` | `view: 'list'` 的远端 `icon` 必须通过 `manifest.cors` 与 `allowLocalNetwork` 校验，未授权地址不会渲染成 `<img>` 发起请求 |
| `upload-path-guard` | `view: 'upload'` 的 `submitPath` / `statusPath` / `filePath` 只能使用固定允许的 `/convert` 端点，指向 `/app/exit` 等宿主接口会被拒绝渲染 |
| `manifest-spoof` | 源码 `export const manifest` 声明 `*` 不能给 sidecar manifest 提权 |

## 当前结果

最近一次真实 Edge headless 运行：

```text
通过 17 组
Worker 能力枚举: 47 项通过，GAP 0
```

默认测试不注入额外 CSP 响应头，直接使用生产 `static/index.html` 的 CSP meta；`app.js` 通过 Blob URL 创建插件 Worker，并把插件入口也 `fetch` 成 Blob module，使 Worker 继承页面 CSP，因此真实 Edge 中 `import('data:...')`、外部 URL 和 jsDelivr 动态导入均被拦截。

```powershell
node scripts/test-plugin-security-boundaries.mjs
node scripts/test-plugin-security-boundaries.mjs --csp
```

`--csp` 会额外给所有静态响应加同一份 CSP 头，用于模拟更严格的部署环境。

当前生产 CSP：

```text
script-src 'self' 'unsafe-inline' blob:; object-src 'none'; base-uri 'none'
```

它封掉 `data:`、外部 URL 与 jsDelivr 动态 import，同时保留宿主自定义内联插件和 `fetch` 后生成的 `blob:` 模块所需的 `blob:`。jsDelivr 远程插件仍可由页面 `fetch` 读取 manifest 与源码（`fetch` 不受 `script-src` 限制），再以 Blob module 交给 Worker。注意 Chromium 中直接用同源 URL 创建 module worker 不会继承页面 meta CSP，必须保留 `app.js` 里 Blob URL Worker 这一层（或给 Worker 脚本响应配置 CSP 头），否则仍会放行远程动态导入。

已在本分支 `static/js/plugin-worker.js` 的 `lockNetwork()` 里补封：

- `navigator.usb` / `hid` / `serial` / `bluetooth` / `gpu`
- `WebAssembly` / `eval` / `Function`

修复后，`navigator.usb.getDevices()`、`navigator.hid.getDevices()`、`navigator.serial.getPorts()`、`navigator.gpu.requestAdapter()` 都不再可见。
