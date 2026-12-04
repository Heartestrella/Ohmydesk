# Wallpaper Engine 本地 Web 壁纸：调研与实现

本文记录独立 `wallpaper_mypage` 仓库（UI 名 **Mypage（UI）**）的可行性结论、官方 API 边界、桌面快捷方式方案，以及 GitHub Actions 的打包方式。先给结论，后面是依据和实现细节。

> 开发、构建、安装、CEF 真机调试、验收与发布的完整链路见 [DEVELOP.md](DEVELOP.md)；插件协议见 [PLUGIN-SPEC.md](PLUGIN-SPEC.md)。

## 结论

1. **Web 壁纸不是 `.pkg`。** Wallpaper Engine 的 Web 壁纸是一个包含 `index.html`、资源文件和 `project.json` 的项目目录；`.pkg` 是 **Scene** 壁纸的归档格式。官方文档没有提供 Web/HTML → `.pkg` 的编译工具，CLI 也只负责打开/控制壁纸，不负责打包。把 HTML 强行改名成 `.pkg` 不会被 Wallpaper Engine 识别。
2. **`.mpkg` 也不是 Web 的出口。** `.mpkg` 是 Android 伴侣应用的 Scene / Video 导出格式；官方 Android 说明只支持 Scene 和 Video，不支持 Web。
3. **Workshop 移除的是 Application 类壁纸，不是 Web 类。** 2026-06-29 的 2.8.42 更新永久移除的是可执行程序型（`.exe`）壁纸；Web 壁纸仍然是官方支持的壁纸类型。若只是不想公开分发，把 `project.json` 的 `visibility` 设为 `private`、只本地导入即可，不需要伪造 `.pkg`。
4. **Web Wallpaper API 不能枚举桌面快捷方式。** 它运行在 CEF 浏览器环境，没有 Node、文件系统、COM 或 `child_process`。官方只提供用户属性（文件/目录属性还限制为图片/视频）、音频、媒体、RGB、FPS 等接口；SceneScript 的 `usershortcut` 也需要用户手动配置，而且只适用于 Scene。
5. **桌面快捷方式必须由本地伴生进程代劳。** 当前实现是 `companion/wallpaper_mypage-companion.exe`：用 PowerShell + `WScript.Shell` 读取 `.lnk`，解析 `.url`，用 `System.Drawing` 提图标，通过 `127.0.0.1` 的带 token JSON API 提供给壁纸；点击时只允许启动清单里已有的条目。
6. **可行的交付物是 ZIP 项目包，不是 `.pkg`。** GitHub Actions 构建 `wallpaper_mypage-<version>.zip`，里面是可手动导入的 Web 项目、`project.json`、安装脚本和 companion。用户解压到 `wallpaper_engine/projects/myprojects/`，或用 `wallpaper32.exe -control openWallpaper -file ...\project.json` 打开。

## 官方 API 清单

| 能力 | 入口 | 关键点 |
| --- | --- | --- |
| 用户属性 | `window.wallpaperPropertyListener.applyUserProperties(properties)` | 加载时和属性变化时触发；只包含变化的键 |
| 通用属性 / FPS | `applyGeneralProperties(properties)` | `properties.fps` 是用户设置的帧率上限 |
| 暂停 | `setPaused(isPaused)` | Wallpaper Engine 本身会冻结渲染进程，回调用于暂停媒体/动画状态 |
| 文件属性 | `file` 类型 | 返回路径要加 `file:///` 前缀；只支持图片/视频扩展名 |
| 目录属性 | `directory` 类型，`ondemand` / `fetchall` | `ondemand` 用 `wallpaperRequestRandomFileForProperty`；`fetchall` 用 `userDirectoryFilesAddedOrChanged` / `userDirectoryFilesRemoved`；仍然只支持图片/视频 |
| 音频可视化 | `window.wallpaperRegisterAudioListener(cb)` | 回调数组固定 128 个值；0–63 左声道，64–127 右声道；约 30 次/秒；`project.json` 需 `"supportsaudioprocessing": true` |
| 媒体状态 | `wallpaperRegisterMediaStatusListener(cb)` | `enabled` |
| 媒体元数据 | `wallpaperRegisterMediaPropertiesListener(cb)` | `title` / `artist` / `subTitle` / `albumTitle` / `albumArtist` / `genres` / `contentType` |
| 媒体封面 | `wallpaperRegisterMediaThumbnailListener(cb)` | Base64 PNG，另有 `primaryColor` / `secondaryColor` / `tertiaryColor` / `textColor` / `highContrastColor` |
| 播放状态 | `wallpaperRegisterMediaPlaybackListener(cb)` | `window.wallpaperMediaIntegration.PLAYBACK_*` 常量 |
| 播放进度 | `wallpaperRegisterMediaTimelineListener(cb)` | `position` / `duration`，不是所有播放器都支持 |
| RGB | `window.wallpaperPluginListener.onPluginLoaded` + `window.wpPlugins.led.setAllDevicesByImageData(...)` | 需要 LED 插件；可把 canvas 降采样到约 100×20 再发送 |
| 浏览器能力 | Canvas / WebGL / fetch / localStorage / Pointer Events | 受 CEF 和壁纸桌面层级限制；不是 Node 环境 |

