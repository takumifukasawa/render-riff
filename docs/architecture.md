# architecture — 境界と不変条件

<!-- 目的: エージェントが「どこに何を置き、何に依存してよいか」をリポジトリだけから推論できるようにする。
     実装の細部は縛らない。境界・依存の向き・データの検証点といった不変条件だけを書き、
     可能な限り機械的に強制する（リンタ・構造テスト）。強制手段が無い不変条件は「未強制」と明記する。 -->

## Map

| Path | Role |
|---|---|
| `apps/desktop/src/main` | Electron main: windows, IPC handlers, sketch files + watcher, compiler host (spawns the utility process), measure writer, packaged smoke |
| `apps/desktop/src/preload` | CJS, sandboxed. Exposes the fixed `window.api` (versions, compiler.compile, sketch.load/save/onExternalChange) |
| `apps/desktop/src/utility` | utilityProcess entry: loads the WASM compiler once and serves compile requests |
| `apps/desktop/src/shared` | Pure TS shared by main/preload/renderer: channels, protocol types, RevisionGate |
| `apps/desktop/src/renderer/src/engine` | WebGPU Engine (outside React): device, particle buffers, fixed layouts, compute + render, pipeline swap |
| `apps/desktop/src/renderer/src/editor` | CodeMirror 6 wrapper, GLSL language, diagnostics panel |
| `apps/desktop/src/renderer/src/live` | Apply controller (compile -> engine -> diagnostics), WGSL->GLSL mapping, metrics, measure, test hooks |
| `apps/desktop/src/renderer/src/layout`, `look`, `styles` | Stage (overlay/split), operator panel, presets, `--vj-*` tokens |
| `crates/shader-compiler` | GLSL template assembly, Naga (=30.0.2) + vendored/patched WGSL writer recording the source map |
| `crates/shader-compiler-wasm` | wasm-bindgen exports (`compile`, `templateLayout`) |
| `packages/shader-compiler-wasm` | Built WASM (gitignored `dist/`) + Node loader |
| `packages/frame-format` | Wire format v1 source of truth (TS): length-prefixed messages, frame encode/decode, streaming reader, golden fixtures. Spec: `packages/frame-format/README.md` |
| `packages/frame-format-swift` | Swift mirror of the wire format (SwiftPM `FrameFormat`, stdlib only) used by the iOS app |
| `apps/ios` | iPhone capture app: Capacitor 8 (SPM) + React/Tailwind UI, Swift plugin `RcamCapture`, `CaptureCore` SwiftPM package |
| Stage-2 device port (constant) | iPhone listens on TCP **47800**, advertised as Bonjour `_renderriff._tcp`; the Mac connects (Wi-Fi or usbmux to the same port). One constant per side: device `StreamPort` in `apps/ios/CaptureCore/Sources/CaptureCore/StreamController.swift`, Mac in the S04 receiver |

## Dependency direction

`crates/shader-compiler` -> `crates/shader-compiler-wasm` -> `packages/shader-compiler-wasm` -> `apps/desktop/src/utility` (runtime) and `shared` (types only).
Renderer reaches main only through `window.api` (preload). Renderer never imports `node:*` at runtime (type-only imports exist: see tech-debt).

## Invariants and how they are enforced

| Invariant | Enforcement | Status |
|---|---|---|
| Preload is CJS and sandboxed | `apps/desktop/src/main/preload-build.test.ts` | enforced |
| TS GPU layout mirrors the Rust template layout | `engine/layout.test.ts` vs `templateLayout()` | enforced |
| Patched WGSL writer output == stock naga output | `crates/shader-compiler` cargo test | enforced |
| No `backdrop-filter` in renderer styles | `styles/no-backdrop-filter.test.ts` | enforced |
| Only the latest revision's result/diagnostics surface | RevisionGate + apply-controller tests, e2e item 5 | enforced |
| Agents/tests never bring Electron to the front | `window-options.test.ts` (CLAUDECODE / RENDER_RIFF_BACKGROUND) | enforced |
| WASM lives outside app.asar in the package | `scripts/smoke-packaged.sh` | enforced |
| TS and Swift wire format produce identical bytes | golden fixtures decoded/encoded by both vitest and `swift test (FrameFormat)` | enforced |

