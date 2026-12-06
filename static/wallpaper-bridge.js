/*
 * Desktop / standalone fallback.
 *
 * The Wallpaper Engine build script overwrites this file with
 * wallpaper_mypage/wallpaper-bridge.js. In the C# desktop app there is no
 * Wallpaper Engine host, so this file only prevents a 404 and leaves the
 * page's normal browser-preview path untouched.
 */
(() => {
  'use strict';
  if (window.wallpaperPropertyListener) return;
  window.__MYPAGE_STANDALONE__ = true;
})();