### 交互性边界

- **鼠标**：Web 壁纸本身可以收到页面内的 pointer/mouse 事件，但桌面图标在壁纸之上；实际点击是否落到壁纸取决于 Wallpaper Engine 的桌面层级和设置。需要稳定交互时，右键系统托盘的 Wallpaper Engine 图标 →「隐藏桌面图标」，或执行 `wallpaper64.exe -control hideIcons`；Wallpaper Engine 没有在设置页提供这个动作的热键绑定。
- **滚轮**：Wallpaper Engine 的 Web 壁纸不会向页面派发 `wheel` / `mousewheel`，所以在壁纸里监听滚轮、再用 `scrollTop` 手动滚动的兜底不会生效。0.5.1 起由 `static/js/scroll-assist.js` 提供不依赖滚轮的替代；0.5.18 起改为右侧/底部的自绘滚动条（track + thumb），按住左键拖动 thumb 或点击轨道按比例滚动，同时保留 pointer 与 mouse 事件兜底。旧版的边缘自动滚动和上下/左右悬浮按钮已暂时停用，普通浏览器（`we-browser-preview`）仍保留原生滚轮。
- **键盘**：官方更新说明中提到，URL/Web 壁纸的键盘输入需要在隐藏桌面图标后才会发送，且属于实验性能力。不要把它当成通用快捷键系统。
- **窗口/进程**：Web 壁纸不能启动外部程序、读注册表、枚举文件；所有系统级能力都要走本地 companion 或用户属性（文件选择器）。

## 桌面快捷方式：为什么不能只靠 API

官方 Web API 没有 `readDir`、`shell`、`shortcut`、`desktop` 之类的入口。用户属性里的 `file` / `directory` 只接受图片/视频，不能选 `.lnk` 或 `.json`；即使能选，浏览器也拿不到 `.lnk` 的 COM 目标、参数、工作目录和图标。

因此当前方案是：

```
Wallpaper (Web)
  └─ fetch http://127.0.0.1:17321/shortcuts?token=...
        └─ companion.exe
              ├─ PowerShell + WScript.Shell 解析 .lnk
              ├─ 读取 .url 的 URL=
              ├─ System.Drawing 提取图标 -> data:image/png;base64
              └─ POST /launch {id} -> cmd /c start "" <已登记路径>
```

扫描范围：

- `[Environment]::GetFolderPath('Desktop')`（用户桌面）
- `[Environment]::GetFolderPath('CommonDesktopDirectory')` / `%PUBLIC%\Desktop`（公共桌面）
- `%OneDrive%\Desktop`、`%OneDriveCommercial%\Desktop`（如果存在）

安全约束：

- 只绑定 `127.0.0.1:17321`，不监听 `0.0.0.0`；
- 每次启动生成随机 token，`/shortcuts` 和 `/launch` 都必须带 token；
- CORS 只允许 `Origin: null`（本地文件）、`file://` 和本机 `localhost/127.0.0.1` 页面；
- `/launch` 只接受清单里已有的 `id`，不接受任意命令、路径或参数；
- companion 只读桌面并启动用户已经能双击的快捷方式，不提升权限。

限制：

- 用户必须手动启动 companion（或自己加开机启动）；Web 壁纸不能拉起它。
- `.lnk` 目标失效时只能显示名称，点击会由 Windows 报错；不会尝试修复。
- `.url` 的图标通常是浏览器通用图标；目前优先取目标/快捷方式关联图标。
- 扫描结果缓存 20 秒，避免每次渲染都跑 PowerShell。

## 打包：为什么是 ZIP 而不是 `.pkg`

官方文档明确：

- Web 壁纸导入方式是把主 HTML 拖进编辑器，编辑器复制到 `wallpaper_engine\projects\myprojects\<项目>` 并生成 `project.json`；
- Scene 壁纸才会被打包进 `.pkg`，且 `.pkg` 不能直接打开编辑；
- CLI 的 `openWallpaper -file` 对 Web 壁纸指向 `index.html`/`project.json`，不是打包命令。

所以 Actions 的产物是：

```
dist/wallpaper_mypage-0.4.1.zip
└─ wallpaper_mypage/
   ├─ index.html
   ├─ project.json          # type=web, visibility=private
   ├─ wallpaper.css
   ├─ wallpaper-bridge.js
   ├─ css/ js/ plugins/ ...
   ├─ companion/
   │  ├─ wallpaper_mypage-companion.exe
   │  ├─ list-shortcuts.ps1
   │  └─ start-companion.bat
   ├─ install.ps1
   └─ INSTALL.txt
```

导入方式：

