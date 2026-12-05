# 插件注册表（plugins.json）

从 0.6.0 起，主仓库不再把第三方插件代码放进 `static/plugins/`。第三方插件各自独立成仓库，
主仓库只维护一份注册表：

```
Heartestrella/Wallpaper-mypage
└── static/plugins/plugins.json        # 注册表：内置 + 外部仓库
        │
        ├── source: bundled  → ./plugins/xxx.js（官方内置，随壁纸打包）
        └── source: repo     → owner/repo@<commit>（第三方，jsDelivr 拉取）
```

## 1. 为什么固定 commit

注册表条目使用 `repo + commit`，不使用 `main` 或 `latest`：

- 作者以后改仓库、换分支、force push，都不会影响已合并的版本；
- CI 校验的是同一个 commit，用户装到的也是同一份代码；
- 升级必须发新 tag、生成新条目、重新走 PR。

应用会把条目解析成 jsDelivr 地址：

```text
https://cdn.jsdelivr.net/gh/<owner>/<repo>@<commit>/<path>/<entry>
https://cdn.jsdelivr.net/gh/<owner>/<repo>@<commit>/<path>/<manifest>
```

jsDelivr 同时给 JS 和 manifest 正确的 MIME 与 CORS 头；`raw.githubusercontent.com` 返回
`text/plain`，浏览器会拒绝动态 import，不能用作插件地址。

## 2. 注册表格式

```json
{
  "schema": 1,
  "name": "wallpaper_mypage 插件注册表",
  "updated": "2026-12-05",
  "spec": "https://github.com/Heartestrella/Wallpaper-mypage/blob/main/docs/PLUGIN-REGISTRY.md",
  "plugins": [
    {
      "id": "my-clock",
      "source": "repo",
      "repo": "your-name/wallpaper-plugin-my-clock",
      "ref": "v0.1.0",
      "commit": "0123456789abcdef0123456789abcdef01234567",
      "sha256": "64 位十六进制，入口文件哈希（可选，CI 会校验）",
      "path": "",
      "entry": "plugin.js",
      "manifest": "plugin.manifest.json",
      "name": "我的时钟",
      "description": "一个最小插件",
      "icon": "◈",
      "size": "medium",
      "version": "0.1.0",
      "author": "your-name",
      "official": false,
      "engine": "js",
      "permissions": {
        "cors": [],
        "apis": [],
        "companion": [],
        "weapi": [],
        "risk": "low"
      },
      "tags": ["工具"],
      "options": {}
    }
  ]
}
```

字段说明：

| 字段 | 必填 | 说明 |
| --- | --- | --- |
| `id` | 是 | kebab-case，全注册表唯一 |
| `source` | 是 | `bundled`（官方内置）或 `repo`（外部仓库） |
| `repo` | `repo` 必填 | `owner/name`，必须公开 |
| `commit` | `repo` 必填 | 40 位 commit SHA，不能是分支名 |
| `ref` | 否 | 人类可读的 tag，例如 `v0.1.0`；CI 以 `commit` 为准 |
| `sha256` | 否 | 入口文件 SHA-256；填写后 CI 会校验 |
| `path` | 否 | 仓库内子目录，默认根目录 |
| `entry` | 是 | 入口 ES module，例如 `plugin.js` |
| `manifest` | 是 | sidecar manifest，例如 `plugin.manifest.json` |
| `permissions` | 是 | 必须与 manifest 的 `cors/apis/companion/weapi/risk` 完全一致 |
| `official` | 否 | 第三方必须为 `false` |

## 3. 开发者发布流程

1. 用 [插件模板仓库](https://github.com/Heartestrella/wallpaper-plugin-template) 的
   **Use this template** 创建自己的公开仓库。
2. 修改 `plugin.js` / `plugin.manifest.json` 的 `id`、`name`、`version`、`author`。
3. 本地通过：

```bash
npm run check
npm run security:scan
npm test
```

4. 提交并打 tag：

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

6. Fork 主仓库，把输出的 JSON 加进 `static/plugins/plugins.json` 的 `plugins` 数组，
   提 PR。PR 只允许改这一个文件，且只增/改一条。
7. CI 通过、维护者 review 后合并。用户下次打开插件页即可看到。

## 4. PR CI 做什么

`.github/workflows/validate-plugin-pr.yml`：

1. `check-registry-pr.mjs` 检查 diff 只动 `plugins.json`，且只增/改/删一条；
2. 检查 `repo`、`commit`、`entry`、`manifest`、`permissions` 的 schema；
3. `actions/checkout` 拉取插件仓库的指定 commit；
4. `validate-external-plugin.mjs`：
   - manifest 与注册表元数据逐项比对；
   - 入口文件大小、sha256；
   - `plugin-security-scan.mjs` 扫描后门/危险 API；
   - Docker `--network none` 里跑 `plugin-contract-test.mjs`；
5. 在 PR 里评论权限与检查摘要；
6. 请求 Copilot code review（需要 `COPILOT_REVIEW_TOKEN`，或在仓库 Rules 里开启自动 review）。

### 权限扩大

更新已有插件时，如果新增了 `cors` / `apis` / `companion` / `weapi` 条目，或风险等级提升，
CI 会失败，直到维护者加 `allow-permission-expansion` 标签。删除插件需要 `allow-remove`
标签；更换 `repo` 需要 `allow-repo-change` 标签。

## 5. Copilot 配置

Copilot code review 有两种触发方式：

- **仓库 Rules（推荐）**：Settings → Rules → New branch ruleset → 勾选
  **Automatically request Copilot code review**。不需要 token。
- **Actions**：在仓库 Secrets 里配置 `COPILOT_REVIEW_TOKEN`（一个有 Copilot 权限的账号
  的 PAT），workflow 会调用：

```text
POST /repos/{owner}/{repo}/pulls/{number}/requested_reviewers
{"reviewers":["copilot-pull-request-reviewer[bot]"]}
```

Copilot 只审查 PR diff。对于注册表 PR，diff 只有 `plugins.json`，所以真正的插件代码审查
发生在插件仓库自己的 PR；注册表 CI 的确定性扫描才是合并门禁。两者不能互相替代。

## 6. 官方内置插件

现有 31 个官方插件暂时保留 `source: bundled`，继续随壁纸打包，避免官方插件依赖 CDN。
新增官方插件可以由维护者直接以 `bundled` 形式提交；第三方一律 `source: repo`。

## 7. 安全边界

- `commit` 固定能防“合并后偷换代码”，但不能防作者一开始就提交恶意代码；所以还需要
  静态扫描、禁网契约测试、Copilot review 和人工 review。
- Worker 不是浏览器级沙箱；插件仍可能通过未收敛的 API 或浏览器漏洞逃逸。
- 静态扫描会被高级混淆绕过；它只负责把常见后门模式变成硬失败。
- jsDelivr 是第三方 CDN；主仓库不托管第三方代码，也不对其可用性做保证。
- 不要给插件仓库写 secret；注册表 CI 不会把主仓库 secrets 传给插件代码。
