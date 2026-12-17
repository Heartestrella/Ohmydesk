# Ohmydesk Desktop（C# 桌面宿主）

主分支 `ohmydesk` 的桌面工程。它把原来的「Wallpaper Engine Web 壁纸 + Go companion」整体替换为 Windows 进程：C# 负责桌面层和本机能力，WebView2 负责渲染现有 `static/` UI，设置窗口由同一个宿主进程里的第二个 WebView2 承载。

## 运行

需要 Windows 10 2004+ x64、.NET 8 SDK（开发）或 Desktop Runtime（运行）、WebView2 Runtime。

```powershell
cd desktop\Ohmydesk.Desktop
dotnet build -c Release
.\bin\Release\net8.0-windows10.0.19041.0\win-x64\Ohmydesk.Desktop.exe --background
```

启动后：

1. 创建 `OhmydeskDesktop.Host` 原生窗口，挂到 explorer 桌面窗口树（默认 `WorkerWChild`）；
2. 启动进程内 `TestServer`，**不监听任何端口**；
3. WebView2 导航到虚拟主机 `https://ohmydesk.local/index.html?desktop=1`；
4. 托盘提供设置入口、桌面层级、显示/隐藏、退出；
5. 开始菜单的 `Ohmydesk 设置` 直接启动宿主 exe；宿主已在后台运行时，新实例只发一个命名事件，让第一个实例弹出设置窗口。

## 设置窗口

设置不再是独立 exe：`Views/ControlPanelWindow` 是宿主进程内的一个 WPF 窗口，里面再放一个 WebView2，加载同一份 `static/index.html#edit`。

- 页面、组件、插件、外观、关于这些页签全部复用前端既有实现；
- 窗口注入一段 CSS，把右上角 440px 的设置浮层铺满整个窗口，并隐藏壁纸、关闭按钮和滚动工具；
- 设置页通过 `ohmydeskBridge` host object 直接调用 `NativeHostBridge`，和桌面层共用同一个 `NativeHostService`，不存在跨进程通信；
- 关闭窗口即销毁这个 WebView2，内存释放；下次打开重新创建。

单实例行为：`Local\Ohmydesk.Desktop.SingleInstance` 保证只有一个宿主；第二个实例 Set `Local\Ohmydesk.Desktop.ShowSettings` 事件后退出，第一个实例收到事件后在 UI 线程打开设置窗口。托盘菜单、开始菜单、双击 exe 走的是同一条路。

## 通信

页面和主进程不再走 `127.0.0.1` HTTP：

- 普通 API：`static/js/native-bridge.js` 覆写 `window.fetch`，通过 `chrome.webview.hostObjects.ohmydeskBridge.Request(method, path, body, headers)` 直接调用 `NativeHostBridge`，C# 再用 `TestServer` 的 `HttpClient` 在进程内完成请求；设置窗口用的是同一个 host object，没有第二套桥；
- 二进制资源：`/media/`、`/media-file`、`/icon/`、`/wallpaper-cover`、`/wallpaper-media`、`/convert/file` 由 `WebResourceRequested` 在进程内取字节返回；
- 静态文件：`SetVirtualHostNameToFolderMapping("ohmydesk.local", staticRoot, Allow)`，没有本地静态服务器；
- `window.__OHMYDESK_NATIVE__` 包含 `embedded/native/standalone/desktopOverlay/settingsWindow/hitTest/transparent/version`，不再暴露 companion 地址、token 或 WE 属性。

## 桌面层与鼠标

`Native/DesktopHost.cs` 负责窗口树，`Native/DesktopHotZone.cs` 负责输入：

- `WM_NCHITTEST`：组件/侧栏/弹窗区域 `HTCLIENT`，空白区域 `HTCLIENT`（热区自己处理），图标区域 `HTTRANSPARENT` 让给 `DefView`；
- 空白左键/双击/框选：把 `WM_LBUTTONDOWN/UP/DBLCLK/MOUSEMOVE` 转发给 `DefView`，保留系统桌面操作；
- 空白右键：调用页面 `window.__ohmydeskContextMenuAt(x, y)`，弹出 Ohmydesk 页面菜单；
- `Shift + 右键` 空白：把 `WM_RBUTTONDOWN/UP` 转发给 `DefView`，弹出 Windows 原生桌面菜单；
- 热区注册 `CS_DBLCLKS`，双击图标可正常打开。