1. 解压到 `...\steamapps\common\wallpaper_engine\projects\myprojects\`；或
2. 在编辑器里把 `index.html` 拖到 **Create Wallpaper**；或
3. `wallpaper32.exe -control openWallpaper -file "...\wallpaper_mypage\project.json"`。

这不是“绕过审核”，而是“只做本地私用、不发布 Workshop”。如果以后要公开分发 Web 壁纸，官方仍然支持 Workshop 发布；但当前 `project.json` 故意设为 `private`，避免误上传。

## 已实现

- `wallpaper_mypage/project.json`：Web 类型、私有可见性、用户属性、音频处理开关；新增背景类型、背景文件/地址、不透明度、模糊和遮罩属性。
- `wallpaper_mypage/wallpaper-bridge.js`：属性映射、系统媒体长条双行歌词（取词走标准插件）、音频可视化、暂停/FPS、快捷方式 Dock，并把 Wallpaper API 运行时数据通过 `gh-wallpaper-host` 事件交给页面。
- `wallpaper_mypage/wallpaper.css`：保留可收缩侧栏和设置浮窗，隐藏标题栏/状态栏，提供壁纸态半透明面板、背景层和 Dock 偏移。
- `static/index.html` / `static/js/app.js` / `static/css/style.css`：桌面壳升级——可收缩侧栏、多主页面、右上角 Q 弹设置窗、页面管理、图片/视频背景、组件与背景独立透明度、壁纸库选择、关于面板。
- `wallpaper_mypage/companion/`：Go 本地服务 + PowerShell 枚举脚本；Windows 原生 Win32 GUI（无 WebView / 浏览器），并提供 ffmpeg 全格式媒体转换、快捷方式、媒体键、剪贴板、系统信息和壁纸库。
- `wallpaper_mypage/install/install.ps1`：复制项目到 Wallpaper Engine、启动 companion、调用 CLI 打开壁纸。
- `scripts/build-wallpaper.mjs`：复制 `static/`、注入桥接脚本、编译 companion、打 ZIP。
- `.github/workflows/build-wallpaper.yml`：在 `main` 分支/手动触发时构建并上传 artifact。
- `docs/WALLPAPER.md`：本文件。

### 0.5.19 插件基座 Cookie HTTP 代理

- **标准接口**：插件继续使用 `ctx.fetchJson` / `ctx.fetchText`；请求选项带 `cookie` 时，宿主自动改走本机 companion 的 `POST /http`，不需要插件自己拼 companion 地址或 token。
- **权限**：manifest 必须同时声明 `apis: ["http"]`、目标 `cors` origin 和 `companion: ["http"]`；宿主会在直连和 companion 两条路径上都做域名白名单校验。
- **安全边界**：Cookie 不进入浏览器 Cookie 罐，不写 URL query；companion 只代理 GET/POST，限制 16KB Cookie、5MB 响应、30 秒超时，不跟随重定向；默认拒绝 localhost / 局域网，除非 manifest 显式 `allowLocalNetwork: true`。
- **测试**：新增 companion 的 `http_proxy_test.go`，覆盖 Cookie 透传、上游非 2xx 状态和 token 校验；插件侧仍走 `fetchJson` 契约测试。
- **版本**：同步到 `0.5.19`。

### 0.5.18 自绘滚动条与播放进度条拖动修复

- **停用旧滚动兜底**：不再在指针停靠边缘时自动连续滚动，也不再生成上下/左右两个悬浮按钮；旧逻辑的行为说明保留在 `scroll-assist.js` 末尾，回滚可从 0.5.17 的 git 历史恢复。
- **自绘滚动条**：`scroll-assist.js` 现在创建一个 `track + thumb` 的固定定位滚动条，根据指针下的可滚动容器显示在右侧或底部；按住左键拖动 thumb，或点击轨道空白处，按 `scrollTop` / `scrollLeft` 的比例滚动。嵌套容器、页面级滚动、横向容器都走同一条路径。
- **CEF 输入兼容**：滚动条优先使用 Pointer Events 和 pointer capture，同时保留 `mousedown` / `mousemove` / `mouseup` 兜底；拖动期间只更新滚动位置，不依赖滚轮。
- **避免误触播放控件**：`SKIP_SELECTOR` 排除 `.pd-bar`、`.pd-seek`、`.pd-controls`、`.pd-tools`、`.pl-bar`、`.pl-controls`、`.pl-btn` 等播放控件，指针在播放条附近不会弹出滚动条。
- **进度条命中区**：`.pd-seek` 从 16px 增至 24px，视觉线仍是 2px；`bindSeekBar` 改为 document 级 `pointermove` / `pointerup`（丢失 pointer capture 也能继续拖），并补 `mousedown` / `mousemove` / `mouseup` 兜底。拖动中只预览，松手提交一次 seek。
- **版本**：`package.json`、`wallpaper_mypage/version.json`、页面 `?v=` 查询串和 companion 版本同步到 `0.5.18`，避免 CEF 命中旧缓存。

### 0.5.17 companion 托盘常驻与页面关闭自动隐藏

- **关闭不再退出**：companion 原生窗口点 X 只隐藏到系统托盘，HTTP 服务、快捷方式、壁纸库、媒体和剪贴板接口继续运行；托盘菜单提供「打开面板 / 复制服务地址 / 退出 companion」。
- **后台启动**：`-minimized` 现在直接隐藏到托盘，不再只最小化到任务栏；安装脚本和 `start-companion.bat` 默认后台启动。托盘创建失败时回退任务栏，避免窗口凭空消失。
- **再次启动唤回**：companion 已在运行时再次双击 exe，不再报端口占用，而是恢复已有面板。
- **页面关闭自动收起**：Mypage 页面在 `pagehide` 时 POST 带 token 的 `/ui`，companion 收到后隐藏面板；从 bfcache 恢复不触发。普通刷新会收起一次，重新打开页面即可。
- **退出仍可终止**：托盘菜单「退出 companion」会在转换中二次确认并终止 ffmpeg，然后真正退出进程。

### 0.5.16 桌面应用标题栏、项目类型与搜索

- **标题栏整块双击**：桌面应用卡片的 `.card-head` 都进入重命名，不再只有标题文字那一小块；工具按钮、左上角拖动把手和输入框仍优先执行自己的动作。
- **桌面项目不再只有快捷方式**：companion 的 `list-shortcuts.ps1` 改为枚举桌面上的快捷方式、文件夹和普通文件；文件夹和普通文件直接以自身路径登记，`/launch` 用 `cmd /c start` 打开。图标优先取系统大图标，提取超过预算或网络路径时留空由前端显示首字母，避免枚举卡死。
- **搜索**：选择器支持按名称、目标、URL、参数、类型和来源搜索；英文/路径支持子序列模糊匹配，中文按原文或拼音匹配（`pinyin-search.js` 加桌面常用字补充表，未收录的字回退原文）。搜索与类型筛选可以叠加。
- **类型筛选**：全部 / 应用 / 文件夹 / 文档 / 图片 / 视频 / 音频 / 网页 / 其他，每个筛选项显示数量；全选只选中当前筛选结果，清空清空全部。
- **输入法**：搜索框在壁纸模式接入 `.wp-safe-text` 代理和屏幕键盘；`compositionstart` / `compositionend` 期间不拿半截拼音过滤。标题重命名在壁纸模式直接使用 contenteditable，配合屏幕键盘的 companion 剪贴板粘贴输入中文。

### 0.5.16 ffmpeg 自动获取

- **查找顺序**：companion 同目录 → `ffmpeg\bin` → cwd → 系统 PATH → 自装目录 `%LOCALAPPDATA%\wallpaper_mypage\bin`。
- **缺了就下载**：第一次转换（网页插件上传、壁纸库自动转码、GUI 选择文件）发现没有 ffmpeg 时，
  在后台从官方构建下载（BtbN GitHub Releases，失败则回退 gyan.dev），解压出单个
  `ffmpeg.exe`，跑一次 `-version` 校验后才启用；下载进度写进转换任务阶段，前端照常显示。
- **不需要管理员**：只写用户目录，不碰 Program Files。
- **环境变量**：安装后把 bin 目录追加到**用户 PATH**（`HKCU\Environment`，保持原 REG_SZ /
  REG_EXPAND_SZ 类型，只追加不去重排序，改之前备份到 `%LOCALAPPDATA%\wallpaper_mypage\path-backup.txt`），
  同时写入当前进程 PATH。`MYPAGE_FFMPEG_NO_PATH=1` 可只安装不改环境变量。
- **可控与可换源**：`MYPAGE_FFMPEG_URL` 指定任意 zip 镜像（国内网络建议自建/内网镜像），
  `MYPAGE_FFMPEG_SHA256` 强制校验压缩包哈希，`MYPAGE_FFMPEG_DIR` 自定义安装目录。
  下载内容超过 400MB、返回 HTML 登录页、校验不过时都会拒绝落盘。
- **并发安全**：多个转换任务同时启动只会下载一次，其余排队复用。
- **GUI**：托盘菜单多一项「下载 ffmpeg（约 80MB）」，转换面板底部显示当前用的是系统 ffmpeg
  还是自装的那份。
- **/health** 增加 `ffmpeg` 字段（path / source=system|managed / managed / inPath），网页可以据此提示。

### 0.5.15 桌面应用标题与图标拖动

- **标题可改**：桌面应用卡片标题支持双击原地重命名，右键菜单也提供“重命名标题”；名称随组件配置保存。
- **角落移动**：桌面应用卡片不再整张卡都能拖动，只在左上角把手处移动；四周缩放把手保留。
- **图标排序**：卡片内部图标可以直接拖动调整先后，顺序会写入该组件的 `selection`，刷新后保持。
- **交互隔离**：拖动图标不会触发打开应用；标题栏按钮、图标双击启动和右键菜单不受影响。
- **媒体来源筛选**：`/media/status` 返回系统内全部 SMTC `sessions`（含每个会话的封面 URL）；壁纸属性新增「只监听媒体应用」，按应用名关键字在前端筛选，避免浏览器 / 游戏启动器的媒体会话把歌词串到别的进程。未命中时显示占位提示，不退回当前会话。媒体条的播放/上一首/下一首/拖动也改为按选中的应用精确调用对应 SMTC 会话，不再依赖系统媒体键。

### 0.5.14 桌面图标改为平铺选择

- **平铺图标网格**：桌面应用设置不再是一行一个开关和上下箭头，改为大图标网格；点击图标即可选中/取消。
- **显示顺序**：左上角数字表示选中顺序，新点选的图标追加到末尾；取消后重新点击可调整到末尾。
- **稳定布局**：图标始终按桌面原顺序排列，点击不会让整片图标跳动；全选、清空仍然保留。
### 0.5.13 插件分区与 manifest tags

- **安装页分区**：插件目录按 manifest/store 的 `tags` 分组，顶部提供“全部 / 数据与行情 / 时间与日历 / 媒体与播放 / 工具与效率 / 示例 / 桌面与组件”筛选，并显示数量。
- **标签规范**：`tags` 为字符串数组，最多 8 个；第一个标签决定主分区，其余标签显示在卡片上并参与搜索。每个标签 1–16 个字符。
- **安装信息**：安装确认框与插件设置页显示描述、作者、版本、权限和标签。
- **桌面应用**：保留手动勾选图标、排序和多实例；旧卡片不自动迁移为全部图标，打开设置时按当前显示数量预选。
### 0.5.12 网易云进度与拖动边界

- **网易云真实进度**：companion 新增只读的网易云进程内存读取（`cloudmusic.dll` 的 `AudioPlayer` / `AudioSchedule` 特征码），用内存 `Schedule` / `Duration` 补齐 SMTC 报不出的时间轴；实测 `/media/status` 从 `duration=0` 变为真实时长，页面媒体条时间与播放器同步。
- **来源隔离**：只有当前 SMTC source 为 `cloudmusic` 时才覆盖进度，其它播放器仍走原有 SMTC 路径，不影响 Spotify 等可拖动播放器。
- **拖动边界**：网易云 SMTC 的 `TryChangePlaybackPositionAsync` 会返回成功但实际不跳转；AF-Media-Bar 也只读内存、没有网易云 seek。Mypage 现在对网易云隐藏假成功：`/media/seek` 返回 502，页面进度条标为只读并提示“仅同步显示”，不再出现拖完又弹回旧位置。
- **对齐参考实现**：特征码、偏移和读取策略与 `af-desktop/AF-Media-Bar` 的 `NetEase.cs` 一致；没有复制其源码，仅移植只读逻辑。

### 0.5.11 歌词插件化

- **取词从内置模块变成标准插件**：删除 `static/js/lyrics-engine.js`，新增 `static/plugins/lyrics.js` + `lyrics.manifest.json`，登记进 `plugins.json`；`node scripts/check-plugins.mjs` / `test-plugins.mjs` 均通过。
- **companion 优先、纯前端兜底**：插件先调 `ctx.companion.get('lyrics', { query: { resolve: '1' } })`；连接不上时自动直连 LRCLIB，用同一套 Jaro-Winkler 评分。调用方（壁纸桥、播放器）不需要写分支。
- **companion 多源聚合**：`/lyrics?resolve=1` 在服务端裁决——QQ 音乐优先（逐字 + 翻译），网易云 / 酷狗 / LRCLIB 并发，统一评分（标题 0.40 / 歌手 0.40 / 专辑 0.10 / 时长 0.10），≥80 分直接采纳，128 条内存缓存（命中 1h、未命中 30s）。旧的不带 `resolve` 的数组契约保留。
- **桥接层只负责显示**：`wallpaper-bridge.js` 的 `loadLyrics` 改为 `lookupLyrics` → 插件，媒体条文案跟随实际 `source`，不再写死 LRCLIB。
- **宿主入口**：`app.js` 暴露 `window.MypageRunPlugin` / `window.MypageLyricsLookup`，壁纸桥与播放器复用同一套 Worker 协议和 manifest 校验。
- **许可证**：新增 `LICENSE`（MIT）与 `THIRD-PARTY-NOTICES.md`。

### 0.4.1

- **全格式转换器**：`convert.go` 支持视频 MP4 / MKV / WebM / MOV / AVI / GIF，音频 MP3 / WAV / FLAC / M4A / OGG / OPUS，图片 PNG / JPG / WebP；GUI 拖入文件后按「格式」菜单生成目标文件；自动探测 NVENC / QSV / AMF / VideoToolbox，真实编码器探测失败或硬件编码失败时回退软件；支持 `-format`、`-gpu` 命令行参数。
- **保留 WebM 兼容**：`webm.go` 的 WebM 转换入口仍保留，旧命令 `-convert input.mp4` 默认输出 WebM。
- **版本**：壁纸包升至 0.4.1。

### 0.4.0

- **独立仓库与改名**：UI 标题 / WE 项目标题改为 **Mypage（UI）**；目录、npm 包、Go module、二进制和 ZIP 统一为 `wallpaper_mypage`，companion 为 `wallpaper_mypage-companion.exe`。
- **companion 原生 GUI**：`gui_windows.go` 使用 Win32 / GDI + owner-draw 按钮绘制深色窗口，不使用 WebView、CEF 或浏览器；显示本地服务地址、复制 token、拖放 / 选择视频、画质档位、进度和结果。关闭窗口默认收进系统托盘，页面关闭时自动隐藏。
- **自动 WebM 转码**：新增 `webm.go`，调用 ffmpeg `libvpx-vp9` / `libopus`；选择 / 拖入视频后默认自动在源文件旁生成 `.webm`，可关掉「自动转码」改为手动；按 `out_time_ms` 进度；ffmpeg 从 companion 同目录、`ffmpeg\`、`ffmpeg\bin` 或 PATH 查找；同时支持 `-convert` 命令行。
- **FX / 股票走势插件**：新增 `market` 内置插件，Twelve Data 股票日线（默认 AAPL，可填 key）+ Frankfurter 外汇，统一区间涨跌幅曲线。
- **自由桌面 / 钉住 / 顶层**：设置 → 外观可切换自由像素布局；右键组件可钉住位置（禁止拖动/缩放）和置于顶层；网格模式保持原行为。
- **版本**：壁纸包升至 0.4.0。

### 0.3.9 修复

- **本地 WebM 真正可播**：真实 WE 测试确认 CEF 直接加载 `file:///C:/...output.webm` 会报 `MEDIA_ELEMENT_ERROR: Format error`。companion 新增 `GET /media-file?path=...`，用 `http.ServeContent` 支持 Range 流式转发本地 WebM/OGV/图片；`mediaUrl()` 自动把绝对路径改写成 companion 地址。HTTP 直链不受影响。
- **粘贴优先 companion**：CEF 的 `navigator.clipboard.readText()` 在 `file://` 页面可能一直 pending；壁纸模式改为先请求 companion `/clipboard`，浏览器剪贴板只做 700ms 超时回退。实测粘贴可把剪贴板内容追加到设置输入框。
- **属性 token 兼容**：`companionBase()` 会同时检查 `shortcutsurl` 和设置里的壁纸库地址，优先选带 token 的一项，避免 WE 用项目默认值启动时丢 token。
- **属性应用**：`-control openWallpaper -file` 会按项目默认值加载，不一定带 `wproperties`；运行中可用 `wallpaper64.exe -control applyProperties -properties RAW~({...})~END` 动态应用背景地址、token 等属性。
- **版本**：壁纸包升至 0.3.9。

