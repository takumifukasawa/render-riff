# tech-debt — 既知の負債

<!-- 負債は高金利のローン。溜めて一括返済するより、小さく継続的に返す。
     `harness gc` はここに載っている項目の放置日数を報告する。返済したら行を消さず「返済済 (コミット)」にする。 -->

Entries below use one heading per item (date + title).

## 2026-12-25 Pre-push review, documents: what is left open (read in the code, not reproduced)
Paths are under `apps/desktop/src/`. The high and medium items are fixed (SV1, RQ1, MS1), except the first one here.
- No `requestSingleInstanceLock()`: two running apps can open the same project (Windows: a second double-click; macOS: `open -n`). Since SV1 / MS1 the second save of a scene or effect file is asked about or refused; `ui-layout.json`, last-good and the project state in userData are still written by both.
- An effect file that became invalid outside is overwritten by the next edit or undo, and no copy is kept (`renderer/src/stage3/vfx/vfx-docs.ts` `editableVfxDoc`). Materials and post passes refuse the edit; timelines keep a `.bad` copy. To repay: refuse while `problems` is not empty.
- Renaming a `vfx/<id>.vfx.json` in the Project panel does not rewrite its `id` or the scenes that name the effect (`main/project-files-rename.ts`). To repay: rewrite both, or refuse the rename.
- Undo, then redo, of a scene step made before a rename brings the old file name back (`packages/scene/src/history.ts`); a timeline's rewrite is itself an undo step.
- A rename during Play is not refused or reported when only the authored scene, not the Play copy, names the file (`renderer/src/scene/scene-edits.ts` `renameFileRefsProblem`).
- Scene migration ignores a failed backup copy, whatever the error (`main/scene-file.ts`, the `copyFile` with `COPYFILE_EXCL`), and a scene of a newer version is replaced when it is opened (a `.bad` copy is kept).
- The per-file watcher has no `error` handler and is not armed again (`main/sketch-files.ts`).
- The undo history of effects, materials and post passes goes with a reload of the output window; the files keep every edit.
- A trashed function's unsaved draft is dropped when another file is renamed to its name (`renderer/src/editor/functions/sessions.ts`).
- Quit does not stop Play, so "Keep after Stop" marks are dropped (SV1).

## 2026-12-25 Pre-push review, rendering and player: what is left open (read in the code, not reproduced)
`R/` is `apps/desktop/src/renderer/src/`.
- A valid VFX edit counts as failed when Stage 3 closes or the device goes during its build; after reopening, the lanes run the definition from before the edit until the file is edited again (`packages/vfx/src/vfx-layer.ts`, `R/stage3/vfx/active-layer.ts`). To repay: answer `stale`.
- A device loss during the Engine's first init can install objects of the lost device (`R/engine/engine.ts` `doInitEngine` has no epoch check after its await).
- Two grade LUT loads can land out of order (`R/host/user-passes.ts`): the older file wins. To repay: a request counter.
- Closing the Scene tab keeps its gizmo layer and outline mask allocated, about 70 MB at 1080p, until Stage 3 closes (`R/stage3/view/helper-pass.ts`, `selection-outline.ts`: no `releaseView`).
- Each Stage 3 open leaves a `device.lost` reaction that keeps the closed runtime alive, and the HUD's error line is never cleared (`R/stage3/view/stage3-view.ts`; it has no unit test, so RD1 left both).
- A throw from the game monitor canvas drops the game view for that frame (`R/host/render-host.ts`).
- Bind groups, texture views and small arrays are made on every frame in grade, fxaa, user-fragment and full-pass. Cost not measured.
- The view-throttle follower keeps the ParamSet of a pointcloud lane that was removed and added again (`R/stage3/stage3-runtime.ts`): changing to the free view does not fade it until Restart.
- `SceneLanes.dropped` keeps the ids of removed lanes (`R/stage3/vfx/scene-lanes.ts`).
- An apply of `fieldUpdate` during a regrid answers `disposed` (`packages/field/src/field-pass.ts`); applying again works.
- A material whose GLSL file is missing reads the folder again each time it is referenced again (`R/host/file-slots.ts`).
- Player: a script's runtime error shows nothing on the page (`apps/player/src/failure-wiring.ts`); "The GPU device was lost" stays after the recovery (`boot.ts`); materials and SDF maps that only a script assigns at run time are not exported, and the report does not say so.
- Switching the full pass off and on in an open view keeps its old feedback picture (`packages/render-graph/src/standard/full-pass.ts`); since FP1 a change between scenes with the pass on and off does this too, so a feedback shader can fade in an older picture. To repay: drop the history when the pass goes off.
- Shader `time` is a 32-bit float of seconds: one step is 1.95 ms after 4.5 hours and 3.9 ms after 9.1 hours. Restart sets it to 0.

## 2026-12-25 Electron fuses are not set in the packaged app
- `apps/desktop/electron-builder.yml` has no `electronFuses`, so the packaged app accepts `ELECTRON_RUN_AS_NODE`, `NODE_OPTIONS` and `--inspect`: another process of the same user can run code under RenderRiff's name. Do it when the app is first signed or distributed: `runAsNode: false`, `enableNodeOptionsEnvironmentVariable: false`, `enableNodeCliInspectArguments: false`, `onlyLoadAppFromAsar: true`; then check the packaged smoke, whose launch may use one of them.

## 2026-12-25 Narrow window: "Frame Debugger" does not fit its button in the panel rail
- At 760 px the label wraps to two lines and leaves the 18 px button (seen in the UD1 pictures; older than UD1).

## 2026-12-25 Materials: what the M3 review left open (C7, S5, S10, S11)
- Two drags of the same value in a row: when the save of the first arrives during the second, the meshes show the first value until the next move or the release (the field shows the right one). Cause: `reschemaParamSet` (packages/params) takes a changed default as the live value. To repay: the output has to know that a drag is running.
- Timeline channels of a `"ui": "color"` param read x y z, not r g b, for post passes and for a material no mesh uses. Cause: `ParamDecl` / `DeclaredParam` do not carry the mark. To repay: put it there and read it in `timeline/colour-curves.ts` (`colourParamIds`).
- Renaming a material file ends its undo history and its live values go back to the file's; `remote.json` of the iPhone remote keeps the old id (`main/project-files.ts` moves MIDI slots and tracks only). Post passes behave the same.
- No screen creates a material (only the API or a text editor does), and a `.material.json` that does not parse has no button that opens its text.
- With a float `foo_x` declared before `vec4 foo`, the x of `foo` is not live (both ask for the id `foo_x`).
- Tests missing: a design-ref picture of the material screen; arrow keys and Tab in the Project panel do not change the selected material. The design-ref tolerance does not see a wrong colour swatch (M3R1); unit tests cover it.

## 2026-12-24 A material no mesh uses is not told that its missing GLSL file now exists (M3b, M3c)
- A material file that no mesh of the open scene uses names a GLSL file that does not exist. When the app itself writes that file, `doc.changed` is not sent, so the material screen keeps the old problem until the material is selected again. An outside write is told (folder watch). A material in use is told through `material.files` when what its shader declares or what is wrong with the shader changed; the second only since M3R2 (2026-12-24): before, a GLSL error that came or went with the same declaration was not told.
- Cause: the folder watch leaves out the app's own writes, and nothing else announces them (`api/output/doc-call.ts`).
- To repay: let the app's own writes in `materials/` and `post/` reach `followFolderFile`.

## 2026-12-24 Post passes, MIDI and the resting stage-1 view: small open items (G5, VX, S1H)
- Creating a file through the API uses a hard link (`main/sketch-files.ts`, `main/timeline-files.ts` `writeAtomic`), so it presumably fails on disks without them (exFAT). Not tried.
- `graph.get` returns point and priority of a post pass and the shader files of a pass, but the method's result schema and summary (`shared/api/methods-graph.ts`) do not describe them, so an AI client does not learn about them.
- The MIDI panel says "No MIDI" for a param that lost its `range` (`inspector/MidiRows.tsx`); the faders of the Show deck do not.
- S1H (`host/view-rest.ts`): the first stage-1 frame after the stage-3 view closes allocates its targets again; its cost, and the GPU memory freed while resting, are not measured.
- `post.*` through a real MCP process (rr-mcp) is not tested; the e2e calls the API directly.

## 2026-12-24 A rename while the shader compiler is down leaves the function without a source (read only, not reproduced)
- `apps/desktop/src/renderer/src/host/file-slot-rename.ts` `renameFileSlot`: when the apply of the moved text ends in `host-error`, the new id stays in `userApplied`, so the renamed file is not read, and `applied` has no text for it. That SDF map, material or post pass does not run until it is applied or saved again. SDF maps did the same before F4R.

