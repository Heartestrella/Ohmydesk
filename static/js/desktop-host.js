/*
 * 桌面覆盖层桥：把当前可见的组件/交互元素矩形上报给 C#，
 * C# 用 WM_NCHITTEST 决定鼠标落在插件上还是穿透到桌面图标。
 */
(function () {
  'use strict';

  var native = window.__OHMYDESK_NATIVE__ || {};
  var isOverlay = new URLSearchParams(location.search).get('desktop') === '1' || native.desktopOverlay === true;
  // 真注入模式（窗口在图标层下面）不隐藏外壳，但必须上报交互矩形，
  // 否则 DefView 会先吃掉点击，组件根本点不到。
  var hitOnly = !isOverlay && native.hitTest === true;
  if (!isOverlay && !hitOnly) return;

  if (isOverlay) document.documentElement.classList.add('desktop-overlay');
  window.__OHMYDESK_DESKTOP__ = true;

  var webview = window.chrome && window.chrome.webview;
  if (!webview || typeof webview.postMessage !== 'function') return;

  var SELECTOR = [
    '.grid > *',
    '.grid button',
    '.grid a',
    '.grid input',
    '.grid select',
    '.grid textarea',
    // 真注入时这些区域也在壁纸层上，得一起上报，否则侧栏翻页、搜索框点不动。
    '.rail',
    '.rail *',
    '.search',
    '.search *',
    '.titlebar',
    '.titlebar *',
    // 主页面条（含“新页面”按钮）和右上角设置窗都是 body 直属层，
    // 不覆盖的话设置面板里的按钮全部会被 WM_NCHITTEST 判成穿透。
    '.page-strip',
    '.page-strip *',
    '.editor',
    '.settings-window',
    '.modal',
    '.modal *',
    '.toast',
    '.toast *',
    '[role="dialog"]',
    // 系统媒体歌词卡和右键菜单都是 body 直属的浮层，必须进入热区；
    // 尤其菜单：只显示不上报时，鼠标会被判成穿透到桌面，整张菜单点不动。
    '.ohmydesk-nowplaying',
    '.ohmydesk-nowplaying *',
    '.ctx-backdrop',
    '.ctx-menu',
    '.ctx-menu *'
  ].join(',');

  var scheduled = false;

  function visibleRect(el) {
    if (!(el instanceof Element)) return null;
    var style = getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) return null;
    if (style.pointerEvents === 'none' && !el.matches('.grid > *')) return null;

    var rect = el.getBoundingClientRect();
    if (rect.width < 2 || rect.height < 2) return null;
    if (rect.bottom <= 0 || rect.right <= 0 || rect.top >= innerHeight || rect.left >= innerWidth) return null;

    return {
      x: Math.max(0, rect.left),
      y: Math.max(0, rect.top),
      w: Math.min(innerWidth, rect.right) - Math.max(0, rect.left),
      h: Math.min(innerHeight, rect.bottom) - Math.max(0, rect.top)
    };
  }

  function report() {
    scheduled = false;
    var rects = [];
    var nodes = document.querySelectorAll(SELECTOR);
    for (var i = 0; i < nodes.length && rects.length < 400; i++) {
      var rect = visibleRect(nodes[i]);
      if (rect && rect.w >= 2 && rect.h >= 2) rects.push(rect);
    }
    webview.postMessage({ type: 'ohmydesk.hit', rects: rects });
  }

  function schedule() {
    if (scheduled) return;
    scheduled = true;
    requestAnimationFrame(report);
  }

  window.addEventListener('resize', schedule, { passive: true });
  window.addEventListener('scroll', schedule, true);

  // 拖动组件时鼠标可能离开原卡片矩形；在 pointer 按住期间让 C# 暂时把整层
  // 视为可交互，否则 WM_NCHITTEST 会中途返回穿透，拖拽会被桌面抢走。
  var captureActive = false;
  function setCaptureMode(active) {
    if (captureActive === active) return;
    captureActive = active;
    webview.postMessage({ type: 'ohmydesk.capture', active: active });
  }

  document.addEventListener('pointerdown', function (event) {
    if (event.target && event.target.closest && event.target.closest('.grid > *')) {
      setCaptureMode(true);
    }
  }, true);

  function endCapture() { setCaptureMode(false); }
  window.addEventListener('pointerup', endCapture, true);
  window.addEventListener('pointercancel', endCapture, true);
  window.addEventListener('blur', endCapture, true);

  // 键盘转发：宿主窗口拿不到原生焦点，只有页面正在编辑文本时才让 C# 用
  // 低级键盘钩子接管。输入框失焦 / 点到空白 / 点到任务栏都要立刻释放，
  // 否则用户在其他程序里打字会被吞掉。
  var keyboardActive = false;
  function reportKeyboard(active) {
    if (keyboardActive === active) return;
    keyboardActive = active;
    webview.postMessage({ type: 'ohmydesk.keyboard', active: active });
  }

  function isEditable(el) {
    if (!(el instanceof Element)) return false;
    if (el.tagName === 'IFRAME') return true;
    if (el.isContentEditable) return true;
    return Boolean(el.closest('input, textarea, select, [contenteditable="true"]'));
  }

  function refreshKeyboard() {
    reportKeyboard(isEditable(document.activeElement));
  }

  document.addEventListener('focusin', function (event) {
    reportKeyboard(isEditable(event.target));
  }, true);

  document.addEventListener('focusout', function () {
    // DOM 的 activeElement 在 focusout 派发时还没更新，等一拍再判断。
    setTimeout(refreshKeyboard, 0);
  }, true);

  document.addEventListener('pointerdown', function (event) {
    var target = event.target;
    if (!(target instanceof Element)) return;
    // 插件 iframe 内部有没有输入框父页面看不到；点到 iframe 就先接管，
    // 由 iframe 自己的焦点决定按键落到哪里。
    if (target.tagName === 'IFRAME' || target.closest('iframe')) {
      reportKeyboard(true);
      return;
    }
    if (!isEditable(target)) reportKeyboard(false);
  }, true);

  window.__ohmydeskKeyboardReset = function () {
    try {
      var el = document.activeElement;
      if (el && el !== document.body && typeof el.blur === 'function') el.blur();
    } catch (_) { /* ignore */ }
    reportKeyboard(false);
  };

  function boot() {
    schedule();
    setTimeout(schedule, 250);
    setTimeout(schedule, 900);
    setTimeout(schedule, 1800);

    var grid = document.getElementById('grid');
    if (grid && typeof ResizeObserver === 'function') {
      new ResizeObserver(schedule).observe(grid);
    }

    if (document.body && typeof MutationObserver === 'function') {
      new MutationObserver(schedule).observe(document.body, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ['class', 'style', 'hidden']
      });
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot, { once: true });
  } else {
    boot();
  }

  window.__ohmydeskReportHitRegions = report;
})();
