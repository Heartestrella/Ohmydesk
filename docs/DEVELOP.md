---
name: wallpaper-mypage-dev
description: Wallpaper Mypage 仓库的开发、构建、安装、CEF 真机调试、验收与发布全链路。用于在这个仓库内修改页面、插件、壁纸桥或 companion，并需要把改动真正装进 Wallpaper Engine 验证时。
---

# Agent Skill：Wallpaper Mypage 开发与调试

这份文档既是开发说明，也可以直接作为 agent 的执行 skill。目标不是“把代码改完”，而是把需求做到**真机可见、可操作、可持久化、可回滚**。

配套文档：

- [WALLPAPER.md](WALLPAPER.md)：Wallpaper Engine API 边界、整体架构、已实现能力。
- [PLUGIN-SPEC.md](PLUGIN-SPEC.md)：插件 manifest、权限、Worker 隔离和开发规范。

## 1. 适用场景

命中以下任一情况时使用本 skill：

- 修改 `static/js/app.js`、`static/css/style.css` 的桌面壳、卡片、窗口、设置页。
- 新增或修改 `static/plugins/*.js` 插件及其 manifest、`store.json` 登记。
- 修改 `wallpaper_mypage/wallpaper-bridge.js` 的 Wallpaper Engine API 适配。
- 修改 `wallpaper_mypage/companion/` 的 Go 本地服务。
- 需要构建 ZIP、安装到真实 Wallpaper Engine、通过 CDP 验收。

不适用：只改文案、只回答问题、不需要真机验证的纯静态分析。但即使只改文案，也要检查是否会进入构建包。

## 2. 先建立上下文

进入仓库后，先按顺序读：

1. `README.md`：项目定位和用户入口。
2. `docs/WALLPAPER.md`：API 边界、已实现能力、待验证项。
3. `docs/PLUGIN-SPEC.md`：涉及插件时必读。
4. `package.json`：脚本和当前版本。
5. `wallpaper_mypage/version.json`：构建版本号。

然后执行：

```powershell
git status --short
git log --oneline -5
git diff --stat
```

要求：

- 先判断工作区是否干净。这个仓库经常同时存在用户自己的 WIP，**禁止 `git add -A`**。
- 先看 `git diff` 判断哪些是本次改动，哪些是用户未提交的工作。
- 当前仓库在 Windows 上使用 PowerShell；`Bash` 工具不可用。
- 路径包含空格时一律加引号，优先使用 `-LiteralPath`。

### 关键文件地图

| 路径 | 职责 |
| --- | --- |
| `static/js/app.js` | 页面壳、卡片渲染、窗口拖动/缩放、设置、持久化、插件宿主 |
| `static/css/style.css` | 桌面壳、卡片、grip、插件网格、设置面板样式 |
| `static/plugins/<id>.js` | 插件运行逻辑，默认导出 `run(ctx)` |
| `static/plugins/<id>.manifest.json` | 插件权限、版本、设置声明 |
| `static/plugins/store.json` | 内置插件登记表 |
| `wallpaper_mypage/wallpaper-bridge.js` | Wallpaper Engine 属性、媒体、音频、暂停桥接 |
| `wallpaper_mypage/companion/*.go` | 本地 HTTP 服务、快捷方式、媒体、壁纸库、ffmpeg |
| `scripts/build-wallpaper.mjs` | 复制页面、编译 companion、生成 ZIP |
| `wallpaper_mypage/install/install-update.ps1` | 覆盖安装到已有 WE 工程，保留配置 |
| `build/validation/` | 调试脚本、日志、截图，不进入发布包 |

### 状态模型

页面配置主要在：

```text
localStorage["wallpaper_mypage-config-v1"]
```

关键字段：

- `config.widgets[]`：组件列表，`id` 对应卡片 `data-id`。
- `w.title`：卡片标题；桌面应用卡片默认“桌面应用”。
- `w.options.selection`：桌面快捷方式已选 ID 及顺序。
- `w.fx / w.fy / w.fw / w.fh`：自由布局的位置和尺寸。
- `w.x / w.y / w.w / w.h`：网格布局位置。
- `w.pinned`：固定后不响应移动/缩放，角落 grip 也应隐藏。