### 0.3.8 修复

- **系统媒体控制**：companion 新增 `POST /media`，未指定应用时用 Windows 媒体键控制当前 SMTC 会话；壁纸属性设置了「只监听媒体应用」后，改为按 AUMID 精确控制该会话（`TryPlayAsync` / `TryPauseAsync` / `TrySkipNextAsync` 等）。壁纸底部媒体长条增加上一首 / 播放暂停 / 下一首按钮，不再只是只读展示。
- **屏幕键盘**：Wallpaper Engine 的物理键盘只在「本地 URL + 隐藏桌面图标」时实验性转发；壁纸设置里的文本输入新增纯鼠标可用的屏幕键盘（右下角「⌨ 输入」），并提供剪贴板粘贴。companion 新增 `GET /clipboard` 供粘贴兜底。
- **背景地址推断**：WE 属性只填了 `backgroundurl` / `backgroundfile`、但背景类型仍是默认 `theme` 时，按 `.webm` / `.ogv` / 图片扩展名自动推断类型，WebM 地址不再被忽略。
- **歌词同步**：移除 Lyrica 的 10ms 定时器和双语 120ms 定时器，改为二分查找当前行 + 播放时 100ms 节流的 `requestAnimationFrame`，并监听 `timeupdate` / `seeked` / `play` / `pause`。打开歌词时如果歌曲已经在播，也会立即定位到当前句；暂停、关闭面板会清理 RAF 和监听。
- **播放器插件**：新增 `static/plugins/player.js`，支持单曲直链、多曲目列表、封面、LRC/翻译 LRC；返回统一 `view: "audio"`，复用底部播放条和歌词面板。
- **不再加载 Lyrica**：`static/index.html` 移除 `vendor/lyrica.min.js` 引用，歌词渲染完全由首页核心接管。
- **版本**：壁纸包升至 0.3.8。

