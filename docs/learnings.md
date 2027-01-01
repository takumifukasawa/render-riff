# learnings — 踏んだ罠と対処

<!-- 書くのは「コードや git log から分からないこと」だけ。形式は「症状 → 原因 → 再発したらまず見る所」で 3 行程度。日付は絶対日付。
     プロジェクト非依存のものには [harness候補] を付ける（harness-maintain が昇格を検討する）。
     同じ原因の項目にはまとめて書き足す。縮める前の全文: git show d6290c57:docs/learnings.md -->

探し方: 分野は Electron / e2e と検査 / GPU の計測 / 粒子とシェーダー / キャプチャと iPhone / エディタの応答 / git と worktree / 環境と配布。

## Electron

### 2026-11-25 Sandboxed preload: "Unexpected token 'export'"
- `window.api` is missing and the main log looks clean: the preload was emitted as ESM (root `"type": "module"`), but a sandboxed preload is a classic script. Built as CJS now, guarded by `preload-build.test.ts`.
- The renderer console shows only with `ELECTRON_ENABLE_LOGGING=1 npm run dev`.

### 2026-11-25..27 Electron comes to the front during agent work (T313, T318)
- Three separate causes: macOS activates a regular `.app` before any main code runs (so the `LSUIElement` copy, `scripts/electron-bg.mjs`); `showInactive()` orders the window above others without activating; a framed window is clamped back onto a display (only `frame: false` + `enableLargerThanScreen` stays off-screen). See docs/architecture.md "Background Electron bundle" and "Window ordering".
- electron-vite ignores `ELECTRON_OVERRIDE_DIST_PATH` (it reads `ELECTRON_EXEC_PATH`); Playwright resolves `require('electron')` in the runner, so env given to `_electron.launch` does not pick the binary.
- If it recurs: check that the launcher runs the copy (`ps -o command= -p <pid>` shows `render-riff/electron-bg/`), read the log line `[window] background bounds ... offscreen=`, then `bash scripts/frontmost-watch.sh -- <command>` (other Electron apps trigger it too; while the screen is locked nothing can be observed).
- Why `LSUIElement`, not `LSBackgroundOnly`: both render WebGPU, but BackgroundOnly is documented as having no UI. The copy is re-signed ad hoc after the plist edit. Spawning `lsappinfo` per sample jitters 100-250 ms; one long-lived JXA process keeps 50 ms.

### 2026-11-25 Build-time env flags need dot access
- `import.meta.env['VITE_X']` is not replaced statically, so test hooks stayed in the production bundle. Use `import.meta.env.VITE_X`; `scripts/smoke-packaged.sh` fails if `__renderRiffTest` is in the package.

### 2026-11-25 Buffers across processes
- `Buffer#slice()` is a view: `.buffer` of a socket chunk is the whole pool (`bad-magic` in the receiver). Copy into a new `Uint8Array(len)` first (`ownedCopy`, `utility/capture/forwarder.ts`; test with a `Buffer` subarray).
- `MessagePortMain.postMessage` transfers only `MessagePortMain[]`: a frame's ArrayBuffer is copied once, there is no zero-copy path. Keep the payload as one exact-size ArrayBuffer and decode sections as views.

### 2026-12-13 A workspace package under desktop `dependencies` crashes main with a native dialog
- Every e2e launch shows `ERR_MODULE_NOT_FOUND ... packages/<pkg>/src/<file>` and the run takes hours: electron-vite externalizes runtime `dependencies`, so raw TS is imported. Put `@render-riff/*` under `devDependencies` (`scripts/check-package-deps.mjs` rule 5).
- `crash-guard.ts` turns uncaught exceptions into stderr + exit 1 in background mode, but an ESM resolution failure of the main bundle happens before any module runs and is not covered (that would need a CJS entry that installs the guard and `import()`s the bundle).
- Launch main once (e2e build + one smoke spec) before a full e2e run.

### 2026-12-28 A dev app started for the user ran on for 20 hours
- The output window keeps drawing after the editor closes (about 87% CPU over three processes), and nobody stopped the run.
- If it recurs: `pgrep -fl` for this repository's `electron-vite dev`, `ps -o etime`; ask the user before stopping one this session did not start. Ask at the next break whether to stop an app started for the user. [harness候補]

## e2e と検査

