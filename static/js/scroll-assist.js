/*
 * Wallpaper Engine 滚轮替代。
 *
 * WE 的 Web 壁纸只转发鼠标移动和左键，不转发 wheel / mousewheel。
 * 这个模块在壁纸模式里提供两种不依赖滚轮的滚动方式：
 * 1. 鼠标进入可滚动区域时，在右侧/底部显示上下或左右滚动按钮；
 * 2. 鼠标停在滚动区域的上/下（或左/右）边缘时，自动连续滚动。
 *
 * 普通浏览器和 we-browser-preview 不启用，保留原生滚轮。
 */
(() => {
  'use strict';

  const root = document.documentElement;
  const SKIP_SELECTOR = 'textarea, select, input, [contenteditable="true"], .code-editor, .pd-lyrics-scroll, #scrollAssist';
  const EDGE_MIN = 24;
  const EDGE_MAX = 52;
  const state = {
    node: null,
    axis: 'y',
    dir: 0,
    dist: 0,
    band: EDGE_MIN,
    startedAt: 0,
    raf: 0,
    hideTimer: 0,
    lastMove: 0,
    controlHover: false,
  };
  let control = null;
  let lastCandidate = null;

  const clamp = (n, a, b) => Math.min(b, Math.max(a, n));
  const pageEl = () => document.scrollingElement || document.documentElement;
  const rectOf = (el) => el === pageEl()
    ? { left: 0, top: 0, right: innerWidth, bottom: innerHeight, width: innerWidth, height: innerHeight }
    : el.getBoundingClientRect();

  function enabled() {
    // wallpaper-bridge 会在 WE 里加 we-wallpaper，在普通浏览器预览里再加
    // we-browser-preview；只在真正的 WE 页面启用替代滚动。
    return root.classList.contains('we-wallpaper') && !root.classList.contains('we-browser-preview');
  }

  function scrollable(el, axis) {
    if (!(el instanceof Element)) return false;
    // document.scrollingElement 没有 overflow:auto，但页面本身仍可能滚动；
    // 静态预览和部分 CEF 版本走的就是这条路径。
    const page = el === pageEl();
    if (!page) {
      const cs = getComputedStyle(el);
      const overflow = axis === 'y' ? cs.overflowY : cs.overflowX;
      if (!/(auto|scroll|overlay)/.test(overflow)) return false;
    }
    return axis === 'y'
      ? el.scrollHeight > el.clientHeight + 1
      : el.scrollWidth > el.clientWidth + 1;
  }

  function canScroll(el, axis, dir) {
    if (axis === 'y') {
      const max = el.scrollHeight - el.clientHeight;
      return dir < 0 ? el.scrollTop > 0 : el.scrollTop < max - 1;
    }
    const max = el.scrollWidth - el.clientWidth;
    return dir < 0 ? el.scrollLeft > 0 : el.scrollLeft < max - 1;
  }

  function chain(el) {
    const out = [];
    const seen = new Set();
    let node = el instanceof Element ? el : null;
    while (node && node !== document.documentElement && node !== document.body) {
      if (seen.has(node)) break;
      seen.add(node);
      out.push(node);
      node = node.parentElement;
    }
    return out;
  }

  function inRect(el, x, y) {
    if (el === pageEl()) return x >= 0 && x <= innerWidth && y >= 0 && y <= innerHeight;
    const r = rectOf(el);
    return x >= r.left && x <= r.right && y >= r.top && y <= r.bottom;
  }

  function nodesAt(target, x, y) {
    const out = [];
    const seen = new Set();
    const overlay = target && target.closest && target.closest('.settings-window, .modal');
    const add = (el) => {
      for (const node of chain(el)) {
        if (seen.has(node)) continue;
        // 设置窗/弹窗打开时，只接受浮层内部的滚动容器；
        // elementsFromPoint 会把背后的 .main 也带出来，必须在这里截掉。
        if (overlay && node !== overlay && !overlay.contains(node)) continue;
        seen.add(node);
        out.push(node);
      }
    };
    add(target);
    if (document.elementsFromPoint) {
      (document.elementsFromPoint(x, y) || []).forEach(add);
    }
    // 固定/悬浮设置窗的滚动体不一定是 event.target 的祖先；按位置补一层。
    // 设置窗/弹窗打开时不能把背后的 .main 加进来，否则内容区没得滚时会误滚背景。
    document.querySelectorAll('.main, .rail, .editor-body, .modal-body, .card-body, .plugin-list, .tabs')
      .forEach((el) => {
        if (seen.has(el) || !inRect(el, x, y)) return;
        if (overlay && !overlay.contains(el)) return;
        add(el);
      });
    // 页面级滚动放在最后，作为没有内部滚动容器时的兜底。
    const page = pageEl();
    if (!overlay && !seen.has(page) && inRect(page, x, y)) out.push(page);
    return out;
  }

  function overlayTarget(target) {
    const overlay = target && target.closest && target.closest('.settings-window, .modal');
    if (!overlay) return false;
    // 设置窗外壳/标题栏本身不滚动；只有内容区、tab 条和弹窗 body 参与。
    return !target.closest('.editor-body, .modal-body, .tabs');
  }

  function scrollTarget(target, x, y) {
    if (!target || target.closest(SKIP_SELECTOR) || overlayTarget(target)) return null;
    const nodes = nodesAt(target, x, y);
    // 按“离指针最近”的顺序逐个容器判断，而不是先全局找纵向再找横向；
    // 否则设置窗 tab 条会被下面的 .main 纵向滚动抢走。
    for (const el of nodes) {
      if (!inRect(el, x, y)) continue;
      if (scrollable(el, 'y')) return { el, axis: 'y' };
      if (scrollable(el, 'x')) return { el, axis: 'x' };
    }
    return null;
  }

  function edgeOf(target, x, y) {
    if (!target || target.closest(SKIP_SELECTOR) || overlayTarget(target)) return null;
    const nodes = nodesAt(target, x, y);
    let best = null;
    for (const el of nodes) {
      if (!inRect(el, x, y)) continue;
      const r = rectOf(el);
      const band = clamp(Math.min(r.width, r.height) * 0.1, EDGE_MIN, EDGE_MAX);
      const options = [];
      if (r.height > 64 && scrollable(el, 'y')) {
        const top = y - r.top;
        const bottom = r.bottom - y;
        if (top <= band && canScroll(el, 'y', -1)) options.push({ el, axis: 'y', dir: -1, dist: top, band });
        if (bottom <= band && canScroll(el, 'y', 1)) options.push({ el, axis: 'y', dir: 1, dist: bottom, band });
      }
      if (r.width > 64 && scrollable(el, 'x')) {
        const left = x - r.left;
        const right = r.right - x;
        if (left <= band && canScroll(el, 'x', -1)) options.push({ el, axis: 'x', dir: -1, dist: left, band });
        if (right <= band && canScroll(el, 'x', 1)) options.push({ el, axis: 'x', dir: 1, dist: right, band });
      }
      if (!options.length) continue;
      options.sort((a, b) => a.dist - b.dist);
      if (!best || options[0].dist < best.dist) best = options[0];
    }
    return best;
  }

  function ensureControl() {
    if (control) return control;
    control = document.createElement('div');
    control.id = 'scrollAssist';
    control.className = 'scroll-assist';
    control.hidden = true;
    control.innerHTML = `
      <button type="button" data-scroll-dir="-1" title="向上/向左滚动" aria-label="向上或向左滚动">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 15l6-6 6 6"/></svg>
      </button>
      <button type="button" data-scroll-dir="1" title="向下/向右滚动" aria-label="向下或向右滚动">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg>
      </button>`;
    document.body.appendChild(control);
    control.addEventListener('pointerenter', () => {
      state.controlHover = true;
      stopAuto();
      if (state.hideTimer) { clearTimeout(state.hideTimer); state.hideTimer = 0; }
    });
    control.addEventListener('pointerleave', () => {
      state.controlHover = false;
      scheduleHide();
    });
    control.addEventListener('click', (event) => {
      const btn = event.target.closest('[data-scroll-dir]');
      if (!btn || !lastCandidate) return;
      event.preventDefault();
      event.stopPropagation();
      const { el, axis } = lastCandidate;
      if (!el || !el.isConnected) return;
      const dir = Number(btn.dataset.scrollDir) || 1;
      const amount = Math.max(96, Math.round((axis === 'y' ? el.clientHeight : el.clientWidth) * 0.82));
      if (axis === 'y') el.scrollBy({ top: dir * amount, behavior: 'smooth' });
      else el.scrollBy({ left: dir * amount, behavior: 'smooth' });
      showControl(lastCandidate);
      scheduleHide();
    });
    return control;
  }

  function placeControl(candidate) {
    const el = ensureControl();
    const r = rectOf(candidate.el);
    const horizontal = candidate.axis === 'x';
    el.classList.toggle('is-horizontal', horizontal);
    const w = el.offsetWidth || (horizontal ? 68 : 34);
    const h = el.offsetHeight || (horizontal ? 34 : 68);
    const left = horizontal
      ? clamp(r.left + (r.width - w) / 2, 8, innerWidth - w - 8)
      : clamp(r.right - w - 8, 8, innerWidth - w - 8);
    const top = horizontal
      ? clamp(r.bottom - h - 8, 8, innerHeight - h - 8)
      : clamp(r.top + (r.height - h) / 2, 8, innerHeight - h - 8);
    el.style.left = `${Math.round(left)}px`;
    el.style.top = `${Math.round(top)}px`;
  }

  function showControl(candidate) {
    if (!candidate || !enabled()) return;
    lastCandidate = { el: candidate.el, axis: candidate.axis };
    const el = ensureControl();
    placeControl(candidate);
    el.hidden = false;
    if (state.controlHover) return;
    scheduleHide();
  }

  function hideControl() {
    if (!control || state.controlHover) return;
    control.hidden = true;
  }

  function scheduleHide() {
    if (state.hideTimer) clearTimeout(state.hideTimer);
    state.hideTimer = setTimeout(() => {
      state.hideTimer = 0;
      if (!state.controlHover) hideControl();
    }, 1600);
  }

  function stopAuto() {
    if (state.raf) cancelAnimationFrame(state.raf);
    state.raf = 0;
    state.node = null;
    state.dir = 0;
  }

  function tick(now) {
    const el = state.node;
    if (!el || !state.dir || !el.isConnected) { stopAuto(); return; }
    if (now - state.startedAt < 120) { state.raf = requestAnimationFrame(tick); return; }
    if (!canScroll(el, state.axis, state.dir)) { stopAuto(); return; }
    const closeness = clamp(1 - state.dist / Math.max(1, state.band), 0, 1);
    const step = Math.max(3, Math.round(3 + closeness * 13));
    if (state.axis === 'y') el.scrollTop += state.dir * step;
    else el.scrollLeft += state.dir * step;
    state.raf = requestAnimationFrame(tick);
  }

  function startAuto(edge) {
    if (!edge) { stopAuto(); return; }
    if (state.node === edge.el && state.axis === edge.axis && state.dir === edge.dir) {
      state.dist = edge.dist;
      state.band = edge.band;
      return;
    }
    stopAuto();
    state.node = edge.el;
    state.axis = edge.axis;
    state.dir = edge.dir;
    state.dist = edge.dist;
    state.band = edge.band;
    state.startedAt = performance.now();
    state.raf = requestAnimationFrame(tick);
  }

  function onMove(event) {
    if (!enabled()) { stopAuto(); hideControl(); return; }
    const target = event.target instanceof Element ? event.target : null;
    if (!target) return;
    // 指针移到悬浮按钮上：保留当前目标，不要因为按钮不在滚动体内而清空。
    if (target.closest('#scrollAssist')) return;
    const now = performance.now();
    if (now - state.lastMove < 24) return;
    state.lastMove = now;

    if (event.buttons) { stopAuto(); return; }
    if (target.closest(SKIP_SELECTOR)) { stopAuto(); scheduleHide(); return; }

    const candidate = scrollTarget(target, event.clientX, event.clientY);
    if (candidate) {
      showControl(candidate);
    } else {
      scheduleHide();
    }
    startAuto(edgeOf(target, event.clientX, event.clientY));
  }

  function bind() {
    if (document.body) {
      ensureControl();
    }
    document.addEventListener('pointermove', onMove, { passive: true, capture: true });
    document.addEventListener('mousemove', onMove, { passive: true, capture: true });
    document.addEventListener('pointerdown', (event) => {
      if (!event.target.closest || !event.target.closest('#scrollAssist')) stopAuto();
    }, true);
    window.addEventListener('blur', () => { stopAuto(); hideControl(); });
    document.addEventListener('scroll', () => { if (!enabled()) hideControl(); }, true);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', bind, { once: true });
  } else {
    bind();
  }
})();
