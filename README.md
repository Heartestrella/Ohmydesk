# wallpaper_mypage

**Mypage（UI）** 的 Wallpaper Engine Web 壁纸独立仓库：静态主页 + 本地 companion + 可手动导入的 WE 项目包。

这个仓库只保留 Wallpaper 相关代码，不再包含 Go 后端、Python 插件、Cloudflare Worker 或数据库。UI 标题统一为 **Mypage（UI）**，工程 / 二进制 / 产物统一使用 `wallpaper_mypage`。

## 内容

- `static/`：主页前端（无构建、无依赖），桌面组件、页面、设置浮窗、插件、主题与背景。
- `wallpaper_mypage/`：Wallpaper Engine 工程文件、版本、安装脚本和 companion。
- `wallpaper_mypage/companion/`：本地伴生服务；Windows 原生 Win32 GUI，提供快捷方式、媒体键、剪贴板、系统信息、壁纸库、本地媒体转发和全格式转换。
- `scripts/build-wallpaper.mjs`：复制 static、注入桥接脚本、编译 companion、输出 ZIP。
- `docs/WALLPAPER.md`：Wallpaper Engine API 边界、companion 方案和打包说明。

## 新功能

- **自由桌面布局**：设置 → 外观 → 自由桌面布局。开启后关闭网格吸附，组件可任意摆放、重叠和自由缩放；关闭后回到原来的网格布局。右键组件可「钉住位置」（禁止拖动/缩放）和「置于顶层」。
- **FX / 股票走势插件**：内置 `market` 插件，股票日线用 Twelve Data，外汇用 Frankfurter，统一显示区间涨跌幅；可在组件设置里切换外汇 / 股票 / 双栏，Twelve Data key 可填 `demo`（仅 AAPL）或自己的 key。
- **companion 原生 GUI + 全格式转换器**：纯 Win32/GDI 窗口，不使用 WebView 或浏览器。把任意视频 / 音频 / 图片拖进窗口，或在「格式」菜单选目标格式，即可转成 MP4、MKV、WebM、MOV、AVI、GIF、MP3、WAV、FLAC、M4A、OGG、OPUS、PNG、JPG、WebP；启动时自动探测 NVENC / QSV / AMF / VideoToolbox，硬件编码失败自动回退软件编码。勾选「自动转码」时拖入即转，也可以关掉后手动点「开始转换」。
- **壁纸库 / 快捷方式 / 媒体**：保持原有 companion API，壁纸库快速选择、系统媒体条、剪贴板、系统信息、本地 WebM 流式转发继续可用。

## 构建

```bash
node scripts/check-plugins.mjs
node scripts/check-wallpaper.mjs
node scripts/build-wallpaper.mjs
```

需要 Node 18+ 和 Go 1.23+。构建产物：

- `build/wallpaper_mypage/wallpaper_mypage/`：可直接导入的 WE 项目目录；
- `dist/wallpaper_mypage-<version>.zip`：手动导入包；
- `wallpaper_mypage/companion` 会交叉编译为 `wallpaper_mypage-companion.exe`。

如果本机没有 Go，构建脚本会退化为把 companion 源码放进包内，不会伪造 exe。

## companion 与 ffmpeg

`wallpaper_mypage-companion.exe` 默认启动原生窗口并监听 `127.0.0.1:17321`，窗口里可以复制带 token 的地址。

转换器按以下顺序找 ffmpeg：

1. companion 同目录的 `ffmpeg.exe`；
2. companion 同目录的 `ffmpeg\ffmpeg.exe` 或 `ffmpeg\bin\ffmpeg.exe`；
3. 系统 `PATH` 里的 `ffmpeg`。

没有 ffmpeg 时窗口会明确提示，转换按钮禁用，不会静默失败。支持的输出格式：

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
