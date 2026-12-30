---
name: ohmydesk-dev
description: Ohmydesk 桌面宿主的开发、构建、调试、验收与发布全链路。用于修改桌面页面、卡片布局、WebView2 宿主、Native Host、插件和桌面层，并需要把改动真正跑在 Windows 桌面上验证时。
---

# Agent Skill：Ohmydesk 开发与调试

这份文档既是开发说明，也可以直接作为 agent 的执行 skill。目标不是“把代码改完”，而是把需求做到**桌面真机可见、可操作、可持久化、可回滚**。

配套文档：

- [ARCHITECTURE.md](ARCHITECTURE.md)：进程、窗口、请求链路、桌面层和功能模块。
- [PLUGIN-SPEC.md](PLUGIN-SPEC.md)：插件 manifest、权限、Worker 隔离和开发规范。
- [PLUGIN-REGISTRY.md](PLUGIN-REGISTRY.md)：插件注册表格式与审核。
- [PLUGIN-PUBLISHING.md](PLUGIN-PUBLISHING.md)：第三方插件发布流程。

## 1. 适用场景

命中以下任一情况时使用本 skill：

- 修改 `static/js/app.js`、`static/css/style.css` 的桌面壳、卡片、布局或设置页。
- 修改 `static/js/native-bridge.js` 的内部请求改写。
- 新增或修改 `static/plugins/*.js` 插件及其 manifest、`plugins.json` 登记。
- 修改 `desktop/` 下的 WebView2 宿主、桌面层、Native Host 或系统能力。
- 需要构建、运行、安装并在 Windows 桌面上验收。

不适用：只改文案、只回答问题、不需要桌面验证的纯静态分析。但即使只改文案，也要检查是否会进入发布目录。

## 2. 先建立上下文

进入仓库后，先按顺序读：

1. `README.md`：项目定位和用户入口。
2. `docs/ARCHITECTURE.md`：进程、窗口和请求链路。
3. `docs/PLUGIN-SPEC.md`：涉及插件时必读。
4. `package.json`：脚本和当前版本。
5. `desktop/build.ps1`：发布入口和输出目录。

然后执行：

```powershell
git status --short
git log --oneline -5
git diff --stat
git diff --check
```

要求：

- 先判断工作区是否干净。这个仓库经常同时存在用户自己的 WIP，**禁止 `git add -A`**。
- 先看 `git diff` 判断哪些是本次改动，哪些是用户未提交的工作。
- 当前仓库在 Windows 上使用 PowerShell；`Bash` 工具不可用。
- 路径包含空格时一律加引号，优先使用 `-LiteralPath`。
- 不要为了“统一命名”批量改用户 WIP 里的历史标识；只改本次需求涉及的文件。

### 关键文件地图

下表用 `<host>` 表示 `desktop` 下包含 `Hosting/NativeHostService.cs` 的宿主工程目录。

| 路径 | 职责 |
| --- | --- |
| `static/js/app.js` | 页面壳、卡片渲染、拖动/缩放、设置、持久化、插件宿主 |
| `static/css/style.css` | 桌面壳、卡片、grip、插件网格、设置面板样式 |
| `static/js/native-bridge.js` | 内部 `fetch` → WebView2 host object |
| `static/js/plugin-worker.js` | 插件 Worker 执行环境 |
| `static/js/plugin-security.js` | manifest 归一化、CORS、权限和图标清洗 |
| `static/plugins/<id>.js` | 插件运行逻辑，默认导出 `run(ctx)` |
| `static/plugins/<id>.manifest.json` | 插件权限、版本、设置声明 |
| `static/plugins/plugins.json` | 内置插件与第三方仓库注册表 |
| `desktop/<host>/Hosting/NativeHostService.cs` | 进程内 TestServer、路由和系统能力聚合 |
| `desktop/<host>/Hosting/NativeHostBridge.cs` | WebView2 host object 入口 |
| `desktop/<host>/Views/WebViewHostSetup.cs` | 虚拟主机、桥脚本、二进制资源转发 |
| `desktop/<host>/Views/NativeDesktopShell.cs` | 原生桌面覆盖层 |
| `desktop/<host>/Views/OverlayWindow.xaml.cs` | WPF 覆盖层和回退路径 |
| `desktop/<host>/Views/ControlPanelWindow.xaml.cs` | 内置设置窗口（同进程 WebView2 加载 `index.html#edit`） |
| `desktop/<host>/Native/` | 快捷方式、媒体、歌词、系统信息、插件等 Native 服务 |
| `desktop/installer/Ohmydesk.wxs` | MSI 安装包定义 |
| `scripts/build-installer.ps1` | 发布宿主并生成 MSI |
| `desktop/build.ps1` | 发布到 `desktop/publish/win-x64` |
| `build/validation/` | 调试脚本、日志、截图，不进入发布包 |

