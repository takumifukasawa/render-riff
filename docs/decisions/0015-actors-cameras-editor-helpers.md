# 0015: Actor types, cameras, extensions, editor-only helpers

- Date: 2026-11-29
- Status: adopted (user grilling Q40-Q61 after the 4b / 4c try-out)
- Related: 0013 (editor shell, extensions promise), 0014 (scene document, two layers), plans/active/stage4-render-pipeline.md (tasks V401, A401, A402, C401, G401)

## Context
The user's try-out of 4b / 4c (2026-11-29) found:
1. The stage-3 helper lines (world axes, capture frustum) get bloom and show in the Game view / projector: they are drawn by the `check-overlays` pass inside the scene, before post.
2. After a clip played and stopped, turning the capture source off left the game camera frozen at the last phone pose: the game camera is a global rig (`stage3/camera/camera-rig.ts`, phone / free), not a scene object.
3. No camera in the hierarchy; lights show no type or direction in the Scene view; there is no rotate gizmo to aim them.

Scenes are a flat entity list with components (Unity-like data). PaleGL, the user's engine, has typed actors (`ActorTypes` Null / Mesh / Light / Skybox / Camera / PostProcessVolume) with a sub-type (`LightTypes` Directional / Spot / Point, `MeshTypes`) plus components and per-actor behaviour (UE5-like).

