# Third-party notices

## Project license

Wallpaper-MYPage is distributed under the **MIT License**. The complete text is in [LICENSE](LICENSE).

Third-party code and packages keep their own licenses as listed below.

## Design reference

The multi-source lyrics retrieval strategy in `wallpaper_mypage/companion/lyrics_*.go` and `static/plugins/lyrics.js`
(source priority, unified metadata scoring, query variants, local-LRC fallback, in-memory cache with per-result back-off)
is an independent Go / JavaScript implementation informed by
[AF Media Bar](https://github.com/af-desktop/AF-Media-Bar) (Copyright (c) 2026 AmorFate, MIT License).
No source code was copied; the retrieval order and scoring dimensions were used as a design reference.

## API references

Request paths and response envelopes for NetEase Cloud Music (`eapi`), QQ Music (`musicu.fcg`,
`lyric_download.fcg`) and Kugou (`krc`) were cross-checked against
[Lyricify-Lyrics-Helper](https://github.com/WXRIW/Lyricify-Lyrics-Helper) (Apache-2.0).
The Go implementation here is original; no code was copied.

## Companion GUI

The Windows amd64 companion GUI is built with [Fyne](https://github.com/fyne-io/fyne)
(`fyne.io/fyne/v2`), licensed under the BSD 3-Clause License.

`wallpaper_mypage/companion/gui-font.ttf` is a subset of
[Noto Sans CJK SC](https://github.com/notofonts/noto-cjk) (Copyright © 2014-2021
Adobe, with Reserved Font Name "Source"; Copyright © Google Inc.), licensed under
the SIL Open Font License 1.1. It is embedded only to render Chinese and Latin UI
text; the complete OFL text is in `wallpaper_mypage/companion/FONT-LICENSE.txt`.

`wallpaper_mypage/companion/icon.png` is generated from the project's own `logo.ico`.

## Bundled vendor files

| File | Project | License |
| --- | --- | --- |
| `static/vendor/lyrica.min.js` | Lyrica | see the `*.LICENSE` file next to it |
| `static/vendor/three.min.js` | three.js | see the `*.LICENSE` file next to it |
| `static/js/pinyin-dict.js` | [pypinyin](https://github.com/mozillazg/python-pinyin) 生成的常用汉字拼音表 | MIT |

## Runtime dependencies (not bundled)

The companion lyrics endpoint talks to the public JSON APIs of LRCLIB, NetEase Cloud Music,
QQ Music, Kugou Music and Soda Music at runtime. Those services are not part of this project and
their own terms apply. Lyrics are fetched on demand for display and are not redistributed.

The static page (no companion) only talks to LRCLIB.

## Known limitations (lyrics, 0.5.11)

- The Soda Music search endpoint currently answers with an empty body; the provider is kept but non-functional.
- The public NetEase search often returns cover versions instead of the original for popular tracks.
- LRCLIB coverage for Chinese-language songs is sparse, which is the largest quality gap between the
  companion and pure-frontend paths.