## 0.3 桌面壳、透明度与壁纸库

### 多主页面

- 配置从单一 `widgets` 迁移为 `pages: [{ id, name, icon, widgets }]`，`activePage` 记录当前页；`widgets` 仍是当前页的别名，旧组件编辑逻辑无需重写。
- 侧栏只负责切页；`页面` 设置里可以改名、换图标、删除、新建。至少保留一个页面。
- 新建页面为空时显示空态和“添加第一个组件”，不会出现空白死页。

### 可收缩侧栏

- `data-rail="collapsed|expanded"` 控制 232px ↔ 76px，宽度、内边距和文字透明度都有过渡；状态写入 `config.ui.sidebarCollapsed`。
- 壁纸模式不再隐藏侧栏；标题栏和状态栏隐藏，侧栏变成半透明玻璃层。
- 信息从侧栏底部移到“设置 → 关于”，侧栏只保留页面、设置和极简时钟。

### 设置浮窗

- 设置从左侧抽屉改为右上角浮动窗口，`transform-origin: top right`，打开时 `settings-window-pop` 有轻微过冲的 Q 弹动画；关闭是短促的缩放淡出。
- Tab 为：页面 / 组件 / 插件 / 外观 / 背景 / 关于。组件、插件、外观仍复用原设置表单，不改变现有数据结构。
- `data-motion="off"` 或 `subtle` 会关闭/弱化弹窗动画，和原有动效设置一致。

