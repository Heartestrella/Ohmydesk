# Copilot review instructions

This repository is an Ohmydesk plugin. The plugin runs in a Web Worker and can use
system/network/storage capabilities only through the `ctx` host API declared in
`plugin.manifest.json` or `sidecar` declared in the same manifest.

Blocking issues:

- `eval`, `new Function`, string timers, obfuscated payloads, `atob` + `eval`.
- Direct `fetch`/`XMLHttpRequest`/`WebSocket`/`sendBeacon`; network must go through
  `ctx.fetchJson` / `ctx.fetchText` and be listed in `manifest.cors`.
- Direct DOM access (`document`, `window`, `innerHTML`), `localStorage`, cookies, or
  any attempt to escape the Worker.
- Undeclared permissions: any change to `cors`, `apis`, `nativeHost`, `sidecar`, or
  `allowLocalNetwork` must be justified by a visible feature and called out in the
  install confirmation risk summary.
- Python sidecar changes must keep `sidecar.entry` inside the repository as a relative
  `.py` file, avoid destructive/system-modifying behavior, and never read unrelated
  credentials or files.
- Hidden behavior behind minified code, long Base64 strings, or generated names.

Also check:

- `plugin.id`, `plugin.name`, `plugin.version` stay in sync with `plugin.manifest.json`.
- The plugin stays a self-contained ES module with no runtime dependencies.
- `run(ctx)` returns a supported view and degrades cleanly when sidecar calls fail.
- `settingsHtml` contains no scripts, iframes, inline event handlers, or `javascript:` URLs.
