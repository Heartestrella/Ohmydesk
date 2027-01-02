# Ohmydesk 架构

本文描述 Ohmydesk 桌面端的真实运行结构。目标是让开发者知道一个请求、一个窗口和一份配置分别落在哪一层，而不是把所有问题都塞进前端。

## 1. 总览

```text
Windows 桌面
├─ 桌面宿主
│  ├─ 桌面覆盖层（DesktopBottom / Desktop / Floating）
│  │  └─ WebView2 页面（static/）
│  │     ├─ 页面壳、卡片、布局
│  │     ├─ 插件 Worker
│  │     └─ native-bridge.js
│  │        └─ WebView2 host object
│  │           └─ NativeHostService（同进程 TestServer）
│  │              ├─ 快捷方式 / 启动
│  │              ├─ SMTC 媒体
│  │              ├─ 歌词
│  │              ├─ 系统信息 / 剪贴板
│  │              ├─ 插件注册表与安装
│  │              ├─ 本地媒体与转码
│  │              └─ 配置读写
│  └─ ControlPanelWindow（同进程 WebView2）
│     └─ index.html#edit + 同一座 host object 桥
```

四个关键约束：

1. **不监听 localhost 端口**。页面通过 WebView2 虚拟主机加载，API 通过 host object 进入主进程内的 TestServer。
2. **设置不另起进程**。设置窗口是宿主进程里的第二个 WebView2，直接走同一座 host object 桥。
3. **静态资源和二进制资源分开走**。HTML/JS/CSS 走虚拟主机；封面、图标、视频等二进制走 `WebResourceRequested`。
4. **插件不能直接碰系统**。插件只在 Worker 中执行，所有文件和系统能力都通过宿主 API。

## 2. 进程与窗口

### 2.1 宿主进程

桌面宿主是单实例 WPF 进程，启动时依次完成：

1. 获取单实例互斥量；已有实例时通过 `Local\Ohmydesk.Desktop.ShowSettings` 事件让第一个实例打开设置，自己退出。
2. 创建并启动 `NativeHostService`。
3. 创建桌面覆盖层并显示。
4. 创建托盘图标。
5. 默认隐藏 Windows 桌面图标：给桌面视图 `SHELLDLL_DefView` 发资源管理器自己的命令 `WM_COMMAND 0x7402`，由 shell 同步更新图标可见性与 `HKCU\...\Explorer\Advanced\HideIcons`；完成后通过 `ohmydesk.toast` 消息让页面在右上角弹提示。explorer 刚登录还没就绪时由定时器重试。
6. 注册桌面层切换、覆盖层重建等调试钩子。

托盘菜单负责打开设置、切换桌面层、显示/隐藏覆盖层、显示/隐藏桌面图标和退出。页面订阅 `ohmydesk.toast` 并复用现有 `toast()`，和桌面上的其他通知保持同一套右上角样式。

### 2.2 窗口与设置

| 对象 | 作用 |
| --- | --- |
| 桌面覆盖层 | 承载桌面卡片和页面，位于桌面图标下方、图标上方或独立悬浮层 |
| 托盘菜单 | 不占任务栏的常驻入口 |
| `ControlPanelWindow` | 宿主进程内的设置窗口，加载 `static/index.html#edit` |

设置窗口是同一个进程里的第二个 WPF 窗口 + WebView2，不启动第二个 Native Host，也不走命名管道：

```text
ControlPanelWindow
  → WebView2（https://ohmydesk.local/index.html#edit）
  → ohmydeskBridge host object
  → NativeHostBridge
  → NativeHostService.Request
  → /config、/settings、/desktop/* 等路由
```

页面注入一段 CSS，把原本 440px 的设置浮层铺满窗口；关闭窗口即销毁这个 WebView2。单实例信号由 `App.StartSettingsSignalPump` 在后台线程等待，收到后切回 UI 线程打开窗口。

### 2.3 桌面层

`DesktopLayer` 有三种：

- `DesktopBottom`：在桌面图标下方，适合纯展示。
- `Desktop`：在桌面图标上方，卡片可点击，图标命中时让路。
- `Floating`：独立悬浮窗，置顶显示，适合调试和临时使用。

默认优先使用原生宿主窗口；`Floating` 或显式回退时使用 WPF 覆盖层。切换层级不能复用同一个窗口句柄，必须整窗重建，否则分层窗口可能失去 DWM 表面。

explorer 重启会销毁注入到桌面的子窗口。宿主检测到 shell 恢复后重建覆盖层；如果 DWM 表面丢失，也会走同一条重建路径。

