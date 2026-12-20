# Bundled fonts

ADR 0003 / 0017: fonts are bundled with the app (no CDN, no OS font dependence).

## UI sans: Geist (SIL OFL 1.1), K1 (2026-12-20)

- File: `Geist-Variable.woff2` (variable weight 100-900, upright only, the whole face in one file).
- Licence: `Geist-OFL.txt` (the package's `LICENSE.txt`, verbatim: Copyright (c) 2023 Vercel, in collaboration with basement.studio; OFL 1.1).
- Provenance: the npm package `geist@1.10.0` (https://www.npmjs.com/package/geist, source https://github.com/vercel/geist-font), file `dist/fonts/geist-sans/Geist-Variable.woff2` copied unmodified. Copied as an asset; `geist` is not a dependency of the app.
- Used as `@font-face { font-family: 'RenderRiffSans' }` in `styles/fonts.css`; `--vj-font-ui` (vj-tokens.css) is the stack token. It replaced Inter (UI01), which the guideline face (docs/design/guidelines/tokens.md `font.family`) superseded.

## UI Japanese: Noto Sans JP (SIL OFL 1.1), UI05 / Q132

- Files: `noto-sans-jp/noto-sans-jp-<n>-wght-normal.woff2`, n = 0..123: the WHOLE face (all glyphs, JP + Latin), variable weight 100-900, cut upstream into 124 unicode-range slices (about 5.5 MB in total; the browser fetches only the slices the text uses, and the packaged app carries all of them).
- Licence: `noto-sans-jp/NotoSansJP-OFL.txt` (the package's LICENSE, verbatim: Copyright Google Inc., OFL 1.1).
- Provenance: npm `@fontsource-variable/noto-sans-jp@5.3.1` (files `files/noto-sans-jp-*-wght-normal.woff2` copied unmodified; `styles/fonts.css` is its `wght.css` with the family renamed to `RenderRiffSansJP`, `font-display: block` and the urls rewritten).
- Stack: `RenderRiffSans` (Geist) -> `RenderRiffSansJP` -> OS Japanese faces -> `sans-serif`. Latin glyphs come from Geist because it is first; Noto covers everything else.

## Mono: RenderRiffMono (not committed yet)

Drop a permissively licensed monospace font with Japanese glyphs (e.g. HackGen / PlemolJP, SIL OFL) here as
`RenderRiffMono.woff2` with its licence, then uncomment the block in `styles/vj-tokens.css`.
Until then `--vj-font` falls back to `ui-monospace, 'SF Mono', Menlo, 'Hiragino Sans'`.