### A spec passes alone but fails in the full run
First read the failing line, then go down this list:
1. **Another render-riff app is rendering** (2026-11-29..12-01): `ps -axo command | grep user-data-dir=`. Two e2e runs, or an own-app spec next to the shared app, turn 8.3 ms ticks into 16.6 / 24 ms; CPU load ~50 alone did not. Never run two Playwright loops at once. Re-run the failing spec alone before suspecting the change.
2. **State left by an earlier spec** (2026-12-19, 2026-12-22): specs on the worker-scoped `hook` share one app (another dock tab in front; the Stage 3 view left open, so the next toggle closes it). Take the order from `.reports/last-full-report.json` (`startTime`) and run the pair: `E2E_ONLY_SPECS=1 bash apps/desktop/e2e/run-check.sh e2e/<before>.spec.ts e2e/<failed>.spec.ts`; dump `[role="tab"]` + `aria-selected`, `[data-slot]`. The test sets its own precondition, and a spec that toggles a view puts it back.
3. **The Mac slept** (2026-12-24): `pmset -g log | grep -E ' (Sleep|Wake) ' | tail`.
4. **Spotlight / Defender indexing** (2026-12-06, load ~60): `uptime`, `ps -Ao pcpu,comm -r | head`, `mdfind 'kMDItemFSContentChangeDate >= $time.now(-3600)'`. The dev folders are excluded from Spotlight.
5. **Checks flake under machine load** (2026-11-27, worker start-up): vitest's worker start timeout is fixed. Lower `RENDER_RIFF_VITEST_WORKERS`; do not weaken a test.

### 2026-11-29 Wait for the state the next step uses, not for its trigger (F403)
- `data-dock-narrow` flips before the dock tree is rebuilt, and `__renderRiffStage3` exists before the first stage-3 frame (`graph.json()` still describes the last stage-1 frame). Wait for `data-dock-shown` (`toLayout`, `waitDockForWidth` in e2e/ui.ts) and poll graph checks after the toggle.
- A failure in a `finally` (restoreInspector) hides the body's error: suspect the same race in the cleanup. A new hook that only says "about to" needs one that says "done".

### 2026-11-29 The clip and the frame in flight carry over between tests (F407, T315 / T421)
- `capture.stopPlayback()` resolves before the frame in flight is shown, and a test may leave another clip playing.
- Stop with `stopAndDrain()`, end with `playDemo()`, and check which clip the capture status names.

### 2026-11-27, 12-01 Compare like with like (F402, RF01)
- Lane particles refresh in cohorts and colour / alive counts follow the clip phase, so one frame or windows at different phases differ by content. Make every window cover whole clip loops (id wrap to id wrap), and log max / setting to see whether both came from the same content.
- The emissive-1 scene max saturates at the background (1.0): measure the scaling as 4 vs 8.
- Two synchronous writes under a 20 ms debounce split into two fs events under load (`sketch-files.test.ts` uses a wide debounce on its own instance).

### 2026-11-29 Classify frame intervals by the vsyncs they span (F407, A7)
- rAF timestamps jitter +-2.3 ms, so one missed vsync reads up to ~18.9 ms at 120 Hz and `> 2 * vsync` calls it "over". Use `scripts/vsync.mjs` (`> 2.5 * vsync`). If A7 fails again the values are >= ~21 ms, a real hitch: look at what else ran in the app (stage-3 view, monitors) and the apply phases line.

### 2026-11-29 Specs that read particle state run in their own app (F406)
- `BASE_GLSL` is unbounded: positions overflow to NaN after ~200 s (FAST_GLSL ~60 s). Since R416 the app re-seeds non-finite or > 2^20 m particles, but long-running state is still not reproducible: use `test.use({ app: '<name>' })`.
- If NaN is read back again: see how long the app ran an unbounded acceleration (`hook.stats().frames` at the start of the test, ~120 a second), check `renderRiffNeedsReseed` in the compiled WGSL, and that `engine.reseeds` moves.

### 2026-11-30 A drag lands one row off (F411)
- The flex-wrap header wrapped when a chip's text changed width, and the whole dock moved 21 px. Sample the header height / `error-line` y with rAF first. Header text that changes at runtime keeps a fixed width (`ChipText` / `chipParts`).

### 2026-12-05 Pixel samples hit the engine-drawn icons (SC08, V401)
- The engine draws actor icons (22 CSS px), the gizmo and the outline into the Scene view. Move the sample off them with the same tolerance; never loosen it.

