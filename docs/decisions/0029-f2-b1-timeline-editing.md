# 0029: F2 B1 timeline editing: editor-owned timeline documents, one seq series, replace transactions, Timeline panel (refines 0028 §9 / §11)

- Date: 2026-12-12
- Status: adopted (user answers U1-U9 to design draft r2, 2026-12-12; designer defaults D1-D7 not objected to)
- Related: 0028 (§1, §2, §6, §8, §9, §11, §12, §13), 0013 (panel place), 0014 Q33, 0017 (UI kit), 0018, 0021 (API), 0026 (frame budget), plan [f2-timeline](../plans/active/f2-timeline.md), stage5-roadmap X1 / X2

## Context

- 0028 §11 decided that the editor owns timeline documents (ops, undo per file, mirrored to the output, autosaved, Play-time edits kept). The code had no store for this: main only reads, watches and pushes snapshots of `timelines/*.timeline.json` (TL07) to both windows.
  - The scene's `SceneDoc` / ops (`packages/scene/src/{history,ops}.ts`) are rooted at entities and carry scene-only checks.
  - Its coalescing folds only consecutive `set`s of one path.
- The external API reaches each window over its own IPC. Scene reads are ordered by the `seq` that `scene.apply` returns and by `afterSeq` on the output. 0028 §6 keeps `afterSeq` as the one read barrier.
- The Timeline panel's reserved place (0013) is Production's bottom tab group `[console, timeline, …]`, with Console first, and the narrow rail. The UI kit (0017) has no ruler / lane / playhead parts.
- Param declarations exist only on the output side (the current WebGPU host). The output has no `timeline.state` push (TL21 reads late).
- The user wants usage close to UE Sequencer (0028 Context) and renderer-neutral code (X1, 2026-12-12).

## Decision

### 1. Documents and ops
- Generic JSON ops in `packages/timeline/src/doc-ops.ts` / `doc-history.ts`. These two import nothing else of the package (fixed by a test), so a second user (e.g. node graphs) can split them out. Paths start at the root; a string segment addresses an array item by `id`, a number by index (0028 §11).
  - `set {path, value}` replaces; `insert {path, index?, value}` inserts into an array; `remove {path}` is the only delete (object keys too, e.g. `easings`).
  - The root replacement `set {path: []}` is used only by an outside-change takeover; `timeline.apply` refuses it.
- Ops are applied, then the whole document is validated once through an injected check (`validateTimeline`). A failure changes nothing.
- **Replace transactions for drags**. `beginTx` keeps the document at the drag start (one reference: documents are immutable). Each move calls `replaceTx(ops)`: undo the transaction so far, apply the ops computed from the start document, validate.
  - A move that does not validate keeps the last valid state. Commit = one undo step; cancel returns the start document (`===`).
  - Gesture models are pure functions of (start document, pointer).
- One history per file: at most 200 steps and 64 MB (counted in bytes; the oldest drop first) (user, 2026-12-12, U6-3). Never mixed with the scene history.

### 2. Editor store, saving, outside changes
- `renderer/src/timeline/` holds `TimelineDocs` = name -> `{doc, status, rev, writtenHashes, pending}` (plain data + functions). There is no Play layer: Play-time edits go into the document and are saved (0028 §11).
- Main gets `timeline:save {name, text}` and `timeline:create {name, duration?, displayRate?}` (editor role only).
  - A save parses and size-checks, writes a temp file whose name does not end in `.timeline.json`, stats it and renames it. Saves are serialized per file.
- Autosave runs 400 ms after a change, waits while a transaction is open and also saves in Play. Every file is flushed before pagehide, a project switch and quit (where the scene flushes).
- **Echoes are stopped in main**: a save puts the written signature and the parsed entry into the scan cache, so its own write is neither re-read nor pushed. Snapshot entries carry a main `rev`; the editor looks only at files whose rev changed. As a fallback the editor keeps the hashes of its last 8 written texts and treats a match as an echo.
- Outside changes, per file:
  - **No unsaved edits, no save in flight and no open transaction**: taken over as one undo step "Changed outside the app"; consecutive takeovers with no editor edit in between merge into one step (user, 2026-12-12, U6-1).
  - **Unsaved edits or an open transaction**: the editor's version wins and overwrites the file at the next save; the Console says so (0028 §11).
  - **The file was deleted**: the doc is dropped if nothing is unsaved, else kept.
  - **The file became bad / unreadable**: the editor keeps the last valid version, its history and the output picture, and shows a banner: "the file on disk cannot be read; the next edit overwrites it / Reload from disk" (user, 2026-12-12, U6-2).