`persistSoon()` 有延迟保存。页面被遮挡、Wallpaper Engine 暂停或 CEF 节流时，`setTimeout` 可能不执行，表现为“DOM 改了但 localStorage 没变”。验收保存时必须让桌面可见或让页面不处于节流状态。

## 3. 需求落地判断

先判断改动属于哪一层，不要把所有问题都塞进 `app.js`：

| 需求 | 落点 |
| --- | --- |
| 卡片标题、拖动、排序、设置页 | `static/js/app.js` + `static/css/style.css` |
| 新数据源、API 请求、插件设置 | `static/plugins/` + manifest + `store.json` |
| Wallpaper Engine 媒体/属性/音频 | `wallpaper_mypage/wallpaper-bridge.js` |
| 文件系统、快捷方式、进程、ffmpeg | `wallpaper_mypage/companion/` |
| 导入包、安装、更新 | `scripts/build-wallpaper.mjs` + `install-update.ps1` |

硬边界：

- Web 壁纸运行在 CEF，不是 Node，没有文件系统、COM、`child_process`。
- 不能枚举桌面快捷方式；必须由 companion 读取。
- 不能启动任意程序；只能启动清单中已登记的快捷方式。
- 不要发明 Wallpaper Engine 不存在的 API；先查 `WALLPAPER.md` 或官方文档。
- 插件运行在 Worker 中，不能直接 `fetch`、操作 DOM、读 `localStorage`；走 `ctx` 宿主 API。

## 4. 开发链路

### 4.1 复现与定位

- 用 `rg -n "关键词"` 定位函数、选择器、版本号。
- 先读相关代码的完整调用链，不要只看一个函数。
- 涉及 DOM 时，先通过 CDP 读取真实页面结构、计算样式、`localStorage`，不要凭源码猜。
- 涉及拖动/点击时，先确认事件绑定在哪个元素、是否被父级拦截、是否被 `pointer capture` 影响。

### 4.2 实现原则

- **最小改动**：优先在现有事件模型和状态模型上扩展，不另起一套。
- **事件委托优先**：卡片会重渲染，绑定在旧 DOM 上的监听会丢失；能委托到稳定父级就委托。
- **重渲染后补绑定**：每次 `innerHTML = ...` 之后，确认新节点重新绑定了交互。0.5.15 的图标排序就曾在 `loadWidget` 普通异步路径漏绑，只在 `clientOnly` 和 `runWidgetAction` 路径有。
- **持久化要防丢**：保存列表时保留“当前不可见但已选中”的 ID，避免 companion 返回不完整列表时把用户配置删掉。
- **拖动要有阈值**：`pointerdown` 后移动超过约 6px 才进入拖动，避免单击误触发；松手后短时间内拦截 click，防止误启动应用。
- **移动只认把手**：卡片标题栏空白区、内容区不能整卡拖动；只有 `[data-win-grip]` 命中时才调用 `startWindowMove`。`bindWindowInteractions` 里 grip 判断之后，桌面应用卡片要直接 `return`，不要再落到整卡拖动逻辑。
- **标题重命名**：双击 `.card-title` 原地替换为 `.card-title-input`；Enter/失焦保存，Escape 取消；保存写回 `w.title`，刷新组件列表并 `persistSoon()`。右键菜单也应提供“重命名标题”。

### 4.3 版本号同步

每次发版必须同步以下位置，缺一不可：

- `package.json`
- `static/index.html`
- `static/scene-demo.html`
- `static/js/app.js` 里的版本兜底常量
- `wallpaper_mypage/version.json`
- `wallpaper_mypage/companion/main.go` 的版本变量
- `wallpaper_mypage/install/install-update.ps1` 头部注释
- `docs/WALLPAPER.md` 的版本说明

涉及插件时还要同步：

- `static/plugins/<id>.js`
- `static/plugins/<id>.manifest.json`
- `static/plugins/store.json`
- 插件设置里的版本/提示文案

检查命令：

```powershell
rg -n "0\.5\.15" package.json static wallpaper_mypage docs
```

不要用全局替换把历史版本号一起改掉；只改当前版本声明和构建入口。