### 状态模型

用户配置以磁盘 JSON 为准：

```text
%USERPROFILE%\ohmydesk\
├─ main.json      # 主题、界面、活动桌面、桌面索引
├─ desk1.json     # 每个桌面的组件与布局
└─ desk2.json ...
```

关键字段：

- `desks[]`：桌面索引，`file` 指向 `deskN.json`，`activeDesk` 是当前桌面。
- `config.widgets[]`：组件列表，`id` 对应卡片 `data-id`。
- `w.title`：卡片标题。
- `w.options.selection`：桌面快捷方式已选 ID 及顺序。
- `w.fx / w.fy / w.fw / w.fh`：自由布局的位置和尺寸。
- `w.x / w.y / w.w / w.h`：网格布局位置。
- `w.pinned`：固定后不响应移动/缩放，角落 grip 也应隐藏。

页面保存会通过 `/config` 写回 `main.json` / `deskN.json`。旧 localStorage 只在首次启动迁移时读取，迁移完成后不要把它当成主存储。`persistSoon()` 有延迟保存；页面被遮挡、窗口最小化或 WebView2 被节流时，`setTimeout` 可能不执行，验收保存时必须让桌面或设置程序可见。

## 3. 需求落地判断

先判断改动属于哪一层，不要把所有问题都塞进 `app.js`：

| 需求 | 落点 |
| --- | --- |
| 卡片标题、拖动、排序、设置页 | `static/js/app.js` + `static/css/style.css` |
| 新数据源、API 请求、插件设置 | `static/plugins/` + manifest + `plugins.json` |
| 内部请求、二进制资源、页面装载 | `desktop/<host>/Hosting/` + `Views/WebViewHostSetup.cs` |
| 文件系统、快捷方式、进程、媒体 | `desktop/<host>/Native/` |
| 桌面层、窗口层级、图标让路 | `desktop/<host>/Native/DesktopHost.cs` + `Views/` |
| 构建、发布、安装 | `desktop/build.ps1`、`scripts/build-installer.ps1` 和发布目录 |
| 设置窗口 UI | `static/index.html#edit` + `static/js/app.js`，外壳在 `Views/ControlPanelWindow.xaml.cs` |
| 设置保存链路 | `ohmydeskBridge` → `NativeHostBridge` → `NativeHostService` |

硬边界：

- WebView2 页面不是 Node，没有文件系统、COM、`child_process`。
- 不能从页面直接枚举桌面快捷方式；必须走 `/shortcuts`。
- 不能从页面直接启动任意程序；只能走 `/launch` 的受控清单。
- 插件运行在 Worker 中，不能直接 `fetch`、操作 DOM、读 `localStorage`；走 `ctx` 宿主 API。
- 内部 `fetch` 只在 WebView2 虚拟主机里生效；普通浏览器预览不会走宿主桥。
- 设置页不直接读写配置文件或窗口句柄；它和桌面页共用 `ohmydeskBridge` host object。

## 4. 开发链路

### 4.1 复现与定位

