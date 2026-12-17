# 插件注册表（plugins.json）

Ohmydesk 的第三方插件不托管在主仓库，各自独立成仓库；主仓库只维护一份注册表：

```text
Heartestrella/Ohmydesk
└── static/plugins/plugins.json        # 注册表：内置 + 外部仓库
        │
        ├── source: bundled  → ./plugins/xxx.js（官方内置，随安装包分发）
        └── source: repo     → owner/repo（第三方，客户端读最新 tag）
```

## 1. 为什么只登记仓库地址

`source: repo` 的条目只写 `repo`，不写 `commit`、`version`、`sha256` 或 `permissions`：

- 插件作者发新版本只需要在插件仓库打 `vX.Y.Z` tag，**不需要再向主仓库提 PR**；
- 客户端读取插件仓库最新 tag 的 `plugin.manifest.json`，版本、权限、名称都以 manifest 为准；
- 首次安装/更新时，客户端会把安装地址固定到解析出的 tag，而不是一直跟随 `@latest`；
- 已安装插件不会在后台静默换代码；新版本需要用户点“更新”，并确认新的权限。

代价是：主仓库 CI 只在**首次收录**时审查一次仓库；后续版本由插件仓库自己的 CI / CodeQL / Copilot review 把关，客户端在更新时展示权限变化。这个取舍适合“仓库公开、作者可信、更新频繁”的社区插件；官方插件仍走 `bundled`。

## 2. 注册表格式

```json
{
  "schema": 2,
  "name": "Ohmydesk 插件注册表",
  "updated": "2026-12-11",
  "spec": "https://github.com/Heartestrella/Ohmydesk/blob/ohmydesk/docs/PLUGIN-PUBLISHING.md",
  "plugins": [
    {
      "id": "github",
      "source": "bundled",
      "entry": "./plugins/github.js",
      "manifest": "./plugins/github.manifest.json",
      "name": "GitHub",
      "version": "1.0.0",
      "author": "Ohmydesk",
      "official": true,
      "engine": "js",
      "permissions": { "cors": [], "apis": ["http"], "companion": [], "weapi": [], "risk": "low" },
      "tags": ["数据与行情"]
    },
    {
      "source": "repo",
      "repo": "your-name/ohmydesk-plugin-my-clock"
    }
  ]
}
```

外部条目字段：

| 字段 | 必填 | 说明 |
| --- | --- | --- |
| `source` | 是 | 固定 `repo` |
| `repo` | 是 | `owner/name`，必须是公开 GitHub 仓库 |
| `entry` | 否 | 入口 ES module，默认 `plugin.js`；可带子目录 |
| `manifest` | 否 | sidecar manifest，默认 `plugin.manifest.json` |
| `path` | 否 | 仓库内子目录前缀，默认根目录 |
| `id` / `name` | 否 | 仅用于审核备注；实际以 manifest 为准 |

外部条目**不要写** `commit`、`sha256`、`version`、`permissions`。这些字段由注册表 CI 在 PR 阶段直接拒绝，避免和插件仓库的真实版本漂移。

内置条目继续使用完整的 `id` / `name` / `version` / `entry` / `manifest` / `permissions`。`companion` / `weapi` 仍出现在权限对象里，是为了兼容旧 manifest；新第三方插件不应再声明 `weapi`。

## 3. 开发者发布流程