### 3. Mirror and read order (one seq series)
- The editor's scene sync and timeline sync share **one seq counter**. The output mirror accepts `sceneDoc.*` and `timelineDoc.*` batches as "previous + 1".
  - On link and on resync the timeline files travel inside the scene snapshot (`sceneDoc.snapshot.timelines`, one message, so an `afterSeq` wait never sees a new scene with an old timeline; RB3, 2026-12-13); Play / Stop / reset snapshots carry none and the output keeps its files, as it does when a reloaded editor links with `files: null`. `timelineDoc.snapshot {seq, files}` is sent only when the set of files changes (added, removed, loaded); a takeover goes as a root `set` op. `timelineDoc.ops {seq, name, ops}` carries edits; a drag move sends `[...the previous move's inverse, ...the new ops]` as one batch.
- `timeline.apply` / `timeline.create` return `{seq}`. The following `timeline.seek` and `scene.get {afterSeq}` / `capture {afterSeq}` wait on it unchanged (`timelineCoreSettled` reads the mirror seq). There is no second sequence (0028 §6).
- **`timeline.get` / `timeline.list` move to the editor target** (as `scene.get {layer:'authored'}`). `list` shows `unsaved` per file; its `snapshot` is the editor's rev.
- Main stops pushing timeline snapshots to the output; the editor is the only source.
- The output does not validate ops (a batch that does not apply asks for a resync) and does not clear `core.warned` on `timelineDoc.ops`.
- X1: the mirror applier, seq / resync and the event payload live in `timeline-core.ts` (or a new `timeline-mirror.ts`) and do not import `render-host`. `timeline.ts` only wires the endpoint.

### 4. `timeline.apply {name, ops, label?}` (editor target, X2)
- Checks in this order:
  1. Shape, including limits on op count and bytes: `invalid` + `data.path`.
  2. Name missing / bad: `path: ['name']`.
  3. An open transaction on that file: `busy`.
  4. An op that does not apply structurally: `path: ['ops', i]`.
  5. A validation failure: `path: ['ops']` + `data.problems` (the first 5 `{path, message}`).
- One undo step; refusals go to the Console. MCP tools come with it. Their description says: while the editor runs, use `timeline.apply` / `timeline.create`, not direct file writes (unsaved edits win over the file).
- The AI flow: `timeline.get` -> `timeline.apply` -> `timeline.seek {frame}` -> `scene.get {layer:'live', afterSeq}` / `capture`.

### 5. Preview and the `timeline.state` push event
- **Preview** turns on when the Timeline panel is first shown and stays on until the panel is closed or toggled off (user, 2026-12-12, U1; replaces 0028 §9 "while the Timeline panel is open").
  - Closing means: tab closed, narrow drawer closed, or Show layout.
  - Hidden behind another tab of its group (e.g. Console) keeps Preview on.
  - Off at startup until the panel is shown.
  - The editor window's own visibility (minimized) does not count.
  - The state goes to the output on change and on every new link (as `sceneTab.set`).
- The output pushes **`timeline.state`** as an event: `{previewing, playing, seq, at (wall clock: timeOrigin + now), directors: [{entity, component, timeline, tick, playing, wrap, duration, tickResolution}]}`.
  - It is sent on every change (preview, transport, seek, directors, Play / Stop) and every 250 ms while a clock runs.
  - The editor interpolates the playhead from `at` and computes wrap / hold itself.
  - The TL21 inspector subscribes to it too.
- While scrubbing, the local playhead rules and pushed ticks are ignored until pointerup. At most one seek is sent per animation frame, without waiting for answers.