## 背景

内层控制窗口和桌面层都不再渲染壁纸：

- `applyBackground()` 在 native 下直接隐藏 `#pageBg`、`#pageBgMedia`、`#pageBgVideo`、`#pageBgScene`，清空 `bgVideoUrl`，不加载任何页面背景；
- `normalizeConfig()` 强制 `background.mode='none'`；
- 设置页没有「背景 / 壁纸库」标签，也不显示 companion 连接状态；
- 桌面层透明，直接透出 Windows 自己的壁纸。

## 数据与日志

配置目录：`%USERPROFILE%\ohmydesk`

- `main.json`：主配置（主题、界面、活动桌面、桌面索引）
- `desk1.json`、`desk2.json` …：每个桌面的组件与布局
- 应用启动时自动创建目录和文件，页面保存会直接更新这些 JSON；首次启动会把旧 localStorage 布局迁移到磁盘

运行数据仍放在 `%LOCALAPPDATA%\OhmydeskDesktop`：

- `desktop-host.log`
- `plugins.json`
- `shortcuts-cache.json`
- `WebView2\`

## 安装

构建 MSI 安装包：

```powershell
.\scripts\build-installer.ps1
```

输出：`dist\Ohmydesk-<version>-x64.msi`。MSI 是 per-user 安装，安装目录为 `%LOCALAPPDATA%\OhmydeskDesktop\app`，会创建开始菜单 `Ohmydesk 设置` 和开机启动 `Ohmydesk 桌面组件` 快捷方式；卸载走 Windows「应用和功能」。

托盘菜单「检查更新」会读取 GitHub Releases 中最新的 `Ohmydesk-*-x64.msi`，下载后调用 `msiexec` 升级，配置目录不会被覆盖。若本机需要代理，可设置 `OHMYDESK_PROXY=http://127.0.0.1:7890`（本机检测到该端口时会自动使用）。

开发时仍可直接运行 `bin\Release\...\Ohmydesk.Desktop.exe`；旧的 `scripts\install-desktop.ps1` 只作为本地调试用的复制脚本保留。

## 架构

```
Ohmydesk.Desktop.exe            桌面宿主 + 设置窗口，开机启动
├─ NativeDesktopShell        原生 HWND + CoreWebView2Controller
│  └─ https://ohmydesk.local/index.html?desktop=1
├─ ControlPanelWindow        设置窗口（同进程 WebView2 + index.html#edit）
├─ NativeDesktopHotZone      空白右键 / 左键转发 / 图标让路
├─ NativeHostService         TestServer（无端口）+ 本机能力
│  ├─ /health /sysinfo /shortcuts /clipboard
│  ├─ /api /settings /plugins
│  ├─ /media /lyrics /arknights
│  └─ /convert /wallpaper-convert
└─ Win32/COM
   ├─ WorkerW / Progman 挂载、WM_NCHITTEST
   ├─ IShellLink / IPersistFile
   └─ ShellExecute / 剪贴板
```

只有一个可执行文件：设置窗口是 `Ohmydesk.Desktop.exe` 进程里的第二个 WebView2，不存在第二套 hostfxr/coreclr，也不需要额外安装设置程序的运行时。

不向 `explorer.exe` 注入 DLL；explorer 重启后由看门狗等 shell 回来再重建窗口。

## 已知限制

1. `desktop` 层仍会吞掉整块桌面鼠标；默认用 `wallpaper`（图标之下）或原生宿主的热区方案。
2. 换层必须销毁旧窗口重建，`SetParent(NULL)` 再挂回去 WebView2 不出画面。
3. 无 GPU 的机器上 WPF 回退路径 CPU 偏高；原生宿主开销更低。
4. 旧 `WallpaperLibrary`、`WallpaperSettings` 仍作为归档代码保留，不参与 UI 和启动流程；后续可物理删除。
5. 托盘图标仍是系统默认图标。
