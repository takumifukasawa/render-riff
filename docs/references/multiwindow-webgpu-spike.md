# Multi-window WebGPU in Electron (spike S401)

Facts for the stage-4 design question "output window (projector, full screen) + editor window (code / HUD / inspector)" (spec `docs/spec/lidar-livecoding.md` 段階5（予定）). Measured 2026-11-27 on branch `s401-multiwindow` (not merged).

- Setup: Electron 45.5 (bundled Chromium), Apple Silicon Mac, one built-in 120 Hz display, background mode (`RENDER_RIFF_BACKGROUND=1`, LSUIElement copy, windows off-screen per T318).
- Code (dev-only, flag-gated, spike quality):
  - renderer: `apps/desktop/src/renderer/src/spike/multiwindow.ts`. `VITE_SPIKE_MULTIWINDOW=1` replaces the app UI (`renderer/src/main.tsx`).
  - main: `apps/desktop/src/main/spike-multiwindow.ts`. `RENDER_RIFF_SPIKE_MULTIWINDOW=1`, unpackaged only. It allows `window.open` with `overrideBrowserWindowOptions` built from `windowOptionsFor` and exposes `globalThis.__spikeMain`. `RENDER_RIFF_SPIKE_THROTTLE=1` drops the background switches and turns `backgroundThrottling` on.
  - preload: the `spike:port` forwarder in `apps/desktop/src/preload/index.ts`.
  - driver: `apps/desktop/e2e/spike-multiwindow.spike.ts` + `apps/desktop/playwright.spike.config.ts`. It is outside `*.spec.ts`, so the harness e2e check does not run it.
- Re-run:

  ```sh
  cd apps/desktop
  VITE_SPIKE_MULTIWINDOW=1 VITE_RENDER_RIFF_TEST_HOOKS=1 npx electron-vite build --mode e2e
  RENDER_RIFF_BACKGROUND=1 npx playwright test -c playwright.spike.config.ts
  ```

  Every result is a `[S401] <name> <json>` line.
- Workloads:
  - draw: one full-screen triangle into each 640x360 canvas.
  - load: a compute pass over N vec4 with K trig iterations, timed with timestamp-query.
    - "load" = 1M x 64 (about 4-5 ms of GPU).
    - "heavy" = 2M x 256 (about 13 ms of GPU, over the 8.3 ms frame budget at 120 Hz).

## 1. One renderer, two windows (`window.open`, same origin): WORKS

**One `GPUDevice` created in the opener renders into a canvas in the child window's document.** The child is `window.open('', ...)`, which gives a same-origin `about:blank`. The canvas is created with `child.document.createElement('canvas')` and configured with the opener's device. Two things show this:

- Both `webContents` report the same OS process.
- `capturePage()` of each BrowserWindow shows the drawn colour: main `[255,128,1]`, child `[255,128,1]`.

No validation errors.

| Run (3-4 s each) | submits/s | opener rAF/s | child rAF/s | GPU ms (compute) |
|---|---|---|---|---|
| draw both, driven by opener rAF | 120.3 | 120.3 | 120.3 | - |
| draw both, driven by child rAF | 119.9 | 119.9 | 119.9 | - |
| draw both, driven by `setTimeout(16)` | 57.6 | 120 | 120 | - |
| load once + draw both (opener rAF) | 119.8 | 119.8 | 119.8 | 4.9 |
| heavy once + draw both (opener rAF) | 72.5 | 72.5 | **110.7** | 13.1 |
| (2. for comparison) heavy, one window only | 72.9 | 72.9 | - | 13.0 |

- **Both windows share one vsync.** Either window's rAF can drive the frame, and the rate is identical (120/120). One `submit` with both canvases' passes presents to both.
- **The second canvas is almost free.** With the heavy load, one window alone runs at 72.9 fps and "one device, compute once, draw two canvases" at 72.5 fps. The simulation runs once, and only the final draw is per window.
- Under GPU back-pressure, only the window whose rAF submits is slowed: the opener's rAF fell to 72 while the child's rAF stayed at 110. The output window's rAF should therefore drive the frame.
- **Throttling, measured in background mode only:**
  - In both configurations, `win.hide()` of the child or of the main window did not slow rendering. The rAF of both windows stayed at 120, and `document.visibilityState` stayed `visible`. The two configurations were the background switches on, and `RENDER_RIFF_SPIKE_THROTTLE=1` (switches off, `backgroundThrottling: true`).
  - Off-screen windows were not treated as occluded either.
  - **Not covered:** minimize (it animates on screen, so it was not run in background mode) and real occlusion by another app's window. Expect Chromium's default behaviour there, which is to throttle a hidden or occluded page. Set `backgroundThrottling: false` on the output window, and on the editor window if it drives anything. That is one line, and it is what the app already does in background mode.
