# 0028: F2 Timeline: integer-tick asset, UE-Sequencer-like tracks / clips / easing, bindings by name, timeline as the top layer (changes 0022)

- Date: 2026-12-11
- Status: adopted (user answers U1-U8 to design draft r2, 2026-12-11; designer defaults D1-D20 not objected to)
- Related: 0014 Q33 (separate timeline asset, several per scene), 0014 two-layer params rule, 0015 Q110 / Q111 (Play / Stop), 0018 (the output draws every view), 0021 (API), 0022 (scripts; changed here), 0023 (driven values read-only), 0024 (YXZ degrees, multi-turn), plan [f2-timeline](../plans/active/f2-timeline.md), stage5-roadmap X1 / X2

## Context

- The user's megademo (PaleGL Player + Marionetter) drove the scene from a Unity-exported timeline: time from the sound (else accumulated), snapped to 1/60, `timeline.execute(time)` before actor updates, tracks bound by actor name, property values handed to components by key. Its curves imitated Unity's unpublished `AnimationCurve` evaluation; its marker track never fired and its timeline delta time was broken.
- render-riff has no timeline clock (`ctx.timeline.time` = `HostFrame.time`, `packages/scene/src/runner.ts`), no audio playback, and the F2 hook reserved after the update-before systems. Scripts run in Play only. Script writes go to an output-local override patch whose tuple fields (`transform.t|r|s`) are written whole; a script cannot write a script component's own `enabled`. Component ids added by users / AI are random (`c-` + 10 base-36 chars), so they cannot key a reusable asset.
- User inputs (2026-12-11): curves need not match Unity, pick well-defined math; easing beyond linear / constant, including custom curves; usage close to UE Sequencer; timeline time integer-based.

## Decision

### 1. Asset and time model
- File `timelines/<name>.timeline.json` (0014 Q33), readable long keys (X2): `{format: "render-riff.timeline", version: 1, tickResolution, displayRate: {num, den}, evaluation, duration, easings?, audio?, tracks: [...]}`.
- **Integer ticks** (UE `FFrameNumber` / `FFrameRate` model). `tickResolution` = ticks per second, default **24000**; `displayRate` default **60/1**. `ticksPerFrame = tickResolution × den / num` must be an integer (validate). Every time in the file is an integer tick in int32: timeline `duration`, clip `start` / `duration` / `easeIn.ticks` / `easeOut.ticks`, key `tick` (relative to the clip start), marker `tick`, audio `offset`. All intervals are half-open `[start, start + duration)`.
- Playhead `T` = float64 ticks (`T += dt × tickResolution`). Keys sit on integer ticks; evaluation uses the continuous `T`.
- `evaluation`: `"subFrame"` (default; `T_eval = T`) or `"frameLocked"` (`T_eval = floor(T / ticksPerFrame) × ticksPerFrame`), per timeline (UE Evaluation Type With Sub Frames / Frame Locked).
- Conversions: seconds = `T / tickResolution`; display frame = `T / ticksPerFrame`; `timeline.seek` takes `{tick}` (canonical), `{frame}` or `{seconds}`, unrounded. Editing snaps to display frames; BPM beats round to the nearest tick.
- Tangents are in **value per second** (so changing `tickResolution` never rewrites them).