## 5. 静态检查与构建

### 5.1 静态检查

```powershell
npm run check:plugins
npm run test:plugins
npm run check:wallpaper
node --check static/js/app.js
git diff --check
```

插件改动建议再跑一次严格模式：

```powershell
npm run test:plugins:strict
```

### 5.2 构建 ZIP

```powershell
npm run build:wallpaper
```

产物：

```text
dist/wallpaper_mypage-<version>.zip
dist/wallpaper_mypage-<version>-update.zip
```

说明：

- 构建会编译 `wallpaper_mypage/companion`，需要 Go 工具链；只改前端时可加 `--skip-companion` 快速验证，但正式包必须完整构建。
- `build/wallpaper_mypage/wallpaper_mypage/` 是构建展开目录，可用于检查最终文件。
- 构建完成后检查 ZIP 时间、大小和 `version.json`，不要拿旧包交付。

### 5.3 工作区不干净时从干净 worktree 构建

如果工作区有用户 WIP，直接在脏工作区构建会把 WIP 打进包。正确做法：

```powershell
git worktree add C:\Users\Administrator\AppData\Local\Temp\Wallpaper_Mypage_clean_0515 HEAD
cd C:\Users\Administrator\AppData\Local\Temp\Wallpaper_Mypage_clean_0515
npm run build:wallpaper
```

然后把干净 worktree 的 `dist\wallpaper_mypage-<version>*.zip` 复制回主仓库 `dist`，覆盖同名产物。提交前确认构建对应的提交就是当前 HEAD。

## 6. 安装到真实 Wallpaper Engine

已安装工程示例：

```text
F:\SteamLibrary\steamapps\common\wallpaper_engine\projects\myprojects\go-homepage-wallpaper
```

更新安装：

```powershell
powershell -ExecutionPolicy Bypass -File .\install-update.ps1 `
  -ProjectPath "F:\SteamLibrary\steamapps\common\wallpaper_engine\projects\myprojects\go-homepage-wallpaper"
```

说明：

- 更新脚本只覆盖页面代码和 companion，不动 `project.json` 和 `localStorage` 配置。
- 旧文件会备份到 `_update-backup-时间戳`。
- `install-update.ps1` 必须是 **UTF-8 with BOM**；用 PowerShell 5.1 或某些编辑器保存成无 BOM 后，脚本可能直接解析失败。修改后检查前三个字节：

```powershell
$p = 'wallpaper_mypage\install\install-update.ps1'
$bytes = [IO.File]::ReadAllBytes((Resolve-Path -LiteralPath $p))
$bytes[0..2]
# EF BB BF 表示 UTF-8 BOM
```

- 安装完成后要确认真实工程里的文件时间/哈希已更新，而不是只看源码。
- Wallpaper Engine 正在运行时，页面可能不会自动重载；必要时重新打开壁纸或重启 WE。

## 7. CEF 真机调试

Wallpaper Engine 的 Web 壁纸是 CEF 页面，最可靠的调试方式是 Chrome DevTools Protocol。

### 7.1 连接页面

前提：Wallpaper Engine/CEF 已带远程调试端口启动（本机常用 `9222`）。

```text
http://127.0.0.1:9222/json
```

找到 `type === "page"` 且 URL 指向已安装工程 `index.html` 的 target，连接其 `webSocketDebuggerUrl`。

最小 Node 调用骨架：

```js
const targets = await (await fetch('http://127.0.0.1:9222/json')).json();
const page = targets.find((t) => t.type === 'page');
const ws = new WebSocket(page.webSocketDebuggerUrl);

let id = 1;
const pending = new Map();
ws.addEventListener('message', (event) => {
  const msg = JSON.parse(event.data);
  const job = pending.get(msg.id);
  if (!job) return;
  pending.delete(msg.id);
  msg.error ? job.reject(msg.error) : job.resolve(msg.result);
});

function call(method, params = {}) {
  const callId = id++;
  ws.send(JSON.stringify({ id: callId, method, params }));
  return new Promise((resolve, reject) => pending.set(callId, { resolve, reject }));
}

