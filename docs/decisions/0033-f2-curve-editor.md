# 0033: F2 CE curve editor: Dope / Curves toggle in the Timeline panel, tangent modes as stored + actions, shape-kept key insert, one clip bar per compound property (refines 0029 §9 deferral; amends nothing)

- Date: 2026-12-14
- Status: adopted (user answers U1-U6 to design draft r2, 2026-12-14: all recommendations accepted, i.e. U1 a, U2 a, U3 a, U4 a, U5 a, U6 a; designer defaults D1-D17 not objected to)
- Related: 0028 (§1, §3), 0029 (§1, §7, §9, D5), 0031 (D2, D3, D4, D9, U2), 0032 (§3, D13), 0017 (kit, tokens, design reference), 0026 (frame budget), plan [f2-timeline](../plans/active/f2-timeline.md) (slice CE, tasks CE0-CE7)

## Context

- 0029 §9 deferred "Curve editor and tangent handles" to an own slice after B2. B2a / B2b are done.
- First hands-on (user, 2026-12-14): the user asked whether a curve editor exists (it does not), compared with Unreal Sequencer and Unity Timeline / Animation window, and found Position x / y / z each showing its own clip bar (three identical bars), which was confusing. Order chosen: polish (TP1 / TP2) -> CE -> C. The strip question was to be decided with CE.
- Facts from the code that shape the design (design draft r2):
  - The file already has tangent modes `auto` / `user` / `break` with `tangent` / `inTangent` / `outTangent` in value per second (`packages/timeline/src/types.ts`), validated (`validate.ts:104-145`; key fields are a closed list, `CURVE_KEY_KEYS`), and resolved at bind (`curve.ts`, auto = Fritsch–Carlson, end keys 0, missing break numbers 0). A segment's mode is the left key's `interpolation` (0028 §3).
  - A property track's clip is pushed to every channel row (`view-model-rows.ts`) and only `summary` rows draw (`lane-draw.ts`); `summary` is also the switch for hit test, marquee and "a key stands for all keys at the tick". A press on a clip body always starts a clip move (`planPress`), and UI-made clips span the whole timeline (0031 D3), so a press on a channel row nearly always moves the clip.
  - `PanelSelection` holds keys and clips; the track list has one picked row (`rowSel`), which decides the `K` target.
  - Dope key moves clamp to `[0, clip duration]`, may cross neighbours (re-sorted), and are invalid only on an occupied frame (`gesture-keys.ts`). The drag machine takes one tick (`gesture.ts`).
  - The output's drag cost is already at its line: lane drag p95 0.76-0.83 ms against 0.8 ms (tech-debt 2026-12-13), mostly rebind + evaluate per applied op; `createRowsMemo` rebuilds rows per drag move.
- Reference behaviour of UE Sequencer's Curve Editor and Unity's Animation window Curves mode is from memory, not verified on the web.
- Process: draft r1 -> review (high 6 / medium 14 / low 9; 29 applied, 0 rejected) -> draft r2 -> user answers (above) -> this record.

## Decision

### 1. User answers (chosen option, rejected options)
- **U1 a: place.** A "Dope | Curves" toggle in the Timeline panel switches the right area (Unity model); track list, ruler, playhead, time zoom, transport, Record and the detail row stay.
  - Rejected b (separate Curves panel, UE 5): doubles focus / command rules (0029 §7) and needs time sync between two panels. Rejected c (inline band under a row): tiny bands, no overlay of x / y / z, variable row heights break `visibleRowWindow`.
- **U2 a: compound properties in the dope sheet.** One clip bar on the property row (select / move / resize / ease). Expanded: the bar without keys; collapsed: the bar plus the union of keys. Channel rows draw only their keys over a faint tint of the clip range; a press on the tint starts a marquee, never a clip gesture. Same for vector param rows. A clip holding curves of several properties (API-made only) repeats its bar on each property row. Rows keep today's expanded default.
  - Rejected b (a bar per channel, status quo): three identical bars for one clip, and channel-row presses keep moving the clip. Rejected c (hide channel rows in Dope): loses per-channel key drags in Dope.