## 3. 请求链路

### 3.1 文本 API

```text
页面 fetch('/api?...')
  → native-bridge.js 判断是否为内部路径
  → window.chrome.webview.hostObjects.<bridge>.Request(method, path, body, headers)
  → NativeHostBridge.Request
  → NativeHostService 的 TestServer
  → 对应 Native 服务
  → JSON 返回页面
```

只有内部路径会被改写，外部 HTTP 仍走 WebView2 原生 `fetch`。在普通浏览器里打开 `static/index.html` 时没有 host object，内部请求不会生效；这是调试时最常见的误判。

### 3.2 设置窗口

设置页和桌面页走同一套桥，不经过 HTTP 端口：

```text
index.html#edit（ControlPanelWindow 里的第二个 WebView2）
  → chrome.webview.hostObjects.ohmydeskBridge.Request
  → NativeHostBridge
  → NativeHostService.Request
  → JSON 返回设置页
```

设置页保存时调用 `/config`，宿主写入 `%USERPROFILE%\ohmydesk` 后再触发 `/desktop/reload`；窗口本身不能绕过宿主改覆盖层。

### 3.3 二进制资源

封面、图标、本地视频等路径由 `WebResourceRequested` 接管：

```text
页面 <img>/<video> 请求 /media/... 或 /icon/...
  → WebView2 WebResourceRequested
  → NativeHostService.RequestBytes
  → 返回字节流、Content-Type 和状态码
```

二进制路径不经过 JSON 桥，避免把大文件塞进 host object。

### 3.4 静态资源

静态文件通过 WebView2 虚拟主机映射到 `static/`。HTML、JS、CSS 强制 `no-cache`，改完刷新即可生效；发布后仍然建议重启宿主，避免旧进程继续持有页面。

### 3.5 鉴权

Native Host 仍保留 token 校验，保护 `/api`、`/desktop`、`/plugins`、`/settings` 等路径。token 由宿主生成并注入页面，插件拿不到原始 token。

## 4. 功能模块

| 能力 | 主要入口 | 说明 |
| --- | --- | --- |
| 桌面快捷方式 | `/shortcuts`、`/launch`、`/icon/{id}` | 枚举桌面快捷方式、文件夹和文件，缓存图标，双击启动 |
| SMTC 媒体 | `/media/status`、`/media`、`/media/seek`、`/media/cover` | 读取系统媒体会话，控制播放、暂停、切歌和进度 |
| 歌词 | `/lyrics` | 本地 LRC、多源匹配、翻译和逐字信息 |
| 系统信息 | `/sysinfo` | CPU、内存、磁盘、开机时长等 |
| 当前地区 | `/geo/locate` | 天气组件自动定位：Windows 定位优先，失败后直连 IP 定位（不走代理）；结果缓存 30 分钟 |
| 剪贴板 | `GET /clipboard`、`POST /clipboard` | 只读读取和受控写入 |
| 外部链接 | `/open-url` | 只允许 http(s)，交给系统浏览器 |
| 插件 | `/plugins`、`/plugins/sync`、`/plugins/install` | 注册表、安装、启停、删除和目录读取 |
| 本地媒体 | `/media-file` | 以 Range 方式转发本地图片和视频 |
| 转码 | `/convert`、`/convert/status`、`/convert/file` | 上传文件、转码、轮询和下载 |
| 配置 | `/config` | 读写 `main.json` 和 `deskN.json`，设置窗口也走这条 |
| 桌面控制 | `/desktop/status`、`/desktop/layer`、`/desktop/reload`、`/desktop/toggle` | 宿主状态、切层、重载和显示/隐藏 |
| 宿主设置 | `/settings` | 读写宿主设置，不直接改页面内存 |

## 5. 前端结构

| 文件 | 职责 |
| --- | --- |
| `static/js/app.js` | 页面壳、卡片渲染、布局、设置、持久化、插件宿主 |
| `static/css/style.css` | 桌面壳、卡片、grip、插件网格和设置面板 |
| `static/js/native-bridge.js` | 把内部 `fetch` 改写到 WebView2 host object |
| `static/js/plugin-worker.js` | 插件 Worker 执行环境 |
| `static/js/plugin-security.js` | manifest 归一化、CORS、权限和图标清洗 |
| `static/plugins/*.js` | 插件逻辑，默认导出 `run(ctx)` |
| `static/plugins/*.manifest.json` | 插件权限、版本和设置声明 |
| `static/plugins/plugins.json` | 内置与第三方插件注册表 |

