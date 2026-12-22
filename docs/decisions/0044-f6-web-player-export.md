# 0044: F6 exports a web player folder served over http(s), WebGPU only, start + fullscreen

- Date: 2026-12-22
- Status: adopted (user answers 2026-12-22 to Q-F63..Q-F66, all (a); the plan is [f6-export.md](../plans/completed/f6-export.md))
- Related: 0021 (AI API, `export.check` / `export.run`), 0043 (effect stacks the player runs), stage5-roadmap F6

## Decision

1. **Scenes that use iPhone input play without it** and the export report lists each affected element (Q-F63 (a)). Rejected: bundling a recorded clip (tens of MB for seconds, unmeasured); a synthetic-depth option (adds a mode the editor does not have).
2. **No WebGPU: a notice plus a user-placed `fallback.(mp4|webm|png|jpg)`** found in the export folder (Q-F64 (a), F6-10). Rejected: a WebGL2 player inside F6 (needs a PaleGL licence check and a transform-feedback VFX first; left for a separate plan); recording a video at export time.
3. **Served over http(s)** (GitHub Pages, `npx serve <dir>`); opened over `file://` the page shows a notice from a classic script (Q-F65 (a), F6-R1). Rejected: a single base64 `index.html` (all assets inlined, audio 1.33x larger).
4. **Player controls are a start screen and fullscreen only** (Q-F66 (a)). Rejected: pause / seek / volume bars (one more UI task; the export is a piece to watch).

## Consequences

- Export writes only files listed in `export.json`, never deletes user files, writes a transitional `export.json` before replacing old files so a stopped re-export is accepted next time, and hashes from the bytes it writes (F6-R2).
- The menu shows the check report in a confirm dialog before writing; the API returns it from `export.check`.
- Known gap: the menu path cannot re-check the shader table right before writing (docs/tech-debt.md).
