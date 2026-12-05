# wallpaper_mypage · Wallpaper Engine 本地 Web 壁纸

**Mypage（UI）** 的 Wallpaper Engine Web 壁纸工程。复用仓库根目录的 `static/` 主页，增加 Wallpaper Engine 属性、系统媒体长条双行歌词、音频可视化、桌面应用卡片、可收缩侧栏、多主页面、背景层、待机隐藏、壁纸库快速选择，以及自由桌面布局。

## 构建

```bash
node scripts/build-wallpaper.mjs
```

产物：

- `build/wallpaper_mypage/wallpaper_mypage/`：可直接导入的项目目录；
- `dist/wallpaper_mypage-<version>.zip`：手动导入包。

构建脚本会用 `GOOS=windows` 编译 `wallpaper_mypage/companion` 为 `wallpaper_mypage-companion.exe`；如果本机没有 Go，会退化为复制源码。

## 导入

1. 解压 ZIP；
2. 把 `wallpaper_mypage` 放进：
   `...\Steam\steamapps\common\wallpaper_engine\projects\myprojects\`
3. 打开 Wallpaper Engine，在 Installed 里选择 **Mypage（UI）**；
4. 或运行 `install.ps1`，它会复制、启动 companion、调用 CLI。

## companion

运行 `companion\wallpaper_mypage-companion.exe` 会打开原生 Win32 窗口：

- 顶部显示本地服务地址，点「复制地址」复制带 token 的完整 URL；
- 把地址填到壁纸属性「快捷方式 / 壁纸库助手地址」；
- 窗口下半部分是「视频转 WebM」：把 MP4 / MOV / MKV 拖进去，或点「选择视频」，自动生成同名 `.webm`；
- ffmpeg 查找顺序：companion 同目录 → `ffmpeg\bin` → 系统 PATH → 自动下载的那份；
- **自动获取**：都没有时，第一次转换会自动从官方构建（BtbN / gyan.dev）下载 ffmpeg 到
  `%LOCALAPPDATA%\wallpaper_mypage\bin`，校验能运行后追加进用户 PATH（HKCU，不需要管理员）；
  托盘菜单也有「下载 ffmpeg」。想用国内镜像就设 `MYPAGE_FFMPEG_URL`，
  想固定校验就设 `MYPAGE_FFMPEG_SHA256`，不想改环境变量就设 `MYPAGE_FFMPEG_NO_PATH=1`；
- 全部为本机处理，不使用 WebView、CEF 或浏览器。

它只读取桌面/公共桌面/OneDrive 桌面的 `.lnk` / `.url`，不会上传任何数据。

## 背景与透明度

右键壁纸 → 属性：

- `背景类型`：主题渐变 / 静态图片 / 循环视频 / 纯色；
- `背景文件`：选择图片或视频；
- `背景地址`：可填 HTTPS 或 `file:///`，优先于文件；
- `背景不透明度`、`背景模糊`、`背景暗色遮罩`：只影响背景层；
- `全局组件不透明度`：只改卡片、Dock、媒体卡和状态条的底色，不影响文字/图标。

设置浮窗的「背景」页也有两个独立滑块：`全局组件不透明度` 和 `背景不透明度`。普通浏览器预览使用设置里的值；壁纸模式如果显式改了属性，以属性为准。

Web 壁纸的视频背景只支持 **WebM / OGV / OGG**。MP4 等格式即使作为属性能选中，CEF 也不保证能播；壁纸库列表会自动对这类视频使用封面图。

## 自由桌面 / 钉住 / 顶层

设置 → 外观 →「自由桌面布局」：

- 关闭时保持原来的网格吸附和防重叠；
- 开启后组件使用自由像素坐标，可任意摆放、重叠和缩放；
- 右键组件 →「钉住位置」后不能拖动/缩放；
- 右键组件 →「置于顶层」后始终显示在其他组件上方；
- 位置、尺寸和状态写入配置。

## 待机隐藏

设置 → 外观 →「待机隐藏」：

- 可开启/关闭，等待时间默认 60 秒，范围 5–3600 秒；
- 超时后侧栏、卡片、Dock、状态条、媒体卡和音频可视化淡出，只留背景图片/视频；
- 单击任意处恢复，键盘操作也会恢复；
- 设置浮窗或弹窗打开时不会触发。

## 壁纸库快速选择

1. 启动 `companion\wallpaper_mypage-companion.exe`，点「复制地址」；
2. 在设置 → 背景里填入「助手地址」，或把地址填到壁纸属性「快捷方式 / 壁纸库助手地址」；
3. 点「从壁纸库选择」，会读取 Wallpaper Engine 的 `projects/myprojects`、`projects/431960`、`projects/backup` 和 Steam Workshop `431960` 项目；
4. 点封面即可把图片设为背景；视频项目在文件为 WebM/OGV 时直接作为视频背景，其他类型使用 `preview` 封面图。

Web Wallpaper API 没有枚举壁纸库的接口，所以这一步必须经过本地 companion；它只读 `project.json` 和项目内资源，不上传数据、不修改壁纸项目。

## 主页面与设置

- 左侧栏可以在「页面」里新建、改名、换图标、删除；每个页面有独立组件布局。
- 侧栏可收缩到 76px，状态会保存。
- 设置是右上角浮窗，包含页面 / 组件 / 插件 / 外观 / 背景 / 关于；运行时信息集中在「关于」。
- 壁纸模式的主机数据来自 Wallpaper API（FPS、媒体、128 频段音频），不经过 Go 后端。
- 系统媒体条会按曲名/歌手从 LRCLIB 获取同步歌词，显示当前句 + 下一句；没有网络或没有同步歌词时只显示曲目信息，不影响播放。
- 系统里同时有多个媒体会话（浏览器、游戏启动器也可能注册 SMTC）时，在壁纸属性「只监听媒体应用」填 `网易云` / `QQ音乐` / `Spotify` 等关键字，媒体条和歌词就只跟随该应用；留空表示系统当前会话。

## 重要

- `project.json` 的 `visibility` 是 `private`，不要发布 Workshop。
- `.pkg` 是 Scene 壁纸格式，Web 壁纸没有官方 `.pkg` 编译路径；本工程产出 ZIP。
- 详细调研、API 边界和待验证项见 [`../docs/WALLPAPER.md`](../docs/WALLPAPER.md)。
