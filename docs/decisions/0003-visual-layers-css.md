# 0003: Visual layers, CSS and editor presentation

- Date: 2026-11-25
- Status: adopted

## Context
The code is shown to the audience (livecoding VJ). The visuals themselves are WebGPU canvas; CSS affects the code overlay and the operator UI.

## Decision
- Layout: VEDA-style full-screen visuals with a transparent editor overlay by default; a shortcut toggles side-by-side split.
- Projection window (after stage 1) toggles "visuals only" / "visuals + read-only code" with the same editor theme.
- Two layers: audience-visible layer (editor text, line backgrounds, cursor, selection, underlines, projected code) via CodeMirror `EditorView.theme` + hand-written CSS; operator-only layer (panels, diagnostics list, metrics, settings) via Tailwind v4 (`@tailwindcss/vite`).
- Single source of visual values: CSS variables `--vj-*`, read by both Tailwind `@theme` and the CodeMirror theme.
- Look presets (sets of `--vj-*`) switchable live by shortcut and synced to the projection window.
- Readability: per-line translucent background (default), optional text shadow via preset values. No `backdrop-filter` blur (re-composites over the WebGPU canvas every frame).
- Monospace font bundled with the app (supports Japanese comments); no CDN. Which font: decided when building the theme.

## Rejected
- Tailwind-only styling for the audience layer: too coarse for detailed presentation.
- CSS Modules only: workable but slow for small operator-UI tweaks.

## Deferred
Live CSS editing during performance.
