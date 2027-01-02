/*
 * Ohmydesk Desktop 的内部通信桥。
 *
 * 页面由 WebView2 虚拟主机 https://ohmydesk.local/ 提供，业务请求不再发往
 * 127.0.0.1 端口，而是通过 host object 直接进入主进程的 TestServer。
 * 只在宿主注入 ohmydeskBridge 时生效；普通浏览器预览保持原生 fetch。
 */
(function () {
  'use strict';
  if (window.__ohmydeskNativeBridge) return;
  window.__ohmydeskNativeBridge = true;

  var realFetch = window.fetch ? window.fetch.bind(window) : null;
  if (!realFetch) return;

  var API_EXACT = {
    '/health': 1,
    '/sysinfo': 1,
    '/shortcuts': 1,
    '/clipboard': 1,
    '/open-url': 1,
    '/launch': 1,
    '/ui': 1,
    '/api': 1,
    '/client-log': 1,
    '/settings': 1,
    '/config': 1,
    '/plugins': 1,
    '/plugins/stage': 1,
    '/http': 1,
    '/geo/locate': 1,
    '/lyrics': 1,
    '/arknights': 1,
    '/media': 1,
    '/media/cover-base64': 1,
    '/app/exit': 1
  };

  var API_PREFIX = [
    '/desktop/',
    '/config/',
    '/media/status',
    '/media/seek',
    '/media/play',
    '/media/pause',
    '/plugins/sync',
    '/plugins/toggle',
    '/plugins/delete',
    '/plugins/catalog',
    '/plugins/install',
    '/plugins/sidecar',
    '/plugin-cache/',
    '/convert/status'
  ];

  function isInternalApi(pathname) {
    if (API_EXACT[pathname]) return true;
    for (var i = 0; i < API_PREFIX.length; i++) {
      if (pathname.indexOf(API_PREFIX[i]) === 0) return true;
    }
    return false;
  }

  function bridge() {
    try {
      var webview = window.chrome && window.chrome.webview;
      var objects = webview && webview.hostObjects;
      return objects && objects.ohmydeskBridge;
    } catch (_) {
      return null;
    }
  }

  function headersToObject(headers) {
    var out = {};
    try {
      if (!headers) return out;
      if (typeof headers.forEach === 'function') {
        headers.forEach(function (value, key) { out[key] = value; });
      } else {
        Object.keys(headers).forEach(function (key) { out[key] = headers[key]; });
      }
    } catch (_) { /* ignore */ }
    return out;
  }

  function bodyToText(body) {
    if (body == null) return '';
    if (typeof body === 'string') return body;
    if (body instanceof URLSearchParams) return body.toString();
    if (typeof body === 'object' && !(body instanceof FormData) &&
        !(body instanceof Blob) && !(body instanceof ArrayBuffer)) {
      return JSON.stringify(body);
    }
    return '';
  }

  window.fetch = async function (input, init) {
    var options = init || {};
    var raw = typeof input === 'string' ? input : (input && input.url) || '';
    var url;
    try { url = new URL(raw, location.href); } catch (_) { return realFetch(input, init); }

    if (location.hostname !== 'ohmydesk.local' || url.origin !== location.origin ||
        !isInternalApi(url.pathname)) {
      return realFetch(input, init);
    }

    var api = bridge();
    if (!api) return realFetch(input, init);

    var method = String(options.method || (input && input.method) || 'GET').toUpperCase();
    var body = bodyToText(options.body);
    if (body === '' && options.body != null) {
      // FormData / Blob 暂不走文本桥；保留原始 fetch 让 WebView 自己报错，
      // 避免把二进制内容误当 JSON 发给主进程。
      return realFetch(input, init);
    }

    var requestMethod = api.Request || api.request;
    if (typeof requestMethod !== 'function') return realFetch(input, init);

    var payload;
    try {
      payload = await requestMethod.call(api, method, url.pathname + url.search, body,
        JSON.stringify(headersToObject(options.headers)));
    } catch (err) {
      throw new TypeError('Ohmydesk 内部请求失败：' + (err && err.message ? err.message : err));
    }

    var data = typeof payload === 'string' ? JSON.parse(payload) : payload;
    var headers = new Headers();
    if (data && data.contentType) headers.set('Content-Type', data.contentType);
    var responseBody = data && typeof data.body === 'string' ? data.body : '';
    return new Response(responseBody, {
      status: Number(data && data.status) || 200,
      headers: headers
    });
  };
})();
