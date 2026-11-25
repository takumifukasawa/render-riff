# Bundled font slot

ADR 0003: the monospace font is bundled with the app (no CDN) and should cover Japanese comments.

No font file is committed yet. To bundle one:

1. Drop a permissively licensed monospace font with Japanese glyphs (e.g. a `.woff2` of
   HackGen / PlemolJP, SIL OFL) here as `RenderRiffMono.woff2`, together with its license file.
2. Uncomment the `@font-face` block in `src/styles/vj-tokens.css`.

Until then `--vj-font` falls back to `ui-monospace, 'SF Mono', Menlo, 'Hiragino Sans'`.
