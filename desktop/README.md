# Mypage Desktop（C# 桌面覆盖层）

这是 `feat/csharp-desktop-overlay` 分支的迁移工程：把原来的「Wallpaper Engine Web 壁纸 + Go companion」改为一个独立的 Windows 桌面应用。

**主 `README.md` 由项目所有者维护，本目录的说明不会去改动它。**

## 当前实现范围

第一版先把可运行骨架和核心链路搭起来：

- 一个 C# / WPF 进程，内嵌 Kestrel，本地 `127.0.0.1` HTTP 服务，不再有独立 Go companion 进程。
- 桌面覆盖层：**注入进 explorer 的桌面窗口树**（WorkerW / Progman），默认排在桌面图标之下，等同真正的壁纸层；另有两种层级可切。
- 点击穿透：页面把组件/弹窗矩形上报给 C#，`WM_NCHITTEST` 在空白处返回 `HTTRANSPARENT`，在组件上返回 `HTCLIENT`。
- 控制台窗口：托盘双击打开完整现有 UI（设置、插件市场等），复用同一套 `static/`。
- 原生能力：`/health`、`/sysinfo`、`/shortcuts`、`/clipboard`、`/open-url`、`/launch`、`/api` 已直接走 Win32/COM，不调用 PowerShell。
- 前端注入：`window.__MYPAGE_NATIVE__` 提供本地服务地址和 token，原有 `companionBase()` 会优先使用它。

## 桌面注入（本次改动）

原来是「透明 + 置顶 + 前台窗口类名判断显隐」的悬浮窗，现在改成把窗口 `SetParent` 到 explorer 的桌面窗口里，成为桌面的一部分。

三种层级，运行时可在托盘「桌面层级」里切换，或用环境变量 `MYPAGE_DESKTOP_LAYER` 指定：

| 层级 | 父窗口 | 行为 |
| --- | --- | --- |
| `wallpaper`（默认） | 壁纸 WorkerW | 排在桌面图标**之下**，等于壁纸；图标、右键菜单、框选全部正常，但组件**不可点击** |
| `desktop` | 挂着 `SHELLDLL_DefView` 的容器 | 排在图标**之上**，组件可点击，但会挡住图标、吞掉桌面鼠标 |
| `floating` | 无（顶层） | 旧的置顶覆盖层，仅作调试兜底 |

### 原生宿主（当前默认）

`Views/NativeDesktopShell.cs`：不再用 WPF 窗口去 `SetParent`，而是用 `CreateWindowEx` 建一个原生 HWND，WebView2 用 `CoreWebView2Controller` 直接挂在上面——和 Wallpaper Engine 的 CEF 宿主是同一层做法。

- 窗口样式与父窗口在**创建期**决定：`WS_EX_NOREDIRECTIONBITMAP` 是创建期样式，窗口跑起来以后再 `SetWindowLongPtr` 补是无效的（系统静默忽略）。
- 三种拓扑自动选择（`DesktopHost.ResolveNativePlacement`）：

| 系统拓扑 | 落位方式 | 状态 |
| --- | --- | --- |
| Win11 25H2（`26200`，`SHELLDLL_DefView` 直挂 `Progman`） | `Progman` 子窗口 + `WS_EX_NOREDIRECTIONBITMAP \| WS_EX_LAYERED`，`SetWindowPos` 插到 DefView 之后 | **真机实测通过**：画面正常、z 序为 DefView → 壁纸 → WorkerW，图标压在壁纸之上 |
| Win10 / Server / 早期 Win11（图标在独立顶层 `WorkerW`） | 顶层窗口压在图标 WorkerW 之上（见下方限制说明） | Server 2022 (20348) 实测通过 |
| 其它（壁纸 WorkerW 是分层窗口） | 退回 `Progman` 做父窗口 | 兜底 |