## 2026-12-24 The orchestrator role doc is behind the harness template (2.16.0 / 2.17.0)
- `docs/roles/orchestrator.md` is a seed file, so `harness update` never changes it. The new template says: one implementer at a time, the look checks collected into the last approval, the default branch merged in before the final review's full check. This project still runs up to two implementers at once (backlog-sweep.md).
- Must be done (user, 2026-12-24; the time is left to the orchestrator). When: after the running slices (F4 M3) are merged, so the rules do not change under another session. Compare with the template and decide each difference.
- The Stop hook (`STOP_CHECK=always` in `.harness/checks.sh`) stays off until `stage4` is merged into `main`; then measure `harness check --since auto` first.

## 2026-12-24 vfx-api.spec "G1c": `vfx.sample` showed no living particle with a value, seen once (cause not proven)
- `harness check --full` on cfc09b92 (load 31 to 35, another project's e2e running): pass=24 fail=1. The table answered `ok`, but none of its rows was `alive` with a value (`seen.length` 0). The spec passed alone right after. The rows of the failed run were not recorded.
- Possible cause: the table reads up to 32 fixed slots (`packages/vfx/src/probe.ts`), and the particles alive at that step can all be in other slots. The API text allows dead and empty rows ("call again", `reselect`); the test reads once.
- Next time: the failure now prints frame, alive, stride and every row. Rows dead or empty while `alive` > 0 = that cause: let the test call again, as the API text says. Rows alive with the value null = the update kernel did not write them: a bug in the probe.
- Same run: `timeline.spec.ts` "slice C ... @timing" timed out once (30 s wait) and passed in the automatic second run.

## 2026-12-24 stage3.spec T315 failed once in a full run (cause unknown)
- `harness check --full` on cf72ae55: 337 e2e passed, T315 failed: at least the first five frames after stop -> play of `rotlock.rrclip` were `landscapeLeft` / `pose` (the old clip's orientation). The same commit passed 3/3 with `stage3.spec.ts` alone.
- docs/learnings.md 2026-11-29 (F407) describes one late frame of the old clip; the test waits for that since (`stopAndDrain`). Five frames in a row do not fit that cause.
- If it recurs: check which clip the capture status says is playing and whether the frame ids continue the old clip, before touching the test.

## 2026-11-25 Inlined constant expressions have no map entry of their own — 返済済 (SC1)
- Repaid 2026-12-24: the mapped range is the call itself, also inside constructors, other calls and arithmetic. The cause was not the writer's inlining: naga's GLSL frontend creates every built-in `Math` call with an undefined span. The writer now reports those calls and `crates/shader-compiler/src/call_spans.rs` locates them in the source from their arguments' spans.
- Remaining: a call whose arguments are all named constants or variables read by their declaration (`smoothstep(EDGE, EDGE, EDGE)`) gives no position and still maps to the enclosing expression, and so do built-ins that naga does not lower to a `Math` expression (e.g. `mod`, `dFdx`, `any`). A full fix is `Span::default()` -> `meta` in naga's `front/glsl/builtins.rs` (upstream, or a vendored naga).
- (Before) WebGPU-only errors in constant-evaluated calls (`smoothstep` with equal edges, `ldexp` overflow) underlined the enclosing `vec3(...)` instead of the call (T06), because the WGSL writer inlines constant expressions without a span entry.

## 2026-11-25 GPU device loss has no recovery — 返済済 (T410)
- Recovered without a restart since T410 (see architecture.md "Failure modes"): new device, graph rebound, Engine pipelines rebuilt from the last-good WGSL, particles re-seeded.
- Remaining: no recovery from an uncaptured validation-error storm (no loss occurs there).

## 2026-11-25 Monospace font not bundled
- Spec says the font is bundled; which font is still undecided (spec 未確定). Currently the system fallback `ui-monospace, 'SF Mono', Menlo, 'Hiragino Sans'` is used; drop a file per `apps/desktop/src/renderer/src/assets/fonts/README.md`.

## 2026-11-26 .rrclip index has no sessionId
- Playback detects a phone restart inside a clip only by an ARKit timestamp rewind or a > 1 s jump (S10). A restart whose clock stays within 1 s is not detected.
- Fix: add sessionId (or a session-change flag) to the index entry in a future RRCL version; keep v1 readable.

## 2026-11-26 Wi-Fi link is insecure and saturates (decision 0006)
- Opt-in Wi-Fi has no pairing/auth/encryption; control messages are unauthenticated; the Mac trusts any `_renderriff._tcp`. Textured scenes saturate Wi-Fi at about 80 Mbit/s (21-26 fps, 240-600 ms). Hardening + payload reduction steps are listed in docs/decisions/0006. Also: loopback is reachable by other apps on the phone (pairing closes it).

## 2026-11-26 Sender in-flight limit counts socket handoff, not TCP drain
- StreamServer's in-flight limit (2) releases when the frame is handed to NWConnection, not when it drains, so on a slow link frames pile up in the kernel/NW buffers (the Wi-Fi latency growth). Fix with send-completion-based credits / latest-wins (0006 step 5).

## 2026-11-26 Compact dense cells for the field boxes debug view
- The `boxes` debug view of the 3D grid field (T308) draws an instance per cell of the visible window and costs about 2 ms in a wide view. Accepted as default-off (T308 review).
- Fix: compact the dense cells first (stream-compact the cells above the threshold into an indirect instance list, one pass over the density) so the box draw is proportional to occupied cells, not the window.

## 2026-11-27 Per-pass timestamps over-count on Apple (S402)

- S402 measured per-pass timestamp sums 9-10x larger than the frame span (first pass begin -> last pass end) on Metal; a 30x16 bloom mip read 1.2 ms. The per-lane GPU ms in the VFX HUD and `docs/references/stage3-budget.md` are per-pass readings, so they may be inflated in the same way (not verified for compute passes).
- Fix: report a frame span (one begin/end pair around all passes) as the budget figure; keep per-pass values for relative comparison only. Stage-4 acceptance criteria use the span (draft v2, D402).

- stage3.spec T421 "no double simulation" alive check (open vs closed monitor, +-20-25 %) still flakes about 1 run in 5 (alive means 3.5k..5.2k for the same clip phases, even over two phase-aligned loops). Not sampling noise alone: look at whether opening the scene-monitor window stalls frames / drops fixed steps before widening anything. (F402, 2026-11-27)
- Colour params declare their space only by convention (linear); decision 0011 #9 asks for a declared space. Add a `space` field when the first non-linear colour param appears. (4a review, 2026-11-28)
- `packages/scene` (types, hierarchy, BehaviourRegistry/Runner) is not used by the host yet; 4b wires it (decision 0011 #21/#22 says types only; the package also holds behaviour helpers). (4a review, 2026-11-28)

- **UI layout save on quit relies on `pagehide`** (2026-11-28, V01) — 返済済 (MD1, 2026-12-24: main asks the editor for the pending save on `before-quit` and waits for the write, 1 s at most; `main/quit-hold.ts`, `main/editor-ask.ts`. A crash, a kill or an editor that hangs over that second still loses a change made within the 250 ms debounce): the renderer flushes the debounced layout save on pagehide; main does not request a final flush before quitting. A crash or a forced quit within 250 ms of a layout change loses that change. Fix: main asks the editor to flush (IPC with a short timeout) in `before-quit`.

## 2026-11-29 Deferred lighting first cut (T414)
- Velocity is camera motion only: scene meshes and VFX lanes keep no previous world matrix / position, so moving objects read zero object motion (fine until motion blur / TAA use it). Fix: previous instance matrices in `mesh-instances.ts` (+64 B per instance) and the lanes' previous positions.
- `surface()` reads 0 from `rrParam(i)`, `rrMidi(i)` and `rrAudio(i)`, and `resolution` / `time` are the game view's (one Frame buffer for both views); its params are the material file's (F4). Fix: pass the MIDI / audio inputs to the mesh pass, a Frame buffer per view.
- The ambient is a procedural sky-gradient cube (`createCubeMipAmbient`), not the scene's environment; diffuse + specular are not energy-compensated (decision 0011 addendum). Fix: an environment source (HDRI / capture) and SH + split-sum behind the same `AmbientProvider`.
- One loop over every light per lit pixel (no tiles / clusters) and no range on `light` components (point lights fall off with inverse square only). Fix when lights grow (decision 0011 #19).
- The M2 cube (`m2-cube`) stays forward-shaded and does not write the unlit id; correct only because it draws before every G-buffer writer.

## 2026-11-29 Directional shadow first cut (T415)
- One map fitted to the GAME camera; the scene view reads the same map, so far from the game camera it shows unshadowed surfaces. Fix: a per-view fit (a second map) or the CSM provider fitted per view.
- Only the first directional light with `castShadows` gets a shadow; point lights and further directional lights cast none. Fix: more maps in the provider (array texture) when a scene needs them.
- Caster bounds are known only for scene meshes; any lit VFX lane drawing (Voxels) forces the frustum fit with a fixed 4 r pull toward the light, so a caster farther toward the light than that is clipped. Fix: a GPU-side bounds reduction of the lit lanes, or a per-lane bound from the effect.
- The shadow map is provider-owned (not a graph resource): the debug tap and graph JSON do not show it. Fix: declare it as a global graph resource once resources can change size at run time.
- The m2-cube and other forward passes do not cast shadows (no `drawShadow`).

## 2026-11-29 SDF objects first cut (T416)
- Only the object-space mode exists; the screen-space full-screen march (4c log: "SDF in two modes") is a later task. Fix: a full-screen pass with the same template main and no proxy box (ray from the pixel, early-out from the same depth copy).
- The shadow pass marches every proxy fragment of the light camera (no early-out there: nothing nearer is known). A large SDF box costs the full march in the shadow map. Fix: a depth-only prepass of the meshes into the map first, then copy it for the SDF shadow draw.
- No per-object material params: `rrParam(i)` reads 0 and `resolution` is the game view's (one Frame buffer for both views), like `surface()`. Fix: per-object params in the record, a Frame buffer per view.
- Map files stay registered as editor functions once referenced in a session, and the engine keeps their slots (no unload when the last entity goes). Fix: drop slots unused for a while (and unregister when no tab shows them).
- The proxy box is clipped by the far plane like any mesh; an object whose box reaches beyond the far plane loses the back-face fragments there. Fix: draw front faces when the camera is outside, or clamp in the vertex stage.
- `validateWgsl` covers the SDF / mesh / G-buffer library WGSL only; the lighting / shadow / bloom / tonemap modules are assembled inside their builders. Fix: export their assembled WGSL (or a builder per module) and add them to `utility/library-wgsl.test.ts`.

## 2026-11-30 The Game view tab streams the output canvas at its own size (P404)
- (R413's "Game view tab has no preview" is resolved: P404 streams it over a third frame port per link.) The tab gets a snapshot of the output's game canvas as it is (the output window's size x dpr, letterboxed in the tab), not a render at the tab's size; a hidden 1280 x 800 output window at dpr 2 sends 2560 x 1600 bitmaps (zero-copy transfer, SC07). Fix if it costs: `createImageBitmap(canvas, {resizeWidth, resizeHeight})` to the tab size, or render the game view at the tab's aspect while the output window is hidden.
- The output window renders while hidden because it has `backgroundThrottling: false`; checked in background mode (e2e: 362 host frames in 3 s hidden at 120 Hz). Foreground mode (no Chromium occlusion switches there) is not checked by an agent: if the Game view tab freezes with the output window hidden on a real start, add `disable-renderer-backgrounding` / `disable-backgrounding-occluded-windows` in foreground too (`window-options.ts` `backgroundSwitches`).

## 2026-11-29 The free particles keep their spawn on the CPU (C403) — 返済済 (CS06)
- `FreeParticlesGpu.spawn` holds the seed uploaded at creation (32 MB for the default 1M particles) so `particles.reset` / Restart re-upload it in ~2 ms instead of seeding again (~27 ms, 3+ vsyncs at 120 Hz). If memory matters (a larger count, several systems), move the spawn to a GPU-side copy source buffer (0 CPU per reset, the same 32 MB in VRAM) or seed in a compute pass.
- Repaid by CS06 (2026-12-09): the re-upload measured 3.1-7.0 ms of output main thread (27 ms once under load, a dropped frame inside Restart). The spawn is now a GPU buffer (`particle spawn`, uploaded once) copied with `copyBufferToBuffer` on reset; no CPU copy is kept (32 MB less JS heap). Still open if memory matters: seed in a compute pass (drops the 32 MB of VRAM too).

## 2026-11-30 The e2e trash folder is left behind (PB02) — 返済済 (MD1, 2026-12-24)
- e2e builds replace `shell.trashItem` with a move into `rr-e2e-trash-*` under the OS temp folder; the folder is not removed when the app quits. Small: remove it on quit in e2e builds (`main/project-files-ipc.ts`).
- 2026-12-24 MD1: the process removes the folder it made itself on `will-quit`. A killed e2e app still leaves its folder, and folders from earlier runs are not cleaned up.

## 2026-12-01 e2e budgets that fail only while another GPU app renders (RF01)
- `restart.spec.ts` (both host-tick tests) and the other vsync-count specs (grade A7, frame-debugger D401, window-split) assert "no host tick interval spanning more than 2 vsync". With a second e2e running at the same time (another worktree, a second `playwright test`), the output app's ticks drop from 8.3 ms to 16.6 ms (2 vsync) most of the time and 24 ms (3 vsync) now and then: 2 of 5 restart runs failed, the other 3 passed with 14..21 two-vsync intervals. Heavy CPU load alone (12 busy loops, load ~50) did NOT reproduce it (max 9.4 ms, 3 of 3 passes), so the budget is GPU / compositor contention, not CPU.
- From CS01 (2026-12-09) `apps/desktop/e2e/run-check.sh` takes a machine-wide lock (`scripts/e2e-lock.sh`), so e2e runs from different worktrees queue one at a time; `RENDER_RIFF_E2E_LOCK=0` skips it. Direct `npx playwright test` is not covered.
- Lock limits (CSR01 review, left as is): a reused pid keeps a dead owner's lock "alive" until the 45 min timeout (the message gives the `rm -rf` step); `kill -0` on another user's pid reads as dead (TMPDIR is per user, so not expected); a SIGKILLed run-check.sh frees the lock without its trap and may leave Electron children. idle-frames.spike, measure.mjs, smoke-packaged and a direct `npm run test:e2e` take no lock.
- Left as is on purpose: the assert is a real frame budget. A full e2e run on a machine with no second renderer (233 passed, 0 failed, 10.7 min, 2026-12-01) passes all of them. Open: nothing in the app is at fault; if a failure shows with no second renderer running, look at what the app did during the interval (apply phases line), not at the threshold.
- 2026-12-04 (SV02a task check, load average 6-10, nothing else rendering by `ps`): window-split A11 (200 ms editor long task) failed once in the full e2e and passed 3/3 alone. Same category; no app change.
- Not individually reproduced (passed in the quiet full run, no isolation leak found by reading): scene-gizmos G401 / G402, frame-debugger D401, sdf T416, project-picker. They stay on the watch list; classify with `ps -axo command | grep user-data-dir=` first.
  - project-picker — 返済済 (M3R2, 2026-12-24). Cause: the test read the folder list once, right after the path field showed the folder, but the field shows it before the listing has loaded, so under load the list was still empty (`[]`). It now waits for the list.
- CS03 triage (2026-12-09, no other e2e / renderer of ours running, load average 6-7):
  - stage3-panel "Show ... stay expanded after a reload" — 返済済 (CS03 199bfd1). Reproduced 3 of 10 alone under CPU load (12 `yes` loops): after `editor.reload()` the editor came back in Production. Cause: main's `uiLayoutLoad` read `ui-layout.json` before the save the page flushed on pagehide had been written. The load now waits for the save queue; 30 of 30 passed under the same load.
  - hud "toggle a lane" — suspected cause fixed (CS03 e8a8023), not reproduced: the old build passed 10 of 10 under CPU load. The HUD dropped its own param writes on every 4 Hz `hud.tick`, so a tick the output sent before it handled a `param.set` showed the old value and the next key press stepped from it (5 x Shift+ArrowLeft from 1 could end at 0.6). Writes now stay until a tick carries them (`stage3/vfx/param-overlay.ts`). If it fails again: read which `expect` (line) failed; a throttle poll other than 0.5 / 0 points back here.
  - window-split A11 — still open. Alone: 1 failure in 30 runs (one 25 ms interval, 3 vsyncs, in the busy window); 2 more runs had one 2-vsync interval (17-18 ms), one 217 ms after an editor busy run started (just after it ended), one 178 ms before the next. No output long task in any of them. The test now logs, per slow interval, its offset from the nearest editor busy run, the output's long tasks and the Game / Scene tab stream counts (CS03 a7e8421). Next failure: if the slow interval sits at ~200-230 ms after a busy start (the editor resuming and acking / sending a burst), look at what the editor sends the output when it resumes; if it sits anywhere, it is display / compositor noise and the single-interval assert is the question (a decision, not a code change).
  - grade A7 — still open. Alone: 2 failures in 16 runs (one 33.4 ms, one 25.3 ms interval). The test now logs which apply each 2+ vsync interval falls in (kind, index, offset in the 300 ms window, apply phases; CS03). Of 4 slow intervals logged: the failing 25.3 ms one started 33 ms into a grade apply's window (that apply: 13 ms total, compile 7.4, pipeline 1.3: the first frames after the swap), the 2-vsync ones at 124-224 ms (well after their swap). Phases were normal in all. Next: if the over-interval keeps sitting right after the swap, suspect the first draw with the new pipeline (driver-side compile at first use) and try a warm-up draw before the swap; if not, same question as A11. The full task check at faa6675 failed A7 with 32.1 / 41.5 ms intervals 260-292 ms after a 10.6 ms apply, and A11's base window (no load) had a 32.7 ms one: proposal docs/decisions/0026 (not adopted).
    - 2026-12-19 A7I (after F1/F2 slice C; the handoff saw 1 failure in 3 alone at load ~6.5, no log kept): not reproduced. 13 runs alone at b8f0835, all passed with 0 over-2-vsync intervals inside or outside the applies (one 2-vsync interval in all 13): 3 at load ~4, 4 with 12 `yes` loops (load 10-90), 6 with a second render-riff instance (`dev-run.sh`) rendering. Output frame trace: tick max 4.8 ms, no stalls, no long frames; with the second instance the GPU median went 4.9 -> 7.6 ms and still no drop. The test code had no missing await (ticks sampler starts before the apply in the same page; one clock). One test bug fixed: an apply whose swap + 6 frames fell past its own 300 ms tick sample got the end Infinity, so every over-2-vsync interval of every LATER apply counted as inside it; the end is now the last tick of its own sample and such applies are logged (`applies past their tick sample`). If A7 fails again: read the `over 2 vsync` / `frame trace (CS06)` / `applies past their tick sample` lines of that run first (keep `apps/desktop/e2e/.reports/last-report.json`); a failure with a non-empty `past their tick sample` list was this bug's kind, otherwise note what else was rendering (GPU) at that time.
  - restart.spec — not reproduced: 4 x 2 tests alone, 0 over-2-vsync intervals (one run had three 2-vsync intervals in the stage-3-open test). Watch list.
  - stage3 T421 "no double simulation" — not reproduced: 3 of 3 alone, alive open / closed ratios 0.96-1.05 (limits 0.8 / 1.25). Watch list.
- CS05 (2026-12-09, decision 0026 option A): window-split A11, grade A7 and restart.spec (both host-tick tests) now fail only on an over-2-vsync interval that overlaps the measured action (A11: editor busy run + 50 ms; A7: apply to 6 frames after the swap; restart: click / key to 6 frames after the reset); the others are logged with their distance from the action. A failure of these three now means an interval inside the action: look at the action (apply phases, what the editor sent), not the threshold. Over-2-vsync intervals while the app does nothing (the output dropping frames when idle) are CS06's investigation, read from the `outside` log lines. frame-debugger D401 and the other vsync-count specs keep the whole-window assert.
- CS06 (2026-12-09, load average 6-22 on this Mac, nothing else of ours rendering): what the output process did in each dropped frame. Tools: the output frame trace (test hooks `timing.traceStart` / `traceStop`, `live/frame-trace.ts`; verdicts in `scripts/frame-trace.mjs`, logged by A7 / restart as `frame trace (CS06)`), the idle spike `apps/desktop/e2e/idle-frames.spike.ts`, and with `CS06_CDP_TRACE=1` a Chromium trace read by `node scripts/trace-window.mjs <file> <wallStart> <wallEnd> [minMs]` (prints each thread's events with wall and thread CPU time).
  - Idle (nothing applied, nothing sent): 5 over-2-vsync intervals in 3 x 60 s (1.67 / min, 2.3 per 10k intervals) and 3 in 7 x 15 s with the Chromium trace (1.7 / min). A7 with the trace: 3 in 12 runs (~146 s sampled, 1.2 / min), all outside the applies; the same verdict mix as idle. So the A7 drops after an apply are not caused by the apply (same rate and signatures with no apply); the 9 ms coincidence of CS05 does not repeat (80-172 ms after the apply start here).
  - Signatures, all seen both idle and in A7: (a) `main-thread` / `app-tick` (the main thread blocked 20-60 ms): the Chromium trace shows the thread NOT running — a 4 ms timer callback 11.0 ms wall / 0.1 ms CPU, the host tick 30.3 ms wall / 1.1 ms CPU, a V8 major-GC finalize 58.7 ms wall / 9.9 ms CPU (median major GC 1.3 ms). The process is descheduled by the OS (CPU contention; load average 6-22). (b) `gpu` (the frame before the gap finishes 40-140 ms after its submit; our median 4.5 ms): the GPU process main thread waits in `IOSurfaceImageBacking::WaitForCommandsToBeScheduled::Dawn` for 34-37 ms inside SwapBuffers (Metal has not scheduled the command buffer). Our per-frame GPU work does not change in idle, so this is the GPU / driver being busy elsewhere; it cannot be split further without Instruments (Metal System Trace).
  - Classified OS (CPU scheduling, GPU shared with the window server and other apps). The verdict names `app-tick` / `main-thread` say only that the main thread was blocked; app vs OS is decided by the thread CPU time in the Chromium trace (wall >> cpu = descheduled). Residual app part: a major GC can cost ~10 ms of CPU (one case); reducing allocations in the output's per-frame path is the lever if drops show with cpu ~ wall.
  - Restart (app, fixed): the drop inside the restart (58.6 ms in CS05; 23.3 ms reproduced here, 1 in 10 runs) was the output's `play.set` handler: 27.1 ms, of which the free particles' 32 MB spawn re-upload (C403) was 85-90% (3.1-7.0 ms normally). Fixed by a GPU-side spawn copy (C403 above). After (10 runs, load average 12-22): handler median 0.6 ms (before 4.3 ms in the first test), restart max 1.5 ms (before 26.8), ask -> reset 2-10 ms (before 1-29), no over-2-vsync interval inside or outside the restart (before 1 inside, 2 outside).
  - Production-like check (a person at the Mac; it takes the focus): `npm run build:e2e -w @render-riff/desktop`, then from `apps/desktop`: `IDLE_FRONT=1 IDLE_DISPLAY=<index, default last = external> IDLE_SECONDS=60 IDLE_ROUNDS=3 npx playwright test -c playwright.spike.config.ts e2e/idle-frames.spike.ts` with other apps as on show day. The output window goes full screen on that display and the app to the front; read the `[cs06] idle` lines (over 2 vsync per minute, verdicts). Compare with the background numbers above (1.7 / min); add `CS06_CDP_TRACE=1` with `IDLE_SECONDS=15` to see wall vs CPU of each drop. Not run by an agent (CLAUDECODE refuses it). Open: run it once on the show setup and write the rate here.

## 2026-12-01 Gizmo handle leads the drawn object by about one frame (RF02) — 返済済 (SV02)
- Repaid by SV02 (2026-12-05): the engine draws the gizmo and the object in the same Scene view frame (the output computes the parts in the helper pass's prepare with the frame's own camera and scene mirror, `host/scene-view-parts-output.ts`; the editor's 2D overlay was removed in SV02f). The boost note below (behaviour-driven actors at the divisor) is still open.
- After RF02 the Scene view renders every frame during an edit, so the object follows the gizmo within ~1.4 output vsyncs (11.5 ms at 120 Hz). The editor's overlay is still positioned from the doc, the picture is the output's last frame: at a fast drag they differ by that frame. Option (not done, wait for the user's look): position the handle from the pose the shown frame has (`SceneFrameCamera.docSeq` is already on every frame). Also open: boost covers `sceneDoc.ops` and `scene.input` only; a behaviour-driven actor still moves at the divisor.

## 2026-12-01 Editor panels during a drag (RF04)
- The Inspector's multi-column layout (`.rr-columns`, CSS columns) re-balances every section on any change: ~6 ms of layout per Inspector update at 1800 x 1100 CSS px (single column: 3.3 ms total). RF04 limits Inspector updates to 20 / s during a drag (`PANEL_DRAG_MS`), so a drag costs ~120 ms of editor main thread per second instead of saturating it. Fix if it shows elsewhere (a slider scrub, MIDI moving params): lay the columns out in JS (N flex columns, sections assigned once per resize) or memoise the sections so an edit touches only its row; `contain` on sections did not help (8.6-8.7 ms).
- Panels other than the Inspector still re-render whole on each (throttled) update: the Hierarchy rebuilds its rows, the Project panel recomputes `sceneFileRefs`; ~2 ms per update. Fix: memo by the entity / refs that changed.
- The Scene view's remaining latency is structural (render in the output process, transfer, show in the editor): ~14 / 18 ms OS event -> picture at 120 / 60 Hz output. Answered by SV01 (one engine, several views), not here.

## 2026-12-05 header.spec "status chips show text in both layouts" fails (found in the WS01 check) — 返済済 (HDR01)
- Fails run alone at ee98394, before WS01 (2026-12-05, `npm run test:e2e -w @render-riff/desktop -- header.spec.ts`), and in WS01's full task check: at the e2e window width (1280 px) the header already shortens the status chips, so `toHaveText` misses. It went unseen because the per-task `--since` runs select related e2e specs and no recent task touched the header. U09 / F411 reportedly also fail alone (WS01 report, not re-run by the orchestrator). WS01's layout tabs take more header width, so this has to be fixed in the header layout, not by widening the test window or loosening the expectation unless the user decides the chips may shorten at 1280 px. Task HDR01 (next after the SV02 look checks).

## 2026-12-05 SC04 move-gizmo e2e is intermittent — 返済済 (SC04i, 2026-12-19)
- Failed in `harness check --full` on 42f173b and once run alone, then passed 3 times alone (`npx playwright test e2e/scene-gizmo.spec.ts -g SC04`, load ~7). Error: `expect(received).not.toBe(expected)`. Next time it fails, keep the error-context and look at which step (pick / drag / snap / orbit) reads a stale value.
- 2026-12-19 SC04i: cause found. After Cmd+Z the editor scene is restored first and the Scene view gizmo handles follow later; the test read `gizmo(editor).handles` at once and pressed a stale position, so no drag started (`active` / `hover` stayed null, the `.not.toBe(at[0])` poll timed out). Slice C made the output busier and widened the window (alone: 1/5 pass at 00001a7, 5/5 at 56897e84). Fixed in the test only (`handlesAt()` waits for the restored copy and the X handle back at its start; `hover` awaited before presses), assertions unchanged: 5/5 alone. If SC04 fails again, first look at whether a new await is missing after an undo / redo.

## 2026-12-07 Scene view pixel e2e fail on this Mac, also at old commits
- In SA04b's check (2026-12-07) 12 e2e failed: api-bridge, design-ref x3, grade, helpers V401, scene-gizmo-engine SV02d, scene-gizmo SC04, scene-helpers-engine SV02h, scene-icons-engine SV02c, scene-scale-tool SV02g, sdf A5. The orchestrator re-ran the scene-view ones on 728b639 with no other GPU app open: 6 of 7 failed. `scene-icons-engine` also fails at 44ffac4 (the last commit whose `--full` passed, 2026-12-06): `toBeLessThan(2)` received 2.69. So the machine changed, not the code. An external 1x display was attached that day, but SA05's check at b22de8d (same day, display still attached) passed the whole e2e including these specs, so the display is not the cause; treat as transient GPU / load contention (RF01) and watch them in the next `--full`.

## 2026-12-07 sketch-files vitest times out under full-check load (fixed 2026-12-20)
- `apps/desktop/src/main/sketch-files.test.ts` "does not record lastKnown when the write fails (external change still reported)" timed out in `waitFor` (line 36) in SA04b's check and in the pre-push `--full` at 27860ca; 16/16 passed run alone (3 of 3). File-watch timing under load. Next time: look at the watcher's debounce vs the test's `waitFor` budget, do not raise the budget blindly.
- 2026-12-20: failed again in `--full` (3rd time). Fixed: the watcher can miss a write that lands right after it is armed, so the test writes the same external text again every 500 ms (5 s cap) until a change is reported. A recorded lastKnown would suppress every rewrite (`sketch-files.ts` returns when the text equals lastKnown), so the assertion is unchanged.

## 2026-12-07 api-reload e2e is intermittent
- `api-reload.spec.ts` "noEditor while the editor reloads; commands.run does not fall through; recovers" failed once in SA02's `--since` check at e497d29 (262 passed / 1 failed) and passed run alone (`RENDER_RIFF_BACKGROUND=1 npx playwright test e2e/api-reload.spec.ts`). SA02 touched only `packages/scene`. Next time it fails, keep the error-context and look at the reload timing.

## 2026-12-05 The Scene view state resends `selected` on viewport-only changes — 返済済 (SM01)
- scene-view-state-sender.ts sends the whole editor state (incl. the `selected` array) on every ResizeObserver tick. Small today; fix with the Scene Monitor removal task (user 2026-12-05).
- Repaid by SM01 (2026-12-05): `sceneView.state` carries `selected` only when it changed on the link; the output keeps the previous selection when it is absent (refused before a first full state).

## 2026-12-05 narrow.spec "narrow Production: labelled rail" is intermittent
- Failed once in GV01's task check (2bd80b4), passed when re-run alone. Next time: keep the error-context and compare with the header changes (HDR01) and the Game view toolbar.
- 2026-12-12: "overflow guard: 760 x 900 and 1440 x 900" (Production 760 x 900, drawer inspector) failed twice under load (TL09 task check; check after merging TL04 / TL09, load ~8, other e2e queued); passed alone (26 passed). Not caused by the timeline uniforms (no layout change).

## 2026-12-05 Game view toolbar labels may be cut off
- GV01's aspect menu sits in a narrow Select slot; long entries (e.g. "1920x1080") may truncate at small tab widths. Look-tuning item (0017).

## 2026-12-06 External API: a timed-out call is not cancelled (F7 review C3)

The window bridge (`src/host/window-bridge.ts` of the package `app-mcp-bridge`, decision 0047; a fix is a release of the package) rejects a request after its timeout, but the renderer still runs it when it gets to it (a blocked editor runs a late `scene.apply` / `commands.run`). A client that retries after `timeout` can apply twice. Fix needs a cancel message + idempotency keys; not worth it for the slice. Re-check first: clients should re-read state (`scene.get`) after a `timeout` before retrying.

## 2026-12-06 The vitest check fails inside `harness check` but passes alone (F7)
- In the full `harness check` (vitest runs right after / beside the 12-min e2e) the `vitest (>0 tests)` check failed twice on 2026-12-06 (after F7, and after the F7 trial fix); `npx vitest run` alone passed both times (3074, then 3075 tests). The check runs vitest with `--reporter=json` into a temp file and throws it away, so WHICH test failed is not known. On 37cb1e7 (R702 too) the failures were vitest worker start-up failures under load, not test assertions.
- Treat as known when `npx vitest run` alone passes. 2026-12-06: the check now prints `FAILED <test>` / `FAILED FILE <file>` lines from the JSON before deleting it; next time read those and look at that test.

## 2026-12-08 Packaged build: the output window's import of `rr-script:` is not verified — 返済済 (PK1, 2026-12-19)
- Paid 2026-12-19 (PK1): `scripts/smoke-packaged.sh` asserts `outputScript=ok`. In smoke mode the packaged app copies the bundled sample project to a temp folder, adds two built-in scripts (`main/smoke-output.ts`: one imports `render-riff` and a relative `./util`), serves them with the real loader (`installScripts`, no trust prompt) and opens the output window (background mode: off-screen, no focus) with `?smoke=script`; its renderer runs the real `loadScripts` (preload `scripts.begin`, `import()` over `rr-script:` under the page's CSP, the API shim) and reports one `[smoke-output]` line (`renderer/src/scripts/script-smoke.ts`). Timeout 20 s for this check (app smoke 45 s, script wait 60 s). Verified failing with `rr-script:` removed from the CSP.
- Still not covered by it: the shipped sample project has no `scripts/` (the smoke adds its own), the trust prompt / watchdog (SB05) and Play running a component on the engine in a packaged build (the smoke page loads no engine; e2e covers those unpackaged).
- `scripts/smoke-packaged.sh` checks only main's transform (`script=ok`); the smoke opens no window, and the e2e runs the unpackaged app. So no automated check imports a project script over `rr-script:` from the output window of a packaged build (docs/references/scripts-loading-spike.md "SB02: productised").
- Residual risk: the privileged-scheme registration combined with the packaged app's fuses / `asar` integrity (no fuses / integrity config today; the code path has no `app.isPackaged` branch).
- Check: a manual packaged run (open a project with `scripts/`, Play, see the component run and the Console show the generation line). Automating it needs a smoke mode that opens the output window.

## 2026-12-12 Timeline evaluation boxes fractional doubles across non-inlined calls (TL03)
- `evalBoundTimeline` creates no object / array / closure per frame, and curve values go through `evalCurveInto` (a typed-array store, not a returned double). V8 still boxes a fractional double (16 B HeapNumber) where it crosses a call it did not inline: the `T` argument, each track's clip-relative tick `r` passed to `evalCurveInto`, an easing's result (`EasingFn`, `clipEaseWeight`). Measured at the A0-6 scale: ~8 B per frame when inlined, ~400 B per frame when not (it depends on what ran before; `packages/timeline/src/eval.test.ts` bench bounds it at one boxed double per track + one per eased curve).
- Short-lived young-generation garbage (~24 KB/s at 60 fps). Fix only if a frame-time profile shows scavenges: pass ticks through a Float64Array and make easings write into one (`(s, out, i) => void`).

## 2026-12-12 `scene.apply` held-field refusal reads a cached held set (F2 final review)
- The refusal of a `set` on a timeline-held field (0028 §5, TL11) reads the editor's cached `script.overrides` `timeline` set. The output sends it after the frame that changed it, so the cache is one frame + IPC (tens of ms) stale.
- A wrong accept (just after Preview / Play starts) is harmless: the write lands in the authored layer and the timeline layer hides it (0028 §5). A wrong refuse (just after Stop / Preview off) rejects a legitimate edit once with `invalid` / `timeline-driven`; a retry after one frame succeeds.
- Fix only if it bites: make the `timeline.preview` / `timeline.play` / `stop` answers wait for the `script.overrides` event of the evaluating frame.

## 2026-12-12 First-frame activation deferral is set once per Play (F2 A2 review, concurrency)
- `runner.activationSettled` (packages/scene/src/runner.ts) turns true after the first evaluation unconditionally. If the timeline snapshot arrives after Play started, or an entity is added by `scene.apply` during Play, an entity the timeline keeps disabled still gets onEnable / start then onDisable once.
- Fix only if a script relies on it: defer per entity until the first evaluation that covers its binding (fix cost high: bind-time bookkeeping per entity).

## 2026-12-12 Every scene identity change rebinds every director (F2 A2 review, concurrency)
- `timeline-core.ts` rebinds all directors when the scene object changes (also Play-time P404 edits). Present since A1; with several directors the cost scales with their number. No correctness impact; revisit if the bind shows in the frame budget (0026).


## 2026-12-13 A refused timeline drag move logs once per changed frame
- 返済済 (2026-12-24, DB1): a drag writes one Console line per refusal reason (`use-lane-edit.ts`); the panel still shows the problem while the drag sits on a refused position.
`renderer/src/timeline/use-lane-edit.ts`: while a drag keeps landing on a refused position (the incremental check rejects it), the Console gets one line per changed frame, not one per drag. Harmless but noisy. Fix: remember the last refused reason per drag and log only when it changes. Found in the B1 final review follow-up (RB2).

## 2026-12-13 Main's crash guard cannot catch an ESM import-resolution failure of the bundle
`apps/desktop/src/main/crash-guard.ts` (X1-7) is main's first import and, in background mode, turns uncaught errors into stderr + exit 1 instead of Electron's native dialog. A failure to resolve the main bundle's own ESM imports happens before any code runs, so Electron's dialog can still appear on the user's screen in that case (the X1-4 incident). The cause that produced it is now refused by `check-package-deps.mjs` rule 5. Fix if it recurs from another cause: a small CJS entry as `package.json` `main` that installs the guard and then `import()`s the bundle.

## 2026-12-13 `lane.acceleration` has no default body in the catalogue (X1 review, RX2)
`packages/features/src/slots.ts` holds the default GLSL of `surface`, `sdf.map`, `grade`, `fullPass`; `lane.update` / `fieldUpdate` are in `lanes.ts` / `field.ts`. The free-particles `acceleration()` default exists only as `sketches/default/acceleration.glsl` on disk (`editor/functions/app-functions.ts`, `host/engine-service.ts`). Decision 0030 §5 X1-4 names only the four `DEFAULT_*_GLSL`, and the body is a user-editable project file, so copying it into the catalogue would create a second source that drifts. Fix when F6 needs a player-side default: move the text into the catalogue and have the sketch file and a test (`file == constant`) pin it.

## 2026-12-13 X1 ratchets: gaps left after the RX1 hardening
- Type aliases are not followed: an editor file importing `G` (types only) from a local file that declares `export type G = GraphCapture` (or wraps it in an object type) adds no C2 hit; only re-exports (`export ... from`, `export *`, `import ...; export { }`) are followed. Same for C4 through `src/shared`. Fix if it shows up: a type-edge walk that records the backend imports of every file reached only through type edges (expect C2 hits for the renderer types the protocol already carries).
- Non-literal dynamic imports (`import('@render-riff/' + name)`) are invisible to X1 and C7. Vite cannot bundle them either, so they fail at run time rather than leak; an eslint `no-restricted-syntax` rule on `ImportExpression[source.type!='Literal']` would refuse them up front.
- `crash-guard-boot` being main's first import (`apps/desktop/src/main/index.ts:1`) is not tested (review X1 L7); `packages/features/src/coverage.test.ts`'s slot check takes `SLOT_IDS` as its own input (L9; `function-slots.test.ts` is the real check). Both outside RX1's files.
- The baseline growth guard compares each commit with its parent from `_format` 2 on, so it needs the git history (a shallow clone skips the commits it cannot read).

## 2026-12-13 Timeline drag cost on the output sits at the 0.8 ms p95 line — 返済済 (CE-perf)
A record drag (TBR3b) and a lane key drag (TB3) at 50 tracks / 10 000 keys measure p95 0.76-0.83 ms on the output, against a 0.8 ms target. The record / edit path itself is ~0.1 ms; the rest is `timeline-core`'s rebind + evaluate on every applied op. Fix if a heavier timeline stutters during drags: rebind only the changed track (incremental bind) instead of the whole director.
- 2026-12-14 CE-perf: `rebindTimelineTracks` (`timeline-core.ts`) binds only the changed tracks when every track keeps its shape (else the full bind). Same loaded machine (load average ~20), output apply + frame per move: TB3 median 0.55-0.74 -> 0.08-0.14 ms, p95 1.33-2.69 -> 0.35-0.73 ms; TBR3b median 0.54-0.91 -> 0.09-0.12 ms, p95 1.36-3.05 -> 0.29-0.92 ms. The TB3 bench now fails above a 0.3 ms median.

## 2026-12-15 narrow.spec "narrow Production" and stage3.spec T421 fail intermittently — narrow 返済済 (TS11, 2026-12-19), T421 open
On the FX1 branch both failed together once at load 5-10 (narrow: `page.evaluate` "Cannot read properties of null (reading 'setAttribute')"; T421: a `toBeGreaterThan` on the Scene view's frame count), then passed twice in a row on the same commit and on stage4 without FX1 (37 passed). Re-check first: which element narrow's `page.evaluate` looks up before the panel has mounted (poll for it), and whether T421 counts frames of a view that may be starved by another process. Fix by waiting for the real condition; never loosen the frame count.
- 2026-12-15 TK2 narrow: cause was a single read: `document.querySelector('.cm-editor')!.setAttribute(...)` (and the same for `[data-slot="inspector"]` in the Inspector test) ran right after the resize / fill, before the node was mounted, so it got null. Both now wait with `expect(locator).toHaveCount(1)` first; the not-remounted mark check is unchanged. 3 runs of narrow.spec: 26 passed each, at load ~8-10.
- 2026-12-15 TK2 T421: left as found. Its Scene view frame-count read (`viewFrames['scene']` > 10) is already an `expect.poll` (default 5 s timeout, can run out when the view is starved); the other `toBeGreaterThan`s are rate ratios over a 3 s window (open.scene vs open.game), a pure frame-budget measurement that must not be loosened. Not reproduced in TK2; if it recurs, capture the printed `[stage3] T421 scene open {...}` line and the load average first.

Reopened 2026-12-15 (after TK2): the `--full` at 89a5149c failed narrow at the new `expect(.cm-editor).toHaveCount(1)` wait (the code editor did not mount within the timeout under full-suite load); alone right after: 26 passed. Next: find what delays the code editor mount after the resize in a long run (lazy CodeMirror load? the Code tab not active?) before raising any timeout.
- 2026-12-19 recurred: a full run at e5958863 (313 passed / 1 failed, 102 specs) failed narrow Production at the same `toHaveCount` wait; narrow.spec alone right after: 7 passed. Still open; same next step.
- 2026-12-19 TS11 paid (narrow): the 33 specs that run before narrow in a full run, plus narrow, failed every time; a dump at the failure showed the Code tab present but "Scene view" selected in its group (an earlier spec on the shared worker app left it in front), so `.cm-editor` was not mounted. The test now clicks the Code tab before waiting; the wait and the not-remounted check are unchanged. Same 34 specs after the fix: 92 passed. T421 stays open.

## 2026-12-14 timeline-panel "K adds a key and Cmd+Z undoes it" fails under machine load — 返済済 (TK1)
Failed in the CE6, CE3, RC1 and RC4 task checks at load averages ~12-28, and passed alone every time (20 passed). RC2 made the seek45 read after Cmd+Z an `expect.poll`; RC4 still saw "K adds a key" fail at load ~12, so another read in that test is not polled yet. Re-check first: which `expect` in the test is not a poll or does not wait for the key to reach the mirrored document. Fix: poll that read (same tolerance), never loosen the tolerance.
- 2026-12-15 TK1: cause was the setup, not K: `__renderRiffStage3.project()` returns null until the view has rendered its first frame (the last camera is set by the frame), and the spec read it once (`expect(at).not.toBeNull()`) right after toggling the view and applying the scene, and for the Scene view after `sceneOpen`; under load the first frame came later. Both reads now go through an `expect.poll` helper (`projected`). The K / Cmd+Z reads were already waiting on the mirrored document.

## 2026-12-14 A lane key drag renders the Timeline panel ~1.8 times per move — 返済済 (CE5b)
CE-perf measured it (`timeline/lane-drag-renders.bench.test.tsx`, jsdom): 74 panel commits in 40 moves; the drag's own state and the applied document each render the panel, and `TrackRows` (the track list) is not memoized, so it renders with each. The bench fails above 2 per move. Fix with CE5b (at most one apply per frame, decision 0033 §5): one commit per move, or memoize the track list so a key drag does not render it.
- 2026-12-14 CE5b: 1.00 per move for a Dope key drag and a Curves key drag (the bench asserts <= 1 for both). The echo was two panel effects that ran a state updater after every document change and returned the same state (selection pruning, the Curves shown-set refresh): an updater that bails out still renders once more. They now set state only on a change. `useLaneEdit` also applies a move inside `flushSync`, so the document (through `useSyncExternalStore`, a sync update) and the drag's selection / invalid mark (plain state set in a rAF callback) render together in the app too; jsdom under `act` flushes both together anyway, so the bench cannot show that part.

## 2026-12-13 The TBR2 frame-budget e2e fails when the machine itself is over budget (reworked in RR3, 2026-12-13)
RR3: the e2e now measures control and treatment as alternating pairs (up to 3, one passing pair is enough; thresholds and factors unchanged) and prints `os.loadavg()` and every pair on failure, so a load that moves between the two windows no longer fails a pass. Still open, by design: when EVERY control is over budget the test judges the treatment against the control (1.25x) rather than skipping; whether a machine over budget should skip is a human decision. Original note:
`timeline.spec.ts` "Edit Preview lays the gizmo on the shown pose ...; one selected entity stays inside the frame budget" failed in the B2a `--full` (6dc27b0b) with load average ~8.5: the nothing-selected control itself measured p95 17.3 ms at vsync 8.4 ms, so no window could pass. Run alone right after, it passed twice. Known failure under heavy machine load (another project's checks); not caused by a change when the control window is over budget too. Fix if it keeps recurring: report the control's own budget miss as "machine over budget" (decision needed: that changes what the test asserts).

## 2026-12-13 Record: inspector start on a stale stamp, unguarded echo
Within 1-3 frames after a timeline commit or a selection change the frame's stamp is stale (RR4 guard). The gizmo waits / refuses (TBR3b rule), but an inspector press then starts from the document (authored) value, not the held one: a scrub can jump and U4's changed-channel test compares against the wrong start. `echoLive` (`timeline/record-session.ts`) also reads `stampTickOf` without the guard. Fix if seen: give the inspector the gizmo's wait rule (or the last fresh held value as start) and pass the guard in `echoLive`.

## 2026-12-21 design-ref baselines can go stale without failing
- `apps/desktop/e2e/design-ref.spec.ts:21` `SHOT = { maxDiffPixelRatio: 0.002 }` lets a small change on a dark screen pass, so a baseline can keep an old look: `screen-details-mesh` still showed the pre-VectorField Transform after DG6 (found by a before/after capture, regenerated in R5 with 12 more drifted baselines).
- `--update-snapshots` does not rewrite a baseline that is within tolerance: delete the png and run the spec twice to regenerate it.
- Fix options: a per-screen pixel count limit instead of a ratio, or a lower ratio for the small `screen-details-*` frames.

## 2026-12-21 x1-boundary baseline test times out under machine load
- 返済済 (2026-12-24, DB1): the three tests of `x1-boundary.test.ts` that scan the tree or the git history have a 30 s timeout of their own (no scan is shared: H1 walks a patched tree). The `record.test.ts` bench line below is not covered.
- `apps/desktop/src/renderer/src/host/x1-boundary.test.ts` "the tree matches the generated baseline" scans the tree and takes about 6 s at load average 30-40 (12 cores), over vitest's 5 s default, so `harness check` classifies it as caused by whatever task runs then (LS2a, T419b, 2026-12-21). On stage4 alone it failed the same way; with `--testTimeout=30000` all 27 pass.
- If it recurs: rerun that file alone with `--testTimeout=30000` before blaming the change. Fix option: give that test its own timeout (e.g. 30 s) or cache the scan.
- Same day, same load: `apps/desktop/src/renderer/src/timeline/record.test.ts` TBR1 bench measured 1.30 ms against its 1 ms limit (passes alone).

## 2026-12-21 dynamic resolution counts the Scene view's GPU time
- The controller's input is the graph's whole-frame GPU span (`packages/render-graph/src/graph.ts:1053` `frameSpanMs`), which includes the Scene view's passes, so a heavy Scene view lowers the Game view / output window scale (T419 review finding 4, .harness/state/reports/t419-review.md). Deferred by the user (2026-12-21): fixing it needs per-view GPU time.
- Fix option: per-view timestamp spans in the graph timers, and feed the Game view / output window span only.

## 2026-12-22 measure-budget rows c / m / o cannot open the Scene monitor
- `scripts/measure-budget.mjs` rows c, m and o click a `monitor-scene` toolbar button that the toolbar no longer has, so they do not measure what they claim (found by F3-7; pre-existing). Fix: open the monitor through its command (`commands.run`) or the current control, and fail the row loudly when the control is missing.

## 2026-12-22 Cost of the always-on compute GPU timestamps not measured
- F3 / E2EFIX time every compute phase with timestampWrites every frame, panel open or not. F3R tried measure-budget row a with and without the timers (5 pairs) but the machine load was 16-87, so the result is noise (`docs/plans/active/f3-render-graph-view.md` perf section has the steps). Re-measure on a quiet machine (load < 4) with a temporary no-timer build; if the cost shows, time compute only while the Render Graph panel or graph.get asks.

## 2026-12-22 vfx-lane-swap.spec: quad 4096 edit-to-swap asserted on a single run
- 返済済 (VXR, 2026-12-24): the edit-to-swap limits of the quad lanes (60 / 200 ms) and the main-thread limit (2 ms) are judged on the median of 3 runs, as the lit limit was; every run is printed. The limits did not change, and the frame-gap check is still per run.
- The 60 ms limit (G1a) is checked per run; under load 10 one G1b run measured 60.3 ms. The lit (300 ms) case already asserts the median of 3. Assert the quad limits on the median too (next VFX task that touches the spec).
- 2026-12-24: failed in the check after VX1c (67.9 ms at load ~25). Not a regression of the value table: the spec alternated 5 times each between f50f5d0f (before VX3a) and stage4 (77f59f37) at load 25-49 gave a quad 4096 median of 50.3 ms before and 25.6 ms after, with both sides over 60 ms once (67.6 / 105.5); the 1M, trails and lit medians were not slower after either. The main-thread limit (2 ms) is a single-run maximum with the same weakness: 2.9 ms once on the old code.

## 2026-12-22 Old projects' vfx-<lane>/update.glsl is not migrated (G2a-2)
- Since G2a, lane updates are module files (`vfx/<name>.glsl`, editor function `vfxModule.<name>`). A project that still has `vfx-<lane>/update.glsl` only gets a Console warning; its custom update no longer runs. The sample project was migrated by hand. Add an automatic migration (move the body into a module file named in the effect's first update module) if a real project needs it.

## 2026-12-22 G2c frame time compared only under load (open: G2c acceptance)
- Open item: the G2c acceptance "1M particles within +5% of the old free-particles frame time" is NOT proven (plan `docs/plans/active/f4-node-graph.md` G2c row; G-R2 marked everything else done). free-particles moved to an ordinary effect lane (G2c). measure-budget row s (stage-1 view, 1M) frame span medians of 3: before 7.00 ms, after 6.20 ms, but at load 5.7-9.3 the runs spread 4.5-7.7 ms, so the +5% limit is not proven. Re-run `node scripts/measure-budget.mjs --rows s,e` at the G2c start commit and after it on a quiet machine (load < 4).

## Web player export and VFX preview: small gaps (2026-12-22)

- 返済済 (MD1, 2026-12-24: main asks the editor page for the table right before the write, `export.shadersNow` in `shared/editor-ask.ts`, and a moved table stops the export as in the API path. Both paths compare the table's keys only: an edit that changes no shader is not detected) 2026-12-22 Export from the menu: after the confirm dialog the editor gathers again and main reads the files, so an edit in that short gap can make `shaders.json` (from the gathered table) disagree with the GLSL files read later. `export.json` hashes always match the written bytes (read-once, F6-R2). The API path re-checks the shader table revision right before writing; the menu path cannot, because main has no request channel to the editor outside the external API. Close it by adding an IPC request for the table revision (`apps/desktop/src/main/export/export-host.ts`).

- 2026-12-22 VFX drag preview: if another client (AI or a second window) applies the same param while a drag is running, Esc restores the value captured when the drag started, not the other client's value (G-R1 keeps previews per client and per param; the cross-client case is left). Fix in `apps/desktop/src/renderer/src/host/engine-service/vfx-preview.ts` by dropping the kept value when an apply from another client writes that param.
  返済済 (2026-12-24, DB1): fixed by VI1c (a6a72707), no code change in DB1. The apply resets the param's default, and `endVfxPreview` then restores the new default; DB1 added the cross-client regression test (`vfx-preview.test.ts`, fails without that rule). Not covered: a write that resets the live value but leaves the default as it was at drag start (changed and changed back, or an override equal to the file's value) still restores the value from before the drag, which differs only when that value was not the default (MIDI-moved).

## 2026-12-23 Free particles as lanes: frame cost before / after FU3 (measured; one open question)
- `npm run measure:budget -- --rows a,e --seconds 30 --no-doc --no-build`, 1080p, 82a622a6 and 728954ef alternating, twice each, 1-min load 3.7-6.6 (above the wished 4, but the two runs of each side agree within 3%). Row e = pointcloud + voxels + trails + the free particles (1M, Throttle 1), stage 3 open.
  - Row e before: 73.7 / 75.6 fps, interval p95 26.6 / 26.0 ms, frame span median 64.0 / 63.0 ms. After: 103.9 / 104.5 fps, p95 16.8 / 16.8 ms, span median 44.9 / 44.5 ms. The likely reason is that the Engine no longer draws the same 1M particles for the stage-1 view (not isolated).
  - Row a (no free particles): 119-120 fps on both sides, span median 6.5 / 6.5 -> 6.0 / 5.4 ms.
- Open: in row a the GPU time stamps went up after FU3 (post chain 0.39 -> 0.79 / 0.92 ms, lanes' compute 0.13 -> 0.26 / 0.22 ms) while the frame span went down and row e did not change (0.459 ms on both sides). A lower GPU clock at the lighter load would explain it; not verified. Limit: GPU busy p95 1.21 ms of 4.15 ms.
- The default scene with the free particles alone has no row, and two free-particles entities were not measured.

## 2026-12-23 The Inspector does not say that a module reads world space
- A lane's Transform moves the drawn particles, but modules that read the world (spawn from the capture, `SplatDensity`, `AvoidDensity`) keep working at the unmoved place, so a moved entity separates from the person / field. Only the CHANGELOG says so. Add one line in the Inspector's Particles section when the effect has such a module and the Transform is not the identity.

## 2026-12-23 vfx-two-colours.spec.ts: the name no longer matches the content
- Rename it after what it tests now, together with its entries in `apps/desktop/e2e/areas.json`.

## 2026-12-23 sdf.spec "T416 A5" early-out gain below its limit once
- `apps/desktop/e2e/sdf.spec.ts` "T416 A5": the early-out gain was 4.33 (limit 5) once in the full run of f020b2c on 2026-12-23 at load about 25; it passed alone at load 20. The test compares GPU pass times. The cause was not established.
- Again on 2026-12-24 in the full run of f60714c5 (load about 15 to 25, two other sessions working): gain 3.41 and 1.61 in the two rounds, because the early-out ON side was slow (4.1 and 7.5 ms; off 13.8 and 12.1). It passed alone right after. Next time: first compare the ON value with a run alone.

## 2026-12-23 Saving Look / Modules / Rename drops unknown keys of project.json — 返済済 (MD1, 2026-12-24)
- `main/project-look.ts`, `main/project-modules.ts` and the Rename write in `main/project-function-files.ts` write the parsed project back through `serializeProjectFile`, so a key outside `settings` that this build does not know is lost. The MIDI targets write keeps them (`updateProjectSettings`, VM1). Fix: move the three writes to a raw-preserving update like it.
- 2026-12-24 MD1: the three writes go through `updateProjectSettings`; `main/project-unknown-keys.test.ts` covers the envelope, `project` and `settings`.

## 2026-12-23 VFX lane sync runs for the whole scene every frame while a script or the timeline writes it (FR1)
- The gate is the scene's revision (`followScene`, `apps/desktop/src/renderer/src/stage3/stage3-runtime.ts`), and a script or timeline that writes any field raises it every frame: then the instance scan (`sceneVfxInstances`) and the world matrices of ALL entities of both layers (`laneWorldMatrices`, `stage3/vfx/lane-transforms.ts`) are computed again, so the cost grows with the entity count, not the lane count. Not measured. If it shows with some hundreds of entities: compute the matrices of the lane entities and their parents only.

## 2026-12-23 A free-particles lane holds its ~92 MB pool also at Throttle 0 (FR1)
- Every enabled `free-particles` entity allocates its 1M pool when the view attaches or the entity is added (`attachLaneVfxLayer`, `packages/vfx/src/vfx-layer.ts`), whatever its Throttle, and the Engine's resting stage-1 pool stays too: ten entities at Throttle 0 are about 1 GB. No cap, and a failed allocation is not handled (its behaviour is not verified). Fix option: create the lane's GPU state on its first wake (needs the async pipeline path, or that frame waits for the compile), or warn above a count.

## 2026-12-24 `{expr}` params and other module files do not build in the `freeParticles` effect itself (found in VX1b) — 返済済 (VX1c)
- An apply on `vfx/freeParticles.vfx.json` that has an `{expr}` param passes the check and is written, then its rebuild fails with "the expression is not compiled" and the output keeps the previous version. `rebuildActiveFreeEffect(def)` (`stage3/vfx/vfx-docs-boot.ts`) drops the compiled `modules`, and the lanes get only the acceleration module (`freeModulesOf`, `host/free-particles-source.ts`). A copy of the effect (`vfx.create {from: "freeParticles"}`) is an ordinary effect and works. Fix: pass the document's `modules` through `rebuildFreeEffect` and merge them in `resolveFreeEffect` and `FreeLaneRun`, also at start (`loadProjectFreeEffect`) and in the player.

## 2026-12-24 Two quick edits of a VFX module without `params` lose the second one (found in VX1b) — 返済済 (VX3b2)
- The first param write of a module that has no `params` object is `test` (absent) + `set params`. A second edit made before the panel refetched is built on the same copy, so its `test` fails and it is refused (`setParams`, `renderer/src/vfx-stack/model.ts`). Seen in an e2e that typed an expression right after switching the mode. Fix: build the ops when the job is sent, not when it is queued (`store.ts` `enqueue`).
- 返済 (VX3b2, 2026-12-24): `store.ts` `runJob` makes the ops for the document as it is after the edits before (`model.ts` `remakeStackEdit`), for every op of the panel.

## 2026-12-24 vfx-stack-ui.spec "VX1b": one VFX lane build too many during a number drag, seen once (VXF)
- Seen 1 time in 5 runs on stage4 (`expect(await revision()).toBe(built)`: 12 expected, 13 received). Not reproduced: 18 more runs passed (16 of them with midi-targets, vfx-inspector-overrides and vfx-api, load 6-60). 17 kept a log of every lane build, `vfx.call` and watcher report, 11 also of the drag ends: none has a build, an edit, a watcher report or a lost drag between `built` and the assertion. 12 is exactly the test's 12 edits, so the 13th was a real extra build, not a late one.
- Possible cause, not proven: vernia-ui ends a drag as `lost` on a window blur / lost pointer capture, and the kit's `NumberField` then keeps the value (`onDragLost ?? onDragEnd`, intended), which is one `vfx.apply`. A synthetic `blur` during the drag gives exactly the symptom (13, every earlier assertion passes). What would send it in an e2e run is unknown: `BrowserWindow.blur()` on the unfocused background window sends none.
- Next time: the spec now checks the undo label before the revision and prints it. `Set gain.value` = a lost drag (then keep focus changes out of the spec); `Changed outside the app` = the sketch watcher reported an own write (`main/sketch-files.ts`); only the revision differs = a rebuild without an edit (`recheckModuleUsers` / an equal text in `vfxFileChanged`, `stage3/vfx/vfx-docs.ts`, or the value table's probe).

## 2026-12-24 A rename in the Project panel does not go through the write queue of the sketch files (G5R, review C11)
- `main/project-files.ts` `renameUnguarded` and `main/project-files-rename.ts` `commitSceneRewrites` rename and rewrite files with `fs` directly, while an API or editor save goes through `main/sketch-files.ts` `enqueueWrite`. A save that lands in the few milliseconds between the rename's read and its write can create the old file again, or be lost under the rename's own text. Found by reading, not seen.
- Affects every folder whose files the app also writes: `post/`, `materials/`, `vfx/`, `scenes/`.
- To repay: run the whole rename (check, rename, rewrites) inside that queue, with a test that saves from inside the rename.
- Repaid 2026-12-24 (RQ1): the sketch, scene and timeline saves and the Project panel's Rename / Delete share one gate (`main/write-gate.ts`). A Rename waits for the saves under way and holds new ones until it ended (every path, because the files it rewrites are only known once it has read them); a Delete holds only the paths it deletes. Choice: a save that waited FOLLOWS the rename, as open documents do (F4R): it goes to the new name, and the references in its text are changed as the rename changes them on disk (`main/rename-queued.ts`). It is refused with an error when the new name is not one the app saves, when the renamed file took its name, or when its file went to the trash. Tests: `main/project-files-saves.test.ts` (11 failed before the fix).
- Repaid 2026-12-25 (SV1): a save the window sends after the rename ended but before it handled the answer goes to the new name too, when it comes within 5 s (`LATE_SAVE_MS`) and no file has the old name (`main/write-gate.ts`; sketch, scene and timeline saves).
- Still not covered: such a save more than 5 s after the rename; another program that writes a scene or an effect file between the rename's read and its write (only the documents of `post/` and `materials/` are compared before the write).
