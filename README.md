## Wallpaper-MYPage

该项目完全开源 所有产物均通过action上传 可放心使用
> 请确保不要安装不信任的插件

> 由于WallPaper Engine CEF沙箱限制 大部分插件所需的权限需要通过companion.exe辅助运行

## 运行演示

![演示](演示.webp)


## 功能特点
1. 该壁纸项目基于HTML实现可交互式操作
2. 项目提供**插件开发基座**可通过安装插件扩展功能
3. 保留加载**极大多数 Wallpaper Engine插件的支持（包括场景类）**

## ISSUE
> 发布**issue**请先查阅规范：占位链接

## 下载安装
1. 在 [Releases](https://github.com/Heartestrella/Wallpaper-mypage/releases) 下载对应架构的完整包：
   - `wallpaper_mypage-<版本>-windows-amd64.zip`：Windows x64（Intel / AMD）
   - `wallpaper_mypage-<版本>-windows-arm64.zip`：Windows ARM64
2. 解压后按包内 `INSTALL.txt` 导入 Wallpaper Engine；需要单独更新已有工程时使用 `*-update.zip` 和其中的 `install-update.ps1`。
3. 也可以直接下载 `wallpaper_mypage-companion-windows-*.exe` 单独运行 companion。

每个 Release 附带 `SHA256SUMS.txt`，下载后可校验文件完整性。

> 发布由 `.github/workflows/release.yml` 自动完成：推送 `v*` tag（例如 `v0.6.1`）后，会先校验 tag 与 `wallpaper_mypage/version.json` 一致，再构建 Windows amd64 / arm64 companion、完整包和更新包，最后上传到 GitHub Releases。

## companion 面板

- Windows amd64 的 companion 面板使用 [Fyne](https://github.com/fyne-io/fyne)（需要 OpenGL / CGO），提供「概览」「插件管理」「插件市场」「壁纸设置」四个页面。
- 插件安装状态由壁纸页在启动、安装、移除、更新时同步到 companion，保存在 `%LOCALAPPDATA%\wallpaper_mypage\plugins.json`；面板可以启用、禁用或删除已安装插件。禁用插件不会出现在壁纸页；删除会保留 tombstone，壁纸页下一次加载时移除对应卡片。
- 插件市场读取壁纸工程里的 `plugins/plugins.json`，可以按名称、ID、描述或标签搜索。companion 点「安装」只会把内置插件加入 `pending` 队列；壁纸页下一次同步（约 15 秒内）会按 manifest 创建 jsplugin 卡片，再反向上报给 companion 并清掉 pending。`source: repo` 的外部仓库插件仍在壁纸页安装。
- 壁纸设置页可以修改主题、强调色、组件透明度、主页组件开关、快捷方式数量，以及背景类型/地址/透明度/模糊/暗色遮罩。设置保存在 `%LOCALAPPDATA%\wallpaper_mypage\wallpaper-settings.json`，不会改写安装目录的 `project.json`；保存后通过 Wallpaper Engine 的 `-control applyProperties` 尝试立即应用，需要 Wallpaper Engine 正在运行。
- 接口层也提供 `GET /plugins/catalog`、`POST /plugins/install`、`POST /plugins/install/cancel` 和 `GET|POST /settings`（均需 token），方便后续网页端或脚本接入。
- Windows arm64 暂时继续使用旧 Win32/GDI 面板（Fyne 当前没有 Windows arm64 桌面工具链），不包含插件市场/壁纸设置页。
- 从源码构建 Windows amd64 时需要 MinGW（如 `x86_64-w64-mingw32-gcc`）；`scripts/build-wallpaper.mjs` 会自动为 amd64 打开 `CGO_ENABLED=1`。

## 歌词

- 歌词是标准插件 `static/plugins/lyrics.js`（`plugins.json` 已登记，`lyrics.manifest.json` 声明 `cors: lrclib.net`、`apis: http/storage`、`companion: lyrics`）
- 取词顺序：本地 LRC → companion 多源聚合（QQ / 网易云 / 酷狗 / LRCLIB，统一评分）→ 纯前端 LRCLIB 没有 companion 也能用，只是中文歌命中率明显下降
- 策略参考 [AF Media Bar](https://github.com/af-desktop/AF-Media-Bar)（MIT），声明见 [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md)

## 插件

- 注册表：`static/plugins/plugins.json`。官方内置插件用 `source: bundled`；第三方插件用 `source: repo` 只登记仓库地址，版本读插件仓库最新 tag，首次收录后发版不再改注册表。
- 插件模板：https://github.com/Heartestrella/Plugin-Template
- 开发规范：[`docs/PLUGIN-SPEC.md`](docs/PLUGIN-SPEC.md)
- 注册表与 PR 规范：[`docs/PLUGIN-REGISTRY.md`](docs/PLUGIN-REGISTRY.md)

> **开发规范中含有专门给agent看的开发文档 便于不会编程的人也能开发出自己所需的插件**


## License
项目使用 **MIT** 许可证
