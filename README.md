# wallpaper_mypage

**Mypage（UI）** 的 Wallpaper Engine Web 壁纸独立仓库：静态主页 + 本地 companion + 可手动导入的 WE 项目包。

这个仓库只保留 Wallpaper 相关代码，不再包含 Go 后端、Python 插件、Cloudflare Worker 或数据库。UI 标题统一为 **Mypage（UI）**，工程 / 二进制 / 产物统一使用 `wallpaper_mypage`。

## 内容

- `static/`：主页前端（无构建、无依赖），桌面组件、页面、设置浮窗、插件、主题与背景。
- `wallpaper_mypage/`：Wallpaper Engine 工程文件、版本、安装脚本和 companion。
- `wallpaper_mypage/companion/`：本地伴生服务；Windows 原生 Win32 GUI，提供快捷方式、媒体键、剪贴板、系统信息、壁纸库、本地媒体转发，并作为网页格式转换插件的本机 ffmpeg 后端。
- `scripts/build-wallpaper.mjs`：复制 static、注入桥接脚本、编译 companion、输出 ZIP。
- `docs/WALLPAPER.md`：Wallpaper Engine API 边界、companion 方案和打包说明。

## 新功能

- **滚轮替代**：Wallpaper Engine 的 Web 壁纸不转发 `wheel` / `mousewheel`；0.5.1 起在壁纸模式提供可滚动区域的上下/左右悬浮按钮和边缘自动滚动，普通浏览器仍使用原生滚轮。
- **自由桌面布局**：设置 → 外观 → 自由桌面布局。开启后关闭网格吸附，组件可任意摆放、重叠和自由缩放；关闭后回到原来的网格布局。右键组件可「钉住位置」（禁止拖动/缩放）和「置于顶层」。
- **FX / 股票走势插件**：内置 `market` 插件，股票日线用 Twelve Data，外汇用 Frankfurter，统一显示区间涨跌幅；可在组件设置里切换外汇 / 股票 / 双栏，Twelve Data key 可填 `demo`（仅 AAPL）或自己的 key。
- **网页内置格式转换插件**：设置 → 插件 → 安装「格式转换」后，在卡片里拖入视频 / 音频 / 图片，选择格式，查看上传与 ffmpeg 进度，完成后直接下载。支持 MP4、MKV、WebM、MOV、AVI、GIF、MP3、WAV、FLAC、M4A、OGG、OPUS、PNG、JPG、WebP；GPU 编码会自动探测，失败时回退软件编码。companion 只做本机后端，转换界面全部在壁纸网页里。
- **桌面应用卡片**：原固定 `#we-dock` 已移除，桌面快捷方式改由标准 `shortcuts` JS 插件渲染成图标网格；卡片可拖动/缩放，点图标通过 companion `/launch` 启动应用。Wallpaper Engine 首次加载会自动补一张「桌面应用」卡片，普通浏览器预览不会自动添加。
- **壁纸库 / 快捷方式 / 媒体**：保持原有 companion API，壁纸库快速选择、系统媒体条、剪贴板、系统信息、本地 WebM 流式转发继续可用。

## 构建

```bash
node scripts/check-plugins.mjs
node scripts/test-plugins.mjs
node scripts/check-wallpaper.mjs
node scripts/build-wallpaper.mjs
```

`test-plugins.mjs` 会逐个加载 `static/plugins/*.js`，检查插件导出、设置字段、`settingsHtml` / `html` 视图的 CEF 风险，并用 mock `ctx` 执行一次 `run()`：

```bash
npm run test:plugins          # 契约 + 设置 + 运行时冒烟
npm run test:plugins:strict   # 警告也按失败处理
node scripts/test-plugins.mjs --filter=market
```

它不能替代 Windows 实机验证：`Aw Snap! Crashpad_NotConnectedToHandler` 这类 CEF renderer 原生崩溃和外部 API 字段变化，仍需在 Wallpaper Engine 里实际打开插件设置、执行一次插件来确认。

需要 Node 18+ 和 Go 1.23+。构建产物：

- `build/wallpaper_mypage/wallpaper_mypage/`：可直接导入的 WE 项目目录；
- `dist/wallpaper_mypage-<version>.zip`：手动导入包；
- `wallpaper_mypage/companion` 会交叉编译为 `wallpaper_mypage-companion.exe`。

如果本机没有 Go，构建脚本会退化为把 companion 源码放进包内，不会伪造 exe。

## companion 与 ffmpeg

`wallpaper_mypage-companion.exe` 默认启动原生窗口并监听 `127.0.0.1:17321`，窗口里可以复制带 token 的地址。窗口现在是服务状态页，只显示 ffmpeg / GPU 状态和网页插件入口；转换操作在壁纸网页的「格式转换」卡片里完成。固定 token 启动：

```powershell
wallpaper_mypage-companion.exe -token gh039test
```

转换接口：

- `POST /convert?token=...`：multipart 上传 `file`、`format`、`crf`、`gpu`；
- `GET /convert/status?token=...&id=...`：查询 `state` / `progress` / `stage` / `error`；
- `GET /convert/file?token=...&id=...`：下载转换结果。

转换器按以下顺序找 ffmpeg：

1. companion 同目录的 `ffmpeg.exe`；
2. companion 同目录的 `ffmpeg\ffmpeg.exe` 或 `ffmpeg\bin\ffmpeg.exe`；
3. 系统 `PATH` 里的 `ffmpeg`。

没有 ffmpeg 时 companion 窗口会显示未找到，网页插件会在开始转换时明确报错，不会静默失败。支持的输出格式：

- 视频：MP4 / MKV / MOV（H.264 + AAC）、WebM（VP9 + Opus）、AVI（MPEG-4 + MP3）、GIF；
- 音频：MP3 / WAV / FLAC / M4A / OGG / OPUS；
- 图片：PNG / JPG / WebP（取视频首帧）。

GPU 探测会结合显卡名称和 `ffmpeg -encoders`，并用一帧测试实际编码器能否初始化，避免只“编译进 ffmpeg”就误报。支持 NVENC、Intel QSV、AMD AMF、Apple VideoToolbox；硬件编码失败时自动重试纯软件参数，输出不会被半成品覆盖。

```bash
# 默认 WebM
wallpaper_mypage-companion.exe -convert input.mp4
# 指定格式和画质
wallpaper_mypage-companion.exe -convert input.mp4 -format mp4 -crf 28
# 关闭 GPU，强制软件编码
wallpaper_mypage-companion.exe -convert input.mp4 -format mkv -gpu=false
```

## 命名

- UI / 窗口标题 / WE 项目标题：`Mypage（UI）`
- 仓库 / 文件夹 / npm 包 / Go module / 二进制 / ZIP：`wallpaper_mypage`
- companion：`wallpaper_mypage-companion.exe`
- ZIP：`wallpaper_mypage-<version>.zip`

## License

MIT
