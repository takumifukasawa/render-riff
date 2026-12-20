# 0018: One engine, several views (Scene view rendered by the editor-side engine)

- Date: 2026-12-01
- Status: **adopted as K (Q156, 2026-12-04)**: keep today's separate output process; the engine draws the editor-only passes (SV02 only). B / SV03-SV07 are dropped. Q143-Q152 were first answered with B (2026-12-01); Q156 replaces that. SV02 implementation waits for the user's go.
- Related: 0011 #2 / #4 / #12 / #14 / #15, 0012 (PaleGL porting), 0013, 0014 (SC07 / SC08, RF02-RF04, addenda "target is Unity / UE responsiveness" and "Q142"), 0015 (editor helpers), references/one-engine-views-spike.md (SV01), references/multiwindow-webgpu-spike.md (S401)

## Context
- The user wants the Unity / UE behaviour: unless the scene is heavy, the gizmo and the moved object respond at once (about one frame) and together. The gizmo, selection, grid and icons are drawn by the engine in the same frame as the scene. ONE engine with several views: the Scene view and the Game view / output are views of the same renderer (0014 Q142).
- Today (0011 #2, SC07 / SC08):
  - the output window's renderer process owns the only `GPUDevice`;
  - the editor has no device;
  - the Scene view (and the Game view tab, P404) reach the editor as transferred ImageBitmaps;
  - the editor draws the gizmo over the received frame from the frame's `docSeq` (RF03).
  - Gizmo and object agree, but both trail the mouse by the round trip: op -> drawn 12.0 / 13.7 ms p50 / p90 (about 1.4 vsync).
- Constraint (S401): a device or a texture cannot cross processes. One device in one process can draw into a same-origin `window.open` child's canvas at full rate. So "one engine, several views" means both windows' canvases are driven from one renderer process.

## Options (numbers: references/one-engine-views-spike.md; synthetic workload, 120 Hz, background mode)

| | **A** engine on the editor's main thread, output = `window.open` child | **B** engine in a dedicated worker of the editor page; owns the output canvas (child window) and the Scene view canvas via OffscreenCanvas | **K** keep today + the engine draws the gizmo into the streamed Scene view frame |
|---|---|---|---|
| Output under typing / React bursts | 120 fps, 0 over 2 vsync; at 60 Hz pacing with React once 21 over 2 vsync | 120 fps, 0 over 2 vsync (60 Hz pacing: 0-1) | 120 fps, 0 over 2 vsync |
| Output under a 50 ms editor long task | **80 fps, 50 intervals of 42-46 ms in 5 s** | **120 fps, 0 over 2 vsync** | 120 fps, 0 over 2 vsync |
| Input -> drawn (Scene view, p50) | 6.4 or 14.5 ms (0 or 1 frame, depends on phase); encode 4 ms after the tick: 10-11 | 12.4-14.1 ms (1 frame); encode 4 ms after the tick: **9.6-10.2 ms** | synthetic 13-16 ms, longer tail under editor load (p95 21-24); real app 12.0 ms from the op |
| Gizmo and object in the same frame | yes (same pass) | yes | yes (once the engine draws it) |
| Second view cost | its draw only (sim once) | its draw only | its draw + the bitmap transfer (0.1-0.5 ms, SC07) |
| Capture / particles / user shaders / post in the Scene view | all (same graph and device) | all | all (already) |
| Editor reload | output freezes on the last frame until the editor has booted and restarted the engine; the window is re-adopted | same as A | output keeps playing |
| Editor renderer crash | **output window dies with it**; a new one is opened after the reload | same as A | output keeps playing |
| GPU devices | 1 | 1 | 1 (+ none in the editor) |
| Change from today | large (engine moves to the editor page) | large (engine moves to the editor page AND into a worker) | small |

Rejected outright:
- **two engines** (a second device in the editor drawing its own copy): S401 measured unfair GPU sharing under load (17 / 57 fps, stalls), diverging particles, and capture / user shaders / post not reachable;
- **shared textures across processes**: no WebGPU path.

## Recommendation (draft)
**B, reached in steps, with K's engine-drawn gizmo as the first step.**
1. B gives the user what they asked for: one engine, the Scene view and gizmo drawn in the same frame as the object, the Scene view a real canvas in the dock with no stream. It keeps the one property 0011 #2 bought with the separate process: editor main-thread work (typing, React, long tasks) does not drop output frames (0 over 2 vsync even under 50 ms long tasks).
2. A fails exactly there: one long task in the editor drops output frames during a show (0011 rejected A for this reason, and the spike confirms it).
3. Latency: B is one frame as measured. With the frame encoded a few ms after the tick (a tunable that depends on the frame's GPU time), it reaches about 1.2 vsync (9.6-10.2 ms p50) vs today's 1.4-1.6 vsync, and it does not grow with the editor's React work (T's tail does). The remaining step to "same frame as the mouse" is the input hop from the editor's main thread to the worker. It is structural: input events only exist on the main thread.
4. The cost is isolation:
   - an editor renderer crash takes the output window down (rare: OOM or a browser bug; JS exceptions do not crash a renderer);
   - an editor reload freezes the output on its last frame for the editor's boot time.
   Both need explicit handling (below), and the user must accept them (Q144, Q145).

## What it reverses (if adopted)
- 0011 #2 (windows B: the output renderer as the only owner of device / Engine / VFX / capture / MIDI / frame loop) and its rejection of A. The engine moves to the editor page's worker; the output window becomes a child window of the editor (main still owns its BrowserWindow through `did-create-window`, so placement 0011 #5 / T423 is unchanged).
- 0011 #4 / 0014 SC07 / SC08 / P404:
  - the ImageBitmap streams (Scene view tab, Game view tab) go;
  - each tab is a canvas transferred to the worker, i.e. a view of the graph;
  - RF03's `docSeq` matching becomes unnecessary for engine-drawn parts.
- "The editor has no device / never loads GPU code" (`host/window-split.test.ts`, `host/ui-boundary.test.ts`, `preload/role-api.ts`, main's `ipc-guard.ts`). It becomes "the editor's MAIN THREAD never loads GPU code; the engine worker does". The boundary tests move with it.
- Output-process isolation: an editor reload / crash no longer leaves the output playing (0014 Q17's "an editor crash does not stop the output" stops being true).
- Monitor windows (T421, children of the output page) become children of the editor page, rendered by the worker.

## Risks for live shows
- **Editor renderer crash = output window dies.** Mitigation:
  - main sees `render-process-gone` for the child;
  - it closes the dead window and, once the editor has reloaded, the engine reopens the output child at the same placement;
  - the engine restores from last-good (0011 #15).
  The audience sees the dead window (not captured in the spike) for the reload time (about 1 s in the spike; the real editor's boot is longer).
- **Editor reload = frozen output** for the boot time. Mitigation: block reload while Play / Show is on (Q145); boot the engine first in the editor page (before React / dockview / CodeMirror).
- **Input and MIDI on the editor's main thread**: an editor long task delays the next input and the next MIDI cue by its length, in every layout. MIDI is new exposure, because today it lives in the output page (Q146).
- **Engine in a worker**: about 30 engine-side modules use `window` / `document` / rAF (audit first). The compiler and last-good IPC are not callable from a worker (direct ports needed). Test hooks move into the worker. Debugging is harder (worker devtools).
- **Memory**: one renderer process holds the editor UI and the engine (today split across two).
- **Throttling**: the child window must stay unthrottled when occluded or minimized with the app in the foreground (not measured here, S401 neither).

## What the engine (PaleGL-derived parts, packages/*) needs for several views
- **Already there**:
  - `packages/render-graph` `View` (camera, resolution x scale, queues, `exclude`, `external` canvas texture) and per-view resources;
  - the host runs several views per frame in one encoder (`host/render-host.ts`);
  - post can be excluded per view;
  - the scene view already uses the same graph and look (0011 #4).
- **Per-view settings**: view mode (lit / unlit / wireframe / normals: `viewmodes` exist for the scene view), show flags (gizmos, icons, grid, helpers, selection outline), post on / off, resolution scale and rate divisor. These are view data, not graph changes.
- **Editor-only passes** (limited to scene views by the pass `views` filter):
  - a line renderer (thick lines in screen space, depth-tested and not) ported from PaleGL's line / wireframe drawing per 0012;
  - on top of it: the transform gizmo (move arrows, rotate rings), the grid, light / camera helpers (0015), actor icons (textured quads), the selection outline (a mask pass + edge, or wireframe);
  - depth-tested parts go into the HDR target before bloom with values <= 1, handles that must always show go after encode (0011 #14).
  - The draw data (handle geometry, which handle is hot) comes from the editor's state as per-frame view data.
- **Picking and hit-testing stay on the editor's main thread** (Q147). They need the document and the camera, both of which live there. The existing CPU code covers it (gizmo handle math `scene-view/gizmo-math.ts`, icon hit tests, mesh ray tests). A GPU id buffer (r32uint target in the scene view, 1-pixel async readback) is optional later, for SDF / particles. It answers 1-2 frames late, so it is fine for click-select and wrong for drag.
- **Camera**: the Scene view's free camera / Pilot stays on the main thread (input) and is sent with each input to the worker. The worker renders with the latest one.

## Task breakdown (each step keeps the app working; draft)
1. **SV02 engine-drawn editor passes in today's layout (K)**: the line renderer (PaleGL port) plus gizmo, grid, selection outline, helpers and icons as scene-view passes in the output process, from per-frame view data sent by the editor. The editor overlay keeps only the input. Valuable alone (the gizmo is in the frame, Unity-like look) and needed by every option.
2. **SV03 host worker-ready**: remove DOM use from the engine side (audit); surfaces become OffscreenCanvas; direct ports for the compiler / last-good / session values; the capture port into the worker; MIDI forwarded. Then run the host in a worker **inside today's output window** (process layout unchanged; e2e and budget unchanged).
3. **SV04 move the engine worker to the editor page**:
   - the output window becomes a `window.open` child of the editor; main keeps placement through `did-create-window`;
   - the Scene view / Game view tabs become canvases transferred to the worker; the protocol transport becomes worker `postMessage` (`host/transport.ts` already abstracts it);
   - the ImageBitmap streams and the output role page go;
   - window-split / ui-boundary tests move to "main thread vs worker".
4. **SV05 lifecycle**: crash (main closes the dead child; the reloaded editor reopens it in place; last-good restore), reload (block during Play / Show, engine boots first), output close / reopen, monitor windows as editor children. e2e for each.
5. **SV06 latency**: the late-encode tunable (encode N ms after the tick from the last frame's GPU time), an op -> drawn e2e budget (target <= 1.25 vsync p50 on a quiet machine), the budget rows (0011 #24) re-measured with the editor under load.
6. **SV07 docs**: architecture.md (process / thread map, boundary rules), 0011 / 0014 superseded notes.

## Questions for the user (recommended answers in bold)
- **Q143 Layout.** A (editor main thread), B (editor worker), or K (keep today + engine-drawn gizmo only)? Recommended: **B**, reached through K's engine-drawn gizmo first (Q149). A drops output frames on any editor long task (80 fps under 50 ms long tasks); K keeps today's ~1.4-vsync round trip.
- **Q144 Crash isolation.** With A / B an editor renderer crash takes the output window down until the editor reloads (about 1 s in the spike, longer in the app). Accept it, given that crashes are rare and recovery is automatic? Recommended: **accept**, with automatic recovery (main replaces the dead window at the same placement; last-good restore). Keeping a separate output process is exactly what blocks "one engine".
- **Q145 Reload during a show.** An editor reload freezes the output on its last frame for the boot time. Block Cmd+R (and View > Reload) while Play / Show is on? Recommended: **block during Play / Show, allow in Production**; the engine boots before the editor UI.
- **Q146 MIDI.** Web MIDI is not available in a worker. Recommended: **forward MIDI from the editor's main thread to the worker now**, and measure cue delay under editor load. Move MIDI to the main process (a native module) only if that delay matters. The alternative is MIDI in the main process from the start.
- **Q147 Picking.** Recommended: **hit-testing and picking stay on the editor's main thread (existing CPU code)**; a GPU id buffer later, only for click-select of SDF / particles.
- **Q148 Editor-only passes.** Port PaleGL's line / wireframe drawing as a render-graph line renderer and draw the gizmo, grid, selection outline, helpers and icons as scene-view-only passes (depth-tested ones before bloom, always-visible handles after encode, 0011 #14)? Recommended: **yes**.
- **Q149 Order.** Recommended: **SV02 (engine-drawn passes in today's layout) first**, then the worker inside the output window (SV03), then the move (SV04). Each step is shippable and measurable.
- **Q150 Game view tab.** Recommended: **a direct view canvas of the same engine** (no stream), like the Scene view.
- **Q151 Late encode.** B is one frame behind the mouse as measured; encoding a few ms after the tick brings it to about 1.2 vsync, at the cost of GPU slack. Make it automatic (from the last frames' GPU time) with a setting to turn it off? Recommended: **automatic, default on for the Scene view only while dragging / piloting**. The output keeps encoding at the tick.
- **Q152 Monitor windows.** Recommended: **keep Window > Scene Monitor Window**, as a child window of the editor rendered by the engine worker. **Superseded (user, 2026-12-05): remove the Scene Monitor Window.** It predates the Scene view dock tab (0011 #4, SC08) and only duplicates it; after SV02 it also mirrors the tab's gizmo / outline only while the tab is open. Rejected: keep it (a second-display view is its only unique use, not needed now). **Done (SM01, 2026-12-05):** the menu item, `menu:scene-monitor`, the `scene` monitor (window, input, surface) and its e2e are removed; the Game monitor window stays; an old editor's `monitor.setOpen scene` is ignored by the output.

## Rejected (so far)
- A as the final layout: editor long tasks drop output frames (spike SV01: 80 fps, 50 intervals over 2 vsync with 50 ms long tasks), and the same for 7 ms React commits at 60 Hz pacing in one run.
- Two engines / a second device in the editor: S401 (unfair GPU sharing, divergence, no capture / user shaders / post).
- Shared textures across processes: not available in WebGPU / Electron.

## Addendum 2026-12-01: answers (user)
- Q143-Q152: the recommended answers are adopted for now ("おすすめでokです。一旦"). Implementation (SV02 onward) waits for the user ("実装はちょっと待ってもらいたい").
- Q153 (RF04: Inspector / Hierarchy / Project update at most every 50 ms during a drag) and Q154 (Inspector multi-column layout kept; switch to one column if it feels heavy): recommended answers adopted.
- Open spec question raised by the user the same day: moving the view rendering to native wgpu (see the discussion recorded under "wgpu" when it is decided).
- **Q155 (wgpu for the Game view / output, spec consultation)**: the user's reason is (e) robustness — keep the output isolated from Electron / the editor so it does not go down. This conflicts with B (an editor renderer crash takes the output down, Q144). Open: Q156 whether to keep today's separate output process + engine-drawn gizmo (SV02 only) instead of B. Native wgpu is not needed for isolation from the editor (a separate renderer process already gives it); it would add isolation only from an Electron main-process crash, at the cost of a second engine.

## Addendum 2026-12-04: Q156 answered (user: "ok")
- **Adopted: K.** Keep today's separate output renderer process (0011 #2 stays) and do SV02 only: the engine draws the gizmo, grid, selection outline, helpers and icons into the streamed Scene view frame.
- Reason: output robustness (Q155 reason e). An editor reload or renderer crash must not stop the output; B gives that up (Q144).
- Consequences for the 2026-12-01 answers:
  - Q143 (B) is replaced by K. Q144 / Q145 (crash / reload handling under B) no longer apply.
  - Q146: MIDI stays in the output page.
  - Q150: the Game view tab stays an ImageBitmap stream.
  - Q152: monitor windows stay children of the output page.
  - Q151 (late encode) and B's latency gain are dropped. The Scene view keeps today's ~1.4-vsync round trip, but the gizmo and the object are drawn in the same frame.
  - Q147 (picking on the editor's main thread) and Q148 (line renderer + scene-view-only passes) still hold.
- SV03-SV07 are dropped. Native wgpu (Q155 / Q157) is handled in a separate session and is not part of this decision.
- Rejected: B (worker in the editor page). It met the latency and "one engine" goals but lets an editor crash or reload take the output down.

## Addendum 2026-12-04: SV02 look and rollout (user)
- **SV02-Q1 Lines.** PaleGL has no thick-line renderer (only `GL_LINES`, 1 px); the engine's own lines (grid, axes) are 1 px `line-list`. The user asked for "Unity / UE-like". So the line renderer is **new code** (not a port): screen-space quads, anti-aliased, about 1.5 px, optional dash and alpha.
- **SV02-Q2 Look (agreed reading of "Unity / UE-like"):**
  1. Move arrows and rotate rings are **solid 3D meshes** (cylinder + cone, torus), unlit, constant screen size; the held / hovered axis turns yellow (as today).
  2. Light / camera helpers, grid and ghost frustums use the anti-aliased thin lines.
  3. Icons are camera-facing quads of constant size.
  4. Behind real geometry: the gizmo always shows; helpers and the grid are hidden.
- **SV02-Q3 Selection.** A **shape-following orange outline** (UE / Unity): selected meshes and SDF objects go into a mask, an edge pass draws the outline, and the occluded part is drawn faint. Actors without a shape (particles, lights, cameras) are shown by their highlighted icon / helper (as today) instead of the bounds box.
- **SV02-Q4 Rollout.** Build the engine-drawn passes behind a development flag; the 2D overlay stays the default until all parts exist. The last task switches the default and deletes the 2D drawing code (input and hit-testing stay on the editor's main thread, Q147).
- Pass placement: all editor-only parts go in the Scene view's `hud` queue after encode, depth-tested against the view's `depth` where needed (as V401's `helper-pass.ts`). So bloom / tonemap never touch them. This replaces "depth-tested parts before bloom" above.
- Rejected: porting PaleGL lines (there are none); 1 px lines (thin, no outline, unlike Unity / UE); per-part switch-over without a flag (mixed 2D / engine look in between).

## Addendum 2026-12-05: SV02f, the engine-drawn parts are the default (implemented)
- The engine draws every Scene view editor part (helpers, ghost frustums, icons, selection outline, transform gizmo for Move / Rotate / Scale incl. the free-rotate disc) in the output's Scene view frame (`hud` queue, `stage3/view/helper-pass.ts`). The development flag (`RENDER_RIFF_ENGINE_GIZMOS`, `?engineGizmos=1`) and the editor's 2D overlay drawing (`gizmo-draw.ts`, the overlay canvas) are deleted.
- The editor keeps input and hit-testing (same pure `sceneViewPartsOf` as the output, from the shown frame's camera) and one piece of UI text: the C402 Live-lock note, a DOM label under the locked gizmo (chosen over drawing text in the engine: simplest, and the note is editor UI, not part of the frame).
- The SV02h near / far plane fills are removed (user 2026-12-05 after the SV02e look check: the pink far fill is not wanted, nor a near fill); the capped frustum lines stay.
- Rejected: keeping the 2D overlay canvas for the note only (a canvas for one label); drawing the note text in the engine (needs a text atlas for one string).
