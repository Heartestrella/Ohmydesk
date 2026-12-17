# 发布第三方插件（Ohmydesk）

Ohmydesk 是独立的 Windows 桌面宿主，插件不需要依赖外部壁纸宿主或伴生进程。第三方插件仍然独立成仓库，主仓库只维护 `static/plugins/plugins.json` 注册表。

## 1. 从模板创建仓库

1. 打开 [Plugin-Template](https://github.com/Heartestrella/Plugin-Template)，点 **Use this template**。
2. 仓库必须是 **public**，否则客户端无法通过 jsDelivr 读取。
3. 根目录至少包含：
   - `plugin.js`：默认导出 `run(ctx)`；
   - `plugin.manifest.json`：声明 id、name、version、author、entry、cors、apis、tags；
   - 可选 `README.md`：安装确认框与插件设置页会自动探测并渲染，原始 HTML 会被转义清洗。
4. 新插件不声明 `weapi`。需要系统信息、剪贴板、打开链接或媒体控制时，使用 `apis` 里的宿主能力；需要 `sysinfo`、`shortcuts`、`lyrics` 等 Native Host 操作时，在 `companion` 数组里声明实际用到的 op。`companion` 是历史字段名，不代表外部进程。
5. 声明 `sidecar` 的插件（如外设电量）必须在仓库内附带 `sidecar/*.py`，入口写相对 `.py` 路径。客户端安装/更新时会把固定 tag 的仓库目录下载到本机插件缓存供宿主拉起，下载失败会中止安装。

## 2. manifest 最小示例

```json
{
  "schema": 1,
  "id": "my-clock",
  "name": "我的时钟",
  "version": "0.1.0",
  "author": "your-name",
  "description": "一个示例插件",
  "tags": ["工具"],
  "entry": "./plugin.js",
  "cors": [],
  "apis": ["storage"],
  "settings": []
}
```

`id` 必须全局唯一，发布后不要改；`version` 必须和 git tag 一致。

## 3. 本地检查

在插件仓库根目录执行：

```bash
npm run check
npm run security:scan
npm test
```

主仓库的 PR CI 还会在无网络 Docker 中跑契约测试，检查入口路径、manifest 版本、危险 API 和运行时返回值。

## 4. 打 tag

```bash
git add -A
git commit -m "feat: my plugin v0.1.0"
git tag v0.1.0
git push origin main --tags
```

只接受 `vX.Y.Z` 形式的稳定 tag；分支和 `latest` 不会被固定安装。

## 5. 生成注册表条目

在插件仓库根目录执行：

```bash
npm run registry:entry
```

也可以直接指定仓库：

```bash
npm run registry:entry -- --repo your-name/my-clock
```

输出只有两行：

```json
{
  "source": "repo",
  "repo": "your-name/my-clock"
}
```

脚本会读取 `plugin.manifest.json` 做基本校验；如果还声明了 `weapi`，会提示删除。声明 `companion` 时只保留实际用到的 Native Host op。

## 6. 提交注册表 PR

1. Fork 主仓库。
2. 把上面的条目追加到 `static/plugins/plugins.json` 的 `plugins` 数组。
3. PR 只允许改这一个文件，且只新增或删除一条。
4. CI 通过、维护者 review 后合并。

之后用户打开「设置 → 插件」就能看到。以后发版只需改代码、升 `version`、打新 tag，不需要再改注册表。

## 7. 更新与删除

- **更新**：插件仓库发新 tag，客户端会在插件页显示「更新」，用户确认权限变化后再切换。
- **删除**：给 PR 加 `allow-remove` 标签；只影响新安装，已经安装的卡片不会被自动移除。
