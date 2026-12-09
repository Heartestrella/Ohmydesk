# Mypage Desktop

独立的 Windows 桌面宿主：C# 负责桌面层和本机能力，WebView2 负责渲染 UI。不再依赖 Wallpaper Engine，也不再启动 companion.exe。

## 运行方式

```powershell
cd desktop\Mypage.Desktop
dotnet build -c Release
.\bin\Release\net8.0-windows10.0.19041.0\win-x64\Mypage.Desktop.exe
```

需要 Windows 10 2004 及以上、.NET 8 Desktop Runtime 和 WebView2 Runtime。程序启动后会：

1. 在桌面 `WorkerW`/`Progman` 下创建覆盖层；
2. 启动进程内 `TestServer`，不监听任何 TCP 端口；
3. 通过 WebView2 host object `mypageBridge` 把 `/api`、`/settings`、`/plugins` 等请求直接交给 C#；
4. 托盘菜单可打开控制面板、切换桌面层或退出。

## 桌面交互

- 空白处右键：Mypage 页面菜单（添加组件 / 整理窗口 / 打开设置）。
- `Shift + 右键` 空白处：Windows 原生桌面菜单（查看 / 排序 / 刷新 / 新建 / 显示设置）。
- 空白处左键、框选、双击图标：转发给系统 `DefView`，保留桌面原有操作。
- 组件上的右键仍由页面处理，不会穿透到桌面。

## 数据目录

`%LOCALAPPDATA%\MypageDesktop`

- `desktop-host.log`：宿主日志
- `plugins.json`：插件安装状态
- `shortcuts-cache.json`：桌面快捷方式缓存
- `settings.json`：页面与外观设置
- `WebView2\`：浏览器缓存

## 安装到本机

```powershell
.\scripts\install-desktop.ps1
```

脚本会把 Release 输出复制到 `%LOCALAPPDATA%\MypageDesktop\app`，并创建当前用户的启动快捷方式。开发时可以直接运行 `bin\Release\...\Mypage.Desktop.exe`，不会写开机启动。

## 插件

- 注册表：`static/plugins/plugins.json`
- 插件模板：https://github.com/Heartestrella/Plugin-Template
- 开发规范：[`docs/PLUGIN-SPEC.md`](docs/PLUGIN-SPEC.md)
- 发布流程：[`docs/PLUGIN-PUBLISHING.md`](docs/PLUGIN-PUBLISHING.md)

第三方插件独立成仓库，主仓库只登记 `source: repo`。发布新版本只需在插件仓库打 `vX.Y.Z` tag，不需要重复改注册表。

```bash
npm run check
npm run security:scan
npm test
npm run registry:entry
```

## 从旧分支迁移

- 不再读取 Wallpaper Engine 属性、壁纸库或 companion 地址。
- 设置里没有「背景 / 壁纸库」标签；内层控制窗口不渲染壁纸，只透出系统桌面。
- 旧的 `wallpaper_mypage/` 资源仅作为归档保留，不再参与构建和运行。

## License

MIT
