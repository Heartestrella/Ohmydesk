# Third-party notices

## Project license

Wallpaper-MYPage is distributed under the **MIT License**. The complete text is in [LICENSE](LICENSE).

Third-party code and packages keep their own licenses as listed below.

## Design reference

The multi-source lyrics retrieval strategy in `static/plugins/lyrics.js` and the Native Host lyrics service
(`desktop/Mypage.Desktop/Native/Lyrics/LyricsService.cs`)
(source priority, unified metadata scoring, query variants, local-LRC fallback, in-memory cache with per-result back-off)
is an independent JavaScript / C# implementation informed by
[AF Media Bar](https://github.com/af-desktop/AF-Media-Bar) (Copyright (c) 2026 AmorFate, MIT License).
No source code was copied; the retrieval order and scoring dimensions were used as a design reference.

## API references

Request paths and response envelopes for NetEase Cloud Music (`eapi`), QQ Music (`musicu.fcg`,
`lyric_download.fcg`) and Kugou (`krc`) were cross-checked against
[Lyricify-Lyrics-Helper](https://github.com/WXRIW/Lyricify-Lyrics-Helper) (Apache-2.0).
The implementation here is original; no code was copied.

## Bundled vendor files

| File | Project | License |
| --- | --- | --- |
| `static/vendor/lyrica.min.js` | Lyrica | see the `*.LICENSE` file next to it |
| `static/vendor/three.min.js` | three.js | see the `*.LICENSE` file next to it |
| `static/js/pinyin-dict.js` | [pypinyin](https://github.com/mozillazg/python-pinyin) 生成的常用汉字拼音表 | MIT |

## Runtime dependencies (not bundled)

The Native Host lyrics endpoint talks to the public JSON APIs of LRCLIB, NetEase Cloud Music,
QQ Music, Kugou Music and Soda Music at runtime. Those services are not part of this project and
their own terms apply. Lyrics are fetched on demand for display and are not redistributed.

The static page (without the Native Host) only talks to LRCLIB.

## Known limitations (lyrics, 0.5.11)

- Kugou Music and Soda Music search are not yet wired into the Native Host endpoint (currently LRCLIB, NetEase Cloud Music and QQ Music).
- The public NetEase search often returns cover versions instead of the original for popular tracks.
- LRCLIB coverage for Chinese-language songs is sparse, which is the largest quality gap between the
  Native Host and pure-frontend fallback paths.
