# Bundled fonts

ADR 0003 / 0017: fonts are bundled with the app (no CDN, no OS font dependence).

## UI sans: Inter (SIL OFL 1.1)

- Files: `Inter-latin-wght.woff2`, `Inter-latin-ext-wght.woff2` (variable weight 100-900, upright only).
- Licence: `Inter-OFL.txt` (copied verbatim from the package). Copyright 2016 The Inter Project Authors.
- Provenance: the npm package `@fontsource-variable/inter@5.3.0` (files `inter-latin-wght-normal.woff2`,
  `inter-latin-ext-wght-normal.woff2`; unmodified copies of the upstream Inter v4 variable font).
- Used as `@font-face { font-family: 'RenderRiffSans' }` in `styles/vj-tokens.css`; `--vj-font-ui` is the token.
- Japanese is NOT in these files: the stack falls back to Hiragino Sans (macOS) / Yu Gothic / Meiryo (Windows).

## Mono: RenderRiffMono (not committed yet)

Drop a permissively licensed monospace font with Japanese glyphs (e.g. HackGen / PlemolJP, SIL OFL) here as
`RenderRiffMono.woff2` with its licence, then uncomment the block in `styles/vj-tokens.css`.
Until then `--vj-font` falls back to `ui-monospace, 'SF Mono', Menlo, 'Hiragino Sans'`.
