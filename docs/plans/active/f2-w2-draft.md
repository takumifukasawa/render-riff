# F2 follow-up slices after KC: custom easing editing (EE) and clip loop / speed (LS) — draft r2

Draft 2026-12-21 (orchestrator), from Q-KC6 (`f2-timeline.md` "Slice KC"). r1 -> Fable review (must 7 / should 9 / could 4) -> r2. Each slice gets its own user answers before tasks start; nothing here is decided. Merge into `f2-timeline.md` (and a decision record each) once answered. `tl/` = `apps/desktop/src/renderer/src/timeline/`.


Answered 2026-12-21 (user): Q-EE1 popover from the Detail bar ease Select; Q-EE3 deleting a referenced easing replaces the references with a chosen easing (one undo step); Q-LS3 start trim / split / growing at the start of a clip with speed or loop is refused in v1; Q-LS7 a speed change keeps the content and changes the clip length (refused on overlap). The other questions take the recommended answers (Q-EE4 overshoot allowed as evaluated today; Q-LS1 loop fills the clip; Q-LS2 later cycles drawn faint, not selectable).

## Slice EE: custom easing editing (0033 left it out, `0033-f2-curve-editor.md:34`, `:62`)

What exists (verified):
- Format: `easings?: Record<string, CustomEasing>` (`packages/timeline/src/types.ts:228`); `EasingKey` = `x`, `y`, `interpolation`, `ease?: NamedEasing` + tangents in dy/dx (`types.ts:183-189`). Referenced as `custom:<name>` (`types.ts:40`, `:51`) from curve keys' `ease` (`types.ts:78-83`) and clip `easeIn` / `easeOut` (`ClipEase`, `types.ts:113`).
- Validation: name `/^[A-Za-z0-9_-]{1,64}$/` plus `isId`, which refuses `__proto__` / `constructor` / `prototype` (`validate.ts:38`, `:683`; `packages/scene/src/checks.ts:27-30`); 2..`MAX_CURVE_KEYS` keys, `x` strictly increasing, first `(0, 0)`, last `(1, 1)`, `y` free (`validate.ts:153-182`); no `custom:` inside an easing, unknown name refused (`validate.ts:86-94`).
- Cost of an `easings` change: `checkTimelineEdit` falls back to the full check (`validate.ts:619-624`; full check ~1.5 ms at 50 tracks / 10 000 keys, `f2-timeline.md:197`); the engine rebinds (`apps/desktop/src/renderer/src/host/engine-service/timeline-core.ts:651`); the bound-curve memo is keyed by `easings` identity (`tl/curve-view.ts:134-159`, 0033 D15).
- Evaluation: `bindCustomEasing` = curve segment rules over x (`easing-custom.ts:13-21`); a missing name evaluates as `linear` (`easing.ts:70-76`). Clip weight `min(wIn, wOut)` (`clip.ts:103-109`); numbers blend with `w` unclamped, non-numbers are written only while `w > 0` (`eval.ts:132-143`), so an overshooting custom clip ease already overshoots the value.
- UI: the Detail bar offers `NAMED_EASINGS` only (`tl/TimelineDetail.tsx:106`, `:178-186`, `:326-336`); `interpolationOps` / `clipEaseCurveOps` take `NamedEasing` (`tl/edit-detail.ts:207-211`, `:261-265`). The API already accepts `custom:`: `timeline.setInterpolation` passes `ease: unknown` through (`tl/tangent-commands.ts:59`, `:97-99`; `tl/commands.ts:245-260`, description at `:247` names only named easings) and `timeline.apply` writes `easings` (catalogue says "ease = a named easing", `shared/api/methods-timeline.ts:249`).
- The curve editor is bound to timeline curves (ticks on x: `tl/curve-view.ts:36-67`, `tl/curve-hit.ts:51-73`).