async function evaluate(expression) {
  const result = await call('Runtime.evaluate', {
    expression,
    returnByValue: true,
    awaitPromise: true,
  });
  return result.result.value;
}
```

### 7.2 必查项

```js
({
  href: location.href,
  visibility: document.visibilityState,
  card: document.querySelector('.card-shortcuts')?.getBoundingClientRect(),
  title: document.querySelector('.card-shortcuts .card-title')?.textContent,
  stored: JSON.parse(localStorage.getItem('wallpaper_mypage-config-v1')),
})
```

截图：

```js
const shot = await call('Page.captureScreenshot', { format: 'png' });
require('node:fs').writeFileSync('build/validation/shot.png', Buffer.from(shot.data, 'base64'));
```

### 7.3 环境坑

- **页面被遮挡时定时器会暂停**：`persistSoon()`、动画、异步测试都可能不执行。先 `Win+D` 显示桌面，或最小化前台窗口，再验证保存。
- **`Page.reload` 在 CEF 里有时不生效**：改用 `Page.navigate` 到同一 URL；仍不重建就直接重启壁纸进程。不要只靠 reload 判断代码没生效。
- **`Page.addScriptToEvaluateOnNewDocument` 在本机 CEF 没成功执行过**：不要把它当成可靠的初始化/恢复手段。
- **localStorage 会被旧页面覆盖**：先写 storage 再 navigate，旧页面卸载前可能用内存状态写回。可靠恢复方式是改 storage 后彻底重启壁纸进程，或用真实 UI 操作恢复。
- **CDP 鼠标和真实鼠标会打架**：桌面可见时物理鼠标会产生额外的 `pointermove`，导致拖动测试从错误坐标开始或卡片被甩到屏幕边缘。做合成拖动前把物理光标移到页面外，或改用 DOM `PointerEvent` 验证逻辑；最终至少用真实鼠标手测一次。
- **`Page.navigate` 带不同 query 可能改变 file:// 页面的存储分区**：不要用 query 参数做配置恢复；需要恢复配置时改 `localStorage` 后重启进程。

## 8. 验收标准

一项改动至少要通过以下四层，缺一层都不算完成：

### 8.1 DOM/状态层

- 目标元素存在，尺寸、透明度、`cursor`、`pointer-events` 符合预期。
- 事件绑定标记存在，例如 `dataset.shortcutReorderBound === '1'`。
- 操作后 DOM 顺序、`w.title`、`w.options.selection`、`w.fx/fy` 与预期一致。
- `localStorage` 中的配置已更新，不只是内存状态。

### 8.2 真实交互层

- 用真实鼠标/键盘完成一次，不只信合成事件。
- 标题：双击出现 input，Enter 保存，Escape 取消，失焦保存，右键菜单可进入重命名。
- 移动：拖标题栏空白处不动；拖左上角 grip 才移动；pinned 时 grip 隐藏且不能移动。
- 排序：拖动图标后 DOM 与配置顺序一致；松手后 `.is-dragging/.is-reordering` 清空；单击图标仍能正常启动，不误触。
- 回归：缩放把手、右键菜单、设置页、其他卡片不被打断。

### 8.3 持久化层

- 操作后等待超过 `persistSoon()` 的延迟，再读 `localStorage`。
- 页面重新加载/重启壁纸后，标题、位置、顺序仍然保留。
- 保存列表时没有丢掉“当前不可见但已选中”的 ID。

### 8.4 真机层

- 安装包来自干净构建，不是脏工作区。
- 真实 WE 工程里的文件已更新。
- 截图保存在 `build/validation/`，文件名带版本号和场景，例如 `0.5.15-final-card.png`。
- 不把测试值留在用户页面上：测试标题、测试位置、测试顺序必须恢复；不能恢复时要明确告知用户当前状态。

## 9. 常见故障速查

| 症状 | 优先检查 | 处理 |
| --- | --- | --- |
| 改了但页面没变化 | 安装目录文件时间、构建包时间、CDP target URL | 重新构建并安装；确认打开的是已安装工程，不是源码目录 |
| DOM 改了但没保存 | 页面是否被遮挡、`persistSoon` 是否执行 | 显示桌面/取消遮挡，等待保存；必要时手动触发持久化 |
| 标题保存后恢复失败 | 双击坐标是否还在标题上、input 是否出现 | 用 DOM `dblclick` 或右键菜单重命名；不要只信一次合成双击 |
| 卡片整张都能拖 | `bindWindowInteractions` 是否在 grip 后 return | 桌面应用卡片命中 `.card-shortcuts` 后直接返回，只允许 grip 启动移动 |
| 拖 grip 后卡片飞走 | 物理鼠标干扰、`start.fx` 是否基于当前 rect | 移开物理光标；确认拖动起点命中 grip；检查 `maxX` 钳制 |
| 图标拖不动 | 是否 `.plugin-list.is-grid`、是否绑定 reorder、是否 pinned | 补 `bindShortcutIconReorder`；确认 `data-plugin-target` 存在 |
| 排序重启后丢失 | `w.options.selection` 是否写回、是否保留不可见 ID | 保存 DOM 顺序时合并旧 selection，不要直接覆盖 |
| 插件不加载 | manifest 与 JS 版本、`store.json` 登记、权限 | 同步版本；检查 Worker 报错；确认 manifest 权限足够 |
| 构建失败 | Go 是否在 PATH、路径空格、脚本 BOM | 修环境；用 `-LiteralPath`；保持 UTF-8 BOM |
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
git add -- docs/DEVELOP.md docs/WALLPAPER.md
git diff --cached --stat
git diff --cached
git commit -m "docs: 补充 Agent 开发调试全链路"
```

