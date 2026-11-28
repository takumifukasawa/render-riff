# UI redesign (editor window)

Started 2026-11-28, after stage-4 4a. Trigger: the user tried 4a and the operator panel (one unwrapped row) ran off screen; every stage had added its controls to that row. Stopgap: the row wraps (121f176).

## Goal

Rethink the editor UI from design, together with the features it has to hold now and later, before 4b adds lighting / shadow / SDF controls.

## Steps

1. Feature inventory with the user (this file, "Inventory").
2. 2-3 design drafts (small single screen and laptop + projector), reviewed by a Fable agent before they go to the user.
3. The chosen draft becomes tasks (here or in the stage-4 plan) for implementers.

## Inventory (answers, 2026-11-28)

- Q1 use: both live performance (projector, editing on the spot) and solo preparation / production (recording, export). Controls used during a show get the most reachable places.
- Q2 screens: base = laptop with the editor + output on a projector; a single small screen (editor and output side by side) must still reach every control.
- Q3 weight: not only a live-coding tool; the user sees it also as an everyday video production tool and for interactive demos. So code is not automatically the main area; the layout has to serve coding, parameter work and scene work.
- Q4 current controls: capture debug view, GPU timings, apply timings and failure details go into a developer view, hidden during a show.
- Q5 wanted later: scene / set-list switching, recording playback + seek, audio reactivity, tap tempo. Unsure: a hierarchy / scene editor (Unity / UE5 style editor), a panel for instructing an AI. The user expects more Unity / UE5-like needs.
- Q6 layout: dockable panels (Unity / UE5 style); start with 2 fixed layouts ("show", "production") switchable with one key, built so free rearranging can be added. Layouts are saved (per project or app-wide: open, Q11).
- Q7 hierarchy / inspector: reserve the place now, contents in 4b or later.
- Q8 AI panel: not now; AI works from outside tools (the app reloads changed files). Keep a possible panel slot in mind.
- Q9 Unity / UE5-like: place console, asset list and transport (play / stop / pause) in this design; reserve inspector and timeline; profiler goes into the developer view.
- Q10 interactive demos: both running inside the app and exporting (standalone app / web page) are possible; written into the spec as future scope, not handled in the UI now.
- Q11 project: a project = folder with shaders, scenes, assets, MIDI map, layout. Layouts are saved app-wide by default (like Unity); a project may override.
- Q12 order: design -> shell (docking, 2 layouts, move current controls, console, asset list, transport) -> 4b (lights / shadow land in the new shell) -> rest of stage 5 (inspector contents etc.).
- Q13 look: keep the dark tokens (`vj-tokens.css`), dense (Unity / UE5 / TouchDesigner direction); do not light up a dark venue.
- Q14 tool: drafts as claude.ai Design artifacts (private), each in small-screen and laptop + projector variants, reviewed by Fable first.
- Note: spec stage 5 (editor, E1-E5) already plans inspector, hierarchy, render-graph view, node editor, timeline. This redesign is the shell those land in.

## Tasks (shell, before 4b; decision 0013)

Design is provisional: after U07 the user tries the shell (also with a projector) and the placement / look is adjusted before 4b.