## Decision
- **Editor-only helpers (Q40)**: world axes, the capture frustum, actor icons, light / camera gizmos and the transform gizmo are drawn only in the Scene view, after post (no bloom), never in the Game view / output. The Scene view always has its own helper grid (not a scene object) and a "Gizmos" toggle in its toolbar. The `grid` actor stays content: it is drawn in the Game view and can be deleted.
- **Actor types (Q54-Q57, Q59, Q61)**: an entity has an actor type (and, for some types, a sub-type, as in PaleGL). The type gives the hierarchy icon and label, the inspector header and the components it requires (cannot be removed); further components can be added to any actor. Rule: a thing with a defined role is an actor type; a generic behaviour ("move x by 10 per second", follow with lag) is a component. Data stays actor data + components in the scene file (version 2); version-1 files migrate on load (an entity with `light` becomes a Light actor, etc.).
  - Core: Empty, Mesh (Cube; more later), SDF Object, Light (Directional / Point / **Spot**, sub-type switchable in the inspector, the actor stays), Camera, Virtual Camera, Grid, Particles.
  - iPhone extension: iPhone Source (today's capture source), iPhone Camera.
  - Components (any actor): Orbit, Follow; Script later (Q55).
  - The Add menu offers the actor types (presets) and inserts the actor with its required components.
- **Unknown types (Q53)**: an actor type or component the app does not know (extension not loaded, newer file) is kept as-is and saved back unchanged, shown greyed as "Missing: <type> (extension not loaded)" in the hierarchy / inspector, and not run. Never deleted automatically.
- **Extensions (Q51, Q52)**: inputs (iPhone), later MIDI / faders are extensions. An extension connects to the core only through registries: panels, commands, actor types / components / Add-menu presets. All extensions are built in and always on; no enable / disable UI. The extension boundary is a code-organisation rule until third-party extensions exist.
- **Cameras (Q47-Q50, Q58, Q60)**: Cinemachine-like.
  - **Camera** actor (default "Main Camera"): renders the Game view; does not move by itself; copies the transform + lens of its live virtual camera and blends when the live one changes. Field **Live**: the virtual camera in use.
  - **Virtual Camera** actor (core): does not move by itself (placed by hand, later a timeline). Lens: FOV / near / far. Per-camera **blend-in time**.
  - **iPhone Camera** actor (iPhone extension): its transform follows the phone pose exactly (runtime layer, not saved; inspector shows "Driven by capture", read-only), lens = the phone's intrinsics. It is the camera that composites with the real image; drawn as the capture frustum in the Scene view.
  - **Orbit** component (core, SpringArm-like): target, distance, yaw, pitch, lag. Yaw / pitch are params (MIDI / timeline bindable); a mouse drag in the Game view writes them (the app's default input). Today's free camera = Virtual Camera + Orbit. How an application turns the camera (audio-driven etc.) is the application's: later scripts write those params.
  - **Follow** component (core): follow a target with position / rotation lag.
  - **Live choice (Q48)**: if the live camera cannot be used (disabled, iPhone Camera with no pose yet / capture source off), the first usable virtual camera in hierarchy order is used; with none, the Camera renders from its own transform (fixes finding 2). Commands: next / previous / by name (keys, buttons, MIDI).
  - **Blend and background (Q49)**: blend time per virtual camera (defaults keep today's feel: 2 s to the orbit camera, 0.5 s back to the iPhone camera). The real-image background is shown in proportion to the blend weight of iPhone-Camera-driven views (moving to an orbit camera fades it, as today). The inspector warns when a setting makes the 3D no longer line up with the real image (lag > 0 on a composited camera, lens not the phone's).
- **Lights in the Scene view (Q42)**: icons per type (sun / bulb / spot), clickable to select (grid, iPhone Source, cameras get icons too: answers SC04's "icons for non-mesh entities"); direction arrow for directional / spot; range sphere (point) and cone (spot) while selected. Hierarchy rows show the type icon; the inspector header shows the type.
- **Rotate gizmo (Q42)**: brought forward from stage 5 (lights need aiming): E = rotate (three rings, Unity-like), W = move. Scale and multi-select stay stage 5.
- **Scripts (Q55)**: designed in a later round. Draft: `scripts/<name>.ts` in the sketch, referenced by a Script component, edited in the Code tab (Edit in the inspector / Project panel), hot-reloaded, run on the output side, writing only the runtime layer (0014 Q31).

## Rejected
- **Main Camera with a built-in "follow the phone" switch** (first proposal): hides how the camera moves; the user wants to see what drives what and to have several cameras (composited phone view and free views around the point cloud).
- **Pick the live camera by priority numbers (Cinemachine)**: in a show "use this one" is more predictable than a number race.
- **Virtual camera as one generic actor + driver components** (Q50, superseded by Q56): roles such as the iPhone camera read better as their own actor type with their own icon (UE5-like).
- **Orbit Camera as a core actor type** (Q56 draft): how a free camera turns depends on the application; the generic part (SpringArm-like distance / lag) is a component, the input is params.
- **Light types as separate actor types (UE5)**: PaleGL / Unity keep one Light actor with a switchable type, handy during a show.
- **Extension enable / disable now**: needs a story for scenes using missing types; Q53's Missing display covers file safety, the rest waits for third-party extensions.
- **Helpers drawn into the scene with bloom excluded by a mask**: the Game view must not show them at all.

## Revisit when
- Scripts are designed (Q55): Orbit / Follow may be re-expressed as scripts.
- Third-party extensions appear: enable / disable and what happens to scenes that use them.
- The timeline is designed: virtual cameras animated by it.

## Implemented (V401)
- Helper grid, world axes and capture frustum are the Scene view's `scene-helpers` pass in queue `hud` (after encode, depth-tested against the scene view's depth); `Gizmos` toolbar toggle (editor setting `rr.sceneView.gizmos`, sent as scene setting `gizmos`) hides them and the transform gizmo overlay. The T302 depth test points stay in the in-scene overlay (game view too) as a debug view under `points`. See docs/architecture.md, Editor-only helpers.

## Implemented (A401, 2026-11-29): actor types, registries, Missing, scene file version 2
- **File format** (scene state version 2, envelope version 2; `packages/scene` types.ts):
  `{ "kind": "render-riff.scene", "version": 2, "scene": { "version": 2, "entities": [ { "id", "name", "parent", "transform": {t, r, s}, "actor": { "type": "light", "sub": "directional", "data": { "color": [1, 1, 1], "intensity": 3, "castShadows": true } }, "components": { "<type>": {...} }, "source"? } ] } }`.
  `actor.sub` is present exactly when the type has sub-types; `actor.data` = the type's data; `components` = extra components (any actor; none generic yet).
- **Core types** (`packages/scene` core.ts): Empty (`empty`), Mesh (`mesh`, sub `cube`), SDF Object (`sdf`), Light (`light`, sub `directional` / `point`; `registerActorSubType` adds Spot in A402), Grid (`grid`), Particles (`particles`, lane + enabled). **iPhone extension** (`apps/desktop/src/renderer/src/extensions/iphone/`): iPhone Source (`iphoneSource`, `enabled`, `systems: ['capture']`). Camera / Virtual Camera / iPhone Camera and the Orbit / Follow components are left to C401; the registry takes them (required components, addable components, own Add group).
- **Legacy `camera` / `output` (v1, R411)**: kept as components (registered, `addable: false`, validated as before) on the entity they were on, whose actor becomes Empty. Chosen over turning them into a Camera actor now: the Camera actor's fields (Live, lens) are C401's design; C401 converts them.
- **Migration v1 -> v2** (pure, `migrate.ts`, `readScene`): mesh -> Mesh (sub = `primitive`), sdf -> SDF Object, light -> Light (sub = `kind`), grid -> Grid, vfxLane (any lane) -> Particles, captureSource -> iPhone Source, transform only -> Empty. A v1 entity with two actor-like components (possible through ops) keeps the first in that order as its actor; each further one becomes a child `<id>-<v1 type>` with an identity transform (renders where it did). The old `defaultScene()` migrates exactly to the new one (test). Main keeps the original file as `<file>.v1` (never overwritten) and the editor saves the migrated scene once at load (`resavesOnBoot`). Old last-good scene mirrors migrate when read (`shared/last-good.ts`).
- **Missing**: an actor type / component not registered is checked only as plain JSON, kept and saved back unchanged (a file round-trip test), not rendered (renderers match registered type ids; the capture system is found through `systems`), greyed in the Hierarchy ("Missing: <type> (extension not loaded)", icon `missing`) and the Inspector (header + a read-only summary section). The op applier allows a Missing actor only rename / reparent / remove (duplicate is skipped in the editor), a Missing component only removal / putting it back whole (undo), and refuses a set that would make a known actor Missing.
- **Inspector**: header row = type icon + label + sub-type dropdown (Light; one `set ['actor']` op: id, transform and components stay; values both sub-types' defaults share are kept, the rest reset: Directional -> Point keeps colour / intensity, drops castShadows). Required components show no Remove; "Add Component" lists the registry's addable components (empty state: "No components to add yet").
- **Add menu**: the registry's presets, grouped in registration order: Basic (Empty), Mesh (Cube, SDF Object), Light (Directional, Point), Effects (Grid, Particles), Input (iPhone Source). Test ids `hierarchy-add-<preset id>`; the iPhone Source item is `iphone-source` (was `capture-source`).

## Implemented (V402)
- Scene view toolbar **View** menu (Lit, Unlit, Wireframe, Buffer Visualization: Base Color, Normal, Roughness, Metallic, Depth, Velocity) and **Show** flags (Bloom, Shadows, Lighting, SDF, Particles; all on). Scene view only: every effect is per view (`View.exclude` / `queues`, a per-view lighting params block and tonemap block, the `scene-view-mode` hud pass), so the game view / output image is bit-identical with any combination (e2e readback). Settings live in `rr.sceneView` (`viewMode`, `flags`), are sent as scene settings and re-sent when the link comes up. Lit with all flags on adds nothing; Wireframe is the only mode with an extra draw (the mode pass), and it exists only while chosen. SDF surfaces show as their proxy box wire in Wireframe. See docs/architecture.md, Scene view modes.

## Addendum (Q62-Q71, 2026-11-29): features borrowed from UE5 / Unity
- **Bar**: the app stays thin. Borrow (UE5 first, the design is UE5-like) only what a show or video production needs, built on what exists (params, commands, G-buffer, render graph, Scene view), with no new large subsystem.
- **Adopted**:
  - Frame Debugger panel (Q62-Q65, task D401): capture one game-view frame without stopping the output, pass list by queue, per-pass snapshots (~480p, full size on demand), pass details, HDR pixel readout, G-buffer channel views. Not a render-graph resource viewer.
  - Command palette Cmd+K (Q66, K401): UE5 console commands / console variables over the command and param registries.
  - Scene view View Mode + Show Flags (Q67, V402), Scene view only.
  - Post Process actor with infinite extent (Q68, P401): Post / Grade become scene data (scene undo, per scene); answers 0014's F9 question. Bounded volumes and blending later.
  - Pilot + Align to View (Q69, in G401).
- **Later**: Movie Render Queue and Take Recorder (after the timeline); OSC input (as an extension, like MIDI).
- **Under consideration (nice to have, not planned)**: a Niagara-like particle graph and a material node graph. Code stays the base way to author (AI-era: code is what agents and diffs handle best); a graph would be a view over code, decided later.
- **Not adopted**: Blueprint (scripts, Q55, cover it); World Partition / Data Layers / sub-levels (scenes are small); Editor Utility Widgets (extensions cover it); baked lightmaps (lights move); an undo history window; viewport bookmarks (virtual cameras); a full profiler (Frame Debugger + measurement scripts).
