# Wallpaper-MYPage · companion 依赖对照（0.5.11）

本表基于仓库实际代码核对：`wallpaper_mypage/companion/main.go` 的路由、`static/plugins/*.manifest.json` 的 `companion` 声明、`wallpaper_mypage/wallpaper-bridge.js` 与 `static/js/app.js` 的调用点。

结论先放前面：**没有 companion，壁纸仍然能看、能换纯前端背景、插件照常跑；只有「系统级」能力会失效**——桌面快捷方式、壁纸库、本地视频、媒体控制、剪贴板、系统状态。歌词只是体验降级，不是硬依赖。

## 1. 硬依赖（没有 companion 直接不可用）

| 功能 | 没有 companion 的表现 | 需要的接口 | 调用方 |
| --- | --- | --- | --- |
| 桌面应用 Dock（列出 / 图标 / 双击启动） | 列表为空，提示「快捷方式助手未启动」；点了没反应 | `GET /shortcuts`、`POST /launch`、`GET /icon/` | `static/plugins/shortcuts.js`（manifest 已声明 `shortcuts`、`launch`） |
| 壁纸库选择（列表 / 封面 / 视频预览） | 弹窗报错，列不出任何壁纸 | `GET /wallpapers`、`GET /wallpaper-cover`、`GET /wallpaper-media` | `app.js` `openWallpaperLibrary` 等 |
| 已选壁纸库背景的持续显示 | companion 停掉后封面 / 视频 404、空白 | 同上（每次渲染重新拼 URL） | `app.js` `mediaUrl` |
| 本地视频背景（绝对路径 / `file:///`） | CEF 报 `MEDIA_ELEMENT_ERROR`，视频不播 | `GET /media-file?path=` | `app.js` `localMediaPath` / `mediaUrl` |
| 媒体条 上一首 / 播放暂停 / 下一首 | 按钮还在，点击静默无效 | `POST /media`、`POST /media/seek`、`GET /media/status` | `wallpaper-bridge.js` `mediaControl` |
| 剪贴板「粘贴」按钮 | `navigator.clipboard` 在 CEF 里经常一直 pending | `GET /clipboard` | `app.js` 设置面板 |
| 打开外部链接（壁纸内拦截后转交系统浏览器） | 壁纸里点了不打开，只弹提示 | `POST /open-url` | `app.js` / `bridge` |
| 视频格式转换（video → webm/mp4） | 上传视图直接报「companion 未启动」 | `POST /convert`、`/convert/status`、`/convert/file` | `static/plugins/converter.js`（manifest 声明 `convert`） |

## 2. 部分依赖（有降级）

| 功能 | 有 companion | 没有 companion |
| --- | --- | --- |
| 歌词 | `GET /api?op=lyrics&resolve=1`：QQ 音乐逐字 + 翻译优先，网易云 / 酷狗 / LRCLIB 并发，统一评分，128 条缓存 | 插件自动回退纯前端 LRCLIB，同一套评分；**中文歌命中率明显下降**（LRCLIB 对中文曲库覆盖差），英文歌基本可用 |
| 系统状态卡 | CPU / 内存 / 磁盘 / 开机时长 | 只显示 FPS，其余显示「companion 未连接」 |
| 本地图片背景 | `GET /media-file` 流式转发 | 回退 `file:///`，未在真机全面验证 |
| 媒体条元数据 | SMTC 增强模式，封面 / 进度 / 播放状态更准 | 只用 Wallpaper Engine 属性，部分播放器没有 duration / 封面 |

## 3. 完全不需要 companion

- 29 个官方插件里的 26 个（`github`、`lunar`、`music`、`player`、`npm`、`rss`、`bookmarks`、`worldclock`、`ipinfo`、`quote`、`holidays`、`password`、`json`、`hello`、`timestamp`、`codec`、`color`、`market` 等），只走 manifest 里声明的 `cors`。
- 页面能力：拖拽布局、多主页面、主题 / 强调色、透明度、待机隐藏、屏幕键盘、插件安装与权限弹窗。
- 背景：主题渐变、HTTPS 图片 / 视频、Wallpaper Engine 场景（Scene）播放。
- 音频可视化、FPS 采样、时钟。