- Caveats:
  - The child has no scripts of its own. The editor would render into it from the opener, for example with a React `createPortal` into `child.document.body`, and the stylesheets have to be copied into the child.
  - Main-thread work in the editor (CodeMirror, React re-renders, JSON parsing) runs on the same thread as the frame loop, so a long task in the editor drops output frames.
  - The child's lifetime is tied to the opener. Reloading the opener drops the child's canvas context.

## 2. Two renderers (two BrowserWindows), one device each

- **Sharing GPU objects: impossible.**
  - Posting a `GPUDevice` or a `GPUTexture` over a MessagePort throws `DataCloneError: ... GPUDevice object could not be cloned` (same for `GPUTexture`).
  - A `VideoFrame` made from the WebGPU canvas posts without error (transfer), but the receiving renderer gets a `messageerror`. A VideoFrame cannot cross processes.
  - Chromium WebGPU has no cross-device or cross-process texture sharing exposed to the page. The WebGPU spec limits deserializing (sharing) GPU objects to agents inside one agent cluster, under cross-origin isolation (W3C WebGPU WD 2022-01-28, security considerations: "limiting the ability to deserialize (or share) objects only to the agents inside the agent cluster, and only if the cross-origin isolated policies are in place", https://www.w3.org/TR/2022/WD-webgpu-20220128/). Even that same-cluster sharing is not implemented: the "GPUDevice object could not be cloned" error has been reported since 2020 (https://lists.w3.org/Archives/Public/public-gpu/2020Apr/0013.html and the replies from the spec editors). A separate renderer process is never in the opener's agent cluster, so even a future cloneable `GPUDevice` would not reach it.
- **Messaging latency** (renderer to renderer, both rendering; round trip):

  | Path | median | p95 | max |
  |---|---|---|---|
  | MessagePort (`MessageChannelMain`, one end per window), empty | <0.1 ms | 0.1 ms | 0.7 ms |
  | MessagePort, 4 KB Float32Array | <0.1 ms | 0.1 ms | 0.5 ms |
  | MessagePort, 1 MB Float32Array (structured clone) | 0.6 ms | 2.6 ms | 5.4 ms |
  | BroadcastChannel (same origin `file://`), empty | 0.1 ms | 0.2 ms | 0.4 ms |

  Params, editor state and compiler results (KB) cost nothing to re-send per change. Re-sending capture frames costs a full clone per frame per extra window: about 1 MB depth+RGB is 0.6-2.6 ms.
- **Capture port:** the utility side (`utility/capture/forwarder.ts`) holds ONE port today. `attach()` closes the previous port, and flow control is per port (`inFlight` acks). Two windows would need either (a) a fan-out forwarder (one port per window, each with its own ack window and drop policy), or (b) one window relaying to the other. The utility can create and hold two ports: `MessageChannelMain` ports go through `utilityProcess.postMessage`, as today. With (a), each frame is cloned once per window.
- **Duplicated GPU work** (each window runs the same simulation on its own device):

  | Load | one window | two renderers, both loaded |
  |---|---|---|
  | none (draw only) | 120 | 120 / 120 |
  | load (about 4-5 ms) | 120 (4.8 ms) | 120 / 120 (4.2 / 4.2 ms) |
  | heavy (about 13 ms) | 72.9 (13.0 ms) | **16.7 / 56.9**. The opener's `onSubmittedWorkDone` did not resolve for 5 s. |

  While the sum fits in the frame, duplication is invisible. Once it does not fit, the GPU does not share fairly between the two processes. In one run, one window was starved down to about 17 fps with a 5 s queue stall. An earlier run hung past the 180 s test timeout. Duplicating the simulation therefore doubles the GPU cost and, under load, makes one window's frame rate unpredictable. The particles also diverge, because two simulations do not stay identical: RNG, timing and dt differ.

## 3. Output window placement

- Measured: `screen.getAllDisplays()` returns the displays (only one display was connected here). On a hidden window (`show: false`), `win.setBounds(display.bounds)` is applied: `getBounds()` equals the display's bounds, the window stays invisible and nothing takes focus. A second display was not tested (none connected).
- Not run (they order the window in, so they would show it on screen and could take focus; background mode must not do that). From the Electron docs (https://www.electronjs.org/docs/latest/api/browser-window, read 2026-11-27) and macOS behaviour:
  - `setFullScreen(true)` / `fullscreen: true`: native macOS full screen. It is asynchronous, moves the window to a new Space on that display with an animation, and makes the window key, which takes focus from the editor. Avoid.
  - `setSimpleFullScreen(true)` (macOS): pre-Lion full screen. It resizes to the screen and hides the menu bar and Dock through the app's presentation options. Those options apply to the whole app while it is active, so the editor's display is affected too. Possible, but it is the wrong scope.
  - `setKiosk(true)`: full screen plus kiosk presentation options (process switching disabled). Not for an operator's live setup.
- **Recommended approach** (needs a human check on a real projector, with the app in the foreground):
  1. Create the output window frameless (`frame: false`) with `enableLargerThanScreen: true`. These are the options `windowOptionsFor` already uses for off-screen placement. Set `backgroundThrottling: false`.
  2. `setBounds(display.bounds)` on the chosen display. The display id is resolved at runtime from `screen.getAllDisplays()`; never store it in the repo.
  3. `showInactive()`. It shows the window without focusing it.
  4. Optionally `setAlwaysOnTop(true, 'screen-saver')` so that it covers that display's menu bar ("Displays have separate Spaces" on), and `setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })`.

  This does not enter a Space and does not focus the window. Things to verify by hand:
  - The menu bar on the projector display is covered.
  - Clicking the editor never raises or hides the output window.
  - `screen` `display-added` / `display-removed` re-places the window.

## 4. Where things live: options

| | A. One renderer, output = `window.open` child | B. Two renderers, simulation in the output renderer only | C. Two renderers, both simulate |
|---|---|---|---|
| GPUDevice | 1 (opener) | 1 in the output window. The editor has none, or its own small one for previews. | 2 |
| Engine + VFX + stage-3 view | opener, drawing into the child's canvas | output renderer | both |
| Capture port | opener (as today) | output renderer (as today: one port) | 2 ports (fan-out) or a relay |
| Compiler results | opener (as today) | the editor asks; results go over a MessagePort to the output (KB, <0.1 ms) | both |
| Editor state / params | opener, in memory | editor owns the edit buffer; params / apply are sent to the output (MessagePort, <0.1 ms) | both |
| HUD / inspector data (GPU ms, alive counts, readbacks) | direct | sent back from the output (small, per HUD tick) | local |
| Output fps under heavy GPU load | same as one window (72.5 vs 72.9) | same as one window | unfair: 17 / 57, stalls |
| Editor jank affects output | yes (same main thread) | **no** (separate process) | partly |
| Previews in the editor (scene view, thumbnails) | free (same device, any canvas) | need a second device and duplicate draws, or a downscaled copy over a port (CPU readback) | free, but duplicated |
| Crash / reload isolation | an editor reload kills the output | the editor can reload while the output keeps playing | yes |
| Change from today | small (Engine stays; mount a second canvas) | medium (the app splits into an output page and an editor page plus a protocol) | large |

- **Recommendation: B**, with the output renderer as the only owner of the GPU device, the Engine, the VFX and the capture port. The editor is its own BrowserWindow and talks to it over a direct `MessageChannelMain` port. Reasons:
  1. A live show must not drop frames because of editor work, and B is the only option where the editor's main thread is not on the output's critical path.
  2. Sharing GPU objects across processes is impossible, so the editor gets data (params, compiler results, small HUD stats), never textures. The measured latency (<0.1 ms for KB messages) makes that cheap.
  3. The capture path stays as it is: one port, to the output renderer.
  4. C is rejected because of the GPU starvation and stalls measured under load, and because the two simulations diverge.
- **A as a fallback / first step:** it works today with almost no change. The second canvas is nearly free, and one rAF (the output window's) should drive the frame. Its costs are the shared main thread and the tied lifetimes, so it suits a prototype, or a short-term "pop out the output" before the stage-5 editor exists.
- B's cost is editor-side visuals that need GPU content: a scene or hierarchy view showing the real render. Options:
  - a low-resolution copy read back and sent over the port (CPU, a few ms per frame);
  - a second, light device in the editor that draws only gizmos or proxies from the same data;
  - for a preview that must be exact, A (one renderer).

  Decide this in the stage-4 grilling.
- Open: minimize and occlusion throttling with the app in the foreground, the placement recipe on a real second display, and fan-out vs relay if the editor ever needs capture frames.
