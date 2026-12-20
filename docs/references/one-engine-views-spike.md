# One engine, several views (spike SV01)

Facts for decision 0014 Q142 ("one engine, several contexts": the Scene view rendered on the editor side by the same engine as the output, the gizmo drawn by the engine in the same frame) and draft decision 0018. Measured 2026-12-01 on branch `takumifukasawa/sv01-one-engine`.

- Setup: Electron 45.5 (bundled Chromium), Apple Silicon Mac, one built-in 120 Hz display (DPR 2), background mode (`RENDER_RIFF_BACKGROUND=1`, LSUIElement copy, off-screen windows per T318). Other agents ran on the machine: the 1-min load average is given per run (4.5-12); no other render-riff app ran during any measurement (checked before each run).
- Code (dev-only, flag-gated, spike quality; no product code path changes):
  - renderer: `apps/desktop/src/renderer/src/spike/sv01.ts` (both windows), `sv01-core.ts` (workload + frame loop), `sv01-worker.ts` (layout B). `VITE_SPIKE_ONEENGINE=1` replaces the app in both windows (`renderer/src/main.tsx`).
  - main: `apps/desktop/src/main/spike-one-engine.ts`. `RENDER_RIFF_SPIKE_ONEENGINE=1`, unpackaged only. It lets the editor window `window.open` one same-origin child (off-screen options, `backgroundThrottling: false`) and exposes `globalThis.__sv01Main` (state, capturePage, reload / crash the editor, run code in the editor).
  - driver: `apps/desktop/e2e/spike-one-engine.spike.ts` (`playwright.spike.config.ts`; `*.spike.ts` is not part of the harness e2e check).
- Re-run:

  ```sh
  cd apps/desktop
  VITE_SPIKE_ONEENGINE=1 npx electron-vite build --mode e2e --outDir out/spike-sv01
  RENDER_RIFF_BACKGROUND=1 npx playwright test -c playwright.spike.config.ts spike-one-engine
  ```

  Every result is a `[SV01] <name> <json>` line. `SV01_ROWS=T,A,B` picks layouts (one app launch per layout), `SV01_LIFECYCLE_ONLY=1` skips the frame rows.

## Layouts

| | Engine (device, simulation, frame loop) | Output canvas | Scene-view canvas |
|---|---|---|---|
| **T** (today, SC07 / SC08) | the output window's renderer (own process) | in the output window | rendered there on an `OffscreenCanvas`, `transferToImageBitmap` posted with a transfer list on a port (max 2 in flight, editor acks), drawn by the editor into a `bitmaprenderer` canvas |
| **A** | the editor's main thread | in a same-origin `window.open('', name)` child of the editor (same process, S401 §1); the child's rAF drives the frame | a canvas in the editor page, same device |
| **B** | a dedicated module worker of the editor page | the child window's canvas, `transferControlToOffscreen()` and posted to the worker | the editor's canvas, `transferControlToOffscreen()` |

Workload per frame (all layouts identical): a compute pass over 1M vec4 x 24 trig iterations (a stand-in for VFX lanes, GPU about 1.5-2 ms), then one full-screen draw per view (8 sin terms per pixel). The game view draws the object; the scene view draws it from another camera with a grid, a selection outline and X / Y gizmo arrows **in the same pass** (the engine draws the gizmo). One submit per frame. Output 1920x1080 (and 3840x2160), scene view 960x540.

