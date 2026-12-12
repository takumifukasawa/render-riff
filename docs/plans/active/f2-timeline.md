# F2 Timeline (stage 5, E5)

Status: design accepted (decision [0028](../../decisions/0028-f2-timeline.md), 2026-12-11); slice A0 next.

## Goal

A timeline asset per scene that drives the scene by time, as in the user's megademo (PaleGL Player + Marionetter): time from the sound position (else accumulated), seekable, tracks that write component props / params by name, activation, markers / events calling component functions, `onTimeline` / `onSeek` for scripts, edited in a Timeline panel.

## Already decided (do not re-open without a reason)

- 0014 Q33: separate asset `timelines/<name>.timeline.json`, referenced by a scene component that plays it (PlayableDirector / Level Sequence actor); a scene may have several. Not embedded in the scene file.
- 0013: Timeline panel place reserved in Production's bottom group and the narrow rail.
- 0015: virtual cameras animated by the timeline; Orbit yaw / pitch are params (timeline-bindable).
- 0022 (F1): `ctx.timeline.time` (equal to `ctx.time` until F2); `onTimeline(self, t)` after the timeline writes values, before fixedUpdate, also while scrubbing in Edit; `onSeek(self, t)`; `events` declared in `defineComponent({events})`, called by event tracks. Frame: update-before systems -> timeline evaluation (only when the scene has a timeline) -> onTimeline -> fixedUpdate x0..n -> update -> built-in -> lateUpdate -> transforms -> render. Props are Animatable, reachable by name. A timeline-written transform winning over scripts is an F2 rule.
- 0022 / f1-scripts Q57: no Unity Timeline export; fit the general structure of the Marionetter JSON (animation curves by property name, activation, light, markers / signals), with readable long keys (X2), not its shortened keys.
- 0024: rotation stored as YXZ degrees; multi-turn keys.
- TS05: engine-side code goes to `host/engine-service/timeline.ts` as `createTimeline(ctx, deps)`, plus an `areas.json` row.

## Acceptance (per slice; the design is decision 0028)

Logic is checked with vitest on plain functions; e2e only for cross-window / GPU paths.

### A0 `packages/timeline` (vitest only)
- A0-1 parse / validate: unknown kinds, overlapping clips, non-integer or out-of-int32 ticks, duplicate key ticks, non-integral `ticksPerFrame`, auto keys carrying tangents, ease + `hold` on the eased side, limits (0028 §13) rejected with a path; round-trip gives the same JSON.
- A0-2 curves: known values of constant / linear / cubic / ease; missing tangent = 0; auto tangents (ends 0, extremum 0, Fritsch–Carlson limit); `user` / `break`; a key's own tick belongs to the right segment; clip end -1 tick / exactly; sub-frame value between two integer ticks matches the formula; `frameLocked` constant within one display frame; binary search + segment cache equals a linear scan over 10 000 keys; multi-turn (0 -> 720 linear midpoint 360).
- A0-3 easing: every named easing has `E(0)=0`, `E(1)=1`, known midpoints, In / Out / InOut symmetry; custom easing end-key checks and evaluation; clip ease in / out weight function (used in A2).
- A0-4 bind: the same asset bound to two scenes with different component ids gives the same values; a duplicated name stays unresolved; `{binding}` values resolve to entity ids; `#n` picks the n-th component of a type.
- A0-5 clock: first step evaluates tick 0; pause does not advance; `dt` is 0 after a seek; loop keeps the subtick; `hold` / `stop` ends; 0.1 s dt clamp; event pass test (`(prev, T]`, start frame inclusive, loop wrap, tick order).
- A0-6 bench: 50 tracks / 10 000 keys / 100 fields `evalBoundTimeline` under 0.2 ms per frame, no allocation per frame.