推送按用户偏好直接推当前分支，不创建 PR，不使用 `gh`：

```powershell
git push origin main
```

发布检查：

- [ ] 版本号所有入口已同步。
- [ ] 静态检查和插件测试通过。
- [ ] 干净构建产物已生成。
- [ ] 真实 WE 工程已安装并手测。
- [ ] 截图/日志已归档到 `build/validation/`。
- [ ] 只提交了本次相关文件，没有混入媒体 WIP、CRLF 噪音或测试脚本。
- [ ] 交付时同时给出完整包和更新包路径。

## 11. 给 Agent 的启动提示词

```text
你在 Wallpaper_Mypage 仓库工作，目标是把需求做到真实 Wallpaper Engine 可用。
开始前先读 docs/DEVELOP.md、docs/WALLPAPER.md、docs/PLUGIN-SPEC.md，
并执行 git status --short 和 git log --oneline -5。

要求：
1. 先复现/定位，再改代码；不要凭猜测改。
2. 只改与需求相关的文件，禁止 git add -A，禁止把用户 WIP 混进提交。
3. 涉及版本时同步所有版本入口；涉及插件时同步 manifest 和 store.json。
4. 改完必须构建、安装到真实工程，并用 CDP 或真实鼠标验收。
5. 保存类功能必须检查 localStorage，不能只看 DOM。
6. 测试结束恢复用户的标题、位置、图标顺序；不能恢复时明确说明。
7. 提交前给出 git diff --cached，确认只包含本次改动。
8. 推送直接用 git push 到当前分支，不创建 PR，不使用 gh。
```

## 12. 0.5.15 已踩过的坑

- `loadWidget` 普通异步渲染路径曾漏掉 `bindShortcutIconReorder(body, w)`，导致只有部分入口能拖动排序；补在 `body.innerHTML = renderByType(w, data)` 之后。
- `bindWindowInteractions` 命中 grip 后如果继续往下走，会把标题栏/内容区也变成整卡拖动；桌面应用卡片必须在 grip 判断后 `return`。
- 图标排序保存时如果直接用当前 DOM 的 ID 覆盖 `w.options.selection`，companion 返回不完整列表时会丢掉“已选中但当前不可见”的图标；保存时要合并旧 selection。
- 标题重命名的 `persistSoon()` 在桌面被遮挡时不会执行，看起来像“改了没保存”；让桌面可见后再验证。
- 脏工作区直接构建会把媒体 WIP 打进包；正式包必须从干净 worktree 构建。
- `install-update.ps1` 必须保留 UTF-8 with BOM，否则 PowerShell 可能解析失败。