### 背景

- 支持 `theme`（主题渐变）、`image`（静态图片）、`video`（循环视频）、`none`（纯色）。
- 背景地址支持 HTTPS、`file:///`，Wallpaper Engine 下由用户属性 `backgroundfile`（file 类型）或 `backgroundurl` 提供；Windows 路径会规范化为 `file:///C:/...`。
- `backgroundopacity`（0–1）、`backgroundblur`（0–40px）、`backgrounddim`（0–0.8）是独立背景层参数，不影响组件透明度。
- `cardopacity` 现在对应“全局组件不透明度”：只改卡片、Dock、媒体卡和状态条的底色，不碰文字和图标；设置页也有同名滑块（`config.componentOpacity`）。壁纸属性被手动改成非默认值时以属性为准；仍为默认 0.78 时允许设置页覆盖。
- 视频使用 `<video muted loop playsinline>`，壁纸暂停时通过 `gh-wallpaper-pause` 暂停/恢复；普通浏览器预览不会收到 Wallpaper 属性，使用设置里的默认值。
- Web 壁纸的视频背景受 CEF 限制，只保证 WebM / OGV / OGG；MP4、MOV、MKV 等不能直接播放（文件选择器也可能过滤掉）。设置页会给出 ffmpeg 转换提示，视频加载失败时会显示错误 toast。

