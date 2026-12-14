/* JS 插件 Worker：加载同源 ES module，执行 run(ctx)。
 *
 * 安全边界：
 * - Worker 里禁用 fetch / XHR / WebSocket / Worker 等直连网络能力；
 * - 插件所有数据访问只能通过 ctx.api.call -> 宿主 PluginHostApi；
 * - 宿主按 manifest 逐项检查 CORS / API / companion / WE API；
 * - 主线程回退已被移除，插件不能靠 window/document 绕过 manifest。
 */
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

// 在 import 插件前锁死 Worker 的直连网络。import() 自身的代码加载不受影响。
function lockNetwork() {
  const names = [
    'fetch', 'XMLHttpRequest', 'WebSocket', 'EventSource', 'Worker',
    'SharedWorker', 'BroadcastChannel', 'caches', 'indexedDB', 'importScripts',
    'WebAssembly', 'eval', 'Function',
  ];
  for (const name of names) {
    try {
      Object.defineProperty(self, name, { value: undefined, writable: false, configurable: false });
    } catch (_) {
      try { self[name] = undefined; } catch (_) { /* ignore */ }
    }
  }
  const navNames = [
    'sendBeacon', 'storage', 'clipboard', 'geolocation', 'mediaDevices',
    'serviceWorker', 'credentials', 'usb', 'hid', 'serial', 'bluetooth', 'gpu',
  ];
  for (const name of navNames) {
    try {
      Object.defineProperty(navigator, name, { value: undefined, writable: false, configurable: false });
    } catch (_) {
      try { navigator[name] = undefined; } catch (_) { /* ignore */ }
    }
  }
}

const pendingHost = new Map();
let hostSeq = 0;

function hostRequest(method, params = {}) {
  return new Promise((resolve, reject) => {
    const id = ++hostSeq;
    pendingHost.set(id, { resolve, reject });
    self.postMessage({ __host: true, id, method, params });
  });
}

function createCtx(payload) {
  const call = (method, params = {}) => hostRequest(method, params);
  return {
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
    manifest: payload.manifest || null,
    options: payload.options || {},
    fetchJson: (url, options = {}) => call('http.fetch', { url, options }),
    fetchText: (url, options = {}) => call('http.text', { url, options }),
    pickPath,
    fmtBytes,
    storageEstimate: () => call('storage.estimate', {}),
    sleep: (ms) => new Promise((r) => setTimeout(r, Math.max(0, Number(ms) || 0))),
    api: { call },
    // 只有 manifest 声明了 sidecar 才暴露；宿主会再校验一次目录和入口。
    sidecar: payload.manifest && payload.manifest.sidecar
      ? { call: (method, params = {}) => call('sidecar.call', { method, params }) }
      : undefined,
    companion: {
      get: (op, params = {}) => call('companion.call', { op, params: { ...params, method: 'GET' } }),
      post: (op, params = {}) => call('companion.call', { op, params: { ...params, method: 'POST' } }),
    },
    we: {
      get: (key) => call('we.get', { key }),
    },
    storage: {
      get: (key, fallback = null) => call('storage.get', { key, fallback }),
      set: (key, value) => call('storage.set', { key, value }),
      remove: (key) => call('storage.remove', { key }),
      keys: (prefix = '') => call('storage.keys', { prefix }),
    },
    ui: {
      openExternal: (url) => call('ui.openExternal', { url }),
      notify: (message, level = 'ok') => call('ui.notify', { message, level }),
    },
    clipboard: {
      readText: () => call('clipboard.read', {}),
    },
  };
}

lockNetwork();

self.onmessage = async (event) => {
  const payload = event.data || {};
  if (payload.__hostReply) {
    const pending = pendingHost.get(payload.id);
    if (!pending) return;
    pendingHost.delete(payload.id);
    if (payload.ok) pending.resolve(payload.data);
    else pending.reject(new Error(payload.error || '宿主 API 请求失败'));
    return;
  }
  try {
    const pluginUrl = String(payload.pluginUrl || '');
    if (!pluginUrl) throw new Error('插件地址为空');
    const mod = await import(pluginUrl);
    const plugin = mod.default || mod.plugin || mod;
    if (!plugin || typeof plugin.run !== 'function') throw new Error('插件必须导出 run(ctx)');
    const data = await plugin.run(createCtx(payload));
    self.postMessage({ ok: true, data });
  } catch (err) {
    self.postMessage({ ok: false, error: err && err.message ? err.message : String(err || '插件执行失败') });
  }
};