### 6. Params (X1)
- The param list comes from the output (the backend) through a request `params.declared` -> `[{id, type, range, tuple}]`. A track naming a param the backend lacks shows as unavailable.
- Panel rows carry a generic `problem` (`unresolved` | `unsupported`), so X1 capability checks can be added later.
- The editor imports no host / engine module for timeline editing. The panel draws with DOM and 2D canvas, never WebGPU.

### 7. Timeline panel (UE Sequencer-like)
- Layout:
  - Toolbar: timeline Select, transport, frame display, duration, Preview toggle, `+ Track`, zoom.
  - Left: the track list. Right: the ruler and clip lanes with the playhead.
  - Vertical scroll is synced on both sides; horizontal scroll and zoom affect the right side only.
  - Only the keys of the visible time range are drawn.
- Which timeline the panel shows (user, 2026-12-12, U2):
  - The selected entity's director, else the last one shown, at first the main director.
  - The toolbar Select lists the scene's directors and the files no director uses; an unassigned file is edited without Preview, and the toolbar says so.
- B1 edits (user, 2026-12-12, U3):
  - Playhead scrub.
  - Keys: add / move / delete / multi-select; the detail row edits value, interpolation and ease.
  - Clips: move / resize / ease in-out handles / extrapolation.
  - Tracks: add from the selected entity (Transform t / r / s, numeric component props from the schemas, Activation) or a param (`params.declared`); remove; rebind.
  - Timeline duration (frames).
  - `displayRate` / `tickResolution` / `evaluation` are edited through the API and the file only.
- New timeline (user, 2026-12-12, U9):
  - Creates the file (600 frames at 60, 24000 ticks/s, subFrame).
  - Assigns it to the selected director when that director's `timeline` is empty, else adds an entity with a Timeline Director (UE "Add Level Sequence").
  - File creation is not undoable; the scene part is a scene undo step.
  - In Play only the file is created and the reason is shown.
- Every key action is a command (palette / `commands.run`, X2): `timeline.undo|redo` (Mod+Z / Mod+Shift+Z), `timeline.addKey` (K), `timeline.deleteSelection` (Delete / Backspace), `timeline.stepFrame {delta}` (Left / Right), `timeline.goToStart|End` (Home / End), `timeline.frameAll` (F), `timeline.playPause` (Space).
  - These commands are enabled only while the Timeline panel has focus. They come before `scene.*` in the keymap, and `scene.undo` / `scene.delete` are disabled inside the panel.
  - The panel root is focusable and takes focus on pointerdown.
  - Zoom: Mod+wheel (around the cursor); horizontal scroll: Shift+wheel.
- Smoothness:
  - A move whose snapped tick did not change does nothing.
  - Apply / seek run at most once per animation frame.
  - Rows are memoized by track identity.
  - The playhead moves through a ref, not React state.
- Invalid drag positions:
  - Keys stay at the last valid tick (they jump over an occupied frame once a free one is reached).
  - Clips stop at a neighbour's edge.
  - Resize is bounded below by max(easeIn + easeOut, 1 frame).
  - The dragged item is marked while invalid.
- Key selection identity is `(track id, clip id, curve (property + channel), tick)`. After undo / apply / takeover a key is kept selected when the same tick still exists.

### 8. Designer defaults (stand unless revisited)
- D1 Track list rows UE-style: one row per binding (entity) with collapsible property / channel child rows; a collapsed row shows the union of its keys.
- D2 A new key takes the value shown at the playhead.
  - Edit: the editor evaluates the curve with `@render-riff/timeline`; a channel without keys takes the editor scene document's value.
  - Play: the output's live value.
  - Values are edited in the detail row; inspector-edit-to-key is Record (B2).
- D3 Production's bottom group defaults to 280 px (new and reset layouts only; saved layouts unchanged).
- D4 A track created from an entity whose name is not unique is created anyway and shown red ("make the name unique or add a director binding"); only the timeline is edited (0028 §11).
- D5 Time is shown in display frames (seconds in the tooltip). Editing always snaps to display frames; sub-frame ticks only through the API (0028 §1).
  - Amended by [0037](0037-f2-c-audio-events-bpm.md) §4.5 (slice C, implemented 2026-12-19): editing snaps to the snap target, display frames or (with a tempo and Beats on) quarter beats; a position snapped to a beat, marker or key keeps its tick, and frame fields then show up to 2 decimals. Only `K` quantizes keys to beats; Record and the Inspector key markers stay on frames (0037 Amendments).
