/*
 * 插件 README.md 探测与安全 Markdown 渲染。
 *
 * 约定：插件根目录（manifest 所在目录）的 README.md 会被自动识别；
 * 内置单文件插件（./plugins/<id>.js）则读取 ./plugins/<id>/README.md。
 * 原始 HTML 一律当作文本转义，最终 HTML 还会再经过 PluginSecurity.sanitizeHtml。
 */
(() => {
  'use strict';

  const README_MAX_CHARS = 200000;
  const FETCH_TIMEOUT_MS = 4000;
  const readmeCache = new Map();

  function esc(value) {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function safeUrl(raw) {
    const text = String(raw || '').trim().replace(/&amp;/g, '&');
    if (!/^https?:\/\//i.test(text)) return '';
    try {
      const url = new URL(text);
      return url.protocol === 'https:' || url.protocol === 'http:' ? url.href : '';
    } catch (_) { return ''; }
  }

  function inlineMarkdown(raw) {
    let text = String(raw || '');
    const codes = [];
    text = text.replace(/`([^`\n]+)`/g, (_, code) => {
      const token = `\u0000${codes.length}\u0000`;
      codes.push(code);
      return token;
    });
    text = text.replace(/\[([^\]]+)\]\(([^)\s]+)(?:\s+&quot;[^)]*&quot;)?\)/g, (_, label, href) => {
      const url = safeUrl(href);
      if (!url) return label;
      return `<a href="${esc(url)}" target="_blank" rel="noopener noreferrer">${label}</a>`;
    });
    text = text.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
    text = text.replace(/__([^_]+)__/g, '<strong>$1</strong>');
    text = text.replace(/(^|[^*])\*([^*\n]+)\*/g, '$1<em>$2</em>');
    text = text.replace(/(^|[^_\w])_([^_\n]+)_(?=$|[^_\w])/g, '$1<em>$2</em>');
    text = text.replace(/\u0000(\d+)\u0000/g, (_, index) => `<code>${codes[Number(index)] ?? ''}</code>`);
    return text;
  }

  function splitTableRow(line) {
    let text = String(line || '').trim();
    if (text.startsWith('|')) text = text.slice(1);
    if (text.endsWith('|')) text = text.slice(0, -1);
    return text.split('|').map((cell) => cell.trim());
  }

  function isTableSeparator(line) {
    const text = String(line || '').trim();
    if (!text.includes('-')) return false;
    return /^\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?$/.test(text);
  }

  function renderListNode(node) {
    const children = node.children && node.children.length ? renderListNodes(node.children) : '';
    return `<li>${inlineMarkdown(esc(node.text))}${children}</li>`;
  }

  function renderListNodes(nodes) {
    let html = '';
    let i = 0;
    while (i < nodes.length) {
      const ordered = nodes[i].ordered;
      const tag = ordered ? 'ol' : 'ul';
      const items = [];
      while (i < nodes.length && nodes[i].ordered === ordered) {
        items.push(renderListNode(nodes[i]));
        i += 1;
      }
      html += `<${tag}>${items.join('')}</${tag}>`;
    }
    return html;
  }

  function renderMarkdown(raw) {
    const lines = String(raw == null ? '' : raw).replace(/\r\n?/g, '\n').split('\n');
    const out = [];
    let i = 0;

    while (i < lines.length) {
      const line = lines[i];
      const trimmed = line.trim();

      if (!trimmed) { i += 1; continue; }

      // 围栏代码块
      if (/^```/.test(trimmed)) {
        const lang = trimmed.slice(3).trim().replace(/[^\w+-]/g, '');
        const body = [];
        i += 1;
        while (i < lines.length && !/^```/.test(lines[i].trim())) {
          body.push(esc(lines[i]));
          i += 1;
        }
        if (i < lines.length) i += 1;
        const cls = lang ? ` class="language-${lang}"` : '';
        out.push(`<pre><code${cls}>${body.join('\n')}</code></pre>`);
        continue;
      }

      // 标题
      const heading = trimmed.match(/^(#{1,6})\s+(.+?)\s*#*$/);
      if (heading) {
        const level = heading[1].length;
        out.push(`<h${level}>${inlineMarkdown(esc(heading[2]))}</h${level}>`);
        i += 1;
        continue;
      }

      // 分隔线
      if (/^(?:-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
        out.push('<hr>');
        i += 1;
        continue;
      }

      // 表格
      if (trimmed.includes('|') && i + 1 < lines.length && isTableSeparator(lines[i + 1])) {
        const head = splitTableRow(lines[i]);
        i += 2;
        const rows = [];
        while (i < lines.length && lines[i].trim() && lines[i].includes('|')) {
          rows.push(splitTableRow(lines[i]));
          i += 1;
        }
        const headHtml = head.map((cell) => `<th>${inlineMarkdown(esc(cell))}</th>`).join('');
        const bodyHtml = rows.map((row) => {
          const cells = head.map((_, index) => `<td>${inlineMarkdown(esc(row[index] || ''))}</td>`).join('');
          return `<tr>${cells}</tr>`;
        }).join('');
        out.push(`<table><thead><tr>${headHtml}</tr></thead><tbody>${bodyHtml}</tbody></table>`);
        continue;
      }

      // 引用块
      if (/^>\s?/.test(trimmed)) {
        const quote = [];
        while (i < lines.length && /^\s*>\s?/.test(lines[i])) {
          quote.push(lines[i].replace(/^\s*>\s?/, ''));
          i += 1;
        }
        const paragraphs = quote.join('\n').split(/\n{2,}/).map((part) => (
          `<p>${part.split('\n').map((row) => inlineMarkdown(esc(row))).join('<br>')}</p>`
        )).join('');
        out.push(`<blockquote>${paragraphs}</blockquote>`);
        continue;
      }

      // 列表（支持按缩进嵌套）
      if (/^\s*(?:[-*+]|\d+\.)\s+/.test(line)) {
        const roots = [];
        const stack = [];
        while (i < lines.length) {
          const match = lines[i].match(/^(\s*)([-*+]|\d+\.)\s+(.*)$/);
          if (!match) break;
          const indent = match[1].replace(/\t/g, '  ').length;
          const node = { indent, ordered: /\d/.test(match[2]), text: match[3], children: [] };
          while (stack.length && indent <= stack[stack.length - 1].indent) stack.pop();
          if (stack.length) stack[stack.length - 1].children.push(node);
          else roots.push(node);
          stack.push(node);
          i += 1;
        }
        out.push(renderListNodes(roots));
        continue;
      }

      // 段落：连续行用换行连接，避免中文手动折行丢层次
      const paragraph = [];
      while (i < lines.length) {
        const current = lines[i];
        const t = current.trim();
        if (!t) break;
        if (paragraph.length && (
          /^```/.test(t) || /^#{1,6}\s+/.test(t) || /^>\s?/.test(t)
          || /^(?:-{3,}|\*{3,}|_{3,})$/.test(t)
          || /^\s*(?:[-*+]|\d+\.)\s+/.test(current)
          || (t.includes('|') && i + 1 < lines.length && isTableSeparator(lines[i + 1]))
        )) break;
        paragraph.push(esc(current));
        i += 1;
      }
      out.push(`<p>${paragraph.map((row) => inlineMarkdown(row)).join('<br>')}</p>`);
    }

    return out.join('\n');
  }

  function dirUrl(url) {
    try {
      const parsed = new URL(url);
      parsed.search = '';
      parsed.hash = '';
      parsed.pathname = parsed.pathname.replace(/\/[^/]*$/, '/');
      return parsed.href;
    } catch (_) { return ''; }
  }

  function readmeCandidates(pluginUrl, manifestUrl, baseHref) {
    const base = baseHref || (typeof location !== 'undefined' ? location.href : '');
    const resolve = (raw) => {
      try { return new URL(String(raw || '').trim(), base).href; } catch (_) { return ''; }
    };
    const out = [];
    const add = (url) => {
      if (!url) return;
      const clean = url.replace(/#.*$/, '');
      if (!out.includes(clean)) out.push(clean);
    };

    for (const raw of [manifestUrl, pluginUrl]) {
      const absolute = resolve(raw);
      if (!absolute || /^(data:|blob:)/i.test(absolute)) continue;
      let pathname = '';
      try { pathname = new URL(absolute).pathname; } catch (_) { continue; }
      const baseName = pathname.split('/').pop() || '';
      const parent = dirUrl(absolute);
      if (!parent) continue;

      // 目录形式：.../foo/plugin.js 或 .../foo/plugin.manifest.json
      if (/^plugin\.(?:js|manifest\.json)$/i.test(baseName)) {
        add(`${parent}README.md`);
        continue;
      }
      // 单文件形式：.../foo.js 或 .../foo.manifest.json
      const stemMatch = baseName.match(/^(.+?)(?:\.manifest\.json|\.js)$/i);
      if (stemMatch) {
        const stem = stemMatch[1];
        const parentUrl = new URL(parent);
        const parentLast = decodeURIComponent(parentUrl.pathname.split('/').filter(Boolean).pop() || '');
        if (parentLast.toLowerCase() === stem.toLowerCase()) {
          add(`${parent}README.md`);
        } else {
          add(`${parent}${encodeURIComponent(stem)}/README.md`);
          add(`${parent}${encodeURIComponent(stem)}.README.md`);
        }
      } else {
        add(`${parent}README.md`);
      }
    }
    return out;
  }

  async function fetchWithTimeout(url, timeoutMs) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs || FETCH_TIMEOUT_MS);
    try {
      return await fetch(url, {
        cache: 'no-store',
        credentials: 'omit',
        signal: ctrl.signal,
      });
    } finally {
      clearTimeout(timer);
    }
  }

  async function fetchReadme(info = {}) {
    const candidates = readmeCandidates(info.pluginUrl, info.manifestUrl, info.baseHref);
    for (const url of candidates) {
      if (readmeCache.has(url)) {
        const hit = readmeCache.get(url);
        if (hit) return hit;
        continue;
      }
      let text = '';
      try {
        const res = await fetchWithTimeout(url, info.timeoutMs);
        if (res.ok) {
          const raw = await res.text();
          if (raw && raw.length <= README_MAX_CHARS) text = raw;
        }
      } catch (_) { /* 单个候选失败继续尝试下一个 */ }
      if (text) {
        const found = { url, text };
        readmeCache.set(url, found);
        return found;
      }
    }
    return null;
  }

  function renderReadmeHtml(markdown) {
    const html = renderMarkdown(markdown);
    if (window.OhmydeskPluginSecurity && typeof window.OhmydeskPluginSecurity.sanitizeHtml === 'function') {
      return window.OhmydeskPluginSecurity.sanitizeHtml(html);
    }
    return html;
  }

  window.OhmydeskReadme = Object.freeze({
    README_MAX_CHARS,
    escapeHtml: esc,
    renderMarkdown,
    renderReadmeHtml,
    readmeCandidates,
    fetchReadme,
    clearCache: () => readmeCache.clear(),
  });
})();