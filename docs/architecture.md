# architecture — 境界と不変条件

<!-- 目的: エージェントが「どこに何を置き、何に依存してよいか」をリポジトリだけから推論できるようにする。
     実装の細部は縛らない。境界・依存の向き・データの検証点といった不変条件だけを書き、
     可能な限り機械的に強制する（リンタ・構造テスト）。強制手段が無い不変条件は「未強制」と明記する。 -->

## 全体の地図（ドメイン / パッケージの階層）

## 依存の向き（許される辺だけを列挙する）

例: `types → config → repository → service → runtime → ui`。横断的関心（認証・テレメトリ・フラグ）は provider インターフェース経由のみ。

## 不変条件と強制手段

| 不変条件 | 強制手段 | 状態 |
|---|---|---|
| 例: 外部入力は境界で必ず検証する | `.harness/checks.sh` の structural test | 強制済 / 未強制 |

## 意図的に許している自由

実装方法・ライブラリ選択など、上の不変条件を守る限り縛らないもの。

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