Proposal (r2):
- **Where**: a popover anchored on the ease Select (key ease, clip ease in / out), built like the marker popover (`tl/marker-ui.tsx:28-31`, `createPortal` + `usePopupPosition`): square canvas (x 0..1, y auto-fit, at least -0.25..1.25), name field, key row (x, y, interpolation, ease, tangent mode / slope), Delete.
- **Select**: named easings, then the file's `custom:<name>`, then `New custom easing…` / `Edit "<name>"…`. The Select keeps its width when entries are added (H1, `f2-timeline.md:320`: inputs must not move). `interpolationOps` / `clipEaseCurveOps` widen to `EasingRef`; fix the `commands.ts:247` and `methods-timeline.ts:249` texts.
- **New**: keys `(0, 0)` and `(1, 1)`, `cubic`, `auto` (end keys already get slope 0 at bind, 0028 §3: an S without stored tangents), name `ease`, `ease-2`, …; assigned to the field the popover came from; one undo step.
- **Keys**: add (double-click: value on the curve, `user` tangent = slope there, 0033 U4), move inner keys (x clamped strictly between neighbours, quantum 0.001), delete inner keys; end keys keep x / y, only their interpolation / tangents edit. Handles as 0033 D4 with x in place of ticks (dy/dx). An `ease` segment inside offers named easings only.
- **Rename**: rewrites every reference (curve keys' `ease`, `easeIn.ease`, `easeOut.ease`) in the same op list; refused on an existing name or a bad name; the message quotes the rule and the reserved names.
- **Delete** with references: Q-EE3. No op list may make the document invalid.
- **Popover state**: closes when the easing disappears (undo of New, outside-change takeover, 0029 §2) or the selection changes to another field; a multi-key selection with mixed eases shows the Select empty and the popover edits the easing picked; edits are refused with `busy` while a lane drag or `timeline.apply` drag is open on the file (as other commands).
- **Undo**: one gesture = one `editTimelineDoc` step (one drag, one field, rename / delete with their rewrites).
- **Performance** (acceptance): dragging an easing key during Play at 50 tracks / 10 000 keys stays inside the 0026 frame budget and the 0029 1 ms per-move rule; bench it. Planned fixes: `checkTimelineEdit` re-checks only `easings` and reuses known tracks when the set of easing names is unchanged (references depend on names only, `validate.ts:89-93`); the engine rebinds only clips that reference the changed easing.
- **Limits**: UI cap 64 keys per easing (`too-many-keys`); validation keeps `MAX_CURVE_KEYS`.
- **Commands / MCP** (`commands.run`, one undo step, `{ok: false, reason, message}`): `timeline.createEasing {name?, keys?, assign?}`, `timeline.renameEasing {from, to}`, `timeline.deleteEasing {name, replaceWith?}`; key edits stay on `timeline.apply` (path `['easings', name, 'keys', i]`).
- **Tests** (0027 / 0039): pure ops and the canvas model in vitest; popover React test like `tl/TimelineDetail.test.tsx`; perf bench in vitest; no e2e.

Open questions for the user (recommended first):
- Q-EE1: where to edit: (a) popover from the ease Select (recommended); (b) an "Easing" mode of the curve editor; (c) a panel listing the file's easings.
- Q-EE2: a new easing starts as (a) a smooth S (2 cubic auto keys) (recommended); (b) an approximation of the named easing selected before; (c) linear.
- Q-EE3: deleting a referenced easing: (a) replace references with a named easing picked in the confirm, default `sineInOut` (`edit-detail.ts:40`) (recommended); (b) refuse while referenced.
- Q-EE4: a custom easing on a clip ease in / out that overshoots (weight > 1 or < 0): (a) allow, as evaluation does today (recommended: "back"-like entries); (b) clamp the weight to 0..1.
- Q-EE5: unused easings: kept until deleted (recommended) or removed on save?
- Q-EE6: a project-wide easing library later, or per file only? v1 is per file either way.

| ID | Task | Depends | Status |
|---|---|---|---|
| EE1 | pure ops `packages/timeline/src/easing-edit.ts` (+ vitest): create, add / move / delete key, tangents (rules of `curve-edit.ts:184` with x), rename / delete with reference rewrite; results pass `checkTimelineDoc`; refusal codes. Entry: `easing-custom.ts`, `validate.ts:83-182` | - | done |
| EE2a | canvas model `tl/easing-draw.ts`, `tl/easing-hit.ts`, gesture -> ops model (plain data, vitest like `curve-draw.test.ts`, `gesture-curves.test.ts`). Entry: `tl/curve-hit.ts`, `tl/gesture-curves.ts` | EE1 | done (EE2a branch): `easing-view.ts` (view box, fit with overshoot), `easing-draw.ts` (`drawEasing`), `easing-hit.ts` (`easingKeyHandles`, `hitEasing`), `gesture-easing.ts` (`easingPress` / `easingDragOps` / `easingDeleteSelectedOps`); add key = Alt+click or double-click on the curve; single selected key index |
| EE2b | popover `tl/easing-popover.tsx` + Detail Select wiring, widened ops, state rules (React test). Entry: `tl/TimelineDetail.tsx:106-336`, `tl/marker-ui.tsx` | EE2a | done (EE2b branch): `edit-detail-easing.ts` (Select entries, New = create + assign), `easing-popover.tsx` (kit Popover: canvas, name, delete with replacement), `interpolationOps` / `clipEaseCurveOps` take `EasingRef`; key row (x / y / interpolation / tangent fields) left out: canvas only |
| EE3 | commands `tl/commands-easing.ts` in `tl/commands.ts`, texts `commands.ts:247`, `methods-timeline.ts:249` + test, CHANGELOG | EE1 | done |
| EE4 | perf: incremental check on unchanged name set (`validate.ts:619-624`), selective rebind (`timeline-core.ts:651`), bench drag during Play | EE1 | done (EE4 branch; bench `timeline-easing-drag.bench.test.ts`: median 2.95 ms -> 0.25 ms per move); EER (final-review fixes): the bench gates on incremental / full <= 0.35 measured in the same run (0.10 at load 10), `EASING_NAME_RE` shared, popover keyed per opening |

## Slice LS: clip loop / speed (0035 "Not in this decision", `0035-f2-clip-operations.md:39`)

What exists (verified):
- Clips: `ClipBase = {id, start, duration, pre/postExtrapolation?}` (`types.ts:116-124`); curve clips add `easeIn`, `easeOut`, `curves` (`types.ts:126-130`); activation clips are `ClipBase` (`types.ts:134`). Unknown clip keys are refused (`validate.ts:305-306`, `:330`, `onlyKeys` `:49-52`). Key ticks are clip-relative ints (`types.ts:3-5`, `validate.ts:229-233`) and are not checked against `duration` (`validate.ts:209-246`): keys past the end stay hidden.
- Time map: `sampleClips` writes `r = t − start`, `r = duration` for post `hold`, `r = 0` for pre `hold` (`clip.ts:30-67`); `evalBoundTimeline` uses `r` for the ease weight and every curve (`eval.ts:122-139`); activation tracks only test "inside" (`eval.ts:116-119`).
- Desktop: 21 files in `tl/` add or subtract a clip's `start`. Key positions e.g. `tl/view-model-rows.ts:346`, `tl/gesture-keys.ts:157`, `:240-248`, `tl/curve-view.ts:409`, `tl/record.ts:340`, `:479`; clip bars and ease ramps `tl/lane-draw.ts:86-110`. Curves evaluated at a clip-local tick computed in place: `tl/curve-hit.ts:219`, `:276`; `tl/gesture-curves.ts:347`, `:378`; `tl/curve-draw.ts:206`; `tl/record.ts:494`; `tl/key-field.ts:503`; `tl/edit-tracks.ts:497`; `tl/clip-edit.ts:225`, `:335`, `:374-379` (`addClipInGap` samples neighbours at `r = duration` / `0`).
- Clip growing: `ensureClipAt` (`tl/key-clip.ts:226`; callers `tl/gesture-keys.ts:245`, `tl/gesture-curves.ts:335`, `tl/edit-tracks.ts:523`; also KC paste Q-KC1 a); growing at the start re-bases keys like `trimClipStart` (`tl/clip-edit.ts:446-473`).
- Tangents are value per second of clip-local time (`methods-timeline.ts:249`; 0033 D12).
- Not clip-based: markers (absolute, event tracks, `types.ts:168-174`), audio (one file + offset, `types.ts:201`), director `wrap: loop` (0028 §8). No exporter exists yet (0022 / Q57 fixes only the Marionetter-like shape).
- Format precedent: `audio` / `tempo` were added as optional fields in version 1 (`types.ts:9`, `:229-230`); older builds refuse such a file (unknown key) and show the bad-file banner.

Proposal (r2):
- **Format** (curve clips only, optional, version stays 1; the decision notes the older-build refusal): `speed?: number` in 0.01..100 with at most 3 decimals (stored `speed·1000` must be an integer), default 1; `loop?: {ticks}` int > 0 = cycle length in clip-local ticks.
- **Evaluation**: `u = r·speed`; with `loop`, `u = u − floor(u / L)·L`. Post `hold` (`r = duration`): bind computes `U = duration·speedMilli` in integers; when `U > 0` and `U mod (L·1000) = 0`, `u = L` (end value, not a jump). Bind precomputes per clip; no allocation per frame. Loops fill the clip (Q-LS1). Ease in / out stays on `r` (timeline time). Auto tangents at the cycle seam do not match the next cycle (0033 left loop continuity out): known limitation, written in the decision.
- **Rounding of writes**: K, Record, key drag and paste write `u = round(r·speed)` (half up) from the snapped timeline tick; a rounded tick equal to an existing key replaces it (KC merge rule). Drawn positions `start + (u + n·L) / speed` may be non-integer: drawing only; snap targets round to the nearest tick.
- **Keys in the first cycle**: shown and selectable when `0 <= u <= L` (a key at `L`, the Q-LS5 default, is shown). Later cycles: Q-LS2. Key drag is clamped to `[0, L]` (as the clip clamp, TB6b).
- **Ghost interactions** (if Q-LS2 a): marquee and `timeline.goToKey` (`tl/curves-nav.ts:63`) see first-cycle keys only; scrub snap (`tl/scrub-snap.ts`) snaps to every drawn position; KC paste / duplicate map the playhead to `u` and refuse keys past `L` with `outside-loop`.
- **Tangent units**: stored and shown in the Detail field / readout as value per clip-local second (unchanged meaning); the curve editor draws handles in timeline time, screen slope = stored · speed (`tl/curve-hit.ts:51-56` gets the factor).
- **Helpers**: `localTickAt(clip, r)` and `timelineTicksOf(clip, u)` in `packages/timeline/src/clip.ts`; every site listed above goes through them.
- **Lane drawing**: a divider at each cycle start `start + n·L/speed` (float x); `×1.5` label on the bar.
- **Detail bar** (`tl/TimelineDetail.tsx:160-197`): `Speed`; `Loop` checkbox + `Loop length` in display frames of clip-local time (default Q-LS5, at least one frame).
- **Clip ops**: end trim / end drag change the cycle count only. Start trim, split, `ensureClipAt` growing at the start: Q-LS3. Changing speed: Q-LS7. Duplicate / paste copy the fields.
- **Commands / MCP**: `timeline.setClipSpeed {track, clip, speed, keep?, name?}`, `timeline.setClipLoop {track, clip, ticks | null, name?}`; `timeline.apply` accepts the fields; catalogue text.
- **Export**: when an exporter is written, it passes `speed` / `loop` as fields; baking is that task's choice.
- **Tests**: eval / validate / time map / rounding vitest in `packages/timeline` (post hold at an exact cycle end with speed 0.1, frameLocked, speed < 1); the A0-6 bench (`f2-timeline.md:28`: 50 tracks / 10 000 keys, < 0.2 ms per frame, no allocation) with speed / loop clips; desktop helpers vitest. No e2e.

Rejected (reasons kept for later):
- Loop as `postExtrapolation: 'loop' | 'pingPong'` (Unity post-extrapolate, UE post-infinity; `types.ts:110`): loops only after the clip end and fights the no-overlap / gap model (0035 §3); `loop` inside the clip covers it.
- Reverse (`speed < 0`) and ping-pong: no request; one sign rule more in every helper.
- Cycle offset / clip-in: only if Q-LS3 b is chosen.

Open questions for the user (recommended first):
- Q-LS1: loop count: (a) loops fill the clip, its length sets the count (recommended, AE `loopOut` / Unity); (b) a `count` field the clip end follows.
- Q-LS2: keys of later cycles: (a) dimmed, not selectable (recommended); (b) selectable, editing the shared key; (c) not drawn.
- Q-LS3: start trim, split and K growing a clip at its start, on a clip with speed ≠ 1 or loop: (a) refuse with `retimed` and a message; K outside such a clip creates a new clip in the gap (recommended); (b) add a clip-in `offset` field (Unity "Clip In") so all of them keep the motion.
- Q-LS7: changing speed: (a) keep the content, the clip length changes (Unity / AE) and refuses on overlap with the next clip (recommended); (b) keep the duration (keys past the end appear or vanish: keys are not checked against duration).
- LS decision note (2026-12-21, LSR): the duration of a speed change is rounded (`round(duration·old/new)`), so a round trip is not reversible in duration (speed 1 -> 3 -> 1 turns 100 into 99). Undo restores the exact value.
- Q-LS5: loop length default: (a) last key tick (recommended); (b) the clip duration in local ticks.
- Q-LS4: a looped clip re-fires markers: (a) no, markers stay absolute (recommended); (b) later, with nested sequences.
- Q-LS6: speed / loop on activation clips: (a) no, curve clips only (recommended); (b) allowed with no effect.

| ID | Task | Depends | Status |
|---|---|---|---|
| LS1 | format + eval (+ vitest, A0-6 bench): `types.ts`, `validate.ts:305-370`, `clip.ts` helpers + integer end rule + rounding, `bind.ts:457-535`, `eval.ts:122-139` (`u` for curves, `r` for ease) | - | done (LS1 branch) |
| LS2a | dope sheet: `view-model-rows.ts`, `view-model-keys.ts`, `view-model-hit.ts`, `lane-draw.ts` (dividers, ghosts), `gesture-keys.ts`, `scrub-snap.ts` through the helpers. Entry: `tl/view-model-rows.ts:346`, `tl/gesture-keys.ts:157-248` | LS1 | done (LS2a branch): first-cycle keys in `Row.keys` with `localTick`, ghosts in `Row.ghosts`; `RowClip.cycleTicks` / `speed`; `keyMoveOps` returns `delta` in timeline ticks (LS2b: `gesture-curves.ts:166` recovers keys with `tick - delta`, wrong under speed) |
| LS2b | curves: `curve-view.ts`, `curve-draw.ts:206`, `curve-hit.ts:51-56`, `:219`, `:276`, `gesture-curves.ts:335-378`, `curves-nav.ts`; handle slope factor | LS1 | done (LS2b branch): `CurveInstance.time` + helpers in `curve-view.ts` (`keyTickOf`, `localTickOfInstance`, `unwrappedLocalTickOf`, `isFirstCycleKey`, `cycleTicksOfInstance`); later cycles drawn at `GHOST_ALPHA` with `drawCycleDividers`; curve-line hits only in the first cycle; `screenSlope` / `valueSlope` take `speed`; readouts in `curves-press.ts` at timeline positions. Not done here: `edit-tracks.ts` / `key-field.ts` / `record.ts` (LS2c) |
| LS2c | record / key field / tracks / growing: `record.ts:340-494`, `key-field.ts:503`, `edit-tracks.ts:497-523`, `key-clip.ts:226` (Q-LS3) | LS1 | done (LS2c branch): Record (`recordOps`), the key marker / `keyFieldOps`, `curveValueAt`, `addKeyOps` read curves at `localTickAt` and write at `localWriteTickAt` (a write in a later cycle keys the first cycle at the wrapped u; same tick replaces); `planKeyClip` never grows a retimed clip at its start (`isRetimedClip`): when it is the nearer clip a new clip is made in the gap (Q-LS3 a), end growth unchanged (content kept). No refusal message is needed on these paths |
| LS3 | clip ops + UI + commands: `clip-edit.ts:225-479` (Q-LS3 / Q-LS7), Detail fields, `tl/commands-clip-time.ts`, `methods-timeline.ts` + test, CHANGELOG | LS1 | done (LS3 branch): `setClipSpeed` / `setClipLoop` / `loopDefaultTicks` in `clip-edit.ts`; split / `trimClipStart` / start-edge drag (`gesture-clips.ts`) refuse retimed clips (`retimed`); `heldCurves` reads at `localTickAt`; Detail Speed / Loop / Loop length (frames of clip-local time); `tl/commands-clip-time.ts` (`timeline.setClipSpeed {track?, clip, speed, name?}` without `keep`: Q-LS7 a only); catalogue in `timeline.apply` |
