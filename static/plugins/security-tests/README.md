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
| `perm-denied` | 不声明任何权限时，http/storage/clipboard/notify/openExternal/companion/weapi 全部在副作用前拒绝 |
| `cors-boundary` | 未声明域、远程 HTTP、未声明本机端口、URL 账号密码、重定向、5MB 上限、超时、Cookie companion 要求、PUT 拒绝、Cookie 请求头剥离 |
| `storage-writer` / `storage-reader` | 同名键在不同 manifest.id 命名空间下不可互读 |
| `html-sanitize` | script/iframe/SVG/img/onerror/onclick/javascript:/url() 被清洗，安全 strong/a 保留 |
| `worker-lock` | fetch/XHR/WebSocket/Worker/存储等直连能力被封锁；枚举残余能力 |
| `manifest-spoof` | 源码 `export const manifest` 声明 `*` 不能给 sidecar manifest 提权 |

## 当前结果

最近一次真实 Edge headless 运行：

```text
通过 7 组
Worker 能力枚举: 44 项通过，2 个 GAP
```

剩余 GAP：

- `import('data:text/javascript,...')` 可用
- `import('http://127.0.0.1:17891/module.js')` 可用

这是 `docs/PLUGIN-SPEC.md` 已记录的边界：`import()` 的代码加载不走 `PluginHostApi`，因此不受 manifest.cors / apis 约束。没有 CSP 时，插件可以用 import URL 夹带数据外传，或加载远程模块。

加 `--csp` 会用测试服务器的 CSP 头验证同一套插件：

```powershell
node scripts/test-plugin-security-boundaries.mjs --csp
```

结果：

```text
Worker 能力枚举: 46 项通过
GAP: 0
```

测试用 CSP：

```text
script-src 'self' 'unsafe-inline' blob: https://cdn.jsdelivr.net; object-src 'none'; base-uri 'none'
```

它封掉 data:/任意 http(s) 动态 import，同时保留 jsDelivr 远程插件。生产环境是否采用要看远程插件策略；如果彻底禁用远程插件，可以把 `https://cdn.jsdelivr.net` 也去掉。

已在本分支 `static/js/plugin-worker.js` 的 `lockNetwork()` 里补封：

- `navigator.usb` / `hid` / `serial` / `bluetooth` / `gpu`
- `WebAssembly` / `eval` / `Function`

修复后，`navigator.usb.getDevices()`、`navigator.hid.getDevices()`、`navigator.serial.getPorts()`、`navigator.gpu.requestAdapter()` 都不再可见。

## 生产接入建议

`import()` 需要 CSP 或架构层面的限制，单靠 Worker 内的全局覆盖挡不住。已验证 CSP 头能封住 data:/任意 http(s) 动态 import；剩下三个选择：

1. 给 `index.html` 加 CSP，保留 `https://cdn.jsdelivr.net` 作为远程插件源；
2. 彻底禁用远程插件，CSP 不收任何远程源；
3. 第三方插件迁到 T2 Python sidecar / 独立进程，用进程边界而不是浏览器同源边界隔离。