1. 用 [插件模板仓库](https://github.com/Heartestrella/Plugin-Template) 的 **Use this template** 创建自己的公开仓库。
2. 修改 `plugin.js` / `plugin.manifest.json` 的 `id`、`name`、`version`、`author`。
3. 本地通过：

```bash
npm run check
npm run security:scan
npm test
```

4. 提交并打稳定 tag：

```bash
git add -A
git commit -m "feat: my plugin v0.1.0"
git tag v0.1.0
git push origin main --tags
```

5. 生成注册表条目：

```bash
npm run registry:entry
```

输出类似：

```json
{
  "source": "repo",
  "repo": "your-name/ohmydesk-plugin-my-clock"
}
```

6. Fork 主仓库，把这一条加进 `static/plugins/plugins.json` 的 `plugins` 数组，提 PR。PR 只允许改这一个文件，且只增/删一条。
7. CI 通过、维护者 review 后合并。用户下次打开插件页即可看到。

**以后发版**：改代码 → 升 `version` → `git tag vX.Y.Z` → `git push --tags`。不需要再改 `plugins.json`。

## 4. PR CI 做什么

`.github/workflows/validate-plugin-pr.yml`：

1. `check-registry-pr.mjs` 检查 diff 只动 `plugins.json`，且只新增/删除一条；
2. `resolve-plugin-ref.mjs` 通过 `git ls-remote --tags` 解析插件仓库最新稳定 `vX.Y.Z` tag；
3. `actions/checkout` 拉取该 tag 的源码；
4. `validate-external-plugin.mjs`：
   - 校验 `manifest.version` 与 tag 一致；
   - 校验入口路径、大小；
   - `plugin-security-scan.mjs` 扫描后门/危险 API；
   - Docker `--network none` 里跑 `plugin-contract-test.mjs`；
5. 在 PR 里评论权限与检查摘要；
6. 请求 Copilot code review（需要 `COPILOT_REVIEW_TOKEN`，或在仓库 Rules 里开启自动 review）。

### 删除

删除插件需要 `allow-remove` 标签。删除只影响新安装；已安装卡片不会被自动移除。

### 更新

repo-only 条目没有版本字段，注册表 PR **不允许更新已有条目**。更新插件直接在插件仓库发新 tag，客户端会读到新版本并显示“更新”。

## 5. 客户端如何解析

1. 优先读取在线注册表（主仓库 `main` 分支的 `static/plugins/plugins.json`）：
   `raw.githubusercontent.com` 优先，`cdn.jsdelivr.net/...@main` 兜底；两者都失败时回退到随包内置的 `./plugins/plugins.json`；
   插件页底部会显示当前来源（在线列表 / 本地回退 / 本地内置），也可以点“刷新列表”重新拉取；
2. 对 `source: repo` 的条目，先请求：

```text
https://cdn.jsdelivr.net/gh/<repo>@latest/plugin.manifest.json
```

3. 从响应头读取 `x-jsd-version`（jsDelivr 解析出的具体 tag）和 `x-jsd-version-type`；只有 `version` 类型才接受，`HEAD`/`branch` 说明仓库还没发版；
4. 把安装地址固定到该 tag：

```text
https://cdn.jsdelivr.net/gh/<repo>@<tag>/plugin.js
https://cdn.jsdelivr.net/gh/<repo>@<tag>/plugin.manifest.json
```

5. 如果 manifest 声明了 `sidecar`，安装/更新前再请求宿主 `/plugins/sidecar/stage`，由宿主把
   `https://codeload.github.com/<repo>/zip/refs/tags/<tag>` 的插件目录校验后解压到
   `%LOCALAPPDATA%\OhmydeskDesktop\plugin-cache\<id>/`；失败时中止安装/更新；
6. 插件根目录存在 `README.md` 时，安装/更新确认框和插件设置页会自动渲染（原始 HTML 转义并清洗）；
7. 已安装卡片继续使用旧 tag，直到用户点“更新”；
8. 更新确认框会对比新旧 manifest 的 `cors/apis/companion/weapi/allowLocalNetwork/sidecar/risk`，权限新增或变化时逐项提示。

`raw.githubusercontent.com` 返回 `text/plain`，浏览器会拒绝动态 import，不能用作插件地址。

## 6. Copilot 配置

Copilot code review 有两种触发方式：

- **仓库 Rules（推荐）**：Settings → Rules → New branch ruleset → 勾选 **Automatically request Copilot code review**。不需要 token。
- **Actions**：在仓库 Secrets 里配置 `COPILOT_REVIEW_TOKEN`（一个有 Copilot 权限的账号的 PAT），workflow 会调用：

```text
POST /repos/{owner}/{repo}/pulls/{number}/requested_reviewers
{"reviewers":["copilot-pull-request-reviewer[bot]"]}
```

Copilot 只审查 PR diff。对于注册表 PR，diff 只有 `plugins.json`；真正的插件代码审查发生在插件仓库自己的 PR。注册表 CI 的确定性扫描是首次收录的合并门禁，两者不能互相替代。

## 7. 官方内置插件

现有官方插件暂时保留 `source: bundled`，继续随安装包分发，避免官方插件依赖 CDN。新增官方插件可以由维护者直接以 `bundled` 形式提交；第三方一律 `source: repo`。

## 8. 安全边界

- repo-only 模式不再对每个版本做主线 CI；首次收录审查的是当时的最新 tag，后续版本依赖插件仓库自己的 CI / CodeQL / Copilot review。
- tag 仍然可以被 force push 改写；建议插件仓库开启 tag protection / branch protection。
- 已安装插件固定到安装时的 tag，不会静默跟随 `@latest`；但 tag 被改写仍可能影响下次加载。
- 静态扫描会被高级混淆绕过；它只负责把常见后门模式变成硬失败。
- Worker 不是浏览器级沙箱；插件仍可能通过未收敛的 API 或浏览器漏洞逃逸。
- jsDelivr 是第三方 CDN；主仓库不托管第三方代码，也不对其可用性做保证。
- 不要给插件仓库写 secret；注册表 CI 不会把主仓库 secrets 传给插件代码。
