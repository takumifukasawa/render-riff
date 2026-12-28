# learnings — 踏んだ罠と対処

<!-- 書くのは「コードや git log から導出できないこと」だけ。
     形式は「症状 → 原因 → 対処（再発したらまず X を見る）」。日付は絶対日付。
     プロジェクト非依存のものには [harness候補] を付ける。harness-maintain が昇格を検討する。
     昇格先の優先順位: 検査スクリプト（check.sh）> スキル > AGENTS.core.md の文章 -->

## YYYY-MM-DD 例: タイトル
- 症状:
- 原因:
- 対処 / 再発したら:

## 2026-11-25 Sandboxed preload silently fails with "Unexpected token 'export'"
- Symptom: renderer console shows `SyntaxError: Unexpected token 'export'` with empty source; `window.api` missing. Main-process log looks clean.
- Cause: root/app `package.json` has `"type": "module"`, so electron-vite emitted the preload as ESM (`index.mjs`). A `sandbox: true` preload runs as a classic script.
- Fix / if it recurs: preload is built as CJS (`out/preload/index.cjs`), guarded by `apps/desktop/src/main/preload-build.test.ts`. Renderer console is only visible with `ELECTRON_ENABLE_LOGGING=1 npm run dev`.

## 2026-11-25 Electron binary missing after npm install
- Symptom: `electron` package installed but the binary is not downloaded.
- Fix: run `node node_modules/electron/install.js` once after a fresh clone/install.

## 2026-11-29 e2e seeded from untracked / ignored files in sketches/ (F404)
- Symptom: 17 scene-related e2e specs (hierarchy, scene-doc, scene-render, lighting, shadow, sdf, gizmo, window-split last-good, ...) failed only in the main checkout; the same commit passed in a clean worktree.
- Cause: `seedSketchRoot` (apps/desktop/e2e/sketch-root.ts) copied the whole `sketches/` folder, so the gitignored dev-run `sketches/scenes/main.scene.json` and an untracked `sketches/sdf/` became the e2e app's starting state.
- Fix / if it recurs: the seed now copies only `git ls-files sketches` (fallback without git: everything except `sketches/scenes/`; test: scripts/sketch-root.test.mjs). If scene specs fail only in one checkout, first look at untracked / ignored files under `sketches/` (`git status --porcelain --ignored -- sketches`). Specs that need a file must have it tracked.