- **U3 a: tangent modes.** Stored: Auto / User / Break (as the file has). Actions: Flat (`user`, slope 0; Break: both sides 0), Linear (`interpolation: 'linear'` on each selected key's out segment), Constant (`interpolation: 'constant'`).
  - Rejected b (Unity's per-side Linear / Constant as stored data): conflicts with "the left key decides the segment" (0028 §3), new fields and an evaluation branch.
- **U4 a: shape-kept key insert.** `K` and Alt+click on a cubic segment store `user` with the curve's slope at that time; `auto` neighbours still recompute. Record keeps inserting `auto` keys.
  - Rejected b (new key `auto`): the curve bends around a key added only to refine it.
- **U5 a: value axis.** One shared value axis in CE; Normalize later. A channel can be hidden from its row swatch to read a mixed set.
  - Rejected b (Normalize in CE): touches every gesture (frozen ranges during drags, per-curve scales, no axis labels, no value snap); +1 task.
- **U6 a: scope.** Curves, tangents and the strip fix; previous / next key is included.
  - Rejected b (custom easing editing), c (key copy / paste), d (multi-key scale / select-curve tools): each is its own feature (+1-2 tasks); can be asked after CE.

### 2. Data model
- No file-format change: version 1, no migration. Every CE edit is a generic `set` / `remove` op on key fields.
- Mode switches keep the visible shape: auto -> user stores the resolved slope (end keys 0); user -> break copies to both sides; break -> user takes the side whose segment is cubic, the average only when both are; any -> auto removes the numbers. Non-number keys in a selection are skipped and counted.
- Pure helpers in `packages/timeline/src/curve-edit.ts` (renderer-neutral, X1): `resolvedTangents`, `curveSlopeAt`, `tangentModeOps`, `curvePath`, and the shared Curves view types.
- Per-frame evaluation is unchanged (no new branch in `evalCurve`).

### 3. Designer defaults (rules)
- **D1** Dope / Curves mode and the value range per timeline are panel session state (like `collapsed`); not in the layout or the file. The first entry per timeline frames the shown curves.
- **D2 Shown curves.** Picked row: channel = that curve, property = its channels, binding = its numeric curves, param = its curve(s). No picked row: the curves of the selected keys; neither: every numeric curve, capped at 24 (adjusted from CE-perf). The set is sticky (recomputed on a row-pick change and on entering Curves only). Single-row picking as today. A swatch per shown channel; clicking it hides / shows that channel.
- **D3 Snapping.** Time to display frames (0029 D5); value quantised to half the field's display step (no apply below it), Mod snaps to the value grid; Shift locks the dominant axis, also when pressed / released mid-drag.
- **D4 Handles.** Selected keys only, on sides whose segment is cubic; 48 px along the slope, half the distance to the neighbour key when that is nearer than 96 px; pointer clamped to dx >= 1 px on the handle's side; |slope| clamped to a screen maximum (89°) so numbers stay finite. Drag: auto -> user (mirrored), user mirrored, break one side; Alt+drag breaks first.
- **D5 Drawing.** The curve is the clip value; per segment through the key points (constant = step, linear = line, cubic / ease sampled at <= 2 px; min / max per pixel column when keys are denser); `hold` dashed until the next clip of the curve, `none` nothing; clip ease ranges shaded.
- **D6** Non-number curves, activation and event tracks are not drawn; their rows are dimmed with the reason.
- **D7 Selection.** Entering Curves drops `selection.clips`; Curves commands act on keys only. Click / Shift add / Mod toggle (no range select). Hit priority: own handles of selected keys > keys of selected curves or already selected keys > the curve drawn last; a second click at the same point cycles through coincident keys. Empty drag = box select in time x value. Alt+click on a curve adds a shape-kept key at the nearest frame.
- **D8 Key drag.** The time part reuses `keyMoveOps` (clip range, crossing, occupied-frame invalid). `user` / `break` numbers travel with the key. Gesture input becomes `{tick, value, mods}` (Dope passes value 0); a modifier change re-runs the move with the last pointer. One replace transaction per drag, one apply per animation frame at most.
- **D9 Navigation.** F = frame selection (all shown when none), A = all shown, 8 % padding; F in Dope stays `frameAll`. Mouse: wheel = value scroll, Alt+wheel = value zoom, Mod+wheel / Shift+wheel as B1, middle-drag pans. Trackpad: dx = time scroll, dy = value scroll, pinch = time zoom, Alt+pinch = value zoom.
- **D10 Look.** Tokens `--vj-timeline-curve-{x,y,z,w,scalar-1..8}` (hues apart from the Record red and the invalid mark, contrast-tested); channel letter at each curve's right end; colour props labelled r / g / b / a; hover and drag readout (frame, value or slope). No Stacked view.
- **D11 Keys.** `T` tangent menu (command `timeline.tangentMenu`, enabled with a key selection); right-click key menu (Auto / User / Break / Flat / Linear / Constant / Cubic / Ease) in both views, items run `timeline.setTangentMode` / `timeline.setInterpolation`; Mod+[ / Mod+] previous / next key (`timeline.goToKey {delta}`).
- **D12 Detail row.** One key: frame, value, interpolation, ease, tangent mode and slope fields (User one, Break In / Out, Auto read-only). The slope unit is value per second in the fields and the drag readout (as stored and as `curveSlopeAt`; CE5c). Several keys: interpolation and mode for all ("—" when mixed); no value-offset field.
- **D13 Commands.** `timeline.setTangentMode {mode: auto | user | break | flat, keys?, name?, director?}` -> `{seq, file, keys, skipped}`, `timeline.setInterpolation {interpolation, ease?, keys?, name?, director?}`, `timeline.goToKey {delta}`, `timeline.toggleCurves`, `timeline.frameSelection`, `timeline.frameAllCurves`. From `api`: `keys` required (`[{track, clip, curve, tick}]`, tick clip-relative as `KeyRef`), `name` / `director` required when no panel shows a file (as 0032 D13); view commands enabled for `api` when a panel is registered (as `timeline.frameAll`). `timeline.frameSelection` precedes `frameAll` on F, enabled only in Curves. MCP `timeline.apply` text adds tangent fields, units and mode rules. No curve-sampling API.
- **D14 Record and markers.** Record works the same in Curves; a record drag and a curve drag refuse each other through the open transaction. Key markers are unaffected (curve drags are `source: 'tx'`).
- **D15 Performance.** CE-perf runs first: measure lane-drag output p95 and track-list renders per move, do the per-changed-track rebind from tech-debt, and set the CE lines from the measured values with a stated margin. Bound-curve memo key = (keys array, `tickResolution`, `easings` identity). Canvas redraw at most once per animation frame, visible time range only.
- **D16 Strip implementation.** `summary` is replaced by explicit `drawClips` / `drawKeys` / `hitClips` / `hitKeys` flags set in `flattenRows`; characterization tests of today's press results first, then changed in the same commit with the reason.
- **D17 Docs.** This record before the tasks; plan tasks CE0-CE7; architecture row for `curve-edit.ts`; reference behaviour marked as from memory.

### 4. Not in CE
Weighted tangents (0028 §3 "Later"; needs a format bump and a Bezier time solve), Normalize / Stacked views (U5), custom easing editing, key copy / paste, scale / retime of a key selection, select-whole-curve, loop continuity matching, multi-row selection in the track list, key reduction / thinning (not needed while Record never records with a running clock, 0031 U2 a; real-time record 0031 U2 b needs it; `curvePath` sampling is its base).

### 5. Acceptance (CE)
1. The toggle keeps key selection (clips dropped), playhead and time zoom; Curves shows the picked curves with token colours, labels, value axis, dashed `hold`, shaded ease ranges and readouts.
2. Every gesture (key drag incl. crossing / invalid, Shift / Mod mid-drag, box select, handle drag incl. clamps, Alt break, F / A, mode switches, shape-kept insert) gives the expected file JSON and one undo step (vitest per pure model; one e2e).
3. Dope: one bar per property / vector param; a press on a channel-row tint starts a marquee; clip gestures only on the property row.
4. Commands give the same file result through `commands.run` as the UI.
5. Performance: (a) vitest: path build time and bind counts for 24 shown curves and one curve of 20 000 keys in view; one bind per changed curve per move; (b) e2e: frame intervals during a handle drag and a 500-key value drag inside the 0026 rule; output drag p95 at or under the CE-perf line (gate: the TB3 vitest bench `timeline-mirror-perf.test.ts`, best p95 of 3 runs <= 0.8 ms, not an e2e output-side hook; RC3); no curve-canvas redraw in 10 s of Play without edits.
   CE-perf lines (2026-12-14, measured on a loaded machine, load average ~20): the output's apply + frame per lane-drag move at 50 tracks / 10 000 keys (TB3 / TBR3b vitest benches) is median 0.08-0.14 ms, p95 0.29-0.92 ms after the per-changed-track rebind (before: median 0.54-0.91, p95 1.33-3.05 ms). **CE line: output drag median <= 0.3 ms and p95 <= 0.8 ms** (about twice the measured median; p95 at the old 0.8 ms target, which the loaded runs met 28 of 30 times (TB3 15 of 15, TBR3b 13 of 15), so a check takes the best of 3 runs). The TB3 bench asserts the median line. Panel renders per lane drag move: ~1.8 at CE-perf; 1.00 after CE5b for Dope and Curves key drags (bench `lane-drag-renders.bench.test.tsx` asserts <= 1).

## Relation to 0028 / 0029 / 0031 / 0032
- 0028: none changed (§3 tangent math and the left-key rule stay; weighted stays "Later").
- 0029: none changed; §9's deferral is delivered. §7 `K` keeps its target rule; its inserted key keeps the curve shape (U4 a) on cubic segments.
- 0031: none changed (D2 interpolation / ease of inserted keys stays; Record keys stay `auto`).
- 0032: none changed.

## Rejected (design level)
- Uniform per-pixel sampling: cuts peaks at keys and draws constant segments as slopes.
- Shown curve set following the key selection: clicking empty space would swap the view and its range.
- Bounding Curves key moves by neighbours (r1): differs from the Dope rule users already have.
- Collapsing new property rows by default (r1 D13): changes the B1 / B2 picture and pinned e2e.
- Layout-persisted Curves mode (r1 D1): no per-panel layout slot exists; session state like `collapsed`.
- Curves view commands disabled for `api`: e2e and an AI could not set up a capture of the curves.

## Consequences
- Riskiest: the strip flags (CE2) change pinned press behaviour on channel rows; handle maths across zoom / `tickResolution`; the output drag budget (CE-perf before CE5b).
- Revisit when:
  - CE-perf shows the output drag line cannot hold even with per-track rebind.
  - Users ask for Normalize, weighted tangents, per-side modes, multi-key tools, easing editing or copy / paste (U3 b, U5 b, U6 b-d, §4).
  - Real-time Record is scheduled (key reduction).

## Amendment (user decision, 2026-12-15, UX4 / H3)
- A curve with 0 keys is valid and stays as an empty channel row (see 0029 amendment). The curve editor draws nothing for it (no number type to infer); the first key added fixes the value type.