- 用 `rg -n "关键词"` 定位函数、选择器、路由和版本号。
- 先读相关代码的完整调用链，不要只看一个函数。
- 涉及 DOM 时，先在桌面覆盖层或旧 WebView 调试页的 DevTools 里读取真实结构、计算样式和存储键，不要凭源码猜。
- 涉及拖动/点击时，先确认事件绑定在哪个元素、是否被父级拦截、是否被 `pointer capture` 影响。
- 涉及系统能力时，先确认前端请求的路径是否在 `native-bridge.js` 的内部路径列表里，再看 `NativeHostService` 有没有对应路由。

### 4.2 实现原则

- **最小改动**：优先在现有事件模型和状态模型上扩展，不另起一套。
- **事件委托优先**：卡片会重渲染，绑定在旧 DOM 上的监听会丢失；能委托到稳定父级就委托。
- **重渲染后补绑定**：每次 `innerHTML = ...` 之后，确认新节点重新绑定了交互。
- **持久化要防丢**：保存列表时保留“当前不可见但已选中”的 ID，避免宿主返回不完整列表时把用户配置删掉。
- **拖动要有阈值**：`pointerdown` 后移动超过约 6px 才进入拖动，避免单击误触发；松手后短时间内拦截 click，防止误启动应用。
- **移动只认标题栏**：只有 `.card-head` 标题栏（空白区/标题文字，不含其中的按钮等交互元素）能拖动卡片；正文区域（空白处、上传区、图标列表、按钮等）一律不触发窗口拖动，只留给插件自己的点击、选择、滚动和图标拖动排序。桌面应用卡片的标题栏用阈值区分“轻点重命名”和“拖动”。
- **拖入文件要有过程反馈**：桌面热区用 OLE `IDropTarget`（`HotZoneDropTarget`）接收资源管理器拖入，拖动过程中把光标位置（`ohmydesk.files-drag`）和离开（`ohmydesk.files-drag-leave`）发给页面，页面按“最近的桌面应用卡片”高亮 `.card-shortcuts.is-drop-target` 并显示“松开即可添加”；松手后才由 `ohmydesk.files-dropped` 登记入库。OLE 注册失败时回退 `WM_DROPFILES`（只有松手事件，没有悬停反馈）；`IDropTarget` 返回值绝不带 `DROPEFFECT_MOVE`，避免资源管理器把源文件移走。
- **标题重命名**：双击 `.card-title` 原地替换为 `.card-title-input`；Enter/失焦保存，Escape 取消；保存写回 `w.title`，刷新组件列表并 `persistSoon()`。右键菜单也应提供“重命名标题”。
- **启动动作不要锁卡**：双击桌面应用时不要给整张卡加 `.busy`。启动请求可能等待系统 `ShellExecute`，但卡片内容和布局没有变化，不应置灰或禁止交互。

### 4.3 版本号同步

每次发版必须同步以下位置，缺一不可：

- `package.json`
- `static/index.html`
- `static/js/app.js` 里的版本兜底常量
- 桌面宿主项目文件
- 桌面宿主 `NativeHostService` 的版本常量
- `desktop/installer/Ohmydesk.wxs`
- 文档中的当前版本说明

涉及插件时还要同步：

- `static/plugins/<id>.js`
- `static/plugins/<id>.manifest.json`
- `static/plugins/plugins.json`
- 插件设置里的版本/提示文案

检查命令：

```powershell
rg -n "0\.8\.0" package.json static desktop docs
```

不要用全局替换把历史版本号一起改掉；只改当前版本声明和构建入口。

### 4.4 插件开发、首次上传与验收

先确认插件属于哪条发布路径。内置插件随客户端发布，使用 `source: bundled` 和仓库内相对路径，不登记到 Trust Worker。第三方插件放在独立的公开 GitHub 仓库，商店只保存 `source: repo`、`repo` 等目录信息。不要把第三方插件代码复制到 `static/plugins/`。

#### 开发与本地验证

