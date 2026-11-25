# 0002: GLSL -> WGSL compiler runtime and source map

- Date: 2026-11-25
- Status: adopted

## Context
Stock Naga CLI / `back::wgsl::write_string` return no WGSL -> GLSL mapping. Errors from both Naga and WebGPU must be underlined in the edited GLSL. Brief measurements: per-call Node+WASM 82 ms median; resident Node reusing WASM 2.0 ms median.

## Decision
- Naga built to WASM (`cargo build --target wasm32-unknown-unknown` + pinned `wasm-bindgen-cli`, no wasm-pack), loaded once inside an Electron `utilityProcess.fork()` and reused.
- Vendor Naga's WGSL writer into the repo, pin one Naga version, and keep the change as a small separate patch that records "IR span -> output character range" while writing statements/expressions. Use the narrowest range with evidence (expression > statement > function).
- First stage-1 task is a spike proving this mapping works.

## Rejected
- Resident native Rust helper over stdio: per-CPU binary distribution and signing.
- WASM in the renderer: heavy conversions would stall the UI.
- Upstreaming to wgpu first: blocks on review; may still do later.
- Reverse-engineering the map by parsing generated WGSL: guesswork, not evidence-based.

## Consequences / revisit when
Revisit if the spike shows span coverage is too coarse, or Naga upgrades make the patch costly.