## Deliberate freedoms

Implementation inside each module is free as long as the invariants hold.

## Dev / test flags (renderer, Vite env)

| Flag | Effect | Used by |
|---|---|---|
| `VITE_COMPILER_SMOKE=1` | Runs 5 compiles through the utilityProcess at startup and logs timings | manual check (T04) |
| `VITE_RENDER_RIFF_TEST_HOOKS=1` | Exposes `window.__renderRiffTest` (apply / diagnostics / underlines / readParticles) | E2E (T10) |
| `VITE_RENDER_RIFF_SELFTEST=1` | Implies test hooks and runs the scripted scenario in `live/dev-selftest.ts` (edit, Naga error, substitution tests, natural WebGPU errors, stale overlap, metrics) | manual end-to-end check |
| `RENDER_RIFF_BACKGROUND=1` (main-process env, not Vite); also implied when `CLAUDECODE` is set (Claude Code agent shells), unless `RENDER_RIFF_BACKGROUND=0` | Background launch: macOS accessory activation policy (no activation, no Dock icon), window created hidden then `showInactive()`, `backgroundThrottling: false`. Use `npm run dev:bg` | agents, self-test, E2E |
| `VITE_APPLY_METRICS=1` | Logs apply timing samples (`live/apply-metrics.ts`) | T09 |

Renderer console output appears in the terminal only with `ELECTRON_ENABLE_LOGGING=1 npm run dev`. Source of truth for the hooks: `apps/desktop/src/renderer/src/live/test-hooks.ts`.

## Apply path (stage 1)

Editor Cmd/Ctrl+Enter -> `live/apply-controller.ts` (RevisionGate) -> `window.api.compiler.compile` (preload -> main -> utilityProcess, WASM reused) -> Naga diagnostics, or `Engine.applyCompute(wgsl, rev)` (getCompilationInfo + createComputePipelineAsync, swap at frame boundary, keep last good) -> WebGPU messages mapped back via the WGSL->GLSL map -> fragment UTF-16 ranges -> CodeMirror lint / diagnostics panel. Stale revisions are dropped at every await.

## Packaging (T11)

`npm run package:dir` builds the WASM, runs `electron-vite build` and `electron-builder --dir` (config: `apps/desktop/electron-builder.yml`; macOS arm64, unsigned, no notarization, no dmg). Output: `apps/desktop/dist/package/mac-arm64/RenderRiff.app` (under the gitignored, lint-ignored `dist/`).

- `app.asar` holds only `out/**` and `package.json` (all runtime deps are bundled by Vite).
- WASM + CJS glue live **outside** the asar, as an `extraResources` copy of `packages/shader-compiler-wasm/dist`: `RenderRiff.app/Contents/Resources/shader-compiler-wasm/{shader_compiler_wasm.js,shader_compiler_wasm_bg.wasm,package.json}`. `resolveWasmEntry()` (main/compiler-ipc.ts) uses `process.resourcesPath` when `app.isPackaged` and passes the path to the compiler utility as `--wasm-entry`. `RENDER_RIFF_WASM_ENTRY` overrides it.
- Sketches: dev uses `<repo>/sketches`; packaged uses `<userData>/sketches` (`~/Library/Application Support/RenderRiff/sketches`). The default sketch is created there on first load from the built-in `DEFAULT_ACCELERATION` constant (`main/sketch-files.ts`); the external-change watcher works on that directory the same way.
- Smoke: `RENDER_RIFF_SMOKE=1` (main-process env, runtime, same artifact as shipped) compiles the default sketch once through the real utility process, prints `[smoke] ok=... wgslLen=... wasm=<path>` and exits 0/1 without opening a window. `npm run smoke:packaged` (`scripts/smoke-packaged.sh`) packages, launches the binary directly with `RENDER_RIFF_BACKGROUND=1` and a throwaway `--user-data-dir`, and asserts ok=true, packaged=true and a WASM path under `Contents/Resources` and not in `app.asar`.