Measurement (5 s per row, 1 s settle): the real (CDP) mouse moves over the scene-view canvas every ~8 ms during every row.
- output interval: rAF timestamps of the frames that drew the game view; "2 vsync" = (1.5, 2.5] x 8.33 ms, "over 2" = > 2.5 x (scripts/vsync.mjs).
- latency A / B: `pointermove` `timeStamp` -> the `submit` of the first frame that drew it ("lat"); and -> `onSubmittedWorkDone` ("done").
- latency T: event -> the editor drew the received bitmap ("lat", like SC08's path); "done" = the output's GPU done.
- Everything is then composited at the next vsync in all layouts (+ up to one frame, not included).
- Editor loads (on the editor's main thread):
  - typing: a CodeMirror 6 view (3000 GLSL-like lines, line numbers, highlighting), one transaction + `coordsAtPos` per character, 30 chars/s, in bursts of 1.5 s (each keystroke task 1.6-1.8 ms);
  - react: a `flushSync` re-render of 3000 rows + layout every 16 ms, in bursts of 1 s (each commit 6-8 ms);
  - longtask: a 50 ms busy loop every 100 ms.

## Results

Two full runs; run 2 (load 4.5-11) shown, run 1 (load 7-12) where it differs. Columns: output fps, output interval p50 / p95 / max (ms), 2-vsync / over-2 intervals, CPU encode ms (p50), GPU submit -> done (p50 / p95), input -> drawn lat p50 / p95 / max (ms).

| Row | fps | interval | 2v / >2v | GPU | lat |
|---|---|---|---|---|---|
| T idle | 120 | 8.3 / 9.0 / 9.4 | 0 / 0 | 3.9 / 4.3 | 14.9 / 16.0 / 16.5 |
| T typing | 120 | 8.3 / 9.2 / 9.4 | 0 / 0 | 3.8 / 4.5 | 14.8 / 16.4 / 29.1 |
| T react | 120 | 8.3 / 9.2 / 9.4 | 0 / 0 | 3.8 / 4.2 | 13.2 / 20.8 / 23.7 (run 1: 14.1 / 23.9 / 42.6) |
| T longtask | 120 | 8.3 / 9.1 / 9.4 | 0 / 0 | 2.3 / 4.0 | 16.0 / 58.4 / 64.1 |
| A idle | 120 | 8.3 / 9.2 / 9.5 | 0 / 0 | 1.7 / 4.1 | 14.5 / 15.7 / 16.9 (run 1: 6.4 / 7.6 / 8.8) |
| A typing | 120 | 8.3 / 9.0 / 9.4 | 0 / 0 | 2.2 / 4.0 | 6.5 / 7.9 / 9.1 (run 1: 14.0 / 15.4 / 19.1) |
| A react | 120 | 8.3 / 9.1 / 9.4 | 0 / 0 | 1.5 / 6.9 | 6.5 / 7.8 / 13.5 |
| **A longtask** | **80** | 8.3 / **41.7 / 45.9** | 0 / **50** | 1.6 / 3.5 | 16.2 / 62.0 / 63.5 |
| B idle | 120 | 8.3 / 9.1 / 9.4 | 0 / 0 | 1.7 / 3.1 | 14.0 / 14.8 / 16.2 |
| B typing | 120 | 8.3 / 9.2 / 9.4 | 0 / 0 | 1.7 / 3.4 | 14.0 / 15.0 / 16.1 |
| B react | 120 | 8.3 / 9.1 / 9.4 | 0 / 0 | 1.8 / 3.2 | 12.4 / 14.5 / 18.1 |
| **B longtask** | **120** | 8.3 / 9.2 / 9.4 | 0 / **0** | 1.7 / 2.6 | 14.1 / 47.8 / 55.1 |
| A idle, encode 4 ms after the tick | 120 | 8.3 / 9.2 / 9.4 | 0 / 0 | 1.9 / 3.1 | 11.4 / 12.5 / 13.4 |
| B idle, encode 4 ms after the tick | 120 | 8.3 / 9.1 / 10.5 | 0 / 0 | 1.5 / 3.5 | 9.9 / 11.3 / 12.9 |
| B react, encode 4 ms after the tick | 120 | 8.3 / 9.2 / 9.5 | 0 / 0 | 1.5 / 2.8 | 9.6 / 14.2 / 19.5 |
| B longtask, encode 4 ms after the tick | 120 | 8.3 / 9.1 / 9.4 | 0 / 0 | 1.4 / 2.7 | 10.2 / 59.2 / 61.3 |

Second view (scene view off vs on, idle, GPU submit -> done p50 / p95): T 3.6 / 3.9 -> 3.9 / 4.3; A 1.8 / 3.7 -> 1.7 / 4.1; B 1.6 / 1.8 -> 1.7 / 3.1. CPU encode stays 0.1 ms in every layout. The second view costs its own draw only (here a 960x540 full-screen pass); the simulation runs once. This agrees with S401 §1 ("the second canvas is almost free").

60 Hz pacing (render every 2nd tick, like the TimeSkipper at divisor 2, under the React load): T 60.1 fps, 0 / 1 over 2 vsync (run 1: 1); B 60.0 fps, 1 (run 1: 0); A 60.1 fps, 1 (**run 1: 57.3 fps, 21 over 2 vsync, interval p95 25.1 ms**). A 7 ms React commit plus a frame every 16.7 ms on one thread sometimes misses the tick in A. B and T do not. Latency at 60 Hz: B 13.9 / 22.3, A 19.4 / 23.4, T 15.9 / 23.7.

DPR 2 large output (3840x2160 output canvas): every layout stays at 120 fps with 0 over 2 vsync, idle and under React (A run 2: one 2-vsync interval under React). GPU submit -> done p50 / p95: T 3.3 / 7.5, A 2.4 / 6.0, B 2.9 / 4.9. Latency is unchanged (B 15.0 / 16.0, run 1 19.5 / 20.4; A 14.0 / 15.5; T 14.9 / 16.2).

Reading the numbers:
- **The output under editor main-thread load:** A drops output frames as soon as the editor has a long task (80 fps, 50 intervals of 42-46 ms in 5 s), and sometimes at 60 Hz pacing with React commits. B and T keep the output at 120 fps with 0 intervals over 2 vsync under every load, including 50 ms long tasks. Moving the engine to a worker removes the editor's main thread from the output's critical path, which is the property decision 0011 #2 chose the separate process for.
- **Input -> drawn:**
  - A is bimodal across runs (p50 6.4-6.5 or 14.0-14.5 ms). Whether the `pointermove` task runs before or after the child window's rAF in the same vsync decides 0 or 1 frame of waiting.
  - B is always 1 frame (12.4-14.1 ms p50). The event arrives on the main thread at the start of the frame, and the `postMessage` reaches the worker after the worker's rAF has already encoded that frame.
  - T is 13-16 ms p50, with a longer tail under editor load (React p95 21-24, max 24-43; typing max 29). The editor's main thread must also draw the received bitmap.
- **Encoding 4 ms after the tick:** lets the input posted at the tick make the frame. B then reaches 9.6-10.2 ms p50 (about 1.2 vsync), A 10-11.4 ms. The cost is 4 ms less GPU slack before the vsync, and the right delay depends on the frame's GPU time. A tunable, not a fixed constant.
- **The scene view and the gizmo:** in A / B they are drawn in the same pass. Their latency is the object's latency: they cannot disagree. Today (RF03) the gizmo is drawn by the editor over the streamed frame from the frame's `docSeq`, so it also matches. Both trail the mouse by about 1.4 vsync in the real app (12.0 / 13.7 ms p50 / p90, 0014 RF03 addendum).
- **What none of the layouts fix:** an editor long task delays the input itself in every layout (lat p95 48-64 ms under the 50 ms long task). Pointer events are dispatched on the editor's main thread.

Cross-check with the real app: T's synthetic input -> drawn (14-16 ms p50) is close to the real app's op -> drawn after RF03 (12.0 ms p50, measured from the op batch, not from the event). The spike's path is shorter (no scene document, no React), so its absolute numbers are a lower bound for the app.

## Lifecycle (both runs agree)

| Event | T (today) | A | B |
|---|---|---|---|
| Output window closed and reopened (editor keeps running) | - | the reopened child's first frame 12-22 ms after `window.open` | 17-24 ms (the worker keeps the device; the new canvas is transferred) |
| **Editor reload** (Cmd+R) | output unaffected (4 s across the reload: 120 fps, 0 over 2 vsync); the scene stream is back 105 ms after the editor asked again | **the child window survives** (same window, same pid). It keeps showing **the last frame, frozen** (capturePage at 50 / 300 / 1000 ms: identical). The reloaded editor **re-adopts it by name** (`window.open('', name)` returns the existing window, no new BrowserWindow; `childReused: true`). It renders again 5 ms after its setup starts (device + pipelines, cached). | same as A: last frame frozen, re-adopted, a new worker renders again 5-7 ms after its setup starts |
| **Editor renderer crash** (`forcefullyCrashRenderer`) | output unaffected (0 over 2 vsync); scene stream back 105 ms after the reloaded editor asked | **the child dies with it** (`render-process-gone` for both: same process). capturePage of the child returns an empty image from 50 ms on, so what the audience sees could not be captured (not checked by eye). The app's crash handler reloads the editor; the dead child is **not** re-adopted: `window.open` makes a **new** window (created count 2 -> 3), and the crashed one stays open. | same as A |

The "frozen" interval of a reload is the editor's unload + boot + engine setup. In the spike that is about 1.1-1.2 s from the reload call to the first new frame. The page itself is ready 0.26-0.30 s after navigation starts; the rest was the driver's polling. In the real app the editor's boot (React, dockview, CodeMirror, scene load) and the engine's boot (last-good shaders, pipelines) both lie on that path.

## Platform facts

- **WebGPU in a dedicated worker works** in Electron 45.5. `navigator.gpu`, `requestAdapter` and `requestDevice` are present, and so is `requestAnimationFrame` in the worker. The worker's rAF ticks at the display rate (120 Hz, same vsync as the windows).
- **A canvas created in the child window's document can be transferred to the opener's worker.** It is created by the editor with `child.document.createElement('canvas')`, then `transferControlToOffscreen()` is called and the OffscreenCanvas is posted with a transfer list. No error; the child window shows the frames (capturePage non-black, the same picture as A). The same works again after the child is closed and reopened, and after an editor reload (new canvas, new worker).
- A module worker loads from the `file://` page under the app's CSP (`script-src 'self'`) in the e2e build (Vite emits it as its own chunk, `sv01-worker-*.js`).
- The OffscreenCanvas placeholder keeps its last frame when the worker or the page goes away, which is why a reload shows a frozen frame and not black.
- One page owning both windows also means one renderer process. A renderer crash (OOM, a Chromium bug) takes the output window down with the editor. A JavaScript exception does not, and neither does an editor reload. A GPU-process crash affects every layout alike (device lost; 0011 #15 recovery).

## Capture, particles, user shaders, post in the Scene view

Not run in the spike (synthetic workload); from the code:
- In A / B the Scene view is just another `View` of the same render graph and device (`packages/render-graph/src/view.ts`: camera, resolution x scale, queues, `exclude`, `external` canvas texture). Everything the game view draws is available to it with no copy: capture textures, VFX lanes (particles), user shader passes (`surface()`, full-shader, `grade()`), post (bloom / tonemap / grade, already per-view through `exclude`). Today's T path already renders the scene view through the same graph in the output process. Only the transport of its picture (the ImageBitmap stream, `host/scene-tab-stream.ts`, `scene-tab-output.ts`) goes away.
- **Capture frames**: the utility forwards to ONE port (`utility/capture/forwarder.ts` `attachFrameForwarder`), attached to the output window today (`capture?.attachWindow(win)` in `main/index.ts`). A `MessagePort` is transferable, so in B the editor page hands its capture port to the worker. In A the editor page keeps it. Main attaches the editor window instead of the output window.
- **Compiler**: the compiler is reached through preload IPC (`window.api.compiler.compile`). It is output-only by role (`preload/role-api.ts`, main's `ipc-guard.ts`) and not callable from a worker. B needs either a relay on the editor's main thread or a direct `MessageChannelMain` port between the compiler utility and the worker. The direct port keeps compiles off the editor's main thread.
- **MIDI**: Web MIDI is not exposed in workers (`midi/midi-input.ts` uses `navigator.requestMIDIAccess` on the page). In B the editor's main thread would receive MIDI and post it to the worker, so an editor long task would delay MIDI cues by that long task. The alternative is MIDI in the main process.
- **DOM use in the engine side**: about 30 modules under `host/`, `stage3/`, `capture/`, `engine/`, `live/` touch `window` / `document` / `requestAnimationFrame` / `HTMLCanvasElement` (grep, tests excluded). Each needs an audit before the host can run in a worker: canvas creation, `window.api`, test hooks, rAF.

## Open (not measured)

- What the audience sees on a crashed child window (capturePage cannot read it; needs a look by eye on a real display).
- Real occlusion / minimize throttling of the child window with the app in the foreground (S401 §1 left it open too). `backgroundThrottling: false` is set on the child here.
- The real engine (render graph, 3 lanes, post, lighting) in a worker: the spike's workload is synthetic. The DOM audit above comes first.
- A 60 Hz display (only emulated by rendering every 2nd tick on the 120 Hz panel).
- The editor's real boot time on reload (the frozen interval in the real app).
