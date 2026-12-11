# Ohmydesk 文档

Ohmydesk 是 Windows 桌面组件宿主：桌面覆盖层负责显示，WebView2 负责页面渲染，WinUI 3 设置程序负责日常设置，进程内的 Native Host 负责系统能力。桌面页面不监听 localhost 端口，业务请求通过 WebView2 host object 直接进入主进程；设置程序通过当前用户命名管道调用同一个宿主。

## 文档索引

- [DEVELOP.md](DEVELOP.md)：开发、构建、调试、验收和提交的 Agent Skill。
- [ARCHITECTURE.md](ARCHITECTURE.md)：进程、窗口、请求链路、桌面层和功能模块。
- [PLUGIN-SPEC.md](PLUGIN-SPEC.md)：插件 manifest、宿主 API、权限和运行时边界。
- [PLUGIN-REGISTRY.md](PLUGIN-REGISTRY.md)：`plugins.json` 注册表格式和审核流程。
- [PLUGIN-PUBLISHING.md](PLUGIN-PUBLISHING.md)：第三方插件从模板到发布的完整流程。

## 快速开始

```powershell
# 发布桌面宿主和 WinUI 3 设置程序
.\desktop\build.ps1

# 运行 WPF 宿主调试版
.\desktop\run.ps1

# 构建 MSI 安装包
.\scripts\build-installer.ps1
```

发布目录：

```text
desktop\publish\win-x64\                     # 桌面宿主
desktop\publish\win-x64\settings\            # WinUI 3 设置程序
dist\Ohmydesk-<version>-x64.msi              # 安装包
```

发布完成后运行发布目录中的宿主程序；设置程序在 `settings` 子目录。首次启动会在本机应用数据目录创建日志、快捷方式缓存和插件注册表，用户配置写入 `%USERPROFILE%\ohmydesk`。

## 目录约定

| 路径 | 内容 |
| --- | --- |
| `desktop/` | WPF 宿主、WinUI 3 设置程序、桌面层、Native Host |
| `static/` | WebView2 页面、样式、插件和前端宿主 API |
| `scripts/` | 插件检查、注册表校验、发布和 MSI 构建脚本 |
| `docs/` | 本目录，只保留 Ohmydesk 文档 |

## 命名约定

- 产品名、文档标题、UI 文案和提交信息统一使用 **Ohmydesk**。
- 代码中的历史程序集名、命名空间、存储键和安装目录名只作为兼容标识保留，不再出现在新文档和新 UI 中。
- 旧项目文档已经移除；桌面端不依赖外部壁纸宿主或伴生进程。

## 相关入口

- 插件检查：`npm run check:plugins`
- 插件契约测试：`npm run test:plugins`
- 插件安全扫描：`npm run security:scan`
- 桌面宿主日志：由 `desktop/<host>/Native/DesktopLog.cs` 输出到本机应用数据目录

其中 `<host>` 表示 `desktop` 下包含 `Hosting/NativeHostService.cs` 的宿主工程目录。