## 2026-11-25 Parallel implementers in git worktrees need setup
- Symptom: in a fresh `.claude/worktrees/*` worktree, `harness check` fails `doctor` (harness distribution files are gitignored) and the WASM build is missing.
- Fix: in the worktree run `npm ci`, `node node_modules/electron/install.js`, symlink `.tools` and `target` to the main repo, and copy `.harness/bin` + `.harness/scripts` (or run `harness install`). Judge `doctor` in the main tree after merging. (2026-11-29: `bash scripts/agent/wt-setup.sh` does all of this; `target` is now the worktree's own, see below.)

## 2026-11-25 Agents/tests must launch Electron in background mode
- Symptom: every `npm run dev` by agents/self-tests/E2E activates the app and steals the user's focus.
- Fix: launch with `RENDER_RIFF_BACKGROUND=1` (`npm run dev:bg`); see the flags table in docs/architecture.md. Plain `npm run dev` is also background when `CLAUDECODE` is set (inherited from Claude Code agent shells); a human who wants the window in front from such a terminal sets `RENDER_RIFF_BACKGROUND=0`.

## 2026-11-26 Background mode alone still let Electron flash to the front (T313)
- Symptom: even with `RENDER_RIFF_BACKGROUND=1` / `CLAUDECODE` (accessory policy + `showInactive`), the user kept seeing Electron come to the front while agents ran dev / e2e / smoke.
- Cause: macOS activates a regular `.app` bundle at launch, before any main-process code runs; `setActivationPolicy('accessory')` comes too late. Also: electron-vite ignores `ELECTRON_OVERRIDE_DIST_PATH` (it reads only `ELECTRON_EXEC_PATH`), and Playwright resolves `require('electron')` in the runner process, so env passed to `_electron.launch` does not pick the binary.
- Fix / if it recurs: launchers run the `LSUIElement=true` copy from `scripts/electron-bg.mjs` (docs/architecture.md, "Background Electron bundle"). First check that the launcher in question gets the copy (`ps -o command= -p <pid>` shows `node_modules/.cache/render-riff/electron-bg/`), then measure with `bash scripts/frontmost-watch.sh -- <command>`. LSUIElement was chosen over `LSBackgroundOnly`: both render WebGPU in e2e, but Apple documents BackgroundOnly as a faceless background-only app (no UI), while LSUIElement is the agent-app mode that keeps visible windows. The stock Electron dist is only linker-signed (`codesign --verify` already fails on it), so the copy is re-signed ad-hoc after the plist edit.
- Measuring: spawning `lsappinfo front` per sample from an agent shell gives 100-250 ms jitter, not 50 ms; a single long-lived JXA process polling `NSWorkspace.frontmostApplication` while running its run loop keeps 50 ms. While the screen is locked the frontmost app is `loginwindow` and nothing can be observed.

## 2026-11-27 showInactive orders the window front on macOS (T318)
- Symptom: after T313 the user still saw the render-riff window on top of their windows during agent work, while input and focus stayed in their app; `frontmost-watch.sh` reported no change.
- Cause: `BrowserWindow.showInactive()` does not activate the app but orders the window to the front of the window list (orderFront-like). Activation and window ordering are separate; the frontmost app never changed.
- Fix / if it recurs: check the topmost window owner, not only the frontmost app: `bash scripts/frontmost-watch.sh -- <command>` now samples both. Background mode shows the window off-screen (docs/architecture.md, "Window ordering"); the main log line `[window] background bounds ... offscreen=` tells whether macOS moved it back onto a display. A framed window is clamped onto a display when ordered in, even after `setPosition`; only `frame: false` + `enableLargerThanScreen: true` keeps it where it was put. An ordered-in window outside every display still appears in `kCGWindowListOptionOnScreenOnly`, so the detector also requires overlap with a display.

## 2026-11-25 Vite env flags only tree-shake with dot access
- Symptom: test hooks (`window.__renderRiffTest`) were present in production bundles, disabled only at runtime (found by the packaged smoke assertion, F3).
- Cause: `import.meta.env['VITE_X']` (bracket access) is not statically replaced, so the guarded dynamic import stayed in the bundle.
- Fix / if it recurs: use `import.meta.env.VITE_X` (dot access) for build-time flags guarding dev/test code; `scripts/smoke-packaged.sh` fails if `__renderRiffTest` appears in the package.

## 2026-11-25 Final review caught a bug the e2e missed
- A superseded valid revision could still go live when a newer revision failed at compile; e2e 5b asserted only the visible diagnostics, not `computeRevision`.
- If it recurs: assert the engine's active revision, not just the UI, in ordering tests.

## 2026-11-25 Node Buffer#slice is a view: `.buffer` of a socket chunk is the whole pool
- Symptom: frames posted from the capture utility failed to decode in the receiver (`bad-magic`) although the session had decoded them fine.
- Cause: `MessageReader` returns payloads as views of the pushed chunk; socket chunks are Node `Buffer`s, and `Buffer#slice()` returns a view (unlike `Uint8Array#slice`), so `payload.slice().buffer` was the whole underlying allocation.
- Fix / if it recurs: copy explicitly into a new `Uint8Array(len)` before taking `.buffer` (`ownedCopy` in `utility/capture/forwarder.ts`; test with a `Buffer` subarray input).

## 2026-11-25 Electron MessagePortMain cannot transfer ArrayBuffers
- `MessagePortMain.postMessage(message, transfer?)` only accepts `MessagePortMain[]` in `transfer`. From a utility process, a frame's ArrayBuffer is serialised (copied) once on its way to the renderer; there is no zero-copy path across processes. Keep the payload as one exact-size ArrayBuffer (not JSON / number arrays) and decode sections as views on the renderer side.

## 2026-11-25 usbmuxd: no devices although devicectl shows the iPhone "connected"
- Symptom: `node scripts/usbmux-list.mjs` prints 0 devices, while `xcrun devicectl list devices` lists the iPhone as connected.
- Cause: devicectl also counts CoreDevice-over-network pairing; usbmuxd ListDevices (USB) is empty unless the phone is on the cable (and `ioreg -p IOUSB` lists it).
- If it recurs: check `ioreg -p IOUSB -w0 | grep -i iphone` first; replug / trust the Mac on the phone.

## 2026-11-26 Unexpected changes in the main tree were another agent's (Codex) work
- Symptom: during a usage-limit pause the main checkout gained ~30 changed/untracked files overlapping S05-S07 plus handoff/plan edits; a merge refused to run. The orchestrator assumed its own implementers had written there and stashed them.
- Actual cause: the user had continued the work in Codex in the same checkout. (Implementers did cd into their worktrees.)
- Fix / if it recurs: before treating changes as stray, ask the user whether another agent or they themselves are working in the tree; never delete — stash with a descriptive message (`git stash push -u -m ...`). Outcome this time: the merged versions were kept as the source of truth and the stash (`stash@{0}`) was kept for reference. Still prefix implementer commands with `cd <worktree>` and check `git status --porcelain` before every merge.

## 2026-11-26 Manual Playwright run times out waiting for test hooks
- Cause: the packaged-app smoke check rebuilds `apps/desktop/out/` without test hooks (`scripts/package-dir.sh` ran `electron-vite build` directly and left `out/.e2e-build` in place).
- Fixed by F405: `package-dir.sh` clears the marker, and `checkMarker()` in `scripts/e2e-build-marker.mjs` also treats the marker as stale when any file under `out/` is newer than it. `e2e/fixtures.ts` (`launchApp`) and `e2e/stage3.spec.ts` fail fast with "out/ has no test hooks: run npm run build:e2e -w @render-riff/desktop" instead of a 90 s timeout.
- F408 (one out dir per purpose): the F405 guard was still not enough when a user's `npm run dev` / `npm run build` rebuilt `out/` during `harness check --full` (33 e2e failed fast). Now `apps/desktop/out/` = dev + production build, `out-e2e/` = `build:e2e` only (marker `out-e2e/.e2e-build`), `out-package/` = `scripts/package-dir.sh` only (electron-builder maps it to `out/` inside app.asar). E2E / measure launchers start `out-e2e/main/index.js` via `scripts/e2e-launch.mjs`; Electron's app path is then `out-e2e/main`, so that helper passes `RENDER_RIFF_WASM_ENTRY` and `RENDER_RIFF_SKETCH_ROOT` explicitly (a new launcher that starts `.` would run the dev output without hooks).
- If it recurs: look at `checkMarker` / its test `scripts/e2e-build-marker.test.mjs`, and at any new script that builds `apps/desktop/out` without going through `npm run build` / `build:e2e` (it must call `e2e-build-marker.mjs clear`).

## 2026-11-26 Live capture: the phone serves one client; Electron survives `pkill -f apps/desktop`
- Symptom: Mac app over Wi-Fi showed 13 fps and `reconnects` climbing about twice a second; `link closed` without an error.
- Cause: a second Mac client (an Electron from an earlier run that `pkill -f "render-riff/apps/desktop"` did not kill) was connected to the same phone; the sender serves one client and the two kept replacing each other.
- If it recurs: `ps aux | grep render-riff/node_modules/electron` and `lsof -iTCP:5173`; kill with `pkill -f "render-riff/node_modules/electron/"` and `pkill -f "render-riff/node_modules/.bin/electron-vite"`.

## 2026-11-26 Stale clockOffsetMs after a reconnect
- Symptom: the first status after a reconnect to a new phone session showed the previous clock offset.
- Cause: `CaptureSession` cleared the pong samples but kept the last estimate. Fixed in S08: the estimate is reset when a link is adopted (latency is unknown until the first pong).
- If it recurs: check `adopt()` in `utility/capture/session.ts` and its test.

## 2026-11-26 Wi-Fi saturates at ~80-89 Mbit/s with a detailed scene (not a Mac problem)
- Symptom: 21-26 fps and 240-600 ms latency over Wi-Fi while the Mac queue is 0 and nothing is dropped on the Mac; USB is fine at 105 Mbit/s.
- Cause: the frame is ~430 KiB in a textured scene (JPEG grows); the link tops out near 85 Mbit/s and the sender queues.
- If it recurs: do not tune the Mac queue. Reduce bytes (u16mm-zstd depth, Wi-Fi RGB quality) and drop latest-wins on the sender (`docs/references/live-capture-s08.md` §5).

## 2026-11-26 Bonjour browser can stay empty right after the phone app relaunches
- Symptom: `{kind:'wifi'}` target says `no capture device found` for 30 s after relaunching the phone app, while a fresh process finds it at once.
- Fix: while no device is found the service restarts the Bonjour browser (`refresh`, every 3 s). If it recurs on the device, check `dns-sd -B _renderriff._tcp` first to see whether the phone advertises at all.

## 2026-11-26 A device identifier reached history through an implementer prompt
- Symptom: an iPhone CoreDevice UUID appeared as a default in two helper scripts; found only in the stage-2 final review; the (public, not yet pushed) repo needed `git filter-repo` over all branches.
- Cause: the orchestrator pasted the identifier into implementer prompts; the harness had no commit-time leak check (pre-commit = project checks only; push-gate mechanically blocks only claude.ai links). Reported upstream: agent-harness#1.
- Fix / if it recurs: never put device UDIDs, signing team IDs, device names or local IPs in prompts (resolve at runtime: `scripts/resolve-device.mjs`, `RENDER_RIFF_DEVICE`). Leak hooks are installed: `leak-audit: staged` in `.harness/checks.sh`, `.githooks/commit-msg`, `.githooks/pre-push`; private terms live in gitignored `.public-check.local` — create it on every machine that commits.

## 2026-11-26 Do not share one Cargo `target` across worktrees
- Symptom: in a parallel worktree, `cargo test` failed with an unresolved import of a module that existed in that branch, and the WASM `dist/` lacked new exports (stale artifact) — harness checks failed for non-code reasons (T304).
- Cause: worktrees symlinked `target` to the main repo's; Cargo gives path packages the same hash in every worktree, so builds from different branches overwrite each other.
- Fix / if it recurs: give each worktree its own `target` (no symlink; first build is slower). If a shared target was used, `touch crates/shader-compiler*/src/lib.rs && bash scripts/build-wasm.sh` before running checks.

## 2026-11-26 `git stash` inside a worktree touches the main tree's stash list

The stash list is shared by every worktree of the repo. An implementer ran `git stash` / `git stash pop` in its worktree to set its own change aside; the pop applied an old, unrelated stash from the main tree and left conflicts, and cleaning up needed commands the permission classifier refuses. If it happens again, first check `git stash list` (the old entry is normally still there, nothing lost), then recreate the worktree with `orca worktree create` and remove the polluted one with `orca worktree rm --force --delete-branch`. In worktrees, set work aside with a WIP commit or a copy, never `git stash`.

## 2026-11-26 Rotation lock keeps `interfaceOrientation` portrait while the phone is held landscape
- Symptom: both real recordings (T310) carried `orientation: portrait` in every frame although the iPhone was held landscape the whole time, so a metadata-driven Mac view rotated the image 90 degrees wrong.
- Cause: the phone app read `windowScene.interfaceOrientation` (UI orientation). With the rotation lock ON the UI never rotates, so the value stays portrait; the camera does not care. A landscape-only app (T314) still cannot tell landscapeLeft from landscapeRight while the lock holds the UI.
- Fix / if it recurs: orientation comes from gravity in the camera pose (`apps/desktop/src/renderer/src/stage3/camera/pose-orientation.ts`); metadata is only a fallback. If the view is rotated wrong, first look at the stage-3 HUD line / `__renderRiffStage3.state()`: `orientationSource` should be `pose`; `metadata` means the pose was unusable (identity / NaN) and the console shows the rate-limited "metadata says X, the camera pose says Y" line when they disagree.

## 2026-11-27 Do not chain "merge" and "remove the worktree" in one command

The orchestrator ran `git merge ... | grep CONFLICT; orca worktree rm --delete-branch ...` in one shell line. The merge stopped on a conflict (two fix tasks both deleted different entries of `docs/tech-debt.md`), the pipe hid the exit status, and the branch was deleted while the merge was still open (it could still be finished because MERGE_HEAD keeps the commit). If it happens again, first check `git rev-parse -q --verify MERGE_HEAD` and `git status`; resolve and commit the merge before anything else. Remove a worktree only after `git merge` has exited 0 and MERGE_HEAD is gone. `scripts/agent/wt-merge.sh` enforces this (2026-11-29).

## 2026-11-27 Electron update can change what Tint rejects (and naga never tells)
- Symptom: a GLSL shader compiles through naga but `createShaderModule` fails with "must only be called from uniform control flow" (or, the other way round, a workaround stops working after an Electron bump). A std140 `float[]` / `vec2[]` uniform block compiles everywhere and silently reads wrong values.
- Cause: naga validates GLSL, Tint validates WGSL uniformity on its own; Chromium's `uniform_buffer_standard_layout` removed the stride error for std140 arrays.
- Fix / if it recurs: run `npm run test:tint-probes -w @render-riff/desktop` (`docs/references/tint-probes.md`); a flipped probe tells which rule changed. User uniform blocks are linted in `crates/shader-compiler` (`uniform_layout_diagnostics`); slots only get explicit-LOD helpers.

## 2026-11-27 Parallel tasks that all edit the render host re-conflict on every merge
- Symptom: T421 had to merge stage4 three times (after T405, T406, T407), each time in host/render-host.ts, host-graph.ts, graph-test-hook.ts, stage3.spec.ts and docs/architecture.md; each round cost a full check (~10 min under load).
- Cause: tasks running in parallel from the same base all edited the same host registration files and the same e2e spec.
- If it recurs: before launching a parallel batch, list the files each task will touch; do not run two tasks that both restructure apps/desktop/src/renderer/src/host/* at the same time. Merge the long-running one first, or give the other task a narrow registration hook to call instead of editing the host.

## 2026-11-27 Checks flake under machine load (vitest timeouts, e2e after the packaged smoke)
- Symptom: vitest fails with 5000 ms timeouts in file-scanning tests or "Timeout waiting for worker to respond" while parallel worktrees run checks; the e2e check fails 1 test without a name; a manual Playwright run times out waiting for `window.__renderRiffTest` after the packaged smoke ran.
- Cause: vitest's worker start timeout is a fixed constant (not configurable), so many simultaneous worker starts on a loaded machine lose; the production build / packaged smoke overwrites `apps/desktop/out/` without test hooks.
- Fix / if it recurs: `vitest.config.ts` caps workers (`RENDER_RIFF_VITEST_WORKERS` overrides) and sets a 30 s test/hook timeout; look there first and lower the worker count rather than weakening a test. `run-check.sh` now prints the failing/flaky test names. `npm run build:e2e` writes `out/.e2e-build`; the fixture and `run-check.sh` fail with "run build:e2e" when it is missing, so after a smoke run just rebuild.

## 2026-11-27 Flaky stage3 e2e / sketch-files test: sample like with like (F402)

- Lane particles are refreshed in cohorts per capture burst, so a single frame or a single sample is not representative: M3 (particle persistence) needs old+slow particles at the sample, T421 lane-on/off brightness and T406 emissive compare the max over a sampling window. The emissive-1 scene max saturates at the background (1.0), so the lane's emissive scaling is measured as emissive 4 vs 8 over the same window (about 2x), plus "4 is above 1, default stays at most 1".
- T421 lane alive counts follow the clip phase (5k..37k): average over exactly one clip loop (id wrap to id wrap), not 10 s of wall time.
- `sketch-files.test.ts` "external save once": two synchronous writes and a wide debounce on a dedicated instance; a shared 20 ms debounce splits two fs events under load.
- A fresh worktree needs `bash scripts/ensure-wasm.sh` before a direct `npx playwright test` (the compiler host exits with code 1 otherwise: "host-error"). Never run two Playwright loops at once (T315 failed when one overlapped).

## Implementer instruction files in the scratchpad vanish on reboot (2026-11-28)
A power loss cleared `/private/tmp/...` (the session scratchpad), so a later implementer found its shared instruction file missing and stopped. If an agent reports missing instruction files, first look in `.harness/state/instructions/` (gitignored copy) and recover from there; keep the copy there whenever the scratchpad version changes.

## 2026-11-28 The app "gets heavy" after ~10 min with nothing changing (P01)
- Symptom: left open, the output drops from 120 fps to ~40 fps after about 9 minutes; the GPU frame span goes from ~6 ms to 100+ ms while the app's CPU use FALLS (GPU-bound). Memory, DOM, listeners and timers stay flat.
- Cause: the stage-1 particle dynamics collapsed: a damped field whose force does not depend on each particle's own position enough pulls every particle onto one trajectory, and drawing 1M additive points into the same few pixels serialises on the GPU (a damped spring collapsing in seconds: 6 ms -> 380 ms). The boot default (fixtures/acceleration-default.glsl) did this; any user shader that is dissipative and position-poor does the same.
- Fix / if it recurs: first look at the particles' spread, not at memory: `node scripts/soak-ui.mjs --mode idle --minutes 15` prints the particle radius spread next to the frame span (run it under `caffeinate -dims`: a locked display throttles frames too and looks the same). The default is guarded by `fixtures/default-spread.test.ts`. `frontmost-watch.sh` exit 3 names the Electron pid: other Electron apps on the machine trigger it too.

## 2026-11-28 Per-pass GPU timings all read 0.00 ms (P02)
- Symptom: the HUD "GPU timings" rows and `graph.stats().timings.passes` show 0.00 ms for every pass while the frame span works.
- Cause: the render graph's timestamp markers were EMPTY compute passes (`timestampWrites`, no dispatch). Dawn on Metal writes no timestamp for such a pass, so the resolved stamps were all 0. Fix: each marker pass sets a no-op pipeline and dispatches 1 workgroup (`packages/render-graph/src/timers.ts`, pipeline created once).
- If it recurs: dump the raw resolved stamps first (all `0` = timestamps never written, equal non-zero values = quantisation). Guarded by the `P02` test in `apps/desktop/e2e/post.spec.ts` (real WebGPU) and `timers.test.ts`.

## 2026-11-29 E2E state flags that flip before the effect that acts on them (F403)
- Symptom: under load (full suite, 3rd run), `narrow.spec.ts` V01 "closed panels and the narrow rail" fails a `toBeVisible` (the drawer never opens after Window > Panels), and `sdf.spec.ts` A5 fails `toBeGreaterThanOrEqual` on its first assertion; both pass when re-run alone.
- Cause: the test waited for a flag that is set one step before the state it then relies on. `data-dock-narrow` is rendered, but DockShell rebuilds the dock tree and syncs `latest` (what the menu's `panel.show` routes by) in a passive effect after that commit, so a menu click in the gap still routes by the previous width (a probe saw `flag rail, tree off` and `flag off, tree rail`). `__renderRiffStage3` is installed before the first stage-3 frame and `graph.json()` describes the LAST frame's views, so right after the hook appears it is often the stage-1 graph (no `game` view; a probe saw it 2 of 3 times).
- Fix / if it recurs: wait for the state the next step uses, not for its trigger. DockShell sets `data-dock-shown` (`<layout>:<rail|off>`) when `show()` has built the tree; `toLayout` (e2e/ui.ts) and the window-resize helpers (`waitDockForWidth`) wait for it, and the narrow tests' `narrowState` is 'pending' until flag and tree agree. Graph-pass checks after the stage-3 toggle are `expect.poll`s. A failure in a `finally` (restoreInspector) hides the body's error: suspect the same race in the cleanup first. A new hook / attribute that only says "about to" needs a companion that says "done".

## 2026-11-29 Particle readbacks go NaN after the shared e2e app ran BASE_GLSL too long (F406)
- Symptom: `stage1.spec.ts` test 1 fails with `jump NaN rate NaN -> NaN per frame` in the full suite (first under load, then on a quiet full run once the suite grew), and passes when the spec runs alone.
- Cause: the e2e fixture `BASE_GLSL` (swirl + light drag) is not bounded: the tangential swirl does work, positions grow ~e^(0.45 t) and every particle overflows f32 to Inf / NaN after ~200 s of running it (measured in a fresh app; FAST_GLSL ~60 s). Particle state is never re-seeded except on device loss, and every spec file on the default worker shares ONE app, which had been running BASE_GLSL since earlier specs (failure.spec's device-lost re-seed + BASE apply, then minutes of other specs).
- Fix / if it recurs: a spec that reads particle state (positions, speeds) runs in its own app: `test.use({ app: '<name>' })` (worker option in `e2e/fixtures.ts`; a different value = a new worker = a fresh app). First check how long the app had been running an unbounded acceleration before the read (`hook.stats().frames` at the start of the test; ~120 frames/s); a NaN that the apply did not make is inherited. `stage1.spec.ts` test 1 asserts finiteness before the apply with that cause in the message.
- Since R416 (2026-11-29) the app re-seeds a particle that goes non-finite or beyond 2^20 m (template + lane `post` kernel), so an unbounded acceleration no longer leaves NaN behind; BASE_GLSL still grows, so long-running state is "somewhere between the spawn and the bound", not reproducible. Keep giving particle-reading specs their own app. If NaN shows up again in a readback: check the re-seed is in the compiled WGSL (`renderRiffNeedsReseed` in the fixture `.wgsl`) and that the Console / `hud.tick` `engine.reseeds` moves.

## 2026-11-29 A Game view drag right after the stage-3 view opens did nothing (F407, C402)
- Symptom: `cameras.spec.ts` C402 "the Main Camera is the camera" fails `toBeGreaterThan(0.1)` right after its first Game view drag (the eye did not move at all); about half the runs, alone too; a second drag 2 s later always works.
- Cause: the output window's stage-3 canvas (`useStage3Input`, stage3/stage3-shell.ts) learns the camera mode from `hud.tick` (every 250 ms). Its mode ref started as `'phone'`, so every pointer move before the first tick with the view's state was dropped as if the phone drove the camera. The test's engine-side waits (game eye at the orbit eye, scene view live) do not see the UI's ref.
- Fix / if it recurs: unknown mode (`null`) now sends (`attachStage3Input`; the engine re-checks the live camera). If an input in the first moments after opening a view is ignored again, first log what the UI-side gate believes (`mode()` in `attachStage3Input`) against the engine's `__renderRiffStage3.cameras().mode`.

## 2026-11-29 stage3.spec tests inherit the clip and the frame in flight from the test before (F407, T315 / T421)
- Symptom: in the full suite, `stage3.spec.ts` T315 fails `toMatchObject` (one `landscapeLeft` frame after a stop -> play of the landscapeRight clip), and T421's `aliveOpen < max(closed) * 1.25` sits near its edge (open +10..30% over closed).
- Cause: one app serves the whole spec (serial). (1) `capture.stopPlayback()` resolves before the frame already in flight is shown: that frame of the OLD clip lands after the test read `framesShown` as its base (2 of 40 stop -> play rounds within the full spec, 0 of 40 alone). (2) T316 left the 3 s portrait clip playing, so T421's "two clip loops" alive windows covered 6 s of ~4,000 points instead of 20 s of ~12,000; opening the scene monitor does not change the alive count (demo clip: closed 11,700..12,350, open 11,400..12,200; same steps / s, 120 ticks / s either way).
- Fix / if it recurs: stop with `stopAndDrain()` (no frame shown for 300 ms) before reading a base; a test that plays another clip ends with `playDemo()`; T421 asserts `demo.rrclip` is playing (`playingFile`). First check which clip the capture status says is playing and whether the first "new" sample's frame id continues the old clip.

## 2026-11-29 Own-app e2e specs run next to the shared worker app (F407 observation)
- A spec on the default `app: 'shared'` worker that calls `launchApp()` itself (cameras, p401, lighting, sdf, ... 24 files) runs while the shared app from earlier files in the same worker is still alive and rendering (process list during the run: two `--user-data-dir`s). Not the cause of any F407 failure, but if a timing / frame-rate threshold in such a spec flakes only in the full suite, first check whether a second app was rendering at the time (`ps -axo command | grep user-data-dir=`).

## 2026-11-29 "Over 2 vsync" from raw rAF ms counts a single missed vsync (F407, A7)
- Symptom: `grade.spec.ts` A7 fails `expect(over).toEqual([])` about once in 35 runs (alone too) with one interval of ~17 ms at 120 Hz (2 * median = 16.6 ms).
- Cause: rAF / host tick timestamps jitter +-2.3 ms around the vsync (one-vsync intervals 6.0 .. 10.99 ms around 8.30 ms, ~50,000 intervals), so an interval spanning 2 vsyncs (one missed vsync, which the criterion "no interval over 2 vsync" allows) reads up to ~18.9 ms and `x > 2 * vsync` called it "over".
- Fix / if it recurs: classify intervals by the vsyncs they span (`> 2.5 * vsync` = 3 or more); A7 logs the 2-vsync intervals separately. If A7 fails again, the failing values are >= ~21 ms: a real hitch of 2+ missed vsyncs; first look at what else ran in the app (stage-3 view open, monitors) and the apply phases line. All of them (grade, restart, frame-debugger, window-split, `scripts/measure-budget.mjs`) now use the shared `scripts/vsync.mjs` (F410).

## 2026-11-30 A drag in the dock drops on the row above / below (F411)
- Symptom: an e2e drag (hierarchy.spec `dragRow`) lands one row off, intermittently or every time depending on the window width.
- Cause: the header is flex-wrap (U07). A chip whose text changes width (the fps rate on the 4 Hz HUD tick, next to the project name) pushed the right group onto a second row, so the whole dock moved 21 px between reading the target box and the drop.
- If it happens again, first sample the header height / `error-line` y over the test with rAF. Any header text that changes at runtime must keep a fixed width (`ChipText` / `chipParts` in header/).

## 2026-11-30 New Project in e2e offers the import (PJ04)
- An e2e sketch root counts as the fallback root, so New Project asks whether to import the current work. A New Project test that wants a sample-only copy must answer `__renderRiffProjectDialogs.import = false`.

## 2026-11-30 Two e2e runs at once fail unrelated specs (PJ04 observation)
- Running two `harness check` e2e steps at once (or next to another worktree's e2e) made unrelated specs fail (hierarchy, restart, scene-gizmo, the sdf early-out gain). If specs outside the change fail, first check `ps -axo command | grep user-data-dir=` for another run, and re-run the failing specs alone before suspecting the change.

## 2026-12-01 Max-over-window comparisons between two settings read different clip phases (RF01, T406)
- Symptom: `stage3.spec.ts` T406 `hdr8 > hdr * 1.6` failed alone at every commit back to e91af2a, and passed in the full run only because earlier specs left another clip / phase.
- Cause: the lane colour follows the 10 s demo clip, and the 4 s windows for emissive 4 and 8 sat at different phases, so the two maxima came from different content.
- If a "setting A vs setting B" maximum flakes: make every window cover whole clip loops, and log max / setting to see whether both came from the same content.

## 2026-12-01 Frame-budget e2e fail next to a second renderer, not under CPU load (RF01, restart.spec)
- System load ~50 from busy CPU loops did not move the 8.3 ms ticks; a second e2e / Electron rendering at the same time turned them into 16.6 / 24 ms ("over 2 vsync").
- If a vsync-budget spec (restart, A7, frame-debugger, window-split) fails: first `ps -axo command | grep user-data-dir=`; never run two e2e at once.

## 2026-12-01 Playwright runs whatever `out-e2e` holds (RF01)
- `npx playwright` / `npm run test:e2e -- <spec>` does not rebuild. After any checkout or bisect, run `npm run build:e2e` first (a stale build gave 34 false failures). `apps/desktop/e2e/run-check.sh` also ignores spec args: use `npm run test:e2e -w @render-riff/desktop -- <spec>` for one spec.

## 2026-12-01 Kit / design-token traps (UI01-UI10)
- After changing a colour token, grep `apps/desktop/e2e` for the literal colour: specs that assert computed colours break silently otherwise. Never regex-rename `--vj-*` prefixes (partial matches rename unrelated tokens).
- Screenshot baselines need CDP device scale factor 1 and UTC; fixtures use `/work/...` paths (the leak audit flags home paths).
- A slot next to text whose length changes needs `flex: none`, or the text pushes it (layout-stability check). A kit part that measures its own size (Tabs overflow fit) goes stale when its input shrinks: re-measure on input change. When an e2e blanks the renderer, check `pageerror` first.
- jsdom has no `scrollIntoView`: guard it in kit code that unit tests reach.
- A harness check sent to the background keeps its per-tree lock: a second check in the same tree waits.

## 2026-12-01 The Scene view drew late behind its gizmo (RF02)
- Cause: not IPC (pointer -> output mirror < 1 ms) but the Scene view's rate divisor (`DEFAULT_SCENE_SETTINGS.divisor = 2`): the first frame after an edit waited for the next due tick. Fixed by a 400 ms boost (divisor 1) after `sceneDoc.ops` / `scene.input`.
- If the Scene view looks late again: first check the divisor / boost (`__renderRiffTest.sceneTab.stats()`: scene frames per output tick) and measure with `SceneFrameCamera.docSeq` + `__renderRiffSceneTab.latencyLog()`.
- Anything the editor derives from a shown frame (the Pilot's pose commit) must be tied to the inputs that frame has seen (`inputSeq`); "the first frame after the event" is a race that gets worse when frames get faster.
- (RF03) The Scene view overlay must draw from the document at the shown frame's `docSeq` (`shownDocOf`); input and drag math stay on the current document. A new overlay element that reads `store.doc` directly in `redraw` will lead the picture again. A per-frame pose e2e compares against the pose by `docSeq`, never the latest doc.

## 2026-12-01 Scene view drag felt slow though e2e said ~12 ms (RF04)
- Cause: the editor's main thread spent ~10.7 ms per edit (whole-App re-render via `useEditorScene`, an inline DockviewReact option prop forcing a relayout per render, the Inspector multi-column re-balance), so the editor ran at ~40 fps and dropped Scene view frames. The e2e missed it because `page.mouse.move` + wait sends only ~40 moves / s.
- If a drag feels slow but the e2e looks fine: first check how many moves / s the spec sends (drive CDP `Input.dispatchMouseEvent` at 8 ms without awaiting each); trace the editor and look for ForcedStyleAndLayout under dockview `updateOptions`; a component needing only the scene name / store must use `useEditorSceneName` / `useEditorSceneStore`, never `useEditorScene`.
- Frame-budget asserts divide by output frames actually rendered (not wall clock / vsync) and run in their own worker (`test.use({ app: 'latency' })`). Before measuring, count every render-riff Electron process from any worktree.

## 2026-12-05 e2e pixel samples hit the engine-drawn icons (SC08, V401)
- Since SV02f the engine draws actor icons (22 CSS px), the gizmo and the outline into the Scene view picture. A sample at an actor's position (the world origin, a camera apex, a selected object's centre) reads the icon, not the thing under it.
- If a Scene view pixel e2e fails after an editor-parts change: first check whether the sample point sits under an icon / gizmo; move it off (same tolerance), never loosen it.

## 2026-12-05 Untracked files fail the pre-commit format check
- Prettier's check covers untracked files too (a tool wrote a one-line `tasks.json` at the repo root): every commit stopped although the file was never staged.
- If format fails on a file nobody staged: look at `git status --short` for untracked files; ask the owner before formatting, moving or ignoring it.

## 2026-12-05 `harness check --fast` cannot take `--since` [harness候補]
- `--fast` (the pre-commit set) and `--since` (task-scoped) are exclusive; the orchestrator's light re-check (0019) is plain `harness check --fast`.

## 2026-12-06 `npm ci` leaves a mode change on tools/rr-mcp/src/cli.ts
Symptom: a worktree / the main tree shows `100644 -> 100755` on `cli.ts` after setup, and `wt-merge.sh` refuses (uncommitted change). Cause: `package.json` `bin` points at it and npm chmods bin targets. 100755 is committed since R701; if it reappears on an old base, `git checkout -- tools/rr-mcp/src/cli.ts` (never commit a mode-only change by accident).

## 2026-12-06 Checks flake when Spotlight / Defender index dev folders
Symptom: load average ~60 on 12 cores, e2e timing specs and whole-run vitest (worker start-up) fail, then pass alone. Cause: Spotlight re-indexing node_modules / target / e2e outputs on every build (plus Defender scanning). The user excluded ~/Documents/developer, ~/Documents/working and ~/orca/workspaces from Spotlight (load ~13 after). If it recurs: `uptime`, `ps -Ao pcpu,comm -r | head`, and `mdfind 'kMDItemFSContentChangeDate >= $time.now(-3600)'` to see what is being re-indexed.

## 2026-12-09 ESLint / Prettier pick up `.capture-result/`
Symptom: a commit (or a merge commit) fails lint with `'__stamp' is not defined` in `.capture-result/**/stamp.js`. Cause: capture-result writes its viewer into `<repo>/.capture-result/` (excluded from git via `.git/info/exclude`), but `npm run lint` / `format:check` scan the whole tree. If it recurs: move the folder out (or pass `--out-root` outside the repo) until SC04 adds `.capture-result/` to the ESLint / Prettier ignores.

## 2026-12-09 macOS `find -mmin` takes whole minutes only
Symptom: a shell lock treated a fresh lock (pid not written yet) as stale, and two e2e runs started at once. Cause: `find -mmin -0.17` errors out on macOS (`illegal trailing character`) and prints nothing. If it recurs: compare mtimes in whole seconds (`stat -f %m` on macOS, `stat -c %Y` on Linux) against `date +%s` (scripts/e2e-lock.sh, CSR01). [harness候補]

## 2026-12-13 A workspace package under desktop `dependencies` crashes main with a native dialog
Symptom: every e2e launch shows "A JavaScript error occurred in the main process ... ERR_MODULE_NOT_FOUND ... packages/<pkg>/src/<file>" on the user's screen (even in background mode), and the e2e run takes hours (each spec waits for a window that never comes). Cause: electron-vite externalizes every runtime `dependencies` entry of apps/desktop for main, so a `@render-riff/*` package listed there is imported as raw TS source with extensionless ESM paths. If it recurs: list `@render-riff/*` packages under `devDependencies` (they are bundled); launch main once (e2e build + one smoke spec) before a full e2e run. Done in X1-7: `scripts/check-package-deps.mjs` (rule 5) refuses `@render-riff/*` in desktop `dependencies`; in background mode `apps/desktop/src/main/crash-guard.ts` (first import of main) writes an uncaught exception / unhandled rejection to stderr and exits 1 instead of Electron's native dialog. Not covered: an ESM import-resolution failure of the main bundle itself happens before any module runs, so the guard cannot catch it (that was this crash); the new check prevents its cause. Covering it would need a CJS entry in package.json `main` that installs the guard and `import()`s the bundle (touches packaging and every launcher).

## 2026-12-15 Parallel Timeline UI tasks conflict at merge; e2e that pick menu rows by position break when a group is added
Symptom: merging CA6 after CA7 conflicted in TimelinePanel.tsx, commands.ts, gesture-keys.ts, lane-draw.ts, keymap and two design-ref baselines; afterwards a frame-budget e2e in timeline-add-track.spec.ts failed alone because it reached the Scene params row with End + a fixed count, and CA7's Events group changed the order. Cause: the CA0 seam task did not cover every shared file (commands / keymap / gesture-keys), and the spec relied on row order. If it recurs: abort the merge in the main tree (`git merge --abort`), have the later task's implementer run `git merge stage4` in its own worktree (keep both behaviours, regenerate baselines and look at them), then merge; in e2e, find picker rows by test id (`timeline-add-track-picker-item-<id>`), never by position. While 3-4 tasks run, the related-e2e batch per task overloads the machine (load 15-35): from 2026-12-15 implementers run `--fast`, `--only vitest` and their own specs, the orchestrator runs the related e2e once after merging.

## 2026-12-19 Untracked files under sketches/ make every main-checkout `--since` check run all e2e specs
Symptom: `harness check --since <ref>` in the main checkout ran all 102 e2e specs (~17 min) and failed format, although the task touched only timeline code. Cause: harness counts untracked files as changed; `sketches/timelines/*.timeline.json` (the user's, untracked) fall in the e2e `all` set of areas.json and are not Prettier-formatted. Implementer worktrees do not have them. If it recurs: look at the "e2e: 全 102 本を回す（理由: …）" line of the log first; if the reason names an untracked file, the run says nothing about the task.

## 2026-12-19 A parallel task that changes a shown screen must regenerate design-ref baselines itself
Symptom: after merging CA8a (Show deck Elapsed) design-ref failed only on `screen-show-deck`. Cause: the implementer ran only the specs it edited (the CA5-on check rule), and design-ref.spec was not one of them. If it recurs: a task whose diff touches a component that a design-ref screen renders (show/, timeline/, kit/) runs design-ref.spec alone and regenerates the affected baseline in the same task; the orchestrator lists that in the task's acceptance.

## 2026-12-19 Do not edit a check script while a check runs
Symptom (avoided): `harness check --full` runs `apps/desktop/e2e/run-check.sh` for ~17 min; bash reads a running script incrementally, so editing it (or `harness update` rewriting `.harness/scripts/check.sh`) mid-run can break or change the running check. If it recurs: wait for the running check (`pgrep -fl 'harness check'`) before `harness update` or edits to run-check.sh / checks.sh.

## 2026-12-19 Nothing kept under apps/desktop/e2e/.results survives the next e2e run
Symptom: `node scripts/e2e-report.mjs` failed with ENOENT on `last-full-report.json` although a full run had written it. Cause: `.results` is Playwright's `outputDir` (`apps/desktop/playwright.config.ts`), which Playwright empties at the start of every run, so any later run (even one spec) deleted the kept reports. Reports now go to `apps/desktop/e2e/.reports/` (`scripts/e2e-report.test.mjs` fails if they move back under outputDir). If it recurs: keep files a later run must read outside `outputDir`; `.results` holds only the current run's artefacts.

## 2026-12-19 An e2e test that passes alone but fails in a full run: suspect state left by an earlier spec
Symptom: narrow.spec "narrow Production" failed in every full run and passed alone (also with the 4 specs before it). Cause: the `hook` fixture is worker-scoped (`apps/desktop/e2e/fixtures.ts`, `workers: 1`), so every spec of a run shares one app; an earlier spec left another tab of the Code tab's dock group in front, and the test assumed Code was in front. If it recurs: run the specs that precede the failing one in the full run (order from `apps/desktop/e2e/.reports/last-full-report.json`, by `startTime`) plus the failing spec with `E2E_ONLY_SPECS=1`; once it reproduces, dump the DOM state at the failure (`[role="tab"]` + `aria-selected`, `[data-slot]`) and make the test set its own precondition instead of chasing the spec that changed it.

- **npm の trusted publishing（OIDC）で `npm stage publish` が E401**（vernia-ui、2026-12-20）。症状: Publish の workflow が `E401 Unable to authenticate`。原因: その前の `POST /-/npm/v1/oidc/token/exchange/package/<name>` が 404 `package not found`（npm 側の Trusted publishing の設定が repository / workflow ファイル名 / environment と一致していない）で、npm は交換に失敗すると認証なしで進むため E401 だけが表に出る。再発したら: `gh run view <id> --log | grep -E 'oidc/token/exchange|/-/stage'` で交換の結果を見て、npmjs.com → パッケージ → Settings → Trusted publishing を人に直してもらう（エージェントは見られない）。[harness候補]

## 2026-12-20 A conflicted merge that changes package-lock fails typecheck at commit
Symptom: after `wt-merge.sh` stopped on a CHANGELOG conflict, `git commit` of the merge failed typecheck (a vernia-ui prop "not assignable") although the branch passed its own check. Cause: the merge brought a package-lock with a newer vernia-ui, but `wt-merge.sh` runs `npm install` only after the merge commit, so the pre-commit typecheck saw the old node_modules. If it recurs: when the conflicted merge changes package-lock.json, run `npm install --no-audit --no-fund` before committing the resolution, then `wt-merge.sh --finish`.

## 2026-12-21 A commit chained after wt-merge.sh became the merge commit
- `wt-merge.sh` stops with exit 2 on a conflict and leaves the merge open; a `git commit` chained in the same shell line then records the merge with the conflict markers in it. If it recurs, first check `ls .git/MERGE_HEAD` and the conflict markers. Run `wt-merge.sh` alone in its own call and commit other docs only after it returned 0 (or after `--finish`).

## 2026-12-21 Extra marker dispatches next to compute nodes scrambled every per-pass GPU time
Symptom: sdf.spec "early-out gain" read the SDF pass cost on the wrong state (on 2.4 ms, off 0.04 ms) while the frame spans were right. Cause: F3-1 timed compute nodes with marker compute passes (`markTimer`) around them; on Apple GPUs the marker stamps of that frame came back non-monotonic (negative intervals) or lumped into one interval, so `<view>/<pass>` read another pass's cost. Removing those markers restored the stamps; compute nodes are now timed with `timestampWrites` on their own passes (`timedComputeEncoder` in `packages/render-graph/src/timers.ts`). If it recurs: before adding any marker dispatch to the graph frame, run `sdf.spec.ts` alone; to look at one frame's raw stamps, stash `markerDurations`' inputs on `globalThis` in `afterSubmitTimers` and read them from the spec (negative intervals mean the series is broken, not slow).

## 2026-12-22 One no-op stage-3 pass more (or less) before the SDF pass broke sdf.spec A5
Symptom: G1d added a no-op `vfx-scene-lanes` pass (prepare only, `encode: () => {}`) to the opaque slot; sdf.spec A5 "early-out gain" failed alone every time (`game/sdf-objects` on ~2 ms, off ~0.7 ms) while the frame spans were unchanged (on ~40 ms, off ~65 ms). Every graph pass got a marker compute pass, and one marker more in the game view moved the Apple GPU stamps so the SDF cost landed on other passes. Removing the marker of the older no-op `view-throttle-link` as well broke it the same way (cost on `game/shadow-map`), so the per-pass numbers depend on the marker layout, not only on extra markers. Fix: the graph writes no marker for a pass without `encode` (`executeGraph` in `packages/render-graph/src/graph.ts`), and a pass that draws nothing leaves `encode` out. If it recurs: a pass added before `game/sdf-objects` that has an `encode` is a marker; run `sdf.spec.ts` alone and compare the frame spans with the per-pass numbers (spans right, per-pass wrong = marker layout).
G2c (same day): the Engine's 1M `freeParticles` lane stepping in every stage-3 frame (compute passes in `compute/stage1-particles`, before the views) broke A5 the same way (off 0.02-0.04 ms); dropping only the lane's own `timestampWrites` did not help (off 0.016 ms), skipping the step did. The step pauses again while the stage-3 free lane sleeps (`setFreeParticlesPausedEngine`, as before G2c). If it recurs: any compute work added to a stage-3 frame is suspect; run A5 with it skipped before blaming timestamps.
Again on 2026-12-25 (RA1), the other way round: the empty `encode` of `view-throttle-link` was removed as unneeded, one marker less, and A5 read off 0.03 ms (about 7 before) with unchanged frame spans. The removed line was the whole cause; run `sdf.spec.ts` alone after adding, removing or emptying any stage-3 pass.

## 2026-12-22 A merge with a staged deletion runs format:check on the whole tree
- The pre-commit hook runs the full `format:check` when a deletion is staged, so a git-excluded local file (the user's `sketches/timelines/timeline.timeline.json`, written by the app) failed a merge commit. Do not reformat the user's file: it is listed in `.prettierignore`. If this recurs with another local-only file, add that exact path to `.prettierignore` (not a pattern that also covers tracked samples).

## 2026-12-22 Parallel implementers overwrite each other's `$TMPDIR` logs

Worktrees on one machine share `$TMPDIR`. With a fixed name (`$TMPDIR/t.log`), one implementer read another task's vitest log (G3-0 read F5-3a's). Fix: log names carry the task id (`$TMPDIR/t-<ID>.log`, AGENTS.md project rules). If a log shows files the task never touched, look here first.

## 2026-12-22 A new builtin plugin module breaks project-scripts.spec's module lists
- Symptom: F5-7 registered `render-riff/remote` as a builtin plugin (`registerBuiltinModules` in `packages/scene/src/modules.ts`; plugins ship enabled) with a `modules/remote.d.ts`, and `project-scripts.spec.ts` failed 2 of 8 tests: `project.writeTypes` returned one more module and `.render-riff/types/modules/` held one more file. Unit tests of the module list were updated in that task, but this e2e spec was not selected by its changed files. If it recurs: a new or removed entry in `registerBuiltinModules` / `gen-script-types.mjs` `MODULE_TYPES` means the literal lists in `apps/desktop/e2e/project-scripts.spec.ts` (`written.modules`, the `readdirSync(types)` lists in SC04) change too; update them in the same task and run that spec alone.

## 2026-12-22 An own save reported as "Changed outside the app" (watcher check raced lastKnown)

G3-8's e2e failed about 1 run in 4: a panel Mod+Z did nothing because the effect's newest undo step was "Changed outside the app" with the same text as the window's own save (console: `[vfx] vfx/<name>.vfx.json changed: 1 lane(s) rebuilt` right after an apply). main's watcher check (`main/sketch-files.ts` `checkSketchFiles`) read the file between the save's rename and its `lastKnown` update. Fix: the check is skipped while an own write of that file is queued / running or started during its read (`writes` counter). If an undo step "Changed outside the app" shows up after the app's own edits, look there first.

## 2026-12-22 CaptureCore swift test fails with garbage after a FrameFormat struct change (stale incremental build)

- Symptom: after F5-R1 added stored properties to `MessageReader` / `RawMessage` (`packages/frame-format-swift/Sources/FrameFormat/Message.swift`), `npm run swift:test -w @render-riff/ios` in the main tree failed `PlanePackingTests.testEncodedFrameRoundTripsThroughFrameFormat` (`MessageReader.push` returned 0 messages, then `Index out of range`), while a fresh worktree passed. `swift test` reported "Build complete" without compiling anything: `CaptureCoreTests.build/PlanePackingTests.swift.o` was older than the new `FrameFormat.build/Message.swift.o`, so the test code still used the old struct layout (the new `skip` field read stack garbage and dropped the chunk). CaptureCore re-exports FrameFormat (`@_exported import FrameFormat` in `Sources/CaptureCore/Exports.swift`), and SwiftPM did not rebuild the test target for the dependency's layout change.
- If it recurs (CaptureCore fails only in one tree, values look impossible, nothing recompiles): `rm -rf apps/ios/CaptureCore/.build` and rerun before debugging the code.

## 2026-12-22 A spec passes alone but fails in the full run: a shared-app spec before it left the Stage 3 view open
- Symptom: `failure.spec.ts` "device lost with the stage-3 view open" failed only in full / task checks: 30 s after the Stage 3 toggle the views were still `["stage1"]`. Load was suspected first (slow lane rebuild), wrongly: the failing line was before the device loss.
- Cause: `dyn-res.spec.ts` opened the view with the toggle key and never closed it. Specs on the `hook` fixture share one app, so the next toggle closed the view.
- Fix / if it recurs: read the failing line first, then list the specs that ran before it in the same worker and run that pair (`E2E_ONLY_SPECS=1 bash apps/desktop/e2e/run-check.sh e2e/<before>.spec.ts e2e/<failed>.spec.ts`). A spec on the shared `hook` that toggles a view puts it back at the end.

## 2026-12-23 `.harness/state/stages.json` was left with a second, cut-off tail after a harness write
- Symptom: `stages.json` no longer parsed: valid JSON followed by a leftover piece of older text. Seen once while task start / done and hand edits followed each other; the cause was not established.
- If it recurs: run `python3 -m json.tool .harness/state/stages.json > /dev/null` after `wt-new.sh` / `wt-merge.sh`. Copy the broken file away first, then cut the text after the end of the first JSON value.

## 2026-12-24 E2E specs fail in a long check because the Mac slept
- Symptom: in `harness check --full` four unrelated e2e specs (scene-*) failed; all passed when run again.
- Cause: the Mac slept from 09:29 to 09:53, in the middle of the run.
- If it recurs: before debugging unrelated failures, compare the times with `pmset -g log | grep -E ' (Sleep|Wake) ' | tail`, then rerun only the failed specs.

## 2026-12-25 Staged files of one session land in another session's commit
- Symptom: `git commit` says "nothing to commit" although files were just staged; they are in a commit of another session with an unrelated message (ad735a23 holds the first draft of the M4 plan).
- Cause: sessions in the same checkout share one index, and a plain `git commit` takes everything staged. The pre-commit check takes minutes, so the window is wide.
- If it recurs: look at `git log --stat -3` before staging again. In the shared checkout commit with `git commit -m ... -- <own paths>`. [harness候補]

## 2026-12-26 A menu click fails only in some runs: a dockview sash lies over the menu
- Symptom: `project-files.spec.ts` failed once in a `--since` run and passed three times alone. The click on a menu item did not reach the item.
- Cause: a product bug, not load. Dockview's sashes have z-index 99, while menus, selects, dialogs and tooltips drawn on `body` have 60 to 80, so the edge between two panels took the click when the menu crossed it.
- Fix: `isolation: isolate` on `.rr-dock` (`apps/desktop/src/renderer/src/shell/dock.css`) keeps dockview's z-indexes inside the dock.
- If it recurs: before calling it flaky, read what received the click in `apps/desktop/e2e/.reports/last-full-report.json` / `last-report.json`, or call `document.elementFromPoint` at the click position. A new layer on `body` does not need a z-index above 99.

## 2026-12-28 `asar extract-file` overwrites a file of the same name in the current folder
- Symptom: the root `package.json` was replaced by the packaged app's own after looking into `app.asar`.
- Cause: `npx asar extract-file <asar> package.json` writes into the current folder; it does not print.
- If it recurs: `git diff package.json`, then `git restore package.json`. Run it from a scratch folder, or read with `grep -a` as `scripts/smoke-packaged.sh` does.

## 2026-12-28 A dev app started for the user ran on for 20 hours
- Symptom: the Mac was slow; the dev app used about 87% CPU (three processes) although its editor was closed.
- Cause: the output window stays open and draws after the editor closes, and nobody stopped the run after the trial.
- If it recurs: look for `electron-vite dev` of this repository with `pgrep -fl`, check the start time with `ps -o etime`, and ask the user before stopping one that this session did not start. An agent that starts the app for the user asks at the next break whether to stop it. [harness候補]

## 2026-12-28 A process-tree loop in a shell command never ends in zsh
- Symptom: a measuring command printed `usage: pgrep` without end and added load itself.
- Cause: zsh does not split an unquoted `$var` into words, so `for p in $list` ran once with the whole list.
- If it recurs: put such loops into a `bash` script, or use `${=var}`; give every loop an upper limit. [harness候補]