- 默认加载**完整 UI**，并按 Wallpaper Engine 同一条路径接入壁纸覆盖层：
  - `/we/wallpaper.css`、`/we/wallpaper-bridge.js` 由构建从 `wallpaper_mypage/` 原样复制（单一来源），`NativeDesktopShell` 在 `NavigationCompleted` 后注入；
  - 注入后 `html.we-wallpaper` 生效：隐藏标题栏/状态栏、保留左侧 rail 与组件网格；
  - 同时把 `shortcutsurl/token` 作为 WE 用户属性交给桥接层，媒体条、大歌词、快捷方式直接读本机 `/media/status` 与 SMTC，不需要 Wallpaper Engine。

> **WebView2 的硬限制（已实测，别再走弯路）**
>
> 1. 顶层窗口**无法**被 `SetWindowPos` 插到图标 WorkerW 之下（`HWND_BOTTOM`、插到 WorkerW 后面都被 shell 桌面带顶回来），`prev/next` 实测始终在 WorkerW 之上——所以经典拓扑下本覆盖层会盖住桌面图标。
> 2. `Progman`/`WorkerW` 的子窗口里 WebView2 是否出画面，**取决于系统版本**：
>    - Server 2022 (20348)：`ProgmanChild`、`ProgmanChild+NRB+LAYERED`、`IconHostChild` 三种都试过，DOM 正常但整层不合成（空白）；
>    - Win11 25H2 (26200)：`ProgmanChild + 创建期 NRB|LAYERED` **正常渲染**，这是目前唯一能“真进桌面”的组合。
> 3. Wallpaper Engine 在旧系统也能做到，是因为 CEF 走**离屏渲染**（OSR），再 `UpdateLayeredWindow` 把位图画进 `Progman` 的分层子窗口；WebView2 没有等价的离屏输出，DComp 表面只能绑顶层窗口。
>
> 结论：经典拓扑下要“图标之下”的 WebView2 覆盖层，得换成 CEF/OSR 渲染管线；25H2 起可以直接真注入，画面/交互/排版与 WE 一致。

### 真注入下的交互（25H2）

壁纸层在图标下面，鼠标默认被 `SHELLDLL_DefView` 吃掉，所以另建了一张 **`MypageDesktop.HotZone` 透明热区窗口**：

- 经典拓扑挂到图标 `WorkerW` 下；25H2 没有图标 WorkerW，回退挂到 `Progman` 下并置顶（`alpha=1` 的 layered 子窗口，肉眼不可见）。
- `WM_NCHITTEST`：落在卡片 / 侧栏 / 搜索框 / 弹窗矩形里返回 `HTCLIENT`，其余返回 `HTTRANSPARENT`，点击继续落到下面的 `DefView`。
- 图标可见时，用 `LVM_GETITEMRECT`（`VirtualAllocEx` + `SendMessageTimeout` 读 explorer 内存，只读不改状态）取每个图标的屏幕矩形，**图标上的点击一律让路**——实测点“此电脑”能正常选中；图标列表隐藏时跳过这一步，整块区域都让给壁纸。
- 热区收到的真实鼠标消息不走 `PostMessage`（实测 Chromium 会丢弃，点击/拖拽/右键全无反应），而是翻译成 `CoreWebView2.CallDevToolsProtocolMethodAsync("Input.dispatchMouseEvent", ...)`，hover、按下、拖动、右键菜单和真鼠标一致。
- 页面侧（`static/js/desktop-host.js`）上报的交互矩形覆盖组件卡片、卡片内控件、左侧 rail、搜索框、标题栏和弹窗。

- `MYPAGE_DESKTOP_WIDGETS=1` 切到"只有组件网格"的覆盖层模式（页面带 `?desktop=1`，`desktop-overlay.css` 会隐藏 rail/titlebar）。
- `MYPAGE_DESKTOP_SHELL=native|wpf` 可强制壳；默认 `native`，`floating` 层仍走 WPF 覆盖层。
- `MYPAGE_DESKTOP_MODE=progman|progman-nrb|iconhost|behind` 可强制落位方式，专供现场排查。
- 尺寸按虚拟桌面（多显示器）范围铺满。

### WPF 覆盖层（回退路径）

关键实现（`Native/DesktopHost.cs`）：