### 2. Tracks, clips, keys
- track -> clip -> curve -> key (Marionetter's structure, f1-scripts Q57). Track kinds: `property`, `param`, `activation`, `event` (C). Tracks, clips and markers have stable `id`s (op paths address them, SA01); keys are addressed by index. Clips of one track do not overlap (validate). Clip blending is later.
- Property curves: `{property: "transform.t"|"transform.r"|"transform.s", channel: 0..2}` or `{component: "<type id>[#n]", property: "<prop>[.<key>...]", channel?}` (`#n` = the n-th component of that type in list order, 0-based; a script component's type id is its `defineComponent` id). A value that names an entity (e.g. the Main Camera's `live`) is written `{"binding": "<name>"}`. Param tracks: `{param: "<global id>"}`. String / boolean / binding values allow `constant` keys only.

### 3. Curves and easing (the math is the spec; UE compatibility is not a goal)
Segment i: `tick_i <= T_rel < tick_{i+1}` (binary search + last-segment cache; a key's own tick belongs to the segment on its right). Its mode is the **left key's** `interpolation`. `hT = tick_{i+1} − tick_i` (integer > 0), `s = (T_rel − tick_i) / hT`, `h = hT / tickResolution`, `v0`, `v1` the key values. One key -> its value; before the first key -> first value; at or after the last key -> last value.
- `constant`: `v = v0`.
- `linear`: `v = v0 + (v1 − v0)·s`.
- `cubic` (Hermite, `m0 = outTangent_i`, `m1 = inTangent_{i+1}`): `v = (2s³ − 3s² + 1)·v0 + (s³ − 2s² + s)·h·m0 + (−2s³ + 3s²)·v1 + (s³ − s²)·h·m1` (identical to the Bezier `P1 = v0 + m0·h/3`, `P2 = v1 − m1·h/3`).
- `ease`: `v = v0 + (v1 − v0)·E(s)`, `E` = a named or custom easing.
- **Tangent modes** (cubic keys; default `auto`): `user` = one `tangent` for in and out; `break` = separate `inTangent` / `outTangent`, missing = 0; `auto` stores no numbers (numbers present = validate error) and is computed at bind time: end keys 0; inner key with `dL = (v_i − v_{i−1}) / hL`, `dR = (v_{i+1} − v_i) / hR` (seconds): `dL·dR <= 0` -> 0, else `m = (hR·dL + hL·dR) / (hL + hR)` limited to `|m| <= 3·min(|dL|, |dR|)` (Fritsch–Carlson: no overshoot past key values). Neighbours count by value and tick whatever their mode. A cubic segment whose other key has no tangent uses that key's auto value if it is `auto`, else 0.
- **Named easing** `<family><In|Out|InOut>`, families as UE's built-in easing (Sin, Quad, Cubic, Quart, Quint, Expo, Circ), Penner's standard formulas: In: `sine 1 − cos(πs/2)`, `quad s²`, `cubic s³`, `quart s⁴`, `quint s⁵`, `expo (s = 0 ? 0 : 2^(10s − 10))`, `circ 1 − √(1 − s²)`; `Out(s) = 1 − In(1 − s)`; `InOut(s) = s < 0.5 ? In(2s)/2 : 1 − In(2 − 2s)/2`; plus `linear`.
- **Custom easing**: `easings: {"<name>": {keys: [{x, y, interpolation, tangentMode, ...}]}}`, referenced as `"custom:<name>"`. Domain 0..1 reals (not timeline time); evaluated by the same segment rules with `tick -> x`, `h -> x_{i+1} − x_i`, tangents in dy/dx. First key `(0, 0)`, last `(1, 1)`; y may leave 0..1 (overshoot). No `custom:` inside a custom easing.
- **Clip ease in / out** (implemented in A2, UE section easing): `easeIn` / `easeOut` = `{ticks, ease}` (default 0, `linear`), `easeIn.ticks + easeOut.ticks <= duration`. At clip-relative tick `r`: `wIn = r < a ? E_in(r/a) : 1`, `wOut = r > d − b ? E_out((d − r)/b) : 1`, `w = min(wIn, wOut)`. Numbers: `v = base + (clipValue − base)·w` (`base` = the value under the timeline layer, §5; for params the base value). Non-numbers: the clip value while `w > 0`. A clip with ease in must have `preExtrapolation: none`, with ease out `postExtrapolation: none` (validate).
- **Outside clips** (`preExtrapolation` / `postExtrapolation` = `hold | none`, default `hold`; activation and param tracks default `none`, §7): the clip containing `T`; else the last clip ending before `T` if its post is `hold` (its value at `r = duration`); else the first clip starting after `T` if its pre is `hold` (its value at `r = 0`); else nothing is written. Post of the previous clip wins over pre of the next.
- Rotation: per-axis Euler degrees (0024), no shortest-path correction (350 -> 10 turns back 340°; write 370 to go forward), gimbal near ±90° pitch is accepted.
- Later (D): `back` / `elastic` / `bounce`, weighted tangents / CSS `cubicBezier` (both need a solve in time; added so that no weights = today's Hermite).

### 4. Bindings
- A track names a `binding`; the Timeline Director component may hold `bindings: {<name>: <entity id>}` (scene side, ids are fine there). Resolution at bind time (when the timeline, the scene or the director changes, never per frame): (1) the director's table; (2) else the one entity with that name if exactly one exists; (3) else unresolved: the track is not evaluated, shown red, one Console line. Never "first in scene order" (a rename or reorder would move something else).
- `bindTimeline(asset, scene, director) -> BoundTimeline` resolves every curve to `(entity id, override field string, channel)` and keeps the segment caches; `evalBoundTimeline(bound, T, out)` writes into preallocated buffers. A field whose value did not change since the last frame does not touch the patch.

### 5. The one composition order
Entity fields, bottom to top: (1) authored scene; (2) Play-time editor edits (P404); (3) script patch; (4) **timeline layer** (directors stacked in scene order, later on top; within a director a later track wins, warned at bind); -> rendering and `ctx.scene`.
- A higher layer hides the lower value; lower writes are kept (visible again outside clips, in `none` ranges, after Stop). A script write to a field the timeline held in the previous frame warns once per component type ("the timeline overrides it; put the script on a child entity to add to it").
- Fields the timeline holds are read-only during Play and Edit preview ("Driven by timeline"; inspector, gizmo; `scene.apply` -> `invalid`), as 0023. Exception: Record mode (B2) turns the edit into a key op.
- Tuple fields: channels the timeline does not animate take the value of layers 1-3 in that frame. Driven display is per field.
Params, bottom to top: declared default; Post Process Volume push (0014 two-layer rule); live writes (MIDI slot changes, palette / `param.set`, Game view mouse); **timeline param track** through its own write port (not added to `userParams`, not stored as a session value).
- When a track takes a param it remembers the current value as **base**; live writes while it holds update the base. Outside clips (`none`), on Stop, when the director stops or goes, the param returns to base. Seeking before a clip shows base.
- Per param track `liveOverride` (default **off**): off = the timeline wins inside clips; on = a MIDI move on that param pauses that track until Stop or a seek: the paused track stops writing, so the param shows base, which follows MIDI (user, 2026-12-12; replaces "its last value stays"). A restart (Play at the end, Restart) ends the pause like a seek.

### 6. Clock and transport
- One clock per director: `T`, `playing`. Each frame evaluates, then advances: the first Play frame evaluates tick 0. `ctx.timeline.dt` (s) is 0 on pause, on a seek frame and on frames after the end; the frame that reaches the end carries the remaining time. A seek that arrives before the first Play frame starts the Play clock there and calls `onSeek` once; a plain Play from 0 does not.
- Director `wrap`: `loop` (`T mod duration`, subtick kept, no `onSeek`), `hold` (default; stops at `duration`, `playing = false`, end value from the last clip's post extrapolation), `stop` (stops and removes the layer). `playOnAwake` default true: Play starts at 0; Restart = 0; Stop drops the layer and clocks (params back to base). While paused, evaluation and `onTimeline` still run every frame.
- Play-time play / pause / seek per director, independent of Play / Stop. Scripts read a director's `time`, cannot write it. Director `enabled: false` removes its layer and stops its clock; `timeline` renamed = restart at 0.
- Main director = first enabled director in scene order: `ctx.timeline = {time (s), frame, tick, dt, playing}` and `onTimeline` / `onSeek` use it. User shaders get `timelineTime` / `timelineDeltaTime` (main director, seconds; host time when there is none) in A1.
- Frame order (0022 B, kept): update-before systems -> timeline evaluation -> `onTimeline` -> fixedUpdate x n -> update -> lateUpdate -> transforms -> render. Script lifecycle (TL20, user 2026-12-12 "same frame"): the lifecycle is re-synced right after the timeline evaluation, so an activation change runs `onDisable` / `onEnable` (and `start` on the first enable) in the frame it changes, before `onTimeline`. TL20b: an entity the timeline starts disabled gets no `onEnable` / `start` / `onDisable` on the first Play frame (or after Restart); it gets `onEnable` + `start` in the frame its clip begins.
- `timeline.state {director, tick, frame, seconds, playing, previewing, seq}`; `seq` is the **scene seq** (a seek does not advance it, so it cannot identify the evaluating frame). Agreed deviation (TL13): transport / seek / preview answers come after the frame that evaluated the change, and `scene.get {layer: 'live', afterSeq}` additionally waits until the timeline has evaluated the current scene revision. Rationale: a separate frame counter would be a second sequence for clients to learn; waiting server-side keeps `afterSeq` the one read barrier.
- Without a director `ctx.timeline` follows the host clock with `playing: true` (TL05): scripts that gate on `playing` keep running in plain scenes.
- `timeline.stop` = pause + seek to tick 0; the editor's Play Stop stays `play.stop` (the two are different: Play Stop drops the layer and clocks).
- Frame-budget test A1-9 is judged against a control window (no director, same scene, same process) when the machine is degraded (0026 option B, TL14): rationale in the plan's decision log; thresholds on a clean machine are unchanged.
- Panic Safe: track evaluation continues (data, not user code); project scripts' `onTimeline` and events are not called.
- Audio (C): one audio file per timeline from the project's `audio/`, decoded to an AudioBuffer and played by Web Audio in the output window; while it sounds `T = (ctx.currentTime − startedAt + offset − outputLatency) × tickResolution` (unrounded). When it cannot sound (decoding, autoplay refused, no device) the clock runs accumulated, warns, and the audio starts at the current `T` once it can.
- Amended by [0037](0037-f2-c-audio-events-bpm.md) §3 (slice C, implemented 2026-12-19): the audio clock anchors each source start at `when = currentTime + 10 ms` and holds the start tick until it is heard (output timestamp, not `currentTime − outputLatency` alone); `T` never decreases; a gap above 1 s is a seek; `audio.volume`, per-session Mute (`timeline.toggleMute`, not in the file), `avOffsetMs`, a 20 min decode limit, `sinkId none` in background mode; `timeline.state` gains `clock`, `audio`, `evalAt`. The AudioContext is made with the first timeline that has audio (0037 Amendments).

### 7. Activation
- Inside a clip the bound entity's **every component** (primary and script) has `enabled` true, outside (where extrapolation writes nothing) false, through the timeline write port (so script instances get `onDisable` / `onEnable`; works on an Empty). Children are not affected; the scene format does not change. Authored `enabled: false` is true inside a clip (the timeline is on top).
- Activation and param clips default to `preExtrapolation` / `postExtrapolation` = `none` (property tracks: `hold`; param default user 2026-12-12: outside clips the param shows base, so a seek before the first clip shows base): visible inside the clip, hidden outside; an explicit `hold` keeps the entity on after the clip (user, 2026-12-12; UE Spawn / Unity Activation track default). Script instances see the change in the same frame (§6, TL20 / TL20b). A clip with ease in must have `preExtrapolation: none` (an absent field on a param clip counts as `none`; write it explicitly in files to be safe).

### 8. Director component
`{type: "timelineDirector", data: {timeline: "<name>", bindings?: {...}, playOnAwake: true, wrap: "hold", enabled: true}}`. Several per scene (0014 Q33); slice A1 evaluates the first and warns about the rest, A2 evaluates all (§5 order). TL17: one timeline layer per director; a field (channel) two directors animate warns once at bind. The transport / `timeline.state` take an optional `director: {entity, component}` (the shape of `timeline.state.director`; its `timeline` key is ignored; default the main director; unknown = `invalid`); Edit Preview applies to every director. Inspector (TL21): the director's `timeline` field is a Select over the project's timeline files (a missing name is kept and marked, a bad file is listed but not selectable) and has an Edit Preview toggle per director (disabled with a reason in Play, without a usable timeline, or with the director disabled). `previewing` has no push event, so a palette / MCP toggle shows late (B1).

### 9. Edit mode
- Refined by [0029](0029-f2-b1-timeline-editing.md) §5: Preview turns on when the Timeline panel is first shown and stays on until the panel is closed or toggled off (replaces "while the Timeline panel is open" below).
- Edit shows the authored scene unless **Preview** is on. Preview turns on automatically while the Timeline panel is open (UE Sequencer) and can be toggled off; closing the panel or toggling off restores the authored values. Until the panel exists (B1) the per-director toggle in the Director inspector (TL21) and `timeline.preview on|off` are the way to toggle it (the toggle shows a palette / MCP change late). Before the panel exists (A1), `timeline.preview on|off` is a transport / API toggle for tests and MCP.
- During Preview, `onTimeline` runs only for component definitions declaring `previewInEdit: true`; those instances exist only while previewing, get no `start` / `update`, and are dropped when Preview ends.

### 10. Events (slice C)
- Marker `{id, tick, event, arg?}` (arg JSON <= 4 KB) on an event track: every component of the bound entity whose `events[event]` exists is called `(self, ctx, arg)` in list order, Play only. Fired on pass while playing: `(prev, T]`, the start frame `[T0, T]` (a marker at tick 0 fires), across a loop `(prev, end)` then `[0, T]`, several in one frame in tick order. Seeks, scrubs and Edit preview fire nothing (scripts rebuild state in `onSeek`).
- Amended by [0037](0037-f2-c-audio-events-bpm.md) §5 / §6 (slice C, implemented 2026-12-19): handlers are called `(self, ctx, arg, info)` with `info = {tick, time, director}` on enabled, not failed components, after `onSeek` and before `onTimeline`; a seek or scrub release arms its tick (`[S, T]` on the next advancing step); a marker at `duration` fires under `hold` / `stop`, never under `loop`; Panic Safe and the start hold fire nothing; a throwing handler fails its instance (stage `event`); an unknown name warns when its marker is passed. `defineComponent` declares `events`.

### 11. Document ownership and ops (slice B1)
- Refined by [0029](0029-f2-b1-timeline-editing.md) §1-§4: generic ops + replace transactions, one seq series shared with the scene mirror, `timeline.get` / `list` on the editor, echo suppression in main, takeover as one undo step, bad files keep the last valid version.
- The editor owns timeline documents, one undo history per file (not the scene's, 0014 Q33). The output mirrors them (`timelineDoc.snapshot` / `timelineDoc.ops`); autosave as scenes. Timeline edits made during Play **stay** after Stop (an asset, like shaders, 0015 Q111). Creating a track from an entity edits only the timeline (binding by name). Cmd+Z applies to the focused panel's history.
- Ops: JSON `set` / `insert` / `remove`, string path segments address array items by `id`. A file changed outside the app is taken over when the editor has no unsaved edits, else the editor's version wins and the Console says so.
- In A1 main reads / watches the files and sends snapshots (no editor store, no ops).

### 12. AI (X2)
- The format is readable JSON with integer ticks and named easing (auto tangents: no numbers to compute). A1: write the file -> watch -> `timeline.seek {frame}` -> wait on the returned seq with `scene.get {layer: 'live'}` / `capture`. Commands `timeline.play|pause|seek|stop|preview`; API `timeline.state|get|list`; B1 adds `timeline.apply {name, ops}` (same checks and `invalid` errors as `scene.apply`).

### 13. Validation limits
Tracks <= 1000 per file, keys <= 100 000 per curve, file <= 16 MB, marker arg <= 4 KB, ticks within int32, finite numbers, strictly increasing key ticks / x, non-overlapping clips, `ticksPerFrame` integral.

### 14. Changes to 0022
- `onTimeline(self, t, ctx)` and `onSeek(self, t, ctx)` (were `(self, t)`); `t` = main director seconds. `ctx.timeline` gains `frame`, `tick`, `dt`, `playing`.
- 0022's "`onTimeline` also while scrubbing in Edit" is narrowed to definitions with `previewInEdit: true` (§9): Edit otherwise runs no user code (Panic Safe and the SB05 watchdog assume that).
- 0022's open rule "a timeline-written transform wins over scripts" is settled by §5 for every field.

### 15. Package and placement
- `packages/timeline` (pure, no DOM; depends on `packages/scene`): types, parse / validate, curves, easing, bind / evaluate, clock, event pass test. Used by the output, the editor (panel drawing) and X1 players.
- Output: `host/engine-service/timeline.ts` `createTimeline(ctx, deps)` (TS05). Evaluation runs only on the output (0018); the editor uses the same functions to draw.

### 16. Megademo features not carried over
LightControl and Animation tracks merge into property tracks; the key -> component property binder becomes script component props written by property tracks, shader uniforms move through param tracks; ObjectMoveAndLookAt and clip offset position / rotation are dropped (Follow / Orbit + property tracks); `onPreProcessTimeline` is dropped (update-before systems), `onPostProcessTimeline` is `onTimeline`; GLSL sound as the audio source is later; Unity's WebSocket seek / play / stop is replaced by the `timeline.*` commands.

## Rejected

- Float seconds (draft r1): clip overlap, boundary and duplicate-key tests are unstable under rounding; the user asked for integers.
- Time as plain display-frame counts: changing the frame rate re-rounds every key; no keys between frames (audio onsets, beats).
- Frame-locked as the default: 60 Hz steps on a 120 Hz output (kept as a per-timeline option).
- Matching Unity's AnimationCurve evaluation: unpublished, was guesswork in Marionetter; not needed without a Unity export.
- Weighted tangents / 2D Bezier handles now: need a cubic solve in time and constraints against multivalued curves; deferred with a compatible extension.
- Overshoot easings (back / elastic / bounce) now: not in UE's built-in set; custom easing can make them; deferred.
- Entity ids in the asset: breaks reuse across scenes (0014 Q33). Component ids in the asset: random per scene. Name-only binding: scenes with duplicate names cannot use it. "First entity of that name": a rename / reorder silently moves another entity.
- Scripts winning over the timeline (Unity LateUpdate style): seeking would not determine the picture.
- MIDI always winning or a global latch: the picture would depend on hand moves; kept only as the per-track `liveOverride` opt-in.
- Params left at the last timeline value outside clips (draft r1): seeking before a clip would show a clip value.
- Activation via the primary component only (draft r1): script instances get no `onDisable`, an Empty does nothing. Entity-level `active` affecting children: a scene format change for every renderer path; later if needed.
- Edit always showing the playhead values: the authored scene would be hidden whenever a timeline exists. `onTimeline` for every component in Edit: user code in Edit breaks the Panic Safe / watchdog assumptions.
- Retroactive events by default: a seek would fire every earlier marker.
- `<audio>` element `currentTime` as the clock: coarse, jittery updates.
- Embedding the timeline in the scene or sharing the scene undo: already rejected in 0014 Q33.
- One slice A with the editor document store: nothing uses the ops before the panel; split into A0 / A1 / A2 and B1.

## Consequences

- Designer defaults that stand unless revisited (D1-D20 of the draft): track/clip/curve/key with clip-relative ticks; type + prop addressing and `{binding}` values; four interpolation modes with left-key rule; auto tangents computed at bind; `hold | none` extrapolation and `loop | hold | stop` wrap (default hold); timeline on top (§5); untouched channels filled from below; later director wins, main = first enabled; `onTimeline(self, t, ctx)`; evaluation on the output only; Play-time timeline edits kept; track creation edits only the timeline, Cmd+Z per focused panel; events on pass only; AudioBuffer + AudioContext clock with accumulated fallback; Panic Safe keeps evaluating; validation limits §13; Keep after Stop does not cover timeline fields; `packages/timeline`; megademo features per §16.
- Revisit when: a show needs live hands over many params (widen `liveOverride`); scenes need hierarchy-wide activation (entity `active`, scene v8); curve authoring needs weighted handles; per-frame cost of the timeline layer exceeds the frame budget (0026) at the measured scale (50 tracks / 10 000 keys / 100 fields).
- Slices: A0 pure package; A1 read-only playback (files, one director, property tracks, runner hook, composition, Edit preview toggle, `timeline.state` / seq, shader uniforms); A2 params / activation / several directors / clip easing; B1 editor document + Timeline panel; B2 Record; C audio + events + BPM grid; D later items.