### A1 read-only playback (vitest + one e2e)
- A1-1 runner: frame order update-before systems -> evaluation -> `onTimeline(self, t, ctx)` -> fixedUpdate; an update-before system's write to a timeline field does not render; `ctx.scene` and `ctx.timeline {time, frame, tick, dt, playing}` follow the main director.
- A1-2 composition (0028 §5): a script write to a timeline-held field stays in the patch and shows outside the clip; one warning per type; untouched tuple channels come from the layers below.
- A1-3 engine-service: Play starts at 0, Stop removes the layer, Restart goes to 0, seek calls `onSeek` once, loop wrap does not; Panic Safe keeps evaluating without project `onTimeline`; a second director is warned and ignored.
- A1-4 main: read / list / watch `timelines/*.timeline.json`, bad file -> `.bad`, a change re-sends the snapshot.
- A1-5 Edit preview toggle: on applies the layer at the playhead, off restores authored values; `onTimeline` only for `previewInEdit: true` definitions.
- A1-6 driven display: timeline-held fields read-only in the inspector / gizmo, `scene.apply` refused with `invalid`.
- A1-7 shader uniforms `timelineTime` / `timelineDeltaTime` follow the main director (host time without one).
- A1-8 e2e (one spec): a hand-written timeline (Cube `transform.t`, light `intensity`); Play -> `timeline.seek {frame: 120}` -> wait on the returned seq -> `scene.get {layer: 'live'}` values and a readback pixel; Stop restores; Edit + `timeline.preview on` + seek gives the same values.
- A1-9 performance: at the A0-6 scale the output frame time p95 stays within the 0026 budget; hold / pause frames do not rebuild the view.

### A2 params, activation, several directors, clip easing (vitest)
- A2-1 param track writes every frame inside clips without touching `userParams` / session values; outside clips, on Stop and when the director stops the param returns to base; seeking before a clip shows base; live writes while held update base.
- A2-2 `liveOverride` on: a MIDI move pauses that track until Stop or seek; off: the timeline wins.
- A2-3 activation toggles every component's `enabled` of the bound entity (script instances get `onDisable` / `onEnable`; works on an Empty; children untouched).
- A2-4 several directors: later in scene order wins with one warning; main = first enabled.
- A2-5 clip ease in / out blends from base by the weight; non-numeric fields switch while `w > 0`.

### B1 editor timeline document + Timeline panel (vitest + one e2e)
- B1-1 panel model edits produce ops; undo per timeline file, never mixed with the scene undo; Cmd+Z follows the focused panel.
- B1-2 `timeline.apply` checks like `scene.apply`; Play-time timeline edits survive Stop; outside file changes are taken when nothing is unsaved.
- B1-3 Preview turns on with the panel and off when it closes (authored restored); toggle works.
- B1-4 e2e: drag the playhead -> the Scene view picture changes (seq wait); add a key, Cmd+Z removes it.

### B2 Record mode (vitest)
- B2-1 an inspector / gizmo edit while recording becomes a key op at the playhead; B2-2 without Record driven fields stay read-only; B2-3 recording a field with no track creates the track and clip.

### C audio and events (vitest + one e2e)
- C1 events fire per 0028 §10 (pass only, never on seek); unknown event / missing component warns once; Panic Safe skips project events.
- C2 audio clock mapping with a fake AudioContext (latency, pause, seek, accumulated fallback when audio cannot sound).
- C3 BPM grid snaps to the nearest tick; Show deck "Elapsed" shows the main director time.
- C4 e2e: a short wav; after 1 s the timeline tick and the audio position differ by at most one display frame, also after a seek.

### D (later)
Weighted tangents / `cubicBezier`, back / elastic / bounce, clip overlap and blending, entity-level `active`, retroactive events, Keep after Stop for timeline fields, GLSL sound, set list references.

## Tasks