- 用 `SendMessageTimeout(Progman, 0x052C, 0xD, ...)` 让 explorer 派生 WorkerW，再取「排在 `SHELLDLL_DefView` 之后」的那个 WorkerW 当壁纸层父窗口。
- 挂之前必须把 WPF 的 `WS_POPUP` 改成 `WS_CHILD`（`WS_CHILD | WS_VISIBLE | WS_CLIPCHILDREN`），否则 SetParent 后仍按屏幕坐标绘制。
- 尺寸跟随父窗口 `GetClientRect`，`WM_DISPLAYCHANGE` 时重排。
- 800ms 看门狗：父窗口没了就重挂；窗口被系统销毁（explorer 重启会带走子窗口）就通知 App 等 shell 回来后重建。
- 全程不向 explorer 注入 DLL，explorer 崩溃不影响本进程。

调试入口：

```powershell
$token = Get-Content "$env:LOCALAPPDATA\MypageDesktop\token.txt" -Raw
Invoke-WebRequest "http://127.0.0.1:17399/desktop/status" -Headers @{ "X-Mypage-Token" = $token.Trim() }
Invoke-WebRequest "http://127.0.0.1:17399/desktop/layer" -Method Post `
  -Headers @{ "X-Mypage-Token" = $token.Trim() } -ContentType "application/json" -Body '{"layer":"desktop"}'
```

日志：`%LOCALAPPDATA%\MypageDesktop\desktop-host.log`（只记挂载/丢失/重建这类事件）。

### 踩坑：壁纸层必须给 WebView2 的"影子输入窗口"加穿透

`WebView2CompositionControl` 除了往我们的窗口里合成画面，还会**另外建一个顶层窗口**收输入，特征是：

- 类名 `Chrome_WidgetWin_1`，父窗口为空（top-level），不属于我们的进程（`msedgewebview2.exe`）
- 尺寸和位置与我们铺满后完全一致，`WS_EX_TOOLWINDOW | WS_EX_LAYERED | WS_EX_NOREDIRECTIONBITMAP | WS_EX_NOACTIVATE`
- 它排在 z 序最上面，**所有鼠标命中最先被它吃掉**

窗口一旦被 `SetParent` 到 WorkerW 下面，这个顶层窗口就成了"盖住整个屏幕的隐形玻璃"：壁纸层的 `WM_NCHITTEST` 返回 `HTTRANSPARENT` 完全没用（命中根本到不了我们的窗口），桌面图标点不动、右键也弹不出来。日志里表现为组件照常在渲染、但整块桌面失灵。

修法：找到它，加 `WS_EX_TRANSPARENT`（`DesktopHost.FindWebViewInputWindow` + `MakeClickThrough`，在崩溃看门狗里每 800ms 复查一次，防止 WebView2 重建）。`SetParent` 到我们的窗口是行不通的——跨进程 `SetParent` 会立刻被系统打回 top-level，实测无效。

### 已知限制 / 下一步

1. **`desktop` 层仍然会吞掉整块桌面的鼠标**：它需要接收卡片点击，而上面那个影子输入窗口是整块铺满的，给了 `WS_EX_TRANSPARENT` 就连卡片也点不到。原生宿主在经典拓扑下已经是"图标区域归图标、空白处归页面"，`desktop` 层保持旧行为。
2. **换层必须重建窗口**：实测把分层窗口 `SetParent(NULL)` 再挂回去，WPF + WebView2 就不再出画面（背景全透明），所以 `App.SetDesktopLayer()` 是销毁旧窗口重建新的；原生宿主同样按"关旧建新"处理。
3. **无 GPU 的机器上 CPU 偏高**：WPF 回退路径的分层窗口在软件合成下每帧整屏搬运，实测云主机（2 核、无独显）稳定吃满 1 核；原生宿主 + `CoreWebView2Controller` 路径开销更低，仍未做桌面被完全遮挡时的暂停。
4. **24H2/25H2 的 NRB 路径尚未真机验证**：代码按 Wallpaper Engine 的窗口树对齐（Progman 子窗口、创建期 NRB、`Chrome_WidgetWin_1` 子窗口），但只在 Server 2022 的经典拓扑上跑过实测；Win11 新拓扑需要拿真机过一遍。


## 架构

```
Mypage.Desktop.exe
├─ OverlayWindow (WPF + WebView2CompositionControl)
│  └─ http://127.0.0.1:<port>/?desktop=1  →  只渲染组件网格
├─ ControlPanelWindow (WPF + WebView2)
│  └─ http://127.0.0.1:<port>/            →  完整控制台
├─ NativeHostService (Kestrel, loopback)
│  ├─ static/ 同源托管
│  ├─ /health /sysinfo /shortcuts /clipboard
│  └─ /open-url /launch /api
└─ Win32/COM
   ├─ 窗口样式、桌面层级、WM_NCHITTEST
   ├─ GetSystemTimes / GlobalMemoryStatusEx / GetDiskFreeSpaceExW
   ├─ IShellLink / IPersistFile 快捷方式
   └─ ShellExecute / CF_UNICODETEXT 剪贴板