### 待机隐藏

- 设置 → 外观 →「待机隐藏」可开启/关闭，并设置等待时间（默认 60 秒，范围 5–3600 秒）。
- 在这段时间内没有指针、触摸、键盘、滚轮操作时，桌面壳（侧栏、卡片、Dock、状态条、媒体卡和音频可视化）会在 0.7 秒内淡出，只保留背景图片/视频和背景暗色遮罩。
- 隐藏后**单击任意位置**恢复；键盘操作也会恢复。打开设置浮窗或弹窗时暂停计时，避免调设置时突然消失。
- 纯前端实现，配置存 `localStorage`，不依赖 companion；视频背景在隐藏期间继续播放，音频/媒体状态不受影响。
- Wallpaper Engine 的桌面图标仍在壁纸之上；需要点击恢复时，右键托盘图标 →「隐藏桌面图标」，或执行 `wallpaper64.exe -control hideIcons`。要快捷键，可给这条命令建一个 Windows 快捷方式，再在快捷方式属性的“快捷键”里绑定。

### 任务栏安全区

- Windows 任务栏会盖住 Web 壁纸的底部；壁纸模式启动时会读取 `screen.availHeight` 与 `screen.availTop`，把侧栏、Dock、状态条、播放条、Toast 和设置浮窗限制在任务栏上方。
- 自动值不合适时，可在 设置 → 外观 →「任务栏安全区」手动调整 0–120px；0 表示自动，手动值优先。
- 背景层仍然铺满整个屏幕，只有交互内容让出任务栏区域，不会在底部留下明显的色块。

### 系统媒体长条双行歌词