### 2026-12-26 A menu click fails only in some runs
- Was a product bug: dockview's sash (z-index 99) lay over menus on `body` (60 to 80). `isolation: isolate` on `.rr-dock` keeps it inside.
- Before calling a click flaky, read what received it in `.reports/last-full-report.json` / `last-report.json`, or `document.elementFromPoint`. A new layer on `body` needs no z-index above 99.

### 2026-11-26, 12-01 Which build e2e runs (F405, F408, RF01)
- `out/` = dev and production, `out-e2e/` = `build:e2e` only (test hooks), `out-package/` = packaging only. `npx playwright` does not rebuild: run `npm run build:e2e` after a checkout or bisect (a stale build gave 34 false failures).
- "no test hooks": look at `checkMarker` (`scripts/e2e-build-marker.mjs`) and at any new script that builds `apps/desktop/out` by itself (it must call `e2e-build-marker.mjs clear`). A launcher that starts `.` runs the dev output without hooks; use `scripts/e2e-launch.mjs`.
- A fresh worktree needs `bash scripts/ensure-wasm.sh` before a direct `npx playwright test` ("host-error").

### 2026-11-29, 12-19 Untracked files under sketches/
- Scene specs fail only in one checkout: the e2e seed once copied untracked / ignored files. It now copies `git ls-files sketches` only, so a file a spec needs must be tracked. Look at `git status --porcelain --ignored -- sketches`.
- `--since` runs all specs: harness counts untracked files as changed. Read the log line "e2e: 全 … 本を回す（理由: …）"; if the reason names an untracked file, the run says nothing about the task.

### Lint and format on files nobody staged
- Prettier and ESLint scan the whole tree, untracked files included: a stray `tasks.json` (2026-12-05), `.capture-result/` (2026-12-09), and, when a deletion is staged, git-excluded local files (2026-12-22). Look at `git status --short`, ask the owner before touching a file, and add that exact path to `.prettierignore` (not a pattern that covers tracked samples).

### e2e の書き方と検査の小さな罠
- 2026-11-25: in ordering tests assert the engine's active revision (`computeRevision`), not only the UI.
- 2026-11-30 (PJ04): an e2e root counts as the fallback root, so New Project asks about importing. For a sample-only copy answer `__renderRiffProjectDialogs.import = false`.
- 2026-12-01: after changing a colour token, grep `apps/desktop/e2e` for the literal colour; never regex-rename `--vj-*` prefixes. Screenshot baselines need device scale factor 1 and UTC; fixtures use `/work/...` paths. jsdom has no `scrollIntoView`. When an e2e blanks the renderer, check `pageerror` first.
- 2026-12-01: a slot next to text whose length changes needs `flex: none`; a kit part that measures itself (Tabs overflow) re-measures when its input changes.
- 2026-12-01: a second check in the same tree waits for the first one's lock.
- 2026-12-05: `harness check --fast` and `--since` are exclusive. [harness候補]
- 2026-12-15: pick menu rows by test id (`timeline-add-track-picker-item-<id>`), never by position.
- 2026-12-19: a task that changes a component shown by a design-ref screen (show/, timeline/, kit/) runs `design-ref.spec` and regenerates the baseline in the same task.
- 2026-12-19: bash reads a running script incrementally. Do not run `harness update` or edit `run-check.sh` / `checks.sh` while a check runs (`pgrep -fl 'harness check'`).
- 2026-12-19: Playwright empties `.results` at every start. Files a later run reads go to `apps/desktop/e2e/.reports/`.
- 2026-12-22: a new or removed builtin module (`registerBuiltinModules`, `gen-script-types.mjs` `MODULE_TYPES`) changes the literal lists in `project-scripts.spec.ts`; run that spec in the same task.

## GPU の計測

### 2026-11-28 Per-pass GPU timings read 0.00 ms (P02)
- Dawn on Metal writes no timestamp for an empty compute pass, so each marker dispatches one no-op workgroup (`packages/render-graph/src/timers.ts`). Dump the raw stamps first: all 0 = never written, equal non-zero = quantisation.

### 2026-12-21..25 A pass more or less moves every per-pass time (sdf.spec A5)
- On Apple GPUs the per-pass numbers depend on the marker layout. A5 "early-out gain" broke four times with unchanged frame spans: marker passes around compute nodes (F3-1); a no-op pass added before the SDF pass, or an older one's marker removed (G1d); any compute work added to a stage-3 frame, where dropping only its own timestamps did not help (G2c); an empty `encode` removed from `view-throttle-link` as unneeded (RA1).
- Rules now: compute nodes are timed with `timestampWrites` on their own pass (`timedComputeEncoder`); a pass without `encode` gets no marker (`executeGraph`); the free lane's step pauses while it sleeps (`setFreeParticlesPausedEngine`).
- After adding, removing or emptying any stage-3 pass, run `sdf.spec.ts` alone, and once with the added work skipped before blaming timestamps. Frame spans right but per-pass wrong, or negative intervals, mean the series is broken, not slow. Raw stamps: stash `markerDurations`' inputs on `globalThis` in `afterSubmitTimers`.