## 4. 歌词的两条路径

```
lyrics.js
  ├─ 本地 LRC（设置里粘贴）        → 命中即用，0 网络请求
  ├─ companion.get('lyrics', resolve=1)
  │     ├─ qqmusic 优先（逐字 + 翻译）
  │     └─ netease / kugou / lrclib 并发，Jaro-Winkler 统一评分
  └─ 上面失败 → ctx.fetchJson(lrclib.net)，同一套评分裁决
```

- manifest 只声明 `companion: ["lyrics"]`、`cors: ["https://lrclib.net"]`、`apis: ["http","storage"]`，没有 `*`，安装时是低风险。
- 0.5.10 及更早的 companion 没有 `resolve` 参数，只返回候选数组；插件会自己在页面里打分裁决，不会因为旧版直接掉到「没有歌词」。
- 已知限制：汽水音乐搜索接口返回空体（provider 保留但不可用）；网易云公开搜索对热门歌常返回翻唱；LRCLIB 中文覆盖差。

## 5. 关键误区

1. **companion 不是通用代理**：只转发 `main.go` 注册过的那批路由，不能拿它绕任意 CORS；插件 HTTP 仍受 manifest `cors` 限制。
2. **插件拿不到 companion 地址和 token**：`ctx.companion.get` 由宿主注入 token，`weapi.props` 里的 `shortcutsurl` / token 会被抹掉。
3. **`/lyrics` 有两种契约**：不带 `resolve=1` 是候选数组（兼容旧页面 / 第三方脚本），带 `resolve=1` 是裁决后的单条结果。改协议时要同时考虑两边。
4. **Worker 里没有 `fetch`**：插件不能绕过宿主直连网络；`lockNetwork()` 在 import 插件前就把 `fetch` / `XHR` / `WebSocket` 置空了。
5. **壁纸库只支持 Windows**：`list-shortcuts.ps1` / `wallpaper64.exe` 都是 Windows 路径，Linux / macOS 只能跑 companion 的其它接口。

## 6. 自测清单（关掉 companion 逐项过）

- [ ] 壁纸仍能加载，背景（HTTPS 图片 / 视频 / Scene）正常。
- [ ] 桌面 Dock 显示「未启动」提示，不报错刷屏。
- [ ] 媒体条曲名 / 歌手 / 进度仍在，歌词回落 LRCLIB（英文歌应能出词）。
- [ ] 歌词插件卡片能手动「重新匹配」，失败时给出 hint 而不是白屏。
- [ ] 插件商店能安装 / 卸载，权限弹窗正常。
- [ ] 打开 companion 后，歌词来源变成 `qqmusic` 或 `netease`，逐字标记出现。

## 7. 代码索引

| 能力 | 前端 | companion |
| --- | --- | --- |
| 歌词取词 | `static/plugins/lyrics.js`；`app.js` `lookupLyrics`；`bridge` `lookupLyrics` | `lyrics.go` `handleLyrics` / `handleResolveLyrics`；`lyrics_agg.go` `FetchLyrics`；`lyrics_providers.go` / `lyrics_parse.go` / `lyrics_crypto.go` |
| 插件宿主 | `app.js` `PluginHostApi` / `pluginCompanionCall` / `window.MypageRunPlugin` | `api.go` `handleAPI` |
| 桌面应用 | `static/plugins/shortcuts.js` | `main.go` `handleShortcuts` / `handleLaunch` / `list-shortcuts.ps1` |
| 壁纸库 | `app.js` `openWallpaperLibrary` | `library.go` / `library_http.go` |
| 本地媒体 | `app.js` `mediaUrl` | `main.go` `handleMediaFile` |
| 媒体控制 | `bridge` `mediaControl` | `media_windows.go` / `media_status_windows.go` |
| 格式转换 | `static/plugins/converter.js` | `convert_api.go` / `convert.go` |
