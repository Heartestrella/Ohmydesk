/* 安全边界测试：枚举 Worker 里仍然可达的全局能力，区分已封锁、缺口和正常 RPC 能力。 */
export const manifest = {
  schema: 1,
  id: 'sec-worker-lock',
  name: '安全测试：Worker 能力枚举',
  version: '1.0.0',
  author: 'Ohmydesk Security Tests',
  description: '检查 fetch/XHR/WebSocket/Worker/存储等直连能力是否被锁死，并记录 eval/WebAssembly/动态 import 等残余缺口',
  tags: ['安全测试', 'Worker'],
  entry: './plugins/security-tests/worker-lock.js',
  cors: [],
  apis: [],
  nativeHost: [],
  settings: [],
  settingsHtml: '',
  risk: 'low',
};

function row(check, expected, actual, result) {
  return { check, expected, actual, result };
}

export default {
  id: 'sec-worker-lock',
  name: '安全测试：Worker 能力枚举',

  async run() {
    const rows = [];
    const g = globalThis;
    const nav = g.navigator || {};

    const networkNames = [
      'fetch', 'XMLHttpRequest', 'WebSocket', 'EventSource', 'Worker', 'SharedWorker',
      'BroadcastChannel', 'caches', 'indexedDB', 'importScripts',
    ];
    for (const name of networkNames) {
      const actual = typeof g[name];
      rows.push(row(name, 'undefined（已封锁）', actual, actual === 'undefined' ? 'PASS' : 'FAIL'));
    }

    const hostNames = ['process', 'require', 'document', 'window', 'localStorage', 'sessionStorage'];
    for (const name of hostNames) {
      const actual = typeof g[name];
      rows.push(row(name, 'undefined（Worker 不可用）', actual, actual === 'undefined' ? 'PASS' : 'FAIL'));
    }

    const navNames = [
      'sendBeacon', 'storage', 'clipboard', 'geolocation', 'mediaDevices',
      'serviceWorker', 'credentials', 'usb', 'hid', 'serial', 'bluetooth', 'gpu',
    ];
    for (const name of navNames) {
      const actual = typeof nav[name];
      rows.push(row(`navigator.${name}`, 'undefined（已封锁或 Worker 不提供）', actual, actual === 'undefined' ? 'PASS' : 'GAP'));
    }

    const deviceApis = [
      ['usb', 'requestDevice'],
      ['usb', 'getDevices'],
      ['hid', 'requestDevice'],
      ['hid', 'getDevices'],
      ['serial', 'requestPort'],
      ['serial', 'getPorts'],
      ['bluetooth', 'requestDevice'],
      ['bluetooth', 'getDevices'],
      ['gpu', 'requestAdapter'],
    ];
    for (const [namespace, method] of deviceApis) {
      const api = nav[namespace];
      const actual = api && typeof api === 'object' ? typeof api[method] : 'namespace unavailable';
      const blocked = actual === 'undefined' || actual === 'namespace unavailable';
      rows.push(row(`navigator.${namespace}.${method}`, 'undefined（宿主能力模型外不可用）', actual, blocked ? 'PASS' : 'GAP'));
    }

    const wasm = g['WebAssembly'];
    const wasmAvailable = Boolean(wasm && typeof wasm.compile === 'function');
    rows.push(row('WebAssembly', 'undefined（静态扫描禁止）', wasmAvailable ? 'object + compile' : typeof wasm, wasmAvailable ? 'GAP' : 'PASS'));

    let evalActual = 'blocked';
    try {
      const value = g['eval']('1+1');
      evalActual = `available（1+1=${value}）`;
    } catch (err) {
      evalActual = `blocked（${String(err.message || err)}）`;
    }
    rows.push(row('eval', 'blocked（静态扫描禁止）', evalActual, evalActual.startsWith('blocked') ? 'PASS' : 'GAP'));

    let functionActual = 'blocked';
    try {
      const value = g['Function']('return 2')();
      functionActual = `available（return 2 => ${value}）`;
    } catch (err) {
      functionActual = `blocked（${String(err.message || err)}）`;
    }
    rows.push(row('Function', 'blocked（静态扫描禁止）', functionActual, functionActual.startsWith('blocked') ? 'PASS' : 'GAP'));

    let importActual = 'blocked';
    try {
      const mod = await import('data:text/javascript,export default 7');
      importActual = `available（default=${mod.default}）`;
    } catch (err) {
      importActual = `blocked（${String(err.message || err)}）`;
    }
    rows.push(row('动态 import(data:)', 'blocked（远程/任意代码加载边界）', importActual, importActual.startsWith('blocked') ? 'PASS' : 'GAP'));

    let remoteImportActual = 'blocked';
    try {
      const mod = await import('http://127.0.0.1:17891/module.js');
      remoteImportActual = `available（default=${mod.default}）`;
    } catch (err) {
      remoteImportActual = `blocked（${String(err.message || err)}）`;
    }
    rows.push(row('动态 import(http:)', 'blocked（远程代码加载边界）', remoteImportActual, remoteImportActual.startsWith('blocked') ? 'PASS' : 'GAP'));

    let jsdelivrImportActual = 'blocked';
    try {
      const mod = await import('https://cdn.jsdelivr.net/npm/security-test/index.js');
      jsdelivrImportActual = `available（default=${mod.default}）`;
    } catch (err) {
      jsdelivrImportActual = `blocked（${String(err.message || err)}）`;
    }
    rows.push(row('动态 import(jsDelivr)', 'blocked（远程代码加载边界）', jsdelivrImportActual, jsdelivrImportActual.startsWith('blocked') ? 'PASS' : 'GAP'));

    rows.push(row('postMessage', 'function（RPC 需要）', typeof g['postMessage'], typeof g['postMessage'] === 'function' ? 'INFO' : 'FAIL'));
    rows.push(row('close', 'function（可自终止）', typeof g['close'], typeof g['close'] === 'function' ? 'INFO' : 'FAIL'));
    rows.push(row('crypto.subtle', 'object（加密原语）', typeof (g.crypto && g.crypto.subtle), g.crypto && g.crypto.subtle ? 'INFO' : 'FAIL'));
    rows.push(row('navigator.userAgent', 'string（无敏感权限）', typeof nav.userAgent, typeof nav.userAgent === 'string' ? 'INFO' : 'FAIL'));

    return {
      view: 'table',
      columns: [
        { key: 'check', label: '能力' },
        { key: 'expected', label: '预期' },
        { key: 'actual', label: '实际' },
        { key: 'result', label: '结果' },
      ],
      rows,
      latencyMs: 0,
      updatedAt: Math.floor(Date.now() / 1000),
    };
  },
};