```

不向 `explorer.exe` 注入 DLL。覆盖层只是把自己的窗口 `SetParent` 成 WorkerW / Progman 的子窗口，Explorer 重启不会带走应用进程（窗口会被带走，看门狗会在 shell 回来后重建）。

## 构建

需要 Windows 10/11 x64、.NET 8 SDK、WebView2 Runtime。

```powershell
# 在仓库根目录
.\desktop\build.ps1
```

或手动：

```powershell
dotnet publish .\desktop\Mypage.Desktop\Mypage.Desktop.csproj `
  -c Release -r win-x64 --self-contained true `
  -p:PublishSingleFile=false `
  -o .\desktop\publish\win-x64
```

输出目录里应同时有 `Mypage.Desktop.exe` 和 `static/`。`static/` 由 csproj 从仓库根目录链接复制，不是第二份源码。

开发运行：

```powershell
.\desktop\run.ps1
```

## 打包体积（实测参考）

Linux 上交叉发布到 `win-x64` 的结果：

- 自包含（含 .NET 8 Desktop + ASP.NET Core 运行时）：约 **199 MB**，其中 `static/` 约 11 MB。
- 框架依赖（需要目标机安装 .NET 8 Desktop Runtime 和 ASP.NET Core Runtime）：约 **13 MB**，其中 `static/` 约 11 MB。

所以“C# 一定比 Fyne 小”不成立：自包含 C# 明显更大，框架依赖才小。后续如果体积是硬指标，需要再评估去掉 ASP.NET Core、WinForms 托盘等依赖。

## Windows 上需要验证的点

当前开发环境是 Linux，没有 Windows/WebView2，以下必须到 Windows 上实测：

1. `WebView2CompositionControl` 在 `AllowsTransparency=True` 的 WPF 窗口里是否真正透明（不是黑底/白底）。
2. `WM_NCHITTEST` 返回 `HTTRANSPARENT` 时，空白区域是否能点到桌面图标；组件卡片是否能正常点击、输入。
3. 覆盖层是否会挡住桌面右键菜单、框选、任务栏；当前只在桌面/任务栏前台显示，其他应用前台时隐藏。
4. 多显示器/DPI 缩放：当前只覆盖主屏工作区，后续按显示器补。
5. WebView2 Runtime 缺失时的提示与安装引导。

### 实测记录（2026-12-07，Windows Server 2022 x64 + WebView2 158）

- 透明正常：`AllowsTransparency=True` + `WebView2CompositionControl` 在注入后仍能透出桌面壁纸，卡片不黑底。
- 壁纸层：图标、右键菜单、框选全部正常；`WindowFromPoint` 在桌面任意点返回 `SysListView32`，说明确实排在图标之下。
- 桌面层：能收到点击（`WindowFromPoint` 返回 `Chrome_RenderWidgetHostHWND`），但因此吞掉整块桌面鼠标，见上面的限制 1。
- explorer 重启：窗口被销毁 → 检测到 shell 不在 → 等 Progman 回来后自动重建并重新挂载，全程不用重启应用。
- 幂等：`/desktop/status` 在切换后立即返回新层级，日志有对应的 attach 记录。
- 首次在 Windows 上跑还修了一个启动即崩的问题：`net8.0-windows` 不带 Windows SDK 版本时，`WebView2CompositionControl` 运行时找不到 `Microsoft.Windows.SDK.NET.dll`，已把 TFM 改成 `net8.0-windows10.0.19041.0`。