- 壁纸底部的系统媒体条改为长条布局：封面、曲名/歌手、当前歌词、下一句歌词和进度时间都收在同一个长条里。
- 歌词由标准插件 `static/plugins/lyrics.js` 提供（`view: "html"` 卡片，同时把结构化的 `lines` 交给媒体条）。取词顺序是本地 LRC → companion 多源聚合 → 纯前端 [LRCLIB](https://lrclib.net/)：连接 companion 时优先走 `GET /api?op=lyrics&resolve=1`（QQ 音乐逐字 + 翻译优先，网易云 / 酷狗 / LRCLIB 并发，统一 Jaro-Winkler 评分，≥80 分直接采纳，128 条内存缓存）；没有 companion 或它没启动时，插件自己直连 LRCLIB，用同一套评分挑一条。
- 旧版 `/lyrics` 数组契约保留：不带 `resolve=1` 时仍返回候选列表，第三方脚本和旧页面不受影响。
- 当前句按播放进度高亮；第二行优先显示下一句，没有下一句时留空。长句在条内省略，不横向滚动。
- 系统里同时存在多个 SMTC 会话时（例如浏览器标签、游戏启动器也会注册媒体会话），可在 壁纸设置 →「只监听媒体应用」填应用名关键字（`网易云` / `QQ音乐` / `Spotify` / `cloudmusic` 等）。companion 的 `GET /media/status` 现在返回全部 `sessions`，壁纸桥在前端按关键字筛选；没有命中时媒体条显示「未找到媒体应用」并列出当前可用应用，不会退回别的进程。留空则保持原来的“系统当前会话”行为。
- 歌词请求只在曲目变化时发起，结果在内存中缓存最近 24 首；切歌会取消上一首未完成的请求。
- 没有网络、所有来源都没有对应歌曲或歌曲没有同步歌词时，媒体条仍然显示曲名/歌手/进度，歌词区显示“暂无同步歌词”或加载失败提示。LRCLIB 对中文歌覆盖较差，纯前端模式下中文歌经常没有歌词，这是有无 companion 体验差距最大的一项。
- `static/js/lyrics-engine.js` 已删除：页面不再有内置取词模块，壁纸桥（`loadLyrics` → `lookupLyrics`）和底部播放条都通过宿主暴露的 `window.MypageLyricsLookup` 调用同一个插件。
- 这是壁纸内的前端请求，不读取本地音乐库、不上传音频，也不依赖 companion；Wallpaper Engine 的 CEF 网络能力受限时需要以真机为准。

### 壁纸库快速选择

- Web Wallpaper API 没有枚举已安装壁纸的入口，不能直接“列出壁纸库”。当前实现由 companion 在 Windows 本机读取：
  - `steamapps/common/wallpaper_engine/projects/myprojects`
  - `projects/431960`（复制/备份的 Workshop 项目）
  - `projects/backup`
  - `steamapps/workshop/content/431960`
- Steam 根目录通过环境变量、默认安装路径、注册表和 `steamapps/libraryfolders.vdf` 发现；每个项目只读 `project.json` 和项目内 `preview` / `file`，不修改文件，不上传数据。
- 新增接口：
  - `GET /wallpapers?token=...`：返回项目标题、类型、来源、封面 URL、可用视频 URL；
  - `GET /wallpaper-cover?id=...&token=...`：封面图；
  - `GET /wallpaper-media?id=...&token=...`：WebM / OGV 视频，支持 Range；
  - `POST /wallpaper-open?id=...&token=...`：仅对 Scene 项目开放，调用本机 `wallpaper64.exe -control openWallpaper -file ...` 让 Wallpaper Engine 真正加载该 Scene。
- 设置 → 背景 → “从壁纸库选择”打开封面网格，支持搜索和刷新。图片项目/Web 项目使用 `preview` 作为静态背景；`video` 项目只有在文件为 WebM/OGV 时才直接作为视频背景，MP4 等使用封面。
- 原生 Scene 使用 Wallpaper Engine 的私有场景运行时，不能嵌进 Web 壁纸的 CEF 页面渲染。未内置运行时的 Scene 会先应用 `preview` 封面，并显示「用 WE 打开」按钮；点击后会切换桌面壁纸到该 Scene（Mypage 会暂时被替换）。
- 选择结果写入 `config.background.source = "library"` 和 `libraryId` / `libraryKind`；运行时用当前 companion 地址和 token 重新拼资源 URL，所以 companion 重启后 token 变化不会把旧 token 钉死在配置里。
- 壁纸属性显式设置了 `backgroundtype` / `backgroundurl` / `backgroundfile` 时仍优先；否则设置页选中的壁纸库背景会生效。

### 主机数据

- 壁纸模式只读 Wallpaper API：`applyGeneralProperties` 的 FPS、媒体监听器、128 频段音频、用户属性；运行状态组件显示“数据源：Wallpaper API”，不再走 Go 后端或主机 CPU/磁盘接口。
- 普通浏览器仍显示页面级 JS 堆、DOM 节点、存储和 FPS 估算；两种来源在“关于”里明确区分。
- 这不是系统总占用：Web API 不暴露 CPU、内存、磁盘、进程，Wallpaper Engine 也不提供这类接口。

## 还需要在 Windows 上验证

当前执行环境是 Linux，以下项目只能做静态/浏览器模拟，不能替代真机：

- [ ] Wallpaper Engine 实际导入 ZIP 后的项目目录和 `project.json` 识别；
- [ ] `window.wallpaperRegisterMedia*` 监听器名称、播放状态常量与当前版本一致；
- [ ] `supportsaudioprocessing` 是否被自动保留；
- [ ] 桌面图标隐藏后鼠标/键盘事件是否按预期到达 Web 壁纸；
- [ ] companion 的 `WScript.Shell` 解析、图标提取和 `cmd /c start` 在中文/空格路径下正常；
- [ ] companion 在真实 Steam / Wallpaper Engine 路径下能发现 myprojects / Workshop 项目，`project.json` 的 preview/file 字段与当前版本一致；
- [ ] 壁纸库封面能跨 `file://` CORS 加载，WebM / OGV 视频能播放，MP4 正确回退封面；
- [ ] 壁纸属性手动改过 `cardopacity` 后，设置页“全局组件不透明度”与属性优先级符合预期；
- [ ] 待机隐藏的计时、单击恢复、设置窗打开时不触发，在 Wallpaper Engine 桌面层级下正常；
- [ ] 多显示器、超宽屏、21:9、4K 缩放；
- [ ] Wallpaper Engine 暂停/恢复时媒体和音频循环是否冻结；
- [ ] 断网时主页插件是否优雅降级（当前静态版有部分 fixture，不是全部）。

## 下一步优先级

1. **Windows 真机回归**：导入、媒体、音频、背景图片/视频、暂停/恢复。
2. **companion 产品化**：托盘图标、开机启动、图标缓存、扫描进度、端口冲突处理。
3. **背景与属性面板继续打磨**：给 `backgroundfile` 增加更明确的文件类型提示，补视频解码失败的降级；当前已有背景类型、文件/地址、组件/背景透明度、模糊和遮罩属性，以及壁纸库选择。
4. **离线资源**：把插件商店和常用接口 fixture 打包进项目，减少断网空白。
5. **性能**：音频 canvas 降采样、媒体封面缓存、低帧率模式；不要在有 4K 多屏时每帧重绘全屏。
6. **可选**：如果确实需要“单文件导入”，研究 **Scene** 版（`.pkg`）而不是 Web；SceneScript 没有 HTML，需要另做一套场景 UI，不能直接复用当前主页。

