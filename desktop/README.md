# Mypage Desktop（C# 桌面覆盖层）

这是 `feat/csharp-desktop-overlay` 分支的迁移工程：把原来的「Wallpaper Engine Web 壁纸 + Go companion」改为一个独立的 Windows 桌面应用。

**主 `README.md` 由项目所有者维护，本目录的说明不会去改动它。**

## 当前实现范围

第一版先把可运行骨架和核心链路搭起来：

- 一个 C# / WPF 进程，内嵌 Kestrel，本地 `127.0.0.1` HTTP 服务，不再有独立 Go companion 进程。
- 桌面覆盖层：透明、置顶、覆盖工作区；只显示 `static/index.html` 里的组件网格（`?desktop=1`）。
- 点击穿透：页面把组件/弹窗矩形上报给 C#，`WM_NCHITTEST` 在空白处返回 `HTTRANSPARENT`，在组件上返回 `HTCLIENT`。
- 控制台窗口：托盘双击打开完整现有 UI（设置、插件市场等），复用同一套 `static/`。
- 原生能力：`/health`、`/sysinfo`、`/shortcuts`、`/clipboard`、`/open-url`、`/launch`、`/api` 已直接走 Win32/COM，不调用 PowerShell。
- 前端注入：`window.__MYPAGE_NATIVE__` 提供本地服务地址和 token，原有 `companionBase()` 会优先使用它。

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

不向 `explorer.exe` 注入 DLL。覆盖层是独立顶层窗口，通过前台窗口类名判断是否在桌面；Explorer 重启不会带走应用进程。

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

## 还没迁移完的能力

这些是下一步，不是当前骨架已实现：

- `/media`、`/media-file`、SMTC 媒体会话与封面。
- `/lyrics`、`/arknights`、天气等网络聚合。
- `/convert`、`/convert-file`、ffmpeg 子进程与 Range 流。
- `/plugins` 安装/卸载、插件市场、插件待安装队列。
- `/wallpapers`、`/wallpaper-*`：WE 壁纸库专属接口，独立应用应改为 Windows 壁纸库或删除。
- 快捷方式图标提取（当前返回空 `icon`，UI 会用默认图标）。
- 托盘图标目前是系统默认图标，后续换成项目图标。
- 单文件发布：WebView2 原生加载器对 single-file 不友好，先用文件夹发布。

## 关键取舍

- **保留 companion HTTP 契约，而不是重写一套 JS 桥**：现有插件 Worker、`PluginHostApi`、`companion.call` 都按这套路径工作；C# 在进程内实现同名接口，迁移成本最低，插件兼容性最好。
- **不依赖 WE**：没有 `webwallpaper32.exe`、没有 `shortcutsurl` 属性，桌面版通过注入的 `__MYPAGE_NATIVE__` 找到本地服务。
- **背景先交还 Windows**：覆盖层模式隐藏 `.page-bg`，桌面壁纸由 Windows 自己显示；后续再决定是否接管图片/视频/Scene 背景。
- **Scene 不在本轮范围**：WE Scene 是 WE 自研 native 渲染器，不是 CEF，通用 Scene 没有公开 SDK；现有 `static/scene/blackhole`、`earth` 是手工 WebGL 近似，不是通用 Scene 引擎。
