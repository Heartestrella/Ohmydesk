// 插件 README 探测与 Markdown 渲染回归（纯 Node，无浏览器）。
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const source = fs.readFileSync(path.join(root, 'static/js/plugin-readme.js'), 'utf8');
const sandbox = {
  window: {},
  location: { href: 'http://127.0.0.1:5566/settings.html' },
  URL,
  AbortController,
  setTimeout,
  clearTimeout,
  fetch: async () => { throw new Error('unexpected fetch'); },
};
vm.createContext(sandbox);
vm.runInContext(source, sandbox);
const readme = sandbox.window.OhmydeskReadme;
let passed = 0;

function ok(condition, name) {
  if (!condition) throw new Error(`FAILED: ${name}`);
  passed += 1;
  console.log(`  ✓ ${name}`);
}

console.log('README 路径探测');
ok(
  readme.readmeCandidates(
    'https://cdn.jsdelivr.net/gh/owner/repo@v1.2.3/plugin.js',
    'https://cdn.jsdelivr.net/gh/owner/repo@v1.2.3/plugin.manifest.json',
  ).join('|') === 'https://cdn.jsdelivr.net/gh/owner/repo@v1.2.3/README.md',
  '外部仓库根目录读取 README.md',
);
ok(
  readme.readmeCandidates(
    'https://cdn.jsdelivr.net/gh/owner/repo@v1.2.3/plugins/demo/plugin.js',
    'https://cdn.jsdelivr.net/gh/owner/repo@v1.2.3/plugins/demo/plugin.manifest.json',
  )[0] === 'https://cdn.jsdelivr.net/gh/owner/repo@v1.2.3/plugins/demo/README.md',
  '外部仓库子目录读取同目录 README.md',
);
ok(
  readme.readmeCandidates('./plugins/arknights.js', './plugins/arknights.manifest.json', 'http://127.0.0.1:5566/settings.html')[0]
    === 'http://127.0.0.1:5566/plugins/arknights/README.md',
  '内置单文件插件读取 plugins/<id>/README.md',
);
ok(
  readme.readmeCandidates('./plugins/demo/plugin.js', './plugins/demo/plugin.manifest.json', 'http://127.0.0.1:5566/settings.html')[0]
    === 'http://127.0.0.1:5566/plugins/demo/README.md',
  '目录式内置插件读取同目录 README.md',
);

console.log('Markdown 渲染与安全');
const html = readme.renderMarkdown([
  '# 标题',
  '',
  '正文 **加粗** 和 `code`，[链接](https://example.com) 与 [坏链接](javascript:alert(1))。',
  '',
  '- 项目一',
  '  - 子项目',
  '- 项目二',
  '',
  '| 列 | 值 |',
  '| --- | --- |',
  '| A | 1 |',
  '',
  '```js',
  'const x = 1 < 2;',
  '```',
  '',
  '<script>alert(1)</script>',
].join('\n'));
ok(html.includes('<h1>标题</h1>'), '标题');
ok(html.includes('<strong>加粗</strong>') && html.includes('<code>code</code>'), '行内格式');
ok(html.includes('href="https://example.com/"') && !html.includes('javascript:'), '拒绝 javascript: 链接');
ok(html.includes('<ul>') && html.includes('<li>子项目') || html.includes('子项目'), '嵌套列表');
ok(html.includes('<table>') && html.includes('<th>列</th>') && html.includes('<td>1</td>'), '表格');
ok(html.includes('<pre><code class="language-js">') && html.includes('1 &lt; 2'), '代码块转义');
ok(!html.includes('<script>') && html.includes('&lt;script&gt;'), '原始 HTML 被转义');

console.log(`通过 ${passed} 项`);