New e2e area (proposed, add in TL01 / TL07): `timeline` = `packages/timeline/**`, `apps/desktop/src/renderer/src/host/engine-service/timeline.ts`, `apps/desktop/src/main/timeline-*.ts`, `apps/desktop/src/shared/api/methods-timeline.ts`, `apps/desktop/src/renderer/src/timeline/**`; specs: `timeline.spec.ts` (new in TL11). `host/engine-service/timeline.ts` is also added to the `output` composition point's neighbourhood like the other engine-service sections.

| id | task | model | scope (files) | acceptance | test_scope (paths / areas) | status |
|---|---|---|---|---|---|---|
| TL01 | `packages/timeline` scaffold: types of 0028 §1-2, §13 (asset, tracks, clips, curves, keys, easings, director data), `parseTimelineFile` / `validateTimeline`, tick helpers (`ticksPerFrame`, conversions); add the `timeline` area to `areas.json` | opus | `packages/timeline/**`, `apps/desktop/e2e/areas.json`, workspace config | A0-1 | `packages/timeline/**`; areas `timeline` | done |
| TL02 | Curve evaluation: segment search + cache, constant / linear / cubic / ease, tangent modes (auto computed), named + custom easing, extrapolation `hold` / `none`, clip ease weight function | opus | `packages/timeline/src/{curve,easing,clip}*.ts` | A0-2, A0-3 | `packages/timeline/**`; areas `timeline` | done |
| TL03 | `bindTimeline` / `evalBoundTimeline`: binding resolution (director table, unique name, unresolved), type + prop addressing to override fields, `{binding}` values, preallocated output, unchanged-field skip, `frameLocked`; bench | opus | `packages/timeline/src/{bind,eval}*.ts` | A0-4, A0-6 | `packages/timeline/**`, `packages/scene/src/override.ts` (read); areas `timeline` | done |
| TL04 | Clock (`create` / `step` / `seek`, wrap `loop` / `hold` / `stop`, pause, dt rules) and the event pass function | sonnet | `packages/timeline/src/{clock,events}*.ts` | A0-5 | `packages/timeline/**`; areas `timeline` | done |
| TL05 | `packages/scene`: `timelineDirector` component type + validation; `onTimeline(self, t, ctx)` / `onSeek(self, t, ctx)` / `previewInEdit` in `defineComponent`; `ctx.timeline {time, frame, tick, dt, playing}`; runner timeline hook after update-before systems; reserved-hook warning updated; `index.d.ts` bundle for scripts | opus | `packages/scene/src/{script,runner,core-components,types}.ts`, scripts type bundle | A1-1 (runner part) | `packages/scene/**`; areas `scene ops / packages/scene`, `scripts runner` | done |
| TL06 | Composition (0028 §5): timeline layer above the script patch in `effective`, its own write port (incl. `enabled` of script components for A2), held-field set, warning on script writes to held fields, untouched channels from below, driven-field export for the editor | opus | `packages/scene/src/override.ts`, `apps/desktop/src/renderer/src/host/script-output.ts` | A1-2 | `packages/scene/**`, `apps/desktop/src/renderer/src/host/script-output.ts`; areas `scene ops / packages/scene`, `scripts runner` | done |
| TL07 | main: `timelines/<name>.timeline.json` read / list / watch, size check, `.bad`; snapshot to output and editor over IPC (no writes) | sonnet | `apps/desktop/src/main/timeline-*.ts`, `apps/desktop/src/shared/*timeline*.ts`, preload | A1-4 | `apps/desktop/src/main/timeline-*.ts`; areas `timeline`, `project / files` | done |
| TL08 | Output `host/engine-service/timeline.ts` `createTimeline(ctx, deps)`: one director (others warned), clocks on Play / Stop / Restart, runner hook wiring, Edit preview client (`previewInEdit` instances), Panic Safe, `timeline.state` with the frame seq | opus | `apps/desktop/src/renderer/src/host/engine-service/timeline.ts`, `host/engine-service.ts` (wiring), `host/engine-service/context.ts`, `host/protocol.ts` | A1-3, A1-5 | `apps/desktop/src/renderer/src/host/engine-service/timeline.ts`; areas `timeline`, `play / restart` | done |
| TL09 | User shader uniforms `timelineTime` / `timelineDeltaTime` (main director seconds, host time without one) | sonnet | `apps/desktop/src/renderer/src/engine/engine.ts` and the user shader prelude that declares `time` | A1-7 | `apps/desktop/src/renderer/src/engine/**`; areas `shader compiler`, `timeline` | done |
| TL10 | Commands `timeline.play` / `pause` / `seek` / `stop` / `preview` (palette + `commands.run`), API `timeline.state` / `get` / `list` + MCP tools; seek returns the seq that `scene.get` / `capture` wait on | sonnet | `apps/desktop/src/shared/api/methods-timeline.ts`, `apps/desktop/src/main/api/**`, `apps/desktop/src/renderer/src/api/**`, `apps/desktop/src/renderer/src/commands/**`, `tools/rr-mcp/**` | A1-8 (API part) | `apps/desktop/src/shared/api/methods-timeline.ts`; areas `MCP / API`, `palette / commands`, `timeline` | done |
| TL11 | Editor: "Driven by timeline" read-only fields (inspector, gizmo handles), `scene.apply` refusal for held fields (0023 analog) | sonnet | `apps/desktop/src/renderer/src/inspector/**`, `scene-view/**`, `apps/desktop/src/renderer/src/api/**` | A1-6 | `apps/desktop/src/renderer/src/inspector/**`; areas `inspector`, `scene view / gizmo`, `MCP / API` | done |
| TL13 | `timeline.seek` / transport return a seq that `scene.get` / `capture` `afterSeq` honour; timeline.spec uses it | sonnet | host/engine-service/timeline*.ts, afterSeq source, e2e/timeline.spec.ts | A1-8 (seq) | areas `timeline` | done |
| TL14 | A1-9 judged against a no-director control window in the same process (0026 option B) | sonnet | `apps/desktop/e2e/timeline.spec.ts` | A1-9 | areas `timeline` | done |
| TL15 | vitest: fixtures / backmap after the timeline uniforms; related selection for shader-compiler | sonnet | `crates/shader-compiler` fixtures, vitest related config | - | `shader compiler` | done |
| RF1 | Final-review fixes, code side 1 (F2 review findings) | sonnet | see `.harness/state/instructions` | review | - | done |
| RF2 | Final-review fixes, code side 2 (F2 review findings) | sonnet | see `.harness/state/instructions` | review | - | done |
| RF3 | Final-review fixes, documentation side (CHANGELOG, 0028 write-back, user doc, tech-debt, UBO comments) | sonnet | `CHANGELOG.md`, `docs/**`, `sketches/README.md` | review | - | done |
| TL12 | e2e `timeline.spec.ts` (A1-8) with a sample timeline in the e2e seed, and the A1-9 frame-budget measurement | sonnet | `apps/desktop/e2e/timeline.spec.ts`, `sketches/timelines/**` (seed) | A1-8, A1-9 | `apps/desktop/e2e/timeline.spec.ts`; areas `timeline` | done |

