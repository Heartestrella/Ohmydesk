/*
 * Wallpaper Engine 自绘滚动条。
 *
 * WE 的 Web 壁纸只转发鼠标移动和左键点击，不转发 wheel / mousewheel。
 * 旧版的两套兜底（边缘自动滚动、上下/左右悬浮按钮）暂时停用，改为
 * 一个可按住拖动的自绘滚动条：pointerdown 捕获，pointermove 按比例
 * 映射到 scrollTop / scrollLeft，pointerup 释放。
 *
 * 普通浏览器和 we-browser-preview 不启用，保留原生滚轮/滚动条。
 */
(() => {
  'use strict';

  const root = document.documentElement;
  const SKIP_SELECTOR = [
    'textarea',
    'select',
    'input',
    '[contenteditable="true"]',
    '.code-editor',
    '.pd-lyrics-scroll',
    '.pd-bar',
    '.pd-seek',
    '.pd-controls',
    '.pd-tools',
    '.pl-bar',
    '.pl-controls',
    '.pl-btn',
    'button',
    'a',
    'video',
    'audio',
    '#scrollAssist',
  ].join(',');
  const BAR_SIZE = 18;
  const BAR_INSET = 2;
  const NATIVE_HIDDEN = 'scroll-assist-native-hidden';
  const MIN_TRACK = 56;
  const MIN_THUMB = 24;
  const HIDE_DELAY = 1600;
  const GEOMETRY_SYNC_MS = 120;
  const state = {
    candidate: null,
    node: null,
    axis: 'y',
    dragging: false,
    // 拖动开始后锁死目标，之后鼠标经过别的滚动容器也不切换。
    dragNode: null,
    dragAxis: 'y',
    pointerId: null,
    startPos: 0,
    startScroll: 0,
    trackSpan: 0,
    maxScroll: 0,
    hideTimer: 0,
    lastMove: 0,
    overBar: false,
    geometryKey: '',
  };

  let bar = null;
  let track = null;
  let thumb = null;
  let geometryTimer = 0;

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

  function scrollMax(el, axis) {
    if (!el) return 0;
    return axis === 'y'
      ? Math.max(0, el.scrollHeight - el.clientHeight)
      : Math.max(0, el.scrollWidth - el.clientWidth);
  }

  function scrollPosition(el, axis) {
    if (!el) return 0;
    return axis === 'y' ? el.scrollTop : el.scrollLeft;
  }

  function scrollable(el, axis) {
    if (!(el instanceof Element)) return false;
    // document.scrollingElement 没有 overflow:auto，但页面本身仍可能滚动。
    const page = el === pageEl();
    if (!page) {
      const cs = getComputedStyle(el);
      const overflow = axis === 'y' ? cs.overflowY : cs.overflowX;
      if (!/(auto|scroll|overlay)/.test(overflow)) return false;
    }
    return scrollMax(el, axis) > 1;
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
        // 设置窗/弹窗打开时，只接受浮层内部的滚动容器。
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
    // 按“离指针最近”的顺序逐个容器判断，而不是先全局找纵向再找横向。
    for (const el of nodes) {
      if (!inRect(el, x, y)) continue;
      if (scrollable(el, 'y')) return { el, axis: 'y' };
      if (scrollable(el, 'x')) return { el, axis: 'x' };
    }
    return null;
  }

  function ensureBar() {
    if (bar) return bar;
    bar = document.createElement('div');
    bar.id = 'scrollAssist';
    bar.className = 'scroll-assist';
    bar.hidden = true;
    bar.innerHTML = '<div class="scroll-assist-track"><div class="scroll-assist-thumb"></div></div>';
    document.body.appendChild(bar);
    track = bar.firstElementChild;
    thumb = track.firstElementChild;
    track.addEventListener('pointerenter', () => {
      state.overBar = true;
      cancelHide();
    });
    track.addEventListener('pointerleave', () => {
      state.overBar = false;
      scheduleHide();
    });
    track.addEventListener('pointerdown', onPointerDown);
    // 旧 CEF 有时只派发 mouse 事件；PointerEvent 正常时 mousedown 会被
    // state.dragging 挡住，不会重复开始拖动。
    track.addEventListener('mousedown', onMouseDown);
    return bar;
  }

  function axisPosition(event, axis = state.dragging ? state.dragAxis : state.axis) {
    return axis === 'y' ? event.clientY : event.clientX;
  }

  function trackMetrics(el = state.dragging ? state.dragNode : state.node,
    axis = state.dragging ? state.dragAxis : state.axis) {
    if (!el || !track || !thumb) return null;
    const max = scrollMax(el, axis);
    const trackRect = track.getBoundingClientRect();
    const trackLen = axis === 'y' ? trackRect.height : trackRect.width;
    const thumbLen = axis === 'y'
      ? thumb.getBoundingClientRect().height
      : thumb.getBoundingClientRect().width;
    return { max, trackLen, thumbLen, span: Math.max(0, trackLen - thumbLen) };
  }

  // 只更新 thumb 的尺寸和位置；不在这里隐藏 bar。调用方根据返回值决定是否隐藏，
  // 避免 updateThumb 在 beginDrag 中途把 state.node 清空，随后再读 scrollTop 崩溃。
  function updateThumb(el = state.node, axis = state.axis) {
    if (!bar || bar.hidden || !el || !track || !thumb) return false;
    const max = scrollMax(el, axis);
    if (max <= 0) return false;
    const trackRect = track.getBoundingClientRect();
    const trackLen = axis === 'y' ? trackRect.height : trackRect.width;
    const client = axis === 'y' ? el.clientHeight : el.clientWidth;
    const total = axis === 'y' ? el.scrollHeight : el.scrollWidth;
    const ratio = clamp(scrollPosition(el, axis) / max, 0, 1);
    const thumbLen = clamp(Math.round(trackLen * client / Math.max(1, total)), MIN_THUMB, Math.max(MIN_THUMB, trackLen - 2));
    const offset = Math.round(ratio * Math.max(0, trackLen - thumbLen));

    if (axis === 'y') {
      thumb.style.width = '';
      thumb.style.height = `${thumbLen}px`;
      thumb.style.left = '';
      thumb.style.top = `${offset}px`;
    } else {
      thumb.style.height = '';
      thumb.style.width = `${thumbLen}px`;
      thumb.style.top = '';
      thumb.style.left = `${offset}px`;
    }
    return true;
  }

  function geometrySignature(candidate) {
    const el = candidate && candidate.el;
    if (!el) return '';
    const axis = candidate.axis;
    const r = rectOf(el);
    return [
      Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height),
      el.clientWidth, el.clientHeight, el.scrollWidth, el.scrollHeight,
      Math.round(scrollPosition(el, axis)), axis,
    ].join('|');
  }

  function positionBar(candidate) {
    if (!candidate || !candidate.el || !candidate.el.isConnected) return false;
    if (!bar || !track || !thumb) return false;
    const el = candidate.el;
    const axis = candidate.axis;
    if (scrollMax(el, axis) <= 0) return false;
    const r = rectOf(el);
    const vertical = axis === 'y';
    const available = vertical
      ? Math.min(r.height, innerHeight)
      : Math.min(r.width, innerWidth);
    if (available < MIN_TRACK + 10) return false;

    const trackLen = Math.max(MIN_TRACK, Math.round(available - 16));
    bar.classList.toggle('is-horizontal', !vertical);
    bar.style.width = vertical ? `${BAR_SIZE}px` : `${trackLen}px`;
    bar.style.height = vertical ? `${trackLen}px` : `${BAR_SIZE}px`;

    let left = vertical ? r.right - BAR_SIZE - BAR_INSET : r.left;
    let top = vertical ? r.top : r.bottom - BAR_SIZE - BAR_INSET;
    left = clamp(left, 6, Math.max(6, innerWidth - (vertical ? BAR_SIZE : trackLen) - 6));
    top = clamp(top, 6, Math.max(6, innerHeight - (vertical ? trackLen : BAR_SIZE) - 6));
    bar.style.left = `${Math.round(left)}px`;
    bar.style.top = `${Math.round(top)}px`;
    if (!updateThumb(el, axis)) return false;
    state.geometryKey = geometrySignature(candidate);
    return true;
  }

  function markNativeScrollbar(el, hidden) {
    if (!el || !el.classList) return;
    el.classList.toggle(NATIVE_HIDDEN, hidden);
  }

  function showBar(candidate) {
    if (!candidate || !candidate.el || !enabled() || state.dragging) return;
    const next = candidate.el;
    if (!next.isConnected || !scrollable(next, candidate.axis)) {
      scheduleHide();
      return;
    }
    if (state.node && state.node !== next) markNativeScrollbar(state.node, false);
    state.candidate = candidate;
    state.node = next;
    state.axis = candidate.axis;
    const el = ensureBar();
    el.hidden = false;
    if (!positionBar(candidate)) {
      el.hidden = true;
      markNativeScrollbar(next, false);
      state.candidate = null;
      state.node = null;
      state.geometryKey = '';
      return;
    }
    markNativeScrollbar(next, true);
    cancelHide();
    scheduleHide();
  }

  function hideBar(force = false) {
    if (!bar || state.dragging || (!force && state.overBar)) return;
    markNativeScrollbar(state.node, false);
    bar.hidden = true;
    bar.classList.remove('is-dragging');
    state.candidate = null;
    state.node = null;
    state.geometryKey = '';
  }

  function cancelHide() {
    if (state.hideTimer) {
      clearTimeout(state.hideTimer);
      state.hideTimer = 0;
    }
  }

  function scheduleHide() {
    if (state.dragging || state.overBar || !bar || bar.hidden) return;
    cancelHide();
    state.hideTimer = setTimeout(() => {
      state.hideTimer = 0;
      hideBar();
    }, HIDE_DELAY);
  }

  function pointerRatio(event, axis = state.axis) {
    const r = track.getBoundingClientRect();
    const len = axis === 'y' ? r.height : r.width;
    const pos = axis === 'y' ? event.clientY - r.top : event.clientX - r.left;
    return clamp(pos / Math.max(1, len), 0, 1);
  }

  function scrollToRatio(ratio, el = state.node, axis = state.axis) {
    if (!el) return false;
    const max = scrollMax(el, axis);
    if (max <= 0) return false;
    const target = clamp(ratio, 0, 1) * max;
    if (axis === 'y') el.scrollTop = target;
    else el.scrollLeft = target;
    updateThumb(el, axis);
    return true;
  }

  function beginDrag(event, usePointer) {
    if (state.dragging || !bar || bar.hidden) return;
    const el = state.node;
    const axis = state.axis;
    if (!el || !el.isConnected || !scrollable(el, axis)) {
      hideBar(true);
      return;
    }

    event.preventDefault();
    event.stopPropagation();

    // 先把拖动状态立起来，再允许 scrollToRatio/updateThumb 运行；这样即使
    // 目标在这一瞬间被布局收起，也不会走 hideBar 把 state.node 清空。
    state.dragging = true;
    state.dragNode = el;
    state.dragAxis = axis;
    state.pointerId = usePointer ? event.pointerId : null;
    cancelHide();

    if (event.target !== thumb) {
      if (!scrollToRatio(pointerRatio(event, axis), el, axis)) {
        endDrag();
        return;
      }
    }

    state.startPos = axisPosition(event, axis);
    state.startScroll = scrollPosition(el, axis);
    const metrics = trackMetrics(el, axis);
    state.trackSpan = metrics ? metrics.span : 0;
    state.maxScroll = metrics ? metrics.max : 0;
    if (state.trackSpan <= 0 || state.maxScroll <= 0) {
      endDrag();
      return;
    }
    bar.classList.add('is-dragging');

    if (usePointer) {
      try { bar.setPointerCapture(event.pointerId); } catch (_) { /* ignore */ }
      document.addEventListener('pointermove', onPointerMove, { passive: false, capture: true });
      document.addEventListener('pointerup', endDrag, { passive: false, capture: true });
      document.addEventListener('pointercancel', endDrag, { passive: false, capture: true });
    } else {
      document.addEventListener('mousemove', onMouseMove, { passive: false, capture: true });
      document.addEventListener('mouseup', endDrag, { passive: false, capture: true });
    }
  }

  function dragTo(event) {
    if (!state.dragging) return;
    const el = state.dragNode;
    const axis = state.dragAxis;
    if (!el || !el.isConnected) {
      endDrag(event);
      return;
    }
    if (scrollMax(el, axis) <= 0) {
      endDrag(event);
      return;
    }
    const delta = axisPosition(event, axis) - state.startPos;
    if (state.maxScroll <= 0 || state.trackSpan <= 0) return;
    const next = clamp(
      state.startScroll + (delta / state.trackSpan) * state.maxScroll,
      0,
      state.maxScroll,
    );
    if (axis === 'y') el.scrollTop = next;
    else el.scrollLeft = next;
    if (event.cancelable) event.preventDefault();
    updateThumb(el, axis);
  }

  function onPointerMove(event) {
    if (!state.dragging) return;
    if (state.pointerId !== null && event.pointerId !== state.pointerId) return;
    dragTo(event);
  }

  function onMouseMove(event) {
    if (!state.dragging || state.pointerId !== null) return;
    dragTo(event);
  }

  function endDrag(event) {
    if (!state.dragging) return;
    if (event && state.pointerId !== null && event.pointerId !== undefined && event.pointerId !== state.pointerId) return;
    const id = state.pointerId;
    const node = state.dragNode;
    state.dragging = false;
    state.pointerId = null;
    state.dragNode = null;
    if (bar) bar.classList.remove('is-dragging');
    document.removeEventListener('pointermove', onPointerMove, true);
    document.removeEventListener('pointerup', endDrag, true);
    document.removeEventListener('pointercancel', endDrag, true);
    document.removeEventListener('mousemove', onMouseMove, true);
    document.removeEventListener('mouseup', endDrag, true);
    if (id !== null && bar) {
      try { bar.releasePointerCapture(id); } catch (_) { /* ignore */ }
    }
    if (node && !node.isConnected) {
      hideBar(true);
      return;
    }
    updateThumb();
    scheduleHide();
  }

  function onPointerDown(event) {
    if (event.button !== 0 || state.dragging) return;
    beginDrag(event, true);
  }

  function onMouseDown(event) {
    if (event.button !== 0 || state.dragging) return;
    beginDrag(event, false);
  }

  function onMove(event) {
    if (!enabled()) {
      hideBar(true);
      return;
    }
    if (state.dragging) return;
    const target = event.target instanceof Element ? event.target : null;
    if (!target) return;
    if (target.closest('#scrollAssist')) return;
    if (event.buttons) return;

    const now = performance.now();
    if (now - state.lastMove < 24) return;
    state.lastMove = now;

    const candidate = scrollTarget(target, event.clientX, event.clientY);
    if (candidate) showBar(candidate);
    else scheduleHide();
  }

  function onScroll() {
    if (!bar || bar.hidden || state.dragging || !state.candidate) return;
    if (!state.candidate.el || !state.candidate.el.isConnected) {
      hideBar(true);
      return;
    }
    if (!positionBar(state.candidate)) hideBar(true);
  }

  function onResize() {
    if (!bar || bar.hidden || !state.candidate) return;
    if (!positionBar(state.candidate)) hideBar(true);
  }

  // 卡片拖动、插件内容重排、图片加载后高度变化都不一定触发 scroll/resize。
  // 定期比较当前滚动体的几何签名，发现变化就重新贴住它，避免滚动条停在旧位置。
  function syncGeometry() {
    if (!bar || bar.hidden || state.dragging || !state.candidate) return;
    const candidate = state.candidate;
    if (!candidate.el || !candidate.el.isConnected) {
      hideBar(true);
      return;
    }
    if (geometrySignature(candidate) === state.geometryKey) return;
    if (!positionBar(candidate)) hideBar(true);
  }

  function bind() {
    if (document.body) ensureBar();
    document.addEventListener('pointermove', onMove, { passive: true, capture: true });
    document.addEventListener('mousemove', onMove, { passive: true, capture: true });
    document.addEventListener('scroll', onScroll, true);
    window.addEventListener('resize', onResize);
    window.addEventListener('blur', () => {
      endDrag();
      hideBar(true);
    });
    if (!geometryTimer) geometryTimer = window.setInterval(syncGeometry, GEOMETRY_SYNC_MS);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', bind, { once: true });
  } else {
    bind();
  }

  /*
   * 旧版逻辑暂时停用（保留说明，回滚时从 v0.5.17 的 git 历史恢复）：
   * 1. 指针停在滚动区域边缘 24–52px 内 120ms 后连续自动滚动；
   *    速度 3–16px/帧，容易过头。
   * 2. 右侧/底部两个悬浮按钮，一次滚动 82% 视口，并使用 smooth，
   *    容易不够或过头。
   * 现在只保留上面的可拖动自绘滚动条。
   */
})();
