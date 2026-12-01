/* JS 插件 Worker：加载同源 ES module，执行 run(ctx)，只回传结构化数据。 */
const clamp = (n, a, b) => Math.min(b, Math.max(a, n));

const fmtBytes = (n) => {
  const v = Number(n);
  if (!Number.isFinite(v) || v <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0;
  let x = v;
  while (x >= 1024 && i < units.length - 1) {
    x /= 1024;
    i += 1;
  }
  return `${x.toFixed(i === 0 ? 0 : x >= 100 ? 0 : 1)} ${units[i]}`;
};

const pickPath = (root, path) => {
  const raw = String(path || '').trim();
  if (!raw) return root;
  const parts = raw.replace(/\[(\d+)\]/g, '.$1').split('.').filter(Boolean);
  let cur = root;
  for (const part of parts) {
    if (part === '#') return Array.isArray(cur) ? cur.length : (cur && typeof cur === 'object' ? Object.keys(cur).length : 0);
    if (cur == null) return undefined;
    cur = cur[part];
  }
  return cur;
};

async function fetchJson(url, options = {}) {
  if (!url) throw new Error('缺少接口地址');
  let headers = {};
  if (options.headers) {
    if (typeof options.headers === 'string') {
      try { headers = JSON.parse(options.headers || '{}'); }
      catch (_) { throw new Error('请求头不是合法 JSON'); }
    } else {
      headers = { ...options.headers };
    }
  }
  const method = (options.method || 'GET').toUpperCase();
  const init = { method, headers, mode: 'cors', cache: 'no-store' };
  if (method !== 'GET' && options.body) {
    init.body = options.body;
    if (!headers['Content-Type'] && !headers['content-type']) headers['Content-Type'] = 'application/json';
  }
  const controller = new AbortController();
  const timeout = clamp(Number(options.timeout) || 15000, 1000, 30000);
  const timer = setTimeout(() => controller.abort(), timeout);
  try {
    const res = await fetch(url, { ...init, signal: controller.signal });
    const text = await res.text();
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    try { return JSON.parse(text); }
    catch (_) { throw new Error('接口返回的不是 JSON'); }
  } catch (err) {
    if (err && err.name === 'AbortError') throw new Error('请求超时');
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

const pendingHost = new Map();
let hostSeq = 0;

function hostRequest(type, payload = {}) {
  return new Promise((resolve, reject) => {
    const id = ++hostSeq;
    pendingHost.set(id, { resolve, reject });
    self.postMessage({ __host: true, id, type, ...payload });
  });
}

const pluginStorage = {
  get: (key, fallback = null) => hostRequest('storage.get', { key }).then((v) => (v == null ? fallback : v)),
  set: (key, value) => hostRequest('storage.set', { key, value }),
  remove: (key) => hostRequest('storage.remove', { key }),
  keys: (prefix = '') => hostRequest('storage.keys', { prefix }),
};

self.onmessage = async (event) => {
  const payload = event.data || {};
  if (payload.__hostReply) {
    const pending = pendingHost.get(payload.id);
    if (!pending) return;
    pendingHost.delete(payload.id);
    if (payload.ok) pending.resolve(payload.data);
    else pending.reject(new Error(payload.error || '存储请求失败'));
    return;
  }
  try {
    const pluginUrl = String(payload.pluginUrl || '');
    if (!pluginUrl) throw new Error('插件地址为空');
    const mod = await import(pluginUrl);
    const plugin = mod.default || mod.plugin || mod;
    if (!plugin || typeof plugin.run !== 'function') throw new Error('插件必须导出 run(ctx)');

    const ctx = {
      env: {
        worker: true,
        timezone: (() => {
          try { return Intl.DateTimeFormat().resolvedOptions().timeZone || '—'; }
          catch (_) { return '—'; }
        })(),
        language: navigator.language || '—',
        pageUrl: payload.pageUrl || '',
        now: new Date().toISOString(),
      },
      options: payload.options || {},
      fetchJson,
      pickPath,
      fmtBytes,
      storageEstimate: async () => {
        try { return await (navigator.storage && navigator.storage.estimate ? navigator.storage.estimate() : null); }
        catch (_) { return null; }
      },
      sleep: (ms) => new Promise((r) => setTimeout(r, Math.max(0, Number(ms) || 0))),
      storage: pluginStorage,
    };

    const data = await plugin.run(ctx);
    self.postMessage({ ok: true, data });
  } catch (err) {
    self.postMessage({ ok: false, error: err && err.message ? err.message : String(err || '插件执行失败') });
  }
};