Order (revised 2026-12-11, user: run what can run in parallel): TL01 / TL05 / TL09 in parallel (TL05 and TL09 do not need packages/timeline; TL09 falls back to host time until TL08 wires the director) -> TL02 / TL04 / TL07 (after TL01) -> TL03 -> TL06 (after TL03, TL05) -> TL08 -> TL10 / TL11 (parallel) -> TL12. A2, B1, B2 and C tasks are split when A1 lands.

## Decision log

- 2026-12-11: plan created. Process: draft (facts from the code, the megademo and the decisions above, options, open questions) -> Fable review -> grilling with the user -> decision record -> tasks.

- 2026-12-11 (user): curves need not match Unity. Marionetter matched Unity's AnimationCurve parameters only because the timeline was exported from Unity, and Unity's curve evaluation is unpublished (it was guesswork). F2 picks a well-defined curve function and documents its math.
- 2026-12-11 (user): easing beyond linear / constant (ease-in etc., arbitrary custom easing curves); borrowing UE's curve functions is a fast route (not required). The intended way of using the timeline is close to UE Sequencer.
- 2026-12-11 (user): timeline time should be integer-based (frame counts), not float seconds.
- 2026-12-11: draft r2 (integer ticks, curve / easing math, bindings without ids, one composition order, slices A0 / A1 / A2 / B1 / B2 / C) after the Fable review of r1 (30 findings, all applied or answered).
- 2026-12-11 (user answers to r2 U1-U8): U1 ticks + display rate (24000 / 60); U2 sub-frame default, frame-locked per timeline; U3 named easing (sine..circ In / Out / InOut) + custom easing in A0, clip ease in / out in A2, back / elastic / bounce and weighted tangents later; U4 names + director bindings table, unique-name fallback, ambiguous = unresolved; U5 `timelineTime` / `timelineDeltaTime` shader uniforms in A1; U6 timeline wins by default, per param track `liveOverride` (default off: on = a MIDI move pauses that track until Stop or seek), in A2; U7 activation = every component of the bound entity itself (no children, no format change); U8 Edit Preview on while the Timeline panel is open (toggleable; closing / off restores authored), `onTimeline` in Preview only for `previewInEdit: true` (narrows 0022); A1 keeps a transport / API preview toggle. Designer defaults D1-D20 stand. Recorded as decision 0028; A0 / A1 split into TL01-TL12.

