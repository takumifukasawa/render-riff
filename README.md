# render-riff

A live-coding tool for particle VFX: an Electron + WebGPU app where you edit a GLSL `acceleration(position, velocity, time)` function and apply it with Cmd/Ctrl+Enter. The GLSL is converted to WGSL (Naga compiled to WASM, run in a utility process), the compute pipeline is swapped while the particles keep running, and compile errors are mapped back to the GLSL you typed. Stage 1 (this repo today) covers that edit -> apply -> diagnostics loop with a fixed particle buffer; the iPhone LiDAR input comes in later stages (see the spec).

## Requirements

- macOS on Apple Silicon (arm64). Packaging and the packaged smoke test are arm64-only.
- Node.js 22
- Rust stable with the `wasm32-unknown-unknown` target (`rustup target add wasm32-unknown-unknown`; `scripts/build-wasm.sh` adds it if missing). `wasm-bindgen-cli` is installed repo-local into `.tools/` by the build script.
- Xcode is not needed for stage 1 (it is for the later iPhone/Swift stages).

## Fresh clone

```sh
npm ci
node node_modules/electron/install.js   # downloads the Electron binary
npm run build:wasm                      # GLSL -> WGSL compiler (WASM); also built on demand by dev
npm run dev                             # or: npm run dev:bg
```

`npm run dev:bg` starts the app in background mode (no Dock icon, no window activation, no focus steal), which is what you want when driving it from scripts or an agent. `npm run dev` and `dev:bg` build the WASM first if `packages/shader-compiler-wasm/dist` is missing.

Keys: Cmd/Ctrl+Enter apply, Cmd/Ctrl+S save, Cmd/Ctrl+Shift+L toggle overlay/split layout, Cmd/Ctrl+1..9 switch look preset.

## Checks

```sh
bash .harness/bin/harness install     # once per clone (restores the managed check scripts)
bash .harness/bin/harness check       # checks relevant to your diff
bash .harness/bin/harness check --full  # everything, before pushing
```

Individual commands: `npm test` (vitest), `npm run typecheck`, `npm run lint`, `npm run format:check`; end-to-end tests are `npm run test:e2e -w @render-riff/desktop` (launches the app in background mode and needs WebGPU), `npm run measure` (apply latency), `npm run smoke:packaged` (builds the unsigned `.app` and compiles once through it).

## Docs

- [docs/README.md](docs/README.md): index of all project docs (architecture, decisions, learnings, plans)
- [docs/spec/lidar-livecoding.md](docs/spec/lidar-livecoding.md): what we are building and the acceptance criteria