## 与 main 分支 companion 的接口对齐情况

已经在本机实测通过的接口（路径、方法、返回字段都按 Go 版本语义实现）：

- `/health`、`/api`、`/ui`、`/settings`（读 + 合并写）、`/shortcuts`、`/icon/{id}`、`/clipboard`、`/sysinfo`、`/launch`、`/open-url`、`/client-log`。
- `/shortcuts` 与 companion `list-shortcuts.ps1` 对齐：只扫桌面目录第一层（用户/公共/OneDrive/OneDrive 工作，去重），文件夹与普通文件也作为条目，`id=sha1(小写路径)[:12]`、文件夹优先排序；磁盘缓存 + 启动预热，冷启动 ~2.4s、有缓存秒回。
- `/http`：仅 POST、http/https、拒 credentials 与内网、15s 超时、不跟随重定向，返回 `{ok,status,body,contentType,headers,url}`。
- `/media`、`/media/seek`、`/media/status`、`/media/cover`、`/media-file`：内嵌 `media_status_windows.ps1` 常驻 PowerShell 读 SMTC，`>2.5s` 标 stale；无 app 时用 `keybd_event` 打媒体键。
- `/plugins` 全家桶（catalog / sync / toggle / delete / install / install 取消）：本地 `plugins.json` + revision + tombstone + 待安装队列。
- `/wallpapers`、`/wallpaper-cover`、`/wallpaper-media`、`/wallpaper-open`：发现 Steam 的 `projects/myprojects`、`projects/431960`、`workshop/content/431960`，读 `project.json`，识别 `mypage_output.webm` 转码结果；没有 WE 时返回 `items=0` 与和 Go 同样的错误文案。
- `/lyrics`：`resolve=1` 返回聚合对象（`found/lines/lrc/source/score/tried/latencyMs`），否则返回候选数组；来源是 LRCLIB + 网易云（含翻译合并），6 秒共同预算。
- `/arknights`：凭证解析、长期票换短票、绑定角色、玩家信息、签到与签到记录、森空岛签名头，全部按 `arknights.go` 移植。
- `/convert`、`/convert/status`、`/convert/file`：multipart 上传 → 任务队列 → ffmpeg 转码 → 按 id 下载；本机没有 ffmpeg 时自动下载静态构建到 `%LOCALAPPDATA%\MypageDesktop\ffmpeg`。
- `/wallpaper-convert`、`/wallpaper-convert/status`：把壁纸库的视频源转成项目目录下的 `mypage_output.webm`，完成后 `/wallpaper-media` 直接可播。

仍与 Go 版本有差距的地方：

- 歌词只接了 LRCLIB + 网易云两源，QQ 音乐逐字、酷狗、汽水音乐（需要各自签名算法）未移植，`providers` 里这些值会被忽略。
- ffmpeg 只用软件编码（libx264/libvpx-vp9），没有 NVENC/QSV/AMF 探测；本机无 GPU，硬件编码路径无从验证。
- 单文件发布：WebView2 原生加载器对 single-file 不友好，先用文件夹发布。
- 托盘图标目前是系统默认图标，后续换成项目图标。

## 关键取舍

- **保留 companion HTTP 契约，而不是重写一套 JS 桥**：现有插件 Worker、`PluginHostApi`、`companion.call` 都按这套路径工作；C# 在进程内实现同名接口，迁移成本最低，插件兼容性最好。
- **不依赖 WE**：没有 `webwallpaper32.exe`、没有 `shortcutsurl` 属性，桌面版通过注入的 `__MYPAGE_NATIVE__` 找到本地服务。
- **背景先交还 Windows**：覆盖层模式隐藏 `.page-bg`，桌面壁纸由 Windows 自己显示；后续再决定是否接管图片/视频/Scene 背景。
- **Scene 不在本轮范围**：WE Scene 是 WE 自研 native 渲染器，不是 CEF，通用 Scene 没有公开 SDK；现有 `static/scene/blackhole`、`earth` 是手工 WebGL 近似，不是通用 Scene 引擎。
