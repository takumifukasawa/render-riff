# 0001: Desktop app stack and repository layout

- Date: 2026-11-25
- Status: adopted

## Context
The brief fixes Electron + Vite + TypeScript with WebGPU in the renderer. The editor overlays live visuals, and the hot path (revisions, compile results, pipeline swaps at frame boundaries) is timing-sensitive.

## Decision
- Monorepo: npm workspaces + Cargo workspace. `apps/desktop` (Electron), `crates/shader-compiler` (Naga, WASM), `packages/frame-format` (shared frame types, placeholder until stage 2), later `apps/ios`.
- Desktop: electron-vite, React, TypeScript `strict`, ESLint (typescript-eslint, react-hooks, eslint-config-prettier), Prettier. Rust: `cargo fmt`, `cargo clippy`.
- State: Zustand for display-only state. GPU objects (device, pipelines, buffers) never enter the store.
- The WebGPU Engine (device, context, frame loop, pipeline swap) and the CodeMirror 6 editor are imperative modules outside React. React only mounts and displays. Own thin CodeMirror wrapper (no `@uiw/react-codemirror`).
- Tests in three layers: `cargo test` (source map, reverse lookup), Vitest (UTF-16/byte conversion, revisions, stale-result discard), Playwright Electron mode (real WebGPU; gated with `on`, excluded from pre-commit).
- Stage 1 runs on the dev build; a packaged-build check (WASM outside ASAR) is one task at the end of stage 1.

## Rejected
- Redux Toolkit: more boilerplate than the small display state needs; Zustand devtools middleware covers history inspection.
- Electron Forge Vite plugin: quirkier Vite behaviour; packaging is deferred anyway (electron-builder later).
- Monaco: heavier and harder to embed; CodeMirror 6 has range diagnostics via `@codemirror/lint`.
- WebGPU / rAF loop inside React components: StrictMode double effects cause double init and leaked loops.

## Consequences / revisit when
Revisit state management if cross-window state sync (projection window) outgrows Zustand.
