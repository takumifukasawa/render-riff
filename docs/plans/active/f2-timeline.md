# F2 Timeline (stage 5, E5)

Status: design (started 2026-12-11, user chose F2 after test strategy TS01-TS05).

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

## Acceptance (draft, settled in the design rounds)

To be written after the design rounds.

## Tasks

To be split after the design is accepted.

## Decision log

- 2026-12-11: plan created. Process: draft (facts from the code, the megademo and the decisions above, options, open questions) -> Fable review -> grilling with the user -> decision record -> tasks.

- 2026-12-11 (user): curves need not match Unity. Marionetter matched Unity's AnimationCurve parameters only because the timeline was exported from Unity, and Unity's curve evaluation is unpublished (it was guesswork). F2 picks a well-defined curve function and documents its math.
- 2026-12-11 (user): easing beyond linear / constant (ease-in etc., arbitrary custom easing curves); borrowing UE's curve functions is a fast route (not required). The intended way of using the timeline is close to UE Sequencer.
- 2026-12-11 (user): timeline time should be integer-based (frame counts), not float seconds.

## Progress

- 2026-12-11: design draft r1 written (`.harness/state/reports/F2-draft-r1.md`, 18 open questions, slices A-D); Fable review requested, with the two user inputs above.