- D6 New timeline defaults: 600 frames, 24000 ticks/s, 60/1, subFrame.
- D7 The detail row's numeric field: the inspector's `NumberField` moves into the kit.

### 9. Deferred
Curve editor and tangent handles (own slice after B2), custom easing editing, key copy / paste, clip duplicate / split, markers / audio / BPM grid (C), Record (B2), Project panel rename with reference rewrite for timeline files.

## Rejected

- Generalising `SceneDoc` for both documents: touches the scene's Play / runtime / keep layers; regression risk beyond B1 (kept as tech-debt).
- Timeline-specific ops (`addKey`, `moveClip`, …): a larger AI vocabulary and per-kind inverses.
- Scene-style coalescing for drags (draft r1): it folds only consecutive `set`s of one path. Key moves across neighbours are `remove` + `insert` with shifting indices, so a drag would keep one entry per pointer move.
- Echo detection by comparing the editor's last text with each snapshot (r1):
  - Scans are asynchronous, so an older echo arriving after a newer save looks like an outside change and rolls the document back.
  - It also serializes every file on each snapshot.
- A separate mirror seq returned by `timeline.apply` (r1): a second sequence for clients to learn (0028 §6).
- Keeping `get` / `list` on the output: an apply -> get race over separate IPC paths.
- Applying a takeover when the file turned bad (drop the doc, r1): loses the only valid copy, the history and the picture exactly when an outside writer broke the file.
- Preview tied to "the tab is in the layout": always on with the default layout, which hides the authored scene in Edit.
- Preview tied to "the tab is in front": off whenever Console is read (same tab group, where timeline warnings appear), and each switch logs a line and rebuilds `previewInEdit` instances.
- A pin option on top of that: not needed with the adopted rule.
- `timeline.state` at frame rate, or the tick only on the Scene / Game view frame stream: needless traffic, or absent when those tabs are hidden.
- Param list from `host/post-params.ts` imported by the editor: ties timeline editing to the current engine's post chain (X1).
- Panel-local key handlers: not reachable from the palette / API (X2), and they would conflict with the dispatcher's `scene.*` bindings.
- A curve editor in B1 (U3 b): 2-3 more sessions before the first usable panel.
- A minimal B1 without ease handles (U3 c).
- Undo history cleared on takeover (U6-1 a): an outside (AI) change could not be undone.
- Step-count-only history limit (U6-3 b): 16 MB snapshots per step.
- B1 without "New timeline" (U9 b / c): the panel could not start a timeline.

## Consequences

- `timeline.get` / `list` change target (output -> editor); existing e2e that write a file and read `timeline.list` see the editor's rev in `snapshot`.
- The output's timeline files come only through the editor link; without an editor link no timeline is evaluated (output alone cannot Play anyway).
- TL21's late `previewing` (tech-debt) is closed by the push event.
- Revisit when:
  - Validate + apply in the editor exceeds ~1 ms per move at 50 tracks / 10 000 keys.
  - The output's rebind during Play-time drags breaks the 0026 budget (then rebind per changed track by identity, as in tech-debt "rebind on every scene identity change").
  - A second document type needs the generic ops (split the package).
  - Users ask to keep Preview off while the panel is open.

## Amendment (user decision, 2026-12-15, UX4 / H3)
- Deleting the last key of a channel keeps the channel: the curve stays with `keys: []` (an empty row). A track whose keys are all gone stays; only an explicit track delete removes a track. An empty curve is valid in the file and binds as "writes nothing" (the authored / base value shows); K, the Inspector marker and Record add to the existing empty curve.

## Amendment (decision 0036, 2026-12-15)
- §7 track choices: the toolbar `+ Track` opens a search + tree picker (entities and scene params) and each entity row has a `+` for its properties, replacing the flat menu. Adding an entity writes a clipless property track.
- `K` on the Scene params row has no targets and shows "Select a property row to key"; `K` on an entity row is unchanged.
