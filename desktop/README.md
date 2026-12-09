# Mypage Desktop（C# 桌面宿主）

独立分支 `feat/desktop-standalone` 的桌面工程。它把原来的「Wallpaper Engine Web 壁纸 + Go companion」整体替换为单个 Windows 进程：C# 负责桌面层和本机能力，WebView2 负责渲染现有 `static/` UI。

## 运行

需要 Windows 10 2004+ x64、.NET 8 SDK（开发）或 Desktop Runtime（运行）、WebView2 Runtime。

```powershell
cd desktop\Mypage.Desktop
dotnet build -c Release
.\bin\Release\net8.0-windows10.0.19041.0\win-x64\Mypage.Desktop.exe
```

启动后：

1. 创建 `MypageDesktop.Host` 原生窗口，挂到 explorer 桌面窗口树（默认 `WorkerWChild`）；
2. 启动进程内 `TestServer`，**不监听任何端口**；
3. WebView2 导航到虚拟主机 `https://mypage.local/index.html?desktop=1`；
4. 托盘提供控制面板、桌面层级、显示/隐藏、退出。

## 通信

页面和主进程不再走 `127.0.0.1` HTTP：

- 普通 API：`static/js/native-bridge.js` 覆写 `window.fetch`，通过 `chrome.webview.hostObjects.mypageBridge.Request(method, path, body, headers)` 直接调用 `NativeHostBridge`，C# 再用 `TestServer` 的 `HttpClient` 在进程内完成请求；
- 二进制资源：`/media/`、`/media-file`、`/icon/`、`/wallpaper-cover`、`/wallpaper-media`、`/convert/file` 由 `WebResourceRequested` 在进程内取字节返回；
- 静态文件：`SetVirtualHostNameToFolderMapping("mypage.local", staticRoot, Allow)`，没有本地静态服务器；
- `window.__MYPAGE_NATIVE__` 只包含 `embedded/native/standalone/desktopOverlay/hitTest/transparent/version`，不再暴露 companion 地址、token 或 WE 属性。

## 桌面层与鼠标

`Native/DesktopHost.cs` 负责窗口树，`Native/DesktopHotZone.cs` 负责输入：

- `WM_NCHITTEST`：组件/侧栏/弹窗区域 `HTCLIENT`，空白区域 `HTCLIENT`（热区自己处理），图标区域 `HTTRANSPARENT` 让给 `DefView`；
- 空白左键/双击/框选：把 `WM_LBUTTONDOWN/UP/DBLCLK/MOUSEMOVE` 转发给 `DefView`，保留系统桌面操作；
- 空白右键：调用页面 `window.__mypageContextMenuAt(x, y)`，弹出 Mypage 页面菜单；
- `Shift + 右键` 空白：把 `WM_RBUTTONDOWN/UP` 转发给 `DefView`，弹出 Windows 原生桌面菜单；
- 热区注册 `CS_DBLCLKS`，双击图标可正常打开。

## 背景

内层控制窗口和桌面层都不再渲染壁纸：

- `applyBackground()` 在 native 下直接隐藏 `#pageBg`、`#pageBgMedia`、`#pageBgVideo`、`#pageBgScene`，清空 `bgVideoUrl`，不加载任何页面背景；
- `normalizeConfig()` 强制 `background.mode='none'`；
- 设置页没有「背景 / 壁纸库」标签，也不显示 companion 连接状态；
- 桌面层透明，直接透出 Windows 自己的壁纸。

## 数据与日志

`%LOCALAPPDATA%\MypageDesktop`

- `desktop-host.log`
- `plugins.json`
- `shortcuts-cache.json`
- `settings.json`
- `token.txt`（保留给旧脚本兼容，页面不再读取）
- `WebView2\`

## 安装

```powershell
.\scripts\install-desktop.ps1
```

复制 Release 输出到 `%LOCALAPPDATA%\MypageDesktop\app`，并创建当前用户启动快捷方式。开发时直接运行 `bin\Release\...\Mypage.Desktop.exe` 即可，不会写开机启动。

## 架构

```
Mypage.Desktop.exe
├─ NativeDesktopShell      原生 HWND + CoreWebView2Controller
│  └─ https://mypage.local/index.html?desktop=1
├─ NativeDesktopHotZone    空白右键 / 左键转发 / 图标让路
├─ ControlPanelWindow      WPF + WebView2，完整控制台
├─ NativeHostService       TestServer（无端口）+ 本机能力
│  ├─ /health /sysinfo /shortcuts /clipboard
│  ├─ /api /settings /plugins
│  ├─ /media /lyrics /arknights
│  └─ /convert /wallpaper-convert
└─ Win32/COM
   ├─ WorkerW / Progman 挂载、WM_NCHITTEST
   ├─ IShellLink / IPersistFile
   └─ ShellExecute / 剪贴板
```

不向 `explorer.exe` 注入 DLL；explorer 重启后由看门狗等 shell 回来再重建窗口。

## 已知限制

1. `desktop` 层仍会吞掉整块桌面鼠标；默认用 `wallpaper`（图标之下）或原生宿主的热区方案。
2. 换层必须销毁旧窗口重建，`SetParent(NULL)` 再挂回去 WebView2 不出画面。
3. 无 GPU 的机器上 WPF 回退路径 CPU 偏高；原生宿主开销更低。
4. 旧 `wallpaper_mypage/`、`WallpaperLibrary`、`WallpaperSettings` 仍作为归档代码保留，不参与 UI 和启动流程；后续可物理删除。
5. 托盘图标仍是系统默认图标。
