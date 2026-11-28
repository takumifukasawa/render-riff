# 0014: Scene document and editing (source of truth, edit ops, files, runtime layer)

- Date: 2026-11-28
- Status: adopted (Q17 confirmed by the user 2026-11-28: "the output is just a renderer")
- Related: 0011 #21 (entity model, `packages/scene`), 0011 #4 (scene view monitor window), 0013, plans/active/ui-redesign.md

## Context
`packages/scene` defines a flat entity list (id, name, parent, transform, components; `Animatable<T>` param refs; behaviours registered on the output side, never serialized), but nothing owns, edits or saves a scene yet. The user wants Unity / UE5-like scene editing (hierarchy, inspector, gizmo, undo), scenes that do not depend on the set list, and, later, behaviours that create / destroy objects at run time (their earlier engine did that in actor behaviours).

## Decision
- **Q17 source of truth: the editor window** owns the authoritative scene document (undo, hierarchy, inspector live there) and sends patches to the output window over the existing port. The output window renders the last scene it received, so an editor crash does not stop the output.
- **Q18 / Q32 edit model**: every change is one of four ops: set a value at a path, add an entity, remove an entity, reparent. Ops are grouped into transactions (Unity Undo group / UE5 transaction): one transaction = one undo step. Create / delete / duplicate (Cmd+D), drag-to-reparent in the hierarchy, add / remove component, inspector edits and gizmo drags (one transaction on release) all go through it. The same ops drive undo / redo, MIDI-driven changes, sync to the output window and saving.
- **Prefabs later**; an entity keeps an optional, empty-for-now "source" field (where it was instantiated from).
- **Q31 two layers**: the *scene* (authored in the editor, undoable, saved) and the *runtime layer* (what behaviours create / destroy / move; not saved, cleared when the scene is reloaded). No Play / Stop mode: the app is always running; reloading the scene plays the role of Stop. The hierarchy shows runtime objects greyed. Behaviour-side create / destroy comes later; the data is built for the two layers now.
- **Q19 files**: `scenes/<name>.scene.json` in the sketch folder, independent of any set list (a set list will later only reference scene / timeline files). Autosave after a short debounce; included in last-good.
- **Q33 timeline is a separate asset**: `timelines/<name>.timeline.json`, referenced by a scene component that plays it (Unity PlayableDirector / UE5 Level Sequence actor). A scene may have several; timelines can be reused. Timeline contents are designed after 4b.
- **Q20 code vs scene**: entities reference shader files (vfx lane, surface, SDF `map`); code does not create entities for now (the runtime layer is where that will land).
- **Q21 first slice**: Hierarchy Add > Cube -> visible in output and scene view -> select -> inspector edits transform + colour live -> undo / redo -> survives restart. Existing particles, grid and capture source appear as entities. Simple normal shading first; 4b's G-buffer lighting replaces it. Gizmo after the slice (placement: Q16).

## Rejected
- Output window owns the scene (editor shows a copy): undo and inspector state would live across a process boundary, and an output stall would block editing.
- Free-form whole-document replacement per edit: no cheap undo, sync or MIDI path; a bigger payload per keystroke.
- Timeline embedded in the scene file: no reuse, and timeline edits would bloat scene undo.
- One scene file per set-list song: ties scenes to a set list the user may not have.
- Behaviour changes written back into the scene: a running show would rewrite the saved scene.

## Revisit when
- Q16 (scene view in the monitor window vs an editor tab) is answered.
- Prefabs or runtime create / destroy are scheduled.

## Addendum (SC03 UX, 2026-11-29)
- Add > Cube goes to the root (Unity); "Add as child" in the row's context menu puts it under that row.
- Delete / duplicate / rename keys work while the Hierarchy or the scene view (SC04) has focus, never in the inspector (Backspace in a field must not delete an entity).
- Rotation: the inspector keeps the last typed Euler angles per entity as a display hint (not saved) so values near |y| = 90 do not jump; the stored rotation stays a quaternion.
- Duplicate names stay "Cube 1", "Cube 2" (no answer from the user; unchanged default).
- No multi-select in 4b; add it when the gizmo needs to move several objects.
- Tree expanded / collapsed state is saved as an editor setting, not in the scene file.