## 粒子とシェーダー

### 2026-11-28 The app gets heavy after ~10 minutes with nothing changing (P01)
- 120 fps drops to ~40 while CPU use falls and memory stays flat: the particles collapsed into a few pixels (a damped field whose force depends too little on each particle's position), and 1M additive points serialise on the GPU. Any such user shader does the same; the default is guarded by `default-spread.test.ts`.
- Look at the spread, not memory: `node scripts/soak-ui.mjs --mode idle --minutes 15` under `caffeinate -dims` (a locked display throttles frames and looks the same).

### 2026-11-27 An Electron update can change what Tint rejects
- naga validates GLSL, Tint validates WGSL uniformity on its own ("must only be called from uniform control flow"), and std140 `float[]` / `vec2[]` uniforms compile but read wrong values. Run `npm run test:tint-probes -w @render-riff/desktop` (docs/references/tint-probes.md): a flipped probe names the rule. User blocks are linted by `uniform_layout_diagnostics`; slots only get explicit-LOD helpers.

## キャプチャと iPhone

- **2026-11-25 usbmuxd lists no devices although devicectl says "connected"**: devicectl also counts network pairing. Check `ioreg -p IOUSB -w0 | grep -i iphone`, then replug and trust the Mac.
- **2026-11-26 ~13 fps and `reconnects` climbing**: the phone serves one client, and a second Mac client (an Electron left from an earlier run) kept replacing it. `ps aux | grep -E 'render-riff/node_modules/(electron|\.cache/render-riff/electron-bg)'`, `lsof -iTCP:5173`; `pkill -f apps/desktop` matches neither.
- **2026-11-26 Stale clock offset after a reconnect**: fixed in S08. Check `adopt()` in `utility/capture/session.ts`.
- **2026-11-26 Wi-Fi saturates at ~80-89 Mbit/s** with a detailed scene (~430 KiB a frame; 21-26 fps, 240-600 ms): not the Mac queue. Reduce bytes and drop latest-wins on the sender (docs/references/live-capture-s08.md §5).
- **2026-11-26 The Bonjour browser stays empty after the phone app relaunches**: the service restarts it every 3 s while nothing is found. Check `dns-sd -B _renderriff._tcp` for whether the phone advertises.
- **2026-11-26 The view is rotated 90 degrees**: with rotation lock on, `interfaceOrientation` stays portrait. Orientation comes from gravity in the camera pose (`pose-orientation.ts`); in `__renderRiffStage3.state()` `orientationSource` should be `pose`. `metadata` means the pose was unusable.
- **2026-12-22 CaptureCore swift test fails with impossible values in one tree only**: SwiftPM did not rebuild the tests after a FrameFormat struct change. `rm -rf apps/ios/CaptureCore/.build` before debugging.

## エディタの応答

### 2026-11-29 A drag right after the stage-3 view opens did nothing (F407, C402)
- The output window learns the camera mode from `hud.tick` (250 ms) and dropped input until then. Unknown mode (`null`) now sends. If early input is ignored again, compare `mode()` in `attachStage3Input` with `__renderRiffStage3.cameras().mode`.

### 2026-12-01 The Scene view draws late behind its gizmo (RF02, RF03)
- The cause was the view's rate divisor (2), not IPC; a 400 ms boost follows edits. Check `__renderRiffTest.sceneTab.stats()` and `__renderRiffSceneTab.latencyLog()`.
- Anything derived from a shown frame is tied to the inputs that frame has seen (`inputSeq`, `docSeq`), never to "the first frame after the event". The overlay draws from `shownDocOf`; input and drag math use the current document.

### 2026-12-01 A drag feels slow though e2e says ~12 ms (RF04)
- `page.mouse.move` sends only ~40 moves / s. Drive CDP `Input.dispatchMouseEvent` at 8 ms without awaiting each, and trace for ForcedStyleAndLayout under dockview `updateOptions`. A component that needs only the scene name / store uses `useEditorSceneName` / `useEditorSceneStore`, never `useEditorScene`.
- Divide frame budgets by output frames actually rendered, in an own worker (`test.use({ app: 'latency' })`).

### 2026-12-22 An own save shows up as "Changed outside the app"
- The watcher check read the file between the save's rename and its `lastKnown` update. Checks are now skipped around own writes (`writes` counter, `main/sketch-files.ts` `checkSketchFiles`). Look there first.

## git と worktree

- **2026-11-25 Parallel implementers in git worktrees need setup** (harness files, WASM, Electron binary): `bash scripts/agent/wt-setup.sh`. After a fresh clone without the binary: `node node_modules/electron/install.js`.
- **2026-11-26 Do not share one Cargo `target`**: path packages hash the same in every worktree, so builds overwrite each other. If it happened: `touch crates/shader-compiler*/src/lib.rs && bash scripts/build-wasm.sh`.
- **2026-11-26 `git stash` inside a worktree uses the shared stash list**: a pop applied an old entry of the main tree. Use a WIP commit or a copy. If it happened, check `git stash list` (normally nothing is lost), then recreate the worktree.
- **2026-11-26 Unexpected changes in the main tree may be the user's (Codex)**: ask before treating them as stray; never delete.
- **2026-12-25 Staged files land in another session's commit**: sessions in one checkout share the index. Commit with `git commit -m ... -- <own paths>`; if "nothing to commit", look at `git log --stat -3`. [harness候補]
- **2026-11-27 Do not chain merge and remove the worktree in one command**: a pipe hid the conflict and the branch was deleted mid-merge. `scripts/agent/wt-merge.sh` enforces it. Check `git rev-parse -q --verify MERGE_HEAD` first.
- **2026-12-21 Nor a commit after `wt-merge.sh`**: on a conflict it exits 2 with the merge open, and the chained commit records the conflict markers. Run it alone.
- **2026-12-20 A conflicted merge that changes package-lock fails typecheck**: run `npm install --no-audit --no-fund` before committing the resolution, then `wt-merge.sh --finish`.
- **2026-11-27, 12-15 Parallel tasks that all edit the render host re-conflict on every merge** (the same for any shared files: renderer `host/*`, Timeline commands / keymap / gesture-keys, design-ref baselines): list the files per task before launching, and merge the long-running one first or give the others a narrow registration hook. On a conflict, `git merge --abort` in the main tree and let the later task merge `stage4` in its own worktree.
- **2026-12-06 `npm ci` leaves a mode change on `tools/rr-mcp/src/cli.ts`**: npm chmods bin targets. 100755 is committed since R701; on an older base `git checkout -- tools/rr-mcp/src/cli.ts`.
- **2026-12-22 Parallel implementers overwrite each other's `$TMPDIR` logs**: log names carry the task id (AGENTS.md).

## 環境と配布

- **2026-11-26 A device identifier reached history through an implementer prompt**, and the repository needed `git filter-repo`. Never put UDIDs, team IDs, device names or LAN IPs in prompts; resolve at runtime (`scripts/resolve-device.mjs`). The leak hooks need a gitignored `.public-check.local` on every machine that commits.
- **2026-11-28 Implementer instruction files in the scratchpad vanish on reboot**: keep a copy in `.harness/state/instructions/` and recover from there.
- **2026-12-23 `.harness/state/stages.json` had a second, cut-off tail** (cause not established): `python3 -m json.tool` after `wt-new.sh` / `wt-merge.sh`. Copy the broken file away, then cut after the first JSON value.
- **2026-12-09 macOS `find -mmin` takes whole minutes only**: `-0.17` errors and prints nothing, so a fresh lock looked stale. Compare `stat -f %m` (Linux `stat -c %Y`) with `date +%s`. [harness候補]
- **2026-12-28 A process-tree loop never ends in zsh**: an unquoted `$var` is not split into words. Use a `bash` script or `${=var}`, and give every loop an upper limit. [harness候補]
- **2026-12-28 `asar extract-file` writes into the current folder** and replaced the root `package.json`. Run it in a scratch folder; recover with `git restore package.json`.
- **2026-12-20 npm の trusted publishing（OIDC）で `npm stage publish` が E401**（vernia-ui）: 直前の OIDC の交換が 404（npm 側の Trusted publishing の設定が repository / workflow / environment と不一致）で、npm は認証なしで進む。`gh run view <id> --log | grep -E 'oidc/token/exchange|/-/stage'` で見て、npmjs.com → パッケージ → Settings → Trusted publishing を人に直してもらう。[harness候補]