前端配置以宿主磁盘配置为准：`%USERPROFILE%\ohmydesk\main.json` 保存全局设置和桌面索引，`deskN.json` 保存每个桌面的布局与组件。页面首次启动会把旧 localStorage 布局迁移到磁盘，之后保存都走 `/config`。宿主设置、插件注册表和快捷方式缓存由 Native Host 写入本机应用数据目录，不写安装目录。

## 6. 数据与日志

- **安装目录**：`%LOCALAPPDATA%` 下的用户级安装目录，程序、静态资源和依赖，升级时整体替换。
- **用户配置**：`%USERPROFILE%\ohmydesk`，包含 `main.json` 和每个桌面的 `deskN.json`。
- **本机应用数据目录**：日志、快捷方式缓存、插件注册表、WebView2 用户数据、ffmpeg 等可写数据。
- **页面 localStorage**：首次启动的旧布局迁移来源；迁移后以磁盘 JSON 为准。
- **日志**：`Native/DesktopLog.cs` 统一写入宿主日志，排查白屏、层级和重建问题时先看这里。

不要把手写配置放到安装目录；MSI 升级或覆盖安装会把它冲掉。用户配置和运行数据都在用户目录，升级不会覆盖。

## 7. 生命周期

### 启动

```text
单实例检查
→ NativeHostService.StartAsync
→ 解析 static 根目录、加载 token
→ 启动进程内 TestServer
→ 启动媒体监听
→ 创建覆盖层
→ 创建托盘
```

### 设置窗口启动

```text
开始菜单 / 托盘 / 双击 exe
→ 第二个实例 Set ShowSettings 事件后退出
→ 第一个实例后台线程收到事件
→ UI 线程 ShowControlPanel
→ 新建 ControlPanelWindow + WebView2，导航 index.html#edit
```

设置窗口可以单独关闭，关闭它不会退出宿主。

### 退出

宿主退出会按顺序关闭覆盖层、Native Host 和单实例互斥量；设置窗口也在退出时一起关闭。开发时不要直接杀进程来验证“保存是否生效”，应先正常退出再重启。

### 覆盖层自愈

覆盖层可能因为 explorer 重启、DWM 表面丢失或窗口销毁而消失。宿主会延迟重建，shell 未就绪时按退避重试。排查“桌面突然空白”时先看日志中的 `rebuild`、`shell not ready` 和 `lost` 记录。

## 8. 边界

- WebView2 页面不是 Node，没有文件系统、COM 和任意进程启动能力。
- 插件 Worker 没有 `fetch`、`XMLHttpRequest`、`WebSocket` 和 DOM 访问权。
- 桌面覆盖层不是安全边界；页面仍然只加载本地静态资源和受控 API。
- 任何新增系统能力都应落在 `Native/` 或 `Hosting/`，不要把 PowerShell 或注册表操作塞进前端。
- 任何新增内部 API 都要同时更新 `native-bridge.js` 的路径判断、`NativeHostService` 的路由和 `PLUGIN-SPEC.md` 的权限说明。

## 9. 源码索引

下表用 `<host>` 表示 `desktop` 下包含 `Hosting/NativeHostService.cs` 的宿主工程目录。

| 层 | 路径 |
| --- | --- |
| 宿主启动 | `desktop/<host>/App.xaml.cs` |
| 进程内服务 | `desktop/<host>/Hosting/NativeHostService.cs` |
| 页面桥 | `desktop/<host>/Hosting/NativeHostBridge.cs` |
| WebView2 装载 | `desktop/<host>/Views/WebViewHostSetup.cs` |
| 桌面层 | `desktop/<host>/Native/DesktopHost.cs` |
| 原生桌面窗口 | `desktop/<host>/Views/NativeDesktopShell.cs` |
| WPF 覆盖层 | `desktop/<host>/Views/OverlayWindow.xaml.cs` |
| 设置窗口 | `desktop/<host>/Views/ControlPanelWindow.xaml.cs` |
| 快捷方式 | `desktop/<host>/Native/ShortcutService.cs` |
| 媒体 | `desktop/<host>/Native/Media/` |
| 歌词 | `desktop/<host>/Native/Lyrics/` |
| 插件 | `desktop/<host>/Native/Plugins/` |
| 转码 | `desktop/<host>/Native/Convert/` |
| 配置存储 | `desktop/<host>/Native/OhmydeskConfigStore.cs` |
| MSI 定义 | `desktop/installer/Ohmydesk.wxs` |
| MSI 构建 | `scripts/build-installer.ps1` |