| id | task | depends | status |
|---|---|---|---|
| U01 | Command registry + keymap table: every action a named command (`createCommandRegistry()`, plain data + functions); keys, buttons and MIDI only invoke commands; move today's shortcuts (Cmd+1..9 editor look, Cmd+Shift+D/L/F, save, function switch) into one keymap; a test that no two commands share a key. | - | done (9b71e23) |
| U02 | Docking shell: pick a docking library (candidates: dockview, flexlayout-react; MIT / ISC only, maintained, React 19, no backdrop-filter) or a small own split/tab layout if none fits; panel registry; two named layouts Production / Show switched by a command (F5); docking state serialisable + versioned, saved app-wide (main process store) with an optional project override; Stage overlay / split becomes the Show layout's centre. | U01 | done (e66f6c2) |
| U03 | Inspector: sections generated from `params` declarations (collapsible, searchable, remembered open state); shared selection store (`createSelection()`, empty until 4b's hierarchy; inspector shows global sections then); move Post, Grade, Full pass, Render, Output placement (+ always-on-top, display), MIDI (16 slots, Learn), Editor look into sections; also the Developer panel: capture debug, GPU timings, apply metrics, failure details move there; delete `OperatorPanel` and the Controls panel. | U02 | done (950c5a7) |
| U04 | Header + console + error strip: transport (play / pause / stop; record disabled placeholder), status chips (iPhone, MIDI, output display / mode / fps), layout switch, latching Bypass and Black panics (Black new: output draws black, editor keeps running); console panel fed by compile / capture / MIDI / scene events (bounded ring buffer); error strip in both layouts ("last good still running"). | U02 | done (3e1e9d2) |
| U05 | Project panel + function tabs: shader list and assets (LUTs, recordings) from the sketch folder; function tabs with overflow menu replace FunctionSwitcher. | U02 | done (805fdb6) |
| U06 | Show layout deck: editor look buttons, MIDI fader banks A/B (from params bindings) + Learn, panics, output state; places reserved (disabled, labelled) for set list / Go, BPM / tap, audio level, elapsed. | U03, U04 | done (merge after d018371) |
| U07 | Narrow window: below a width breakpoint the side panels become a labelled rail + resizable drawer; error strip + one console line stay visible; e2e at 760 x 900 and 1440 x 900 asserting no control is clipped or overflows horizontally (the 4a regression) for both layouts; default layout at first start becomes Production; a Window > Panels menu reopens closed panels, then tabs may be closed. | U03-U06 | todo |

Not in this plan (later): set list / scenes, BPM / tap, audio input, recording + seek, timeline, AI panel, free re-docking UI beyond the two layouts. 4b adds hierarchy, inspector components and the move gizmo (Q15).

## Decision log

- 2026-11-28: plan opened (user agreed: push stage4 as is, stopgap wrap, then redesign).
- 2026-11-28: first drafts (A code-centre, B viewport-centre, C show; each wide 1440x900 and narrow 760x900) on a private claude.ai Design canvas (link kept out of the repo; the orchestrator has it). Fable review: show layout lacked an always-visible error strip and both panics; A's fixed right column cannot take 4b/4c params; missing homes (output placement / always-on-top / display, MIDI 16 slots + learn, full pass, recolor, bloom on/off, scene-view settings, record / seek, audio level); "Presets" drifted from today's editor-look presets and keys clashed (Cmd+1..9); non-text contrast < 3:1 and 26 px targets. Revised: Production = hybrid (left Project / Hierarchy, centre Code | Scene view | Game view, right one searchable Inspector with collapsible sections incl. reserved Lights 4b / SDF 4c, bottom Console / Assets / Timeline / Developer; narrow = labelled rail + drawer + always-visible error strip and console line). Show = error strip over the code, Bypass + Black panics (latching), set list with Go, editor look Cmd+1..9, MIDI banks A/B + Learn, BPM / audio level / elapsed. Proposed keys (not decided): F5 layout switch, Option+1..9 set list, Enter go, Ctrl+Tab function, Cmd+. bypass, Cmd+Shift+. black. B kept on the canvas as the first-draft alternative. Mockups load Inter / JetBrains Mono from Google Fonts only for the mockup; the app keeps bundled fonts.
- 2026-11-28: user: a hierarchy and a scene view with gizmos (move objects in the view) are probably needed. Added a "scene editing" state of the Production layout: Hierarchy tab (scene tree: camera, capture source with point cloud / mask, particles, grid, lights, SDF objects 4c), Scene view tab with tool bar (Q select, W move, E rotate, R scale; global / local; snap; frame selected F; scene-view post / res / rate), move gizmo on a selected spot light, camera frustum, orientation widget; Inspector shows Transform + light + shadow + "Animate" (bind to BPM / audio / code param). Open: when to build the gizmo (spec stage 5 E2 vs 4b).
- 2026-11-28: Q15 (user ok): 4b builds the hierarchy, the inspector and the move gizmo (lights need placing); rotate / scale gizmos and adding objects stay in stage 5. Order stays: design sign-off -> shell -> 4b.
- 2026-11-28: user: design looks fine (provisional; it can change later, the bones are fixed now). Decision 0013 written. Shell tasks U01-U07 added.
- 2026-11-28: U01 merged (9b71e23). Registry per window, one keymap table (`commands/keymap.ts`), clash test. The output page keeps its existing keys (fullscreen, capture debug D, stage-3 view C, panics P / K): the task text wrongly said "fullscreen only"; behaviour kept. Shift / Alt now match exactly. Stage-3 view keys stay in `stage3/view/input.ts` (mode / focus dependent) but are checked against the keymap. Add a key: `useCommand(id, title, run)` in the owning window + a row in the keymap.
- 2026-11-28: U02 merged (e66f6c2). dockview (MIT) chosen (addendum in 0013). Panels kept alive in portals (no remount on F5). Layout file `<userData>/ui-layout.json`, versioned, editor role only; per-project hook returns null. Orchestrator decisions on U02's questions: default layout stays Show until U07 (Production becomes the default once its panels are real, set in U07); closing tabs / floating groups stay off, a panel menu to reopen panels is added to U07. Developer panel moved from U05 to U03 (both would otherwise edit the Controls panel).
- 2026-11-28: U05 merged (805fdb6): Project + Assets panels, function tabs with overflow. New editor-only IPC `assets:list-luts` (no args, `<sketch>/<name>.cube` one level under the sketches root, no symlinks, max 256) accepted by the orchestrator. FunctionSwitcher renders nothing until U03 deletes it with OperatorPanel. Fresh worktrees need `npm run build:wasm` before e2e.
- 2026-11-28: U04 merged (3e1e9d2), U03 merged (950c5a7); App.tsx / app-panels.tsx / architecture.md conflicts resolved by the orchestrator (function tabs, then error strip, then the stage with the capture bar under it). Combined run found a real bug: a tab click was not saved before a layout switch (dock state saved on layout change only) -> also saved on active-panel change; e2e `activateTab` waits for the tab. e2e 102 passed.
  - U04: Black was not new (T410 `blackout`); Bypass and Black are one panic mode (off / bypass / blackout), so Black replaces Bypass and releasing returns to off. Kept (one MIDI slot reads it in thirds). Header transport drives the iPhone clip playback (the only play / pause / stop that exists); Rec disabled. Project name = sketch folder. To show the user at the shell try-out (U07): whether the transport should be labelled "Clip" or stay disabled until a timeline exists.
  - U03: Developer panel in Production only; inspector open state in localStorage `rr.inspector` (versioned) instead of ui-layout.json; the capture bar (iPhone link, record, playback) sits under the stage in the Code panel; Bypass / Black also still in Inspector > Output (now duplicated by the header: remove in U06); Show inspector strip 180 px.
- 2026-11-28: U06 merged. Show = code over a Deck panel (230 px); the Inspector lives in Production only (e2e use `withLayout(editor, 'production', ...)`). A saved dock missing a panel of its layout's default is replaced by the default (`savedDockUsable`). Deck faders are read-only meters of the MIDI slot values (no UI-to-slot command; setting the param directly would skip the slot mapping for enum / bool targets): ask the user at the try-out whether they should be draggable. Learn uses `midi.learn`. Panics only in the header. U07 must fix: at 760 px the header's Output chip runs under the layout button and the capture bar is cut off on the right.