新建第三方插件时，从 [Plugin-Template](https://github.com/Heartestrella/Plugin-Template) 创建独立仓库。插件逻辑放在 `plugin.js`，权限与设置声明放在 `plugin.manifest.json`。`manifest.id` 必须全局唯一，`manifest.version` 必须与发布 tag 的版本一致。使用宿主 `ctx` API 访问网络、存储和 Native Host 能力。若声明 Python `sidecar`，将入口和依赖放在仓库内，并在安装提示中按高风险插件处理。

在插件仓库根目录运行：

```bash
npm run check
npm run security:scan
npm test
```

确认入口、权限、设置、返回数据和 sidecar 路径符合 [PLUGIN-SPEC.md](PLUGIN-SPEC.md)。检查只报告的 sidecar 风险提示是否与插件功能相符。

#### 首次登记与上传

维护者先调用 Worker 的 `POST /v1/admin/plugins/register`，以 `plugin_id` 和 `owner/repo` 绑定插件身份。该接口读取并记录 GitHub repository ID 与 owner ID，防止同名仓库或 fork 抢占插件身份。管理员请求示例和 token claim 模式见 [PLUGIN-PUBLISHING.md](PLUGIN-PUBLISHING.md)。

开发者在默认分支保留模板 workflow `.github/workflows/ohmydesk-plugin-trust.yml`，并设置仓库变量 `OHMYDESK_TRUST_URL` 与 `OHMYDESK_PLUGIN_ID`。模板使用 GitHub Actions OIDC，不需要共享的 Worker `ACTION_TOKEN`。Worker 会验证 GitHub JWT 签名、audience、仓库名与 numeric ID、tag ref 和 workflow 路径，再核对 tag 中 manifest 的插件 ID。

提交代码后发布稳定 tag。tag 必须符合 `vX.Y.Z`，并与 `plugin.manifest.json` 的版本一致。模板工作流在 tag push 时请求审查和签名。审查通过后 Worker 保存签名文件快照并更新公开第三方目录。需要人工审查时，由维护者通过管理接口审批该 review，再检查目录与凭证状态。

Worker 自动将第三方目录镜像到主仓库 `static/plugins/plugins.json`。部署环境需要配置 `CATALOG_GITHUB_TOKEN`，其 GitHub 凭据至少需要该文件的内容写权限。瞬时同步失败后，维护者可用 `POST /v1/admin/plugins/catalog-sync` 重试。内置目录项会从主仓库保留，Worker 目录只提供第三方项。

#### 验签与安装验收

每次首次发布或调整安装链后，按顺序确认：

1. `GET /v1/plugins` 能返回插件 ID、repo 和 tag。
2. `GET /v1/plugins/<id>/<tag>` 返回该版本的运行文件快照。
3. `GET /v1/attestations?repo=<owner/repo>&ref=<tag>` 返回签名凭证，subject 中的 repo、plugin ID、版本和 tag 与仓库一致。
4. GitHub `static/plugins/plugins.json` 有对应 `source: repo` 条目，且 `repo` 指向正确仓库。
5. 客户端优先从 Worker 读取第三方目录，并合并随包 `static/plugins/plugins.json` 中的内置条目。Worker 不可用时再读取 GitHub raw、jsDelivr；在线目录都不可用时回退随包索引，最后使用浏览器上次缓存的索引。安装时优先从 Worker snapshot stage，快照不可用时从固定 tag 的 GitHub 仓库归档 stage。确认返回 `trust.verified: true`、文件哈希通过且缓存入口指向同源 `/plugin-cache/<id>/`。

Worker 快照不可用时，Native Host 通过固定 tag 下载 GitHub 仓库归档。带凭证但验签或文件哈希失败时，Native Host 必须拒绝落盘。sidecar 插件还要确认缓存 marker 写入成功，并在启动前重新验签。

涉及 Worker、manifest 或客户端 staging 时，至少运行 Worker 测试、插件检查、sidecar staging 测试、客户端语法检查和桌面 Release 构建：

```powershell
Push-Location C:\Ohmydesk-plugin-trust
npm test
Pop-Location
node scripts/check-plugins.mjs
node scripts/test-plugin-sidecar.mjs
node --check static/js/app.js
dotnet build desktop\Ohmydesk.Desktop\Ohmydesk.Desktop.csproj -c Release
```

不要把 GitHub token、Worker 管理 token、签名私钥或完整 OIDC JWT 打进日志、插件仓库或客户端包。

## 5. 静态检查与构建

### 5.1 静态检查

```powershell
npm run check:plugins
npm run test:plugins
node --check static/js/app.js
git diff --check
```

插件改动建议再跑一次严格模式：

```powershell
npm run test:plugins:strict
```

### 5.2 构建发布目录

```powershell
.\desktop\build.ps1
```

产物：

```text
desktop\publish\win-x64\                  # 桌面宿主 + 内置设置窗口
```

说明：

- `desktop\build.ps1` 现在只发布一个项目：`Ohmydesk.Desktop`。
- 默认 self-contained；只在本机调试时可加 `-FrameworkDependent` 减少体积。
- 不再有 `settings\` 子目录和第二个运行时；设置窗口随宿主进程一起启动。
- 构建会复制 `static/` 到发布目录；确认 `static/index.html` 和本次改动的 JS/CSS 已进入发布目录。
- 发布完成后检查文件时间和大小，不要拿旧目录交付。

### 5.3 构建 MSI

```powershell
.\scripts\build-installer.ps1
```

产物：

```text
dist\Ohmydesk-<version>-x64.msi
dist\SHA256SUMS.txt
```

说明：

- 需要 WiX 5：`dotnet tool install --global wix --version 5.0.2`。
- 脚本先调用 `desktop\build.ps1`，再根据 `desktop\installer\Ohmydesk.wxs` 生成 per-user MSI。
- 安装目录在 `%LOCALAPPDATA%` 下，用户配置 `%USERPROFILE%\ohmydesk` 不会被覆盖。
- 安装前先退出正在运行的宿主和设置程序，否则文件可能被占用。

### 5.4 工作区不干净时从干净 worktree 构建

如果工作区有用户 WIP，直接在脏工作区构建会把 WIP 打进包。正确做法：

```powershell
git worktree add C:\Users\Administrator\AppData\Local\Temp\Ohmydesk_clean HEAD
cd C:\Users\Administrator\AppData\Local\Temp\Ohmydesk_clean
.\desktop\build.ps1
```

然后把干净 worktree 的发布目录复制回主仓库对应位置，覆盖同名产物。提交前确认构建对应的提交就是当前 HEAD。

## 6. 运行与设置

### 6.1 运行调试版

```powershell
.\desktop\run.ps1
```

或直接运行发布目录中的宿主程序。首次启动会创建本机应用数据目录、日志和快捷方式缓存。

### 6.2 打开设置

从开始菜单 `Ohmydesk 设置`、托盘菜单或双击 exe 打开设置窗口。

设置窗口是宿主进程里的第二个 WebView2（`Views/ControlPanelWindow.xaml.cs`）：

- 页面、组件、插件、外观、关于五个页签都用前端既有实现（`static/index.html#edit`）。
- 页面通过 `ohmydeskBridge` host object 直接调用 `NativeHostBridge`，不经过命名管道。
- 窗口注入 CSS 把 440px 浮层铺满窗口；关闭窗口即销毁 WebView2。
- 宿主已在后台时，新实例只 Set `Local\Ohmydesk.Desktop.ShowSettings` 事件，由第一个实例打开窗口。

设置页不要直接读写 `main.json` / `deskN.json`，统一走 `/config`、`/settings` 和 `/desktop/*`，由宿主负责校验、落盘和重载覆盖层。

### 6.3 宿主日志

宿主日志由 `Native/DesktopLog.cs` 统一写入本机应用数据目录。排查以下问题时先看日志：

- 启动失败、白屏、覆盖层消失。
- 桌面层切换失败。
- explorer 重启后的重建。
- 插件安装、Native Host 路由异常。

## 7. WebView2 调试

### 7.1 DevTools

桌面覆盖层启用了 WebView2 DevTools，聚焦桌面后按 `F12` 打开。设置窗口默认关闭 DevTools，需要时用 `OHMYDESK_WEBVIEW_DEBUG_PORT=9222` 启动宿主，再按 F12 调试 `index.html#edit`。

在 DevTools 里优先检查：

```js
({
  href: location.href,
  visibility: document.visibilityState,
  dataAttributes: { ...document.documentElement.dataset },
  card: document.querySelector('.card-shortcuts')?.getBoundingClientRect(),
  title: document.querySelector('.card-shortcuts .card-title')?.textContent,
  storedKeys: Object.keys(localStorage),
})
```

最后一项列出当前页面的存储键；具体主键名以 `app.js` 的 `STORE_KEY` 为准，不要在新代码里继续扩散历史键名。

### 7.2 内部请求

在 DevTools Console 里可以直接请求内部 API：

```js
await (await fetch('/health')).json();
await (await fetch('/media/status')).json();
await (await fetch('/desktop/status')).json();
```

这些请求只有在 WebView2 宿主页面里才会被 `native-bridge.js` 改写。把同样的代码贴到普通浏览器会失败，这是预期行为。

### 7.3 截图

需要留验收截图时，优先用真实桌面截图，不要只截 DevTools。截图放到 `build/validation/`，文件名带版本号和场景，例如：

```text
build/validation/0.8.0-card-drag.png
```

### 7.4 设置窗口

设置窗口是宿主里的第二个 WebView2：

- 启动宿主后从托盘、开始菜单或再次双击 exe 打开；宿主在跑时第二次启动只会发信号，不会起第二个进程。
- 页面加载 `index.html#edit`，注入 CSS 铺满窗口；打不开先看 `desktop-host.log` 里的 `settings window opened` / `settings navigation failed`。
- 保存后看宿主日志和 `%USERPROFILE%\ohmydesk` 下的 JSON 是否更新。
- 需要 DevTools 时用 `OHMYDESK_WEBVIEW_DEBUG_PORT=9222` 启动宿主。

### 7.5 环境坑

- **页面被遮挡时定时器会暂停**：`persistSoon()`、动画、异步测试都可能不执行。先显示桌面或让目标窗口可见，再验证保存。
- **普通浏览器没有宿主桥**：`fetch('/health')` 不会进入 Native Host；不要用浏览器预览判断宿主 API 是否正常。
- **覆盖层重建后旧 DevTools 会断开**：切层、explorer 重启或 `/desktop/reload` 后重新打开 DevTools。
- **物理鼠标和合成事件会打架**：做拖动测试前把物理光标移开，最终至少用真实鼠标手测一次。
- **localStorage 会被旧页面覆盖**：先写 storage 再刷新，旧页面卸载前可能用内存状态写回；可靠恢复方式是改完后重启宿主。
- **静态文件有缓存策略**：HTML/JS/CSS 强制回源，但发布目录是复制品；改源码后必须重新构建或确认运行的是源码调试版。

## 8. 验收标准

一项改动至少要通过以下四层，缺一层都不算完成：

### 8.1 DOM/状态层

- 目标元素存在，尺寸、透明度、`cursor`、`pointer-events` 符合预期。
- 事件绑定标记存在，例如 `dataset.shortcutReorderBound === '1'`。
- 操作后 DOM 顺序、`w.title`、`w.options.selection`、`w.fx/fy` 与预期一致。
- `%USERPROFILE%\ohmydesk` 下的配置已更新，不只是内存状态或 localStorage。

### 8.2 真实交互层

- 用真实鼠标/键盘完成一次，不只信合成事件。
- 标题：双击出现 input，Enter 保存，Escape 取消，失焦保存，右键菜单可进入重命名。
- 移动：拖标题栏空白处不动；拖左上角 grip 才移动；pinned 时 grip 隐藏且不能移动。
- 排序：拖动图标后 DOM 与配置顺序一致；松手后 `.is-dragging/.is-reordering` 清空；单击图标仍能正常启动，不误触。
- 启动：双击桌面应用后卡片不置灰、不锁交互；应用启动失败要能给出提示。
- 回归：缩放把手、右键菜单、设置页、其他卡片不被打断。

### 8.3 持久化层

- 操作后等待超过 `persistSoon()` 的延迟，再读 `%USERPROFILE%\ohmydesk\main.json` / `deskN.json`。
- 页面重新加载/重启宿主后，标题、位置、顺序仍然保留。
- 保存列表时没有丢掉“当前不可见但已选中”的 ID。
- 设置窗口保存后，`main.json` / `deskN.json` 与页面显示一致，宿主已收到 `/desktop/reload`。

### 8.4 桌面真机层

- 发布目录来自干净构建，不是脏工作区。
- 覆盖层在 `DesktopBottom`、`Desktop`、`Floating` 三种层级下都能显示。
- 桌面图标区域可点击，卡片区域可交互，切换层级后不白屏。
- `Ohmydesk.Desktop.exe` 能启动设置窗口、逐页导航并保存。
- MSI 安装后开始菜单快捷方式、登录计划任务（High 优先级）正常且旧启动快捷方式被清理，卸载不删除用户配置。
- 截图保存在 `build/validation/`，文件名带版本号和场景。
- 不把测试值留在用户页面上：测试标题、测试位置、测试顺序必须恢复；不能恢复时要明确告知用户当前状态。

## 9. 常见故障速查

| 症状 | 优先检查 | 处理 |
| --- | --- | --- |
| 改了但页面没变化 | 运行的是发布目录还是源码、静态文件时间 | 重新构建并启动；确认打开的是正确目录 |
| 页面白屏 | 宿主日志、覆盖层是否重建、WebView2 初始化 | 看 `DesktopLog`；尝试 `/desktop/reload` 或重启宿主 |
| `fetch('/health')` 失败 | 是否在 WebView2 宿主页面 | 用桌面覆盖层的 DevTools，不要用普通浏览器 |
| 设置窗口打不开 | 宿主是否运行、`desktop-host.log` 是否有 `settings window opened` | 重启宿主；确认 WebView2 Runtime 已安装 |
| 设置页保存后页面没变 | `/config` 是否成功、宿主是否 `/desktop/reload` | 看宿主日志和 `%USERPROFILE%\ohmydesk` JSON；必要时手动重载覆盖层 |
| 设置窗口一片黑或字看不见 | 注入 CSS 是否覆盖了页面主题变量 | 保持 `var(--color-popover)` 等主题变量，不要写死背景色 |
| 内部 API 404 | `native-bridge.js` 路径列表、`NativeHostService` 路由 | 两处一起补，缺一不可 |
| 桌面突然空白 | explorer 是否重启、DWM 表面是否丢失 | 看日志中的 `rebuild` / `lost`；等宿主自动重建 |
| 卡片整张都能拖 | `bindWindowInteractions` 是否在 grip 后 return | 桌面应用卡片命中后直接返回，只允许 grip 启动移动 |
| 拖 grip 后卡片飞走 | 物理鼠标干扰、`start.fx` 是否基于当前 rect | 移开物理光标；确认拖动起点命中 grip；检查边界钳制 |
| 图标拖不动 | 是否 `.plugin-list.is-grid`、是否绑定 reorder、是否 pinned | 补 `bindShortcutIconReorder`；确认 `data-plugin-target` 存在 |
| 双击启动后整卡变灰 | 是否给 `launch` 动作加了 `.busy` | 启动动作不进入 busy，不重绘整卡 |
| 排序重启后丢失 | `w.options.selection` 是否写回、是否保留不可见 ID | 保存 DOM 顺序时合并旧 selection，不要直接覆盖 |
| 插件不加载 | manifest 与 JS 版本、`plugins.json` 登记、权限 | 同步版本；检查 Worker 报错；确认 manifest 权限足够 |
| 插件拿不到系统能力 | manifest 是否声明对应 `apis` 或 Native Host op | 补声明；确认路由存在；不要绕过宿主直连 |
| 提交混入无关文件 | `git status`、CRLF 警告 | 只 `git add` 明确文件；不要 `git add -A`；不要提交用户 WIP |

## 10. 提交与发布

提交前：

```powershell
git status --short
git diff --stat
git diff --check
```

只暂存本次明确改动的文件：

```powershell
git add -- docs/README.md docs/ARCHITECTURE.md docs/DEVELOP.md
git diff --cached --stat
git diff --cached
git commit -m "docs: 重写 Ohmydesk 开发文档"
```

推送按用户偏好直接推当前分支，不创建 PR，不使用 `gh`：

```powershell
git push origin ohmydesk
```

发布检查：

- [ ] 版本号所有入口已同步。
- [ ] 静态检查和插件测试通过。
- [ ] 干净构建产物已生成。
- [ ] 发布目录已运行并手测。
- [ ] 截图/日志已归档到 `build/validation/`。
- [ ] 只提交了本次相关文件，没有混入媒体 WIP、CRLF 噪音或测试脚本。

## 11. 给 Agent 的启动提示词

```text
你在 Ohmydesk 仓库工作，目标是把需求做到真实 Windows 桌面可用。
开始前先读 docs/DEVELOP.md、docs/ARCHITECTURE.md、docs/PLUGIN-SPEC.md，
并执行 git status --short 和 git log --oneline -5。

要求：
1. 先复现/定位，再改代码；不要凭猜测改。
2. 只改与需求相关的文件，禁止 git add -A，禁止把用户 WIP 混进提交。
3. 涉及版本时同步所有版本入口；涉及插件时同步 manifest 和 plugins.json。
4. 改完必须构建、运行发布目录，并在真实桌面上验收。
5. 保存类功能必须检查 `%USERPROFILE%\ohmydesk` 下的 JSON 和设置窗口，不能只看 DOM。
6. 测试结束恢复用户的标题、位置、图标顺序；不能恢复时明确说明。
7. 提交前给出 git diff --cached，确认只包含本次改动。
8. 推送直接用 git push 到当前分支，不创建 PR，不使用 gh。
```

## 12. 已经踩过的坑

- `loadWidget` 普通异步渲染路径曾漏掉 `bindShortcutIconReorder(body, w)`，导致只有部分入口能拖动排序；补在 `body.innerHTML = renderByType(w, data)` 之后。
- `bindWindowInteractions` 命中 grip 后如果继续往下走，会把标题栏/内容区也变成整卡拖动；桌面应用卡片必须在 grip 判断后 `return`。
- 图标排序保存时如果直接用当前 DOM 的 ID 覆盖 `w.options.selection`，宿主返回不完整列表时会丢掉“已选中但当前不可见”的图标；保存时要合并旧 selection。
- 标题重命名的 `persistSoon()` 在页面被遮挡时不会执行，看起来像“改了没保存”；让页面可见后再验证。
- 双击启动时整卡进入 `.busy`，会等待 `ShellExecute` 完成并重绘，应用启动慢时卡片长时间变灰；启动动作不应加 busy。
- 内部 API 只在 `native-bridge.js` 的路径列表里才会走宿主桥；新增路由时前端列表和 `NativeHostService` 必须同时改。
- 覆盖层切换层级必须整窗重建，不能复用旧 hwnd；否则分层窗口可能失去 DWM 表面。
- 设置窗口是宿主进程内的第二个 WebView2，和桌面层共用同一个 WebView2 用户数据目录；不要再引入独立的设置进程或第二套运行时。