## Addendum (Q16, 2026-11-29): scene view as an editor tab
- The user chose the scene view (with the gizmo) as a tab in the editor window (Unity / UE5 feel) over the separate monitor window of 0011 #4. Known cost: only the output window has the GPU device, so the picture must reach the editor some way. How is decided after spike SC07 measures the candidates: (1) frames transferred over the port (ImageBitmap / VideoFrame) into an editor canvas; (2) the output's scene-view child window kept as a borderless window that tracks the tab's bounds exactly; (3) a second renderer in the editor drawing from its own scene document; (4) Electron shared-texture offscreen rendering. Criteria: added latency, output-frame cost on a single laptop, input / overlay (menus over the view), robustness.
- Rejected for now: keep the separate monitor window as the main scene view (the user prefers the tab).
- **Chosen after spike SC07 (2026-11-29): transferred ImageBitmap.** The output renders the scene view into its own offscreen target, calls `createImageBitmap(canvas)` after each scene frame and posts it WITH a transfer list on a dedicated port; the editor draws it in a `bitmaprenderer` canvas in a dock tab. Measured (1080p game view, 3 lanes, 960x540 scene view): output interval unchanged (p50 8.3 ms, 0 frames over 2 vsync), frame span +0.2-0.5 ms (same as the monitor window), editor CPU 0.4 %, 60 frames/s delivered with 0 drops, submit -> receive 0.25 ms; about one editor frame of added latency. Posting without a transfer list costs 14.5 / 23.5 ms readback per frame: always transfer (the spike script's `postMs` watches this across Electron upgrades). Rejected: VideoFrame over the port (cannot cross processes: every frame a messageerror); a borderless window tracking the tab (2-3 frames behind on resize, menus cannot draw over it, steals focus, per-layout hide/show code); a second GPU device in the editor (unfair GPU sharing under load per S401, cannot show particles / capture / user shaders / post, breaks the editor-has-no-device rule); offscreen rendering + shared textures (a window.open child of the output cannot be offscreen with a viewport: 0 paints; API experimental).
- **Built in SC08 (2026-11-29).** The tab (`scene-view/SceneViewPanel.tsx`) reports its pixel size (CSS x dpr, resize debounced 120 ms) and visibility as `sceneTab.set {open, width, height}`; the output renders the scene view into a detached canvas at the tab's ASPECT, fitted into the render preset x the scene-view scale (no letterbox; the canvas = the render size, CSS scales it up in the tab), at the scene-view rate divisor, and after each scene frame's submit posts `createImageBitmap(canvas)` with a transfer list on the link's own frame port (main makes a second `MessageChannelMain` per link; max 2 in flight, drop otherwise). Hidden tab (another tab, closed panel, Show layout, hidden window) = `open: false` = the view leaves the graph and nothing is sent; the free camera is kept, so showing it again looks where it did. A new link (either window reloaded) counts the tab closed until the editor re-sends its state. The monitor window of 0011 #4 stays (Window > Scene Monitor Window, the Inspector toggle) but is no longer the default; with both open the view renders into the tab's canvas and is also presented into the monitor. Input: pointer on the picture, keys while the tab has focus -> `scene.input`; the tab is a scene edit scope (Delete / Mod+D / F2). Not yet: selected-entity highlight / gizmo (SC04). Budget: `node scripts/measure-scene-tab.mjs` (rows base / tab / mon; `postMs` guards the zero-copy transfer across Electron upgrades; replaces the SC07 spike script).
- **Keys of the Scene view tab (SC04, 2026-11-29, Unity):** W = Move tool (translate gizmo; rotate / scale are stage 5), X = gizmo axes world / local; W A S D Q E fly the scene camera only while the right mouse button is held (plain W no longer dollies); a left click picks the mesh under the cursor or clears the selection, a left drag on empty space orbits; Cmd / Ctrl while dragging a handle snaps (step 0.25 default, toolbar setting `rr.sceneView`).
