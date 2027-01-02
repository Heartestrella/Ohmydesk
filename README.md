<p align="center">
  <img src="static/logo_md.png" width="640" alt="Ohmydesk">
</p>

<p align="center"><sub>Windows 桌面组件 · 自由布局 · 本地运行</sub></p>

<p align="center">
  <a href="https://github.com/Heartestrella/Ohmydesk/releases"><img src="https://img.shields.io/badge/%E7%89%88%E6%9C%AC-0.8.0-6b5cff?style=flat-square" alt="版本 0.8.0"></a>
  <a href="https://github.com/Heartestrella/Ohmydesk/releases"><img src="https://img.shields.io/badge/%E5%B9%B3%E5%8F%B0-Windows%2010%2F11%20x64-0078d4?style=flat-square" alt="Windows 10/11 x64"></a>
  <img src="https://img.shields.io/badge/%E9%81%A5%E6%B5%8B-%E6%97%A0-2ea043?style=flat-square" alt="无遥测">
  <a href="LICENSE"><img src="https://img.shields.io/github/license/Heartestrella/Ohmydesk?style=flat-square&amp;label=%E8%AE%B8%E5%8F%AF%E8%AF%81" alt="MIT License"></a>
  <br>
  <a href="#运行演示">运行演示</a> ·
  <a href="#下载安装">下载安装</a> ·
  <a href="#使用">使用</a> ·
  <a href="#插件">插件</a> ·
  <a href="#隐私">隐私</a> ·
  <a href="#反馈">反馈</a>
</p>

OhMyDesk是一款面向Windows的插件类桌面软件 支持自主开发新插件 以及插件商店等待您的提交

## 运行演示

<p align="center">
  <img src="preview.webp" width="82%" alt="Ohmydesk 在 Windows 桌面上的运行演示">
</p>

<p align="center"><sub>桌面图标与任务栏保持原样，组件卡片、时钟和歌词条叠在壁纸之上若动图未自动播放，可<a href="preview.webp">打开原图</a></sub></p>

## 下载安装

前往 [Releases](https://github.com/Heartestrella/Ohmydesk/releases) 下载最新的 `Ohmydesk-<版本>-x64.msi`，双击按向导安装即可程序安装到当前用户目录

**系统要求**

| 项目 | 要求 |
| --- | --- |
| 系统 | Windows 10 2004（build 19041）或更高，x64 |
| WebView2 | Windows 11 已内置 ; Windows 10 需安装 Microsoft Edge WebView2 Runtime |


安装完成后，从开始菜单打开「Ohmydesk 设置」; 「Ohmydesk 桌面组件」会随登录启动

**更新与卸载**

- **更新**：托盘菜单 →「检查更新」
- **卸载**：Windows「设置 → 应用 → 已安装的应用」→ Ohmydesk配置会保留，重新安装后仍然可用

## 使用

- 桌面空白处右键：添加组件、整理窗口、打开设置（`Shift` + 右键可打开 Windows 原生菜单）
- 开始菜单「Ohmydesk 设置」：添加页面和组件，调整外观、歌词与插件
- 托盘菜单：显示/隐藏组件、切换桌面层级、退出

## 插件

内置 31 个插件，打开「设置 → 插件」即可添加第三方插件也在同一页安装; 权限发生变化时，更新前会逐项提示

## 隐私

不含遥测、广告或账号系统桌面布局和媒体信息都在本机处理; 联网只用于检查更新、获取第三方插件，以及插件声明允许访问的接口

## 反馈

遇到问题请到 [Issues](https://github.com/Heartestrella/Ohmydesk/issues) 反馈，附上 Windows 版本、Ohmydesk 版本（设置 → 关于）和复现步骤

## 开发者

开发、构建与插件协议见 [`desktop/README.md`](desktop/README.md)、[`docs/PLUGIN-SPEC.md`](docs/PLUGIN-SPEC.md)、[`docs/PLUGIN-PUBLISHING.md`](docs/PLUGIN-PUBLISHING.md)

## 致谢

@[AF-Media-Bar(MIT)](https://github.com/af-desktop/AF-Media-Bar)  项目歌词组件参考实现

## License

[MIT](LICENSE) © 2026 Heartestrella

---

<p align="center">如果 Ohmydesk 让你的桌面更顺手，欢迎点一个 Star</p>