## Progress

- 2026-12-11: design draft r1 written (`.harness/state/reports/F2-draft-r1.md`, 18 open questions, slices A-D); Fable review requested, with the two user inputs above.
- 2026-12-11: draft r2 written, user answered U1-U8; decision 0028 written; acceptance and tasks TL01-TL12 (A0 / A1) filled in.
- 2026-12-11: paused by the user (machine load). TL01: WIP f7b1dc8 on `takumifukasawa/tl01` (acceptance nearly met: package, types, parse / validate, tick helpers, `timeline` area with `packages/timeline/**` only; vitest 70 pass, fast checks pass; `harness check --since 4b75e41` not run yet, e2e-select test to re-run). TL05 and TL09: read only, no commits (worktrees `tl05`, `tl09` at 40e7008). TL09 found 4 shader kinds that see `time` (crates/shader-compiler, packages/render-graph, packages/vfx, packages/field, host/render-host.ts): widen its scope on resume. Resume notes in `.harness/state/reports/TL01.md`, `TL05.md`, `TL09.md`.
- 2026-12-12: resumed. TL01 merged (fba3641; check pass=20). TL05 merged (ad26f5c; check pass=19, fail=1 = scene-gizmo e2e, tech-debt known, passed alone). TL05: without a director `ctx.timeline` follows the host clock with `playing: true` (not false as planned: scripts that gate on `playing` keep running in plain scenes). TL08 wires the director via `setTimelineEvaluatorScriptRunner` / `seekScriptRunner`; `previewInEdit` is only a flag until TL08.
- 2026-12-12: TL02 / TL04 / TL07 / TL09 / TL03 merged (conflicts only in CHANGELOG, packages/timeline index / README: both sides kept). TL03 bench: ~6-7 µs/frame at 50 tracks / 10 000 keys / 100 fields (A0-6 limit 0.2 ms); added `evalCurveInto` to avoid boxed doubles; residual heap growth from V8 boxing recorded in tech-debt. Open (A2): activation clips with the default `hold` extrapolation keep the entity enabled outside the clip (0028 §7 literal) — user (2026-12-12): activation clips default to `none` (recorded in 0028 §7; implement in A2: validate / parse default and bind).
- 2026-12-12: TL12 e2e `timeline.spec.ts` (A1-8, A1-9) with seed `sketches/timelines/e2e-sample.timeline.json`. A1-9 at 50 tracks / 10 000 keys / 100 fields, 8 s of play: 960 frames, vsync 8.3 ms, p95 9.9-10.2 ms, max 10.4 ms, 0 intervals over 2.5 vsync (3 runs); asserts p95 <= 1.5 vsync and over-2.5-vsync <= 1 % of frames; paused / held frames: mesh `rebuilds` unchanged. Finding: `timeline.seek`'s `seq` is the scene seq (a seek does not advance it), so `scene.get {afterSeq}` / `capture {afterSeq}` return at once and can show the frame BEFORE the seek (2 of 3 runs in Edit preview): the spec polls the live value / pixel instead. A fix needs a seek-bound frame counter in `afterSeq` (A2 or a follow-up).
- 2026-12-12: TL06 merged (e417eb7; check pass=20, rerun fail=1 scene-gizmo passed alone). Open for A2: (a) script instances see an activation change one frame late (lifecycle sync runs before evaluation) — re-sync after evaluation or accept; (b) the runner holds one timeline layer: several directors stack as layers or merge into one apply (0028: later director wins).
- 2026-12-12: TL08 / TL10 / TL11 / TL12 merged (checks pass=20 fail=0 after merges; CHANGELOG conflicts kept both sides). UIF5: ui-layout F5 failure was stage1-ux afterEach not waiting for the restored sketch (test isolation, not TL), fixed. TL12 found `timeline.seek` returns a seq that afterSeq does not honour (the scene seq does not advance on seek): the spec polls instead; TL13 added to fix it and switch the spec to afterSeq.
- 2026-12-12: A0 + A1 final review (4 perspectives, sonnet): 20 findings, 2 medium (seek lost across Play / Stop; `.bad` copy target could be a symlink), none high. Fixed in RF1-RF4 (RF4: a seek before the first Play frame calls onSeek once). Accepted: held-set cache staleness in the editor (tech-debt). Deferred to A2 / B: activation default `none`, Edit Preview UI, director `timeline` dropdown. `harness check --full` after the fixes: pass=23 fail=1 = window-split A11 (tech-debt, passed alone 25/25). A0 + A1 done.
- 2026-12-12: TL13 `timeline.seek` / `play` / `pause` / `stop` / `preview` answer after the next frame that evaluated the change (also in Edit Preview, where a seek made right after Preview on used to answer at once because the clock did not exist yet: that, not a missing seq, was TL12's stale read). The returned `seq` stays the scene seq; `scene.get {layer:'live', afterSeq}` additionally waits until the timeline has evaluated the current mirror revision (`timelineCoreSettled`), so a revision that arrives after the evaluating frame is not read unevaluated. No parallel counter.
- 2026-12-12: TL14 A1-9 flake (passed alone, failed ~half of the runs with the smoke specs): the cause is the machine, not the timeline. In 3 of 13 runs the output dropped to ~60 Hz for the whole test (control window, same 50 cubes and no director, 8 s: p95 16.3-17.0 ms, max 25-26 ms, vs 8.9-9.3 ms / max 9.4 ms in a quiet run; vsync 8.3 ms = 120 Hz); the timeline windows matched the control each time (16.4-16.7 vs 16.3-17.0 ms; quiet 8.9-9.3 vs 8.9-9.3). A1-9 now measures a control window first and judges per decision 0026 option B: a window passes inside the budget (p95 <= 1.5 vsync, 3+ vsync hitches <= 1 %), or, when the control is itself outside it, when p95 <= 1.25 x the control's and hitches <= the control's + 1 %; up to 3 windows. The 1.25 factor leaves room for the p95 jumping between the 1-vsync and 2-vsync bins at the same load (control 16.8 vs timeline 9.2 in one run, 16.4 vs 16.7 in others) while a timeline that costs more shows as p95 above the control's or outside the budget with a clean control. Thresholds on a clean machine are unchanged. 6 consecutive `run-check.sh timeline.spec.ts` passes at load average 7.4-14.3.

