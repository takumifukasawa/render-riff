# 0032: F2 B2b Inspector key markers and click-to-key: a marker per animatable row, a click adds / removes a key at the playhead with Record on or off, never writes the scene (refines 0031 B2b; amends nothing)

- Date: 2026-12-13
- Status: adopted (user answers U1-U5 to design draft r2, 2026-12-13: all recommendations accepted, i.e. U1 a, U2 b, U3 a, U4 b, U5 a; designer defaults D1-D16 not objected to)
- Related: 0031 (D1, D12, D15, D17, D22, D23, M1 / M2 amendments, "B2b"), 0029 (§7 `K`, track choices), 0028 (§5, §11), 0017 (UI08 stable layout), 0026 (frame budget), plan [f2-timeline](../plans/active/f2-timeline.md) (tasks TBK1-TBK7)

## Context

- 0031 left "Inspector row key markers (keyed / animated / not) + click-to-key" as B2b, plus several items "for later". B2a is done (`--full` pass=24 fail=0 at 23dd50a0).
- Facts from the code that shape the design (design draft r2, F1-F13):
  - `recordOps` keys only changed channels; click-to-key needs its own builder. Reusable: `recordableField`, `recordBinding` (D15 / D22), `laterDirectorConflict` (D23), `planTrackClip` (U7), `newPropertyTrack`, `keyInClipOps`, `deleteSelectionOps` (removes empty curves, never clips / tracks). `plannedClip` is not exported yet.
  - Clip end: `curveValueAt` treats it as inside, `planTrackClip` as outside. One helper `clipAtTick` with the `[start, start + duration)` rule is needed.
  - The record notice (`watchRecordKeys`) reads recorder echoes, needs `state.file` and is dismissed when Record turns off, so a Record-off click gets no notice from it. Notice Undo compares the whole value at the inverse op's path, and the inverse of a removal is an `insert` into the parent array, so any edit in that array disables Undo.
  - `timeline.addKey` is enabled for `source === 'api' || focused`; `Command.effects` is per command, so one command cannot be "destructive" only for remove.
  - `press` refusal order is pinned only partly by tests (lane transaction, scene drag, D23).
  - Rows re-render on `script.values` / `script.overrides` (<= 10 Hz) and `useRecordView` re-renders the Inspector on Record state, `timeline.state` and echoes; a lane drag makes a new asset per move (<= 60 Hz).
- Process: draft r1 -> Fable review (28 findings: 4 high / 15 medium / 9 low; 26 applied, 2 answered) -> draft r2 -> user answers (above) -> this record.

## Decision

### 1. User answers (chosen option, rejected options)
- **U1 a: Preview-off values are not supported by the marker.** A click never touches the scene. Key value per channel: the target track's curve value at the key tick when it has one, else the value shown. To change a key's value use Record (Record on turns Preview on). A value fixed with Preview off only changes the scene, as today.
  - Rejected b (support it: scene write with Preview off, a `changed` state, an update action): two documents change per fix, two undos, a fourth marker state, and it needs the stale-stamp fix (value read right after an update) which changes pinned B2a behaviour. Rejected c (Record allowed with Preview off, key only, no scene write): the picture does not follow until Preview is on; amends 0031 D7 / D8.
- **U2 b: tuple click.** A click keys only the channels the track already animates (all channels when the field has no track). Same idea as Record's changed-channel rule (0031 U4 a); a click does not pin Y / Z of an X-only track.
  - Rejected a (always all channels): pins the other channels over the whole clip. Rejected c (one marker per channel): widens the row and does not fit rows that write a value as a whole (Rotation, colour).
- **U3 a: removing the last key.** Only the key goes (empty curves go with it). The clip and track stay, as with Delete in the Timeline panel. Right after a click-made track the notice Undo removes the track too.
  - Rejected b (also remove an untouched click-made track): the same document would depend on where it was edited; a clip extended by the click is no longer the made shape anyway.
- **U4 b: param rows.** A numeric `ParamRow` gets a marker when its param already has a track; the click keys / removes like `K`. Track creation stays with `+ Track`. Without a track the marker is `blocked` ("add the param track with + Track first"). Rows of nested props (Post Process Volume) get no marker either way.
  - Rejected a (no markers on params): the most animated values would show nothing.
- **U5 a: scope.** Markers and click-to-key only; the other items go to later (§5).
  - Rejected b (+ non-numeric keys and `+ Track` choices): amends 0029 §7 (+ 0031 U8 a). Rejected c (+ edit journal): amends 0028 §11 / 0029 §7 (0031 U3 b). Rejected d (both). Each can be asked once the markers are in use.

### 2. Designer defaults (rules)
- **D1 Target.** Record on: its pinned `(file, director)`. Else `env.shown()` with a director (also a panel behind another tab, so the timeline name is in every tip and notice). Panel closed: slots empty (0031 D21).
- **D2 Entity.** Primary selected authored entity only (0031 D12); other selected entities have empty slots.
- **D3 Which rows.** `fieldPathOfRow` (wraps `keepPathOfRow`) gives the path; a row has a slot when `recordableField` accepts it for its kind, or it is a numeric `ParamRow` (U4 b). Decided by row kind, not by state. Nested props have no slot.
- **D4 Key tick** per 0031 D1 / M1; the state is judged at that tick.
- **D5 Cost.** Field index `fieldTrackIndex(asset, resolver, entityId)` (one pass; D15 / D22 / D23 folded in) memoised by asset object; per row O(log clips + channels x log keys); markers subscribe through `useSyncExternalStore` with a selector returning a state token; `KeyMarker` memoised by (token, tip).
- **D6 Frozen during transactions.** While the target file has an open transaction, markers keep the token from the transaction's start and recompute once on commit / cancel (every release path tested).
- **D7 Later director** (0031 D23): marker `blocked` with the D23 text.
- **D8 Earlier director** holding the field: allowed; the tip adds "also held by <director>"; where the target has no curve the key value is the shown value, and the target then overrides it.
- **D9 Structure.** Reuse per the design; no extraction from `recordOps`, only `plannedClip` is exported.
- **D10 Refusals** (0031 D19, output state, clock): Console line + an Inspector note; never cancel another transaction.
- **D11 Undo and notice.** One timeline undo step per click; notice "Keyed <Field> at f<n> in <timeline>" / "Removed key ..." (+ "ease in removed") with an Undo action in the Scene view notice and the Console line (as B2a), plus the same line as an Inspector overlay at the header that does not move the sections (0017 UI08). Notice Undo of a removal checks parent exists, item (id / key tick) absent and neighbours' identities, instead of comparing the whole array. The recorder publishes every step with an origin (`record` | `click`); the notice listens to steps; the dismiss-on-Record-off rule applies to `origin: 'record'` only.
- **D12 Kit part** `KeyMarker`: SVG diamond, `data-state`, `data-blocked`, tokens `--vj-key-marker-{size,fg,fg-muted,keyed,blocked}`, gallery states, kit Tooltip, fixed right-end slot before the Keep button. Markers are not tab stops (`tabIndex -1`); no context menu; keyboard keying stays the panel's K.
- **D13 API.** Two commands: `timeline.keyField {entity, path, director?, frame?, value?}` and `timeline.removeFieldKey {entity, path, director?, frame?}` (`effects: ['destructive']`). `director` is required when no panel shows a timeline. No seek from source `api`: the tick is `frame` or the director's current key frame. `value` given: keyed as is (an existing key's value is replaced). Answer `{seq, file, director, tick, frame, action, keys}`. The `scene.apply` `timeline-driven` hint and the MCP text name `timeline.keyField` first.
- **D14** `commands.list` `checked` (0031 D17): `Command.checked?(args)`, `ApiCommandInfo.checked: boolean | null`, set for `timeline.toggleRecord`; the palette shows a check.
- **D15** The tech-debt "inspector start on a stale stamp, unguarded echo" stays in tech-debt: nothing in B2b reads a stamp (U1 a, no echo).
- **D16 Docs.** This record before the tasks; plan tasks TBK1-TBK7; architecture row; MCP hint text.

Marker states: `untracked` (no track for the field), `animated` (track, no key at the tick on its keyed channels), `partial` (some of the track's channels keyed), `keyed` (all keyed), plus a `blocked` flag with a reason on top (file not loaded, bad-file banner, no output link, director disabled / unresolved, binding problem, later director, script-driven field, clock running "pause to key", param without track). Clicks: Add on `untracked` / `animated` / `partial`, Remove on `keyed`. The click sends the action captured at pointerdown (add on an already-keyed channel is a no-op, never a removal). A key off the frame grid shows `animated` and a click adds a second key (as 0031 D26). Add outside every clip uses the U7 extension with the M2 ease removal; Remove with no key at the tick is refused.

### 3. Editor render budget (acceptance, TBK3)
Fixture: 50 tracks / 10 000 keys, Inspector open on an animated entity with 30 marker rows.
- 1000 lane-drag moves (`source: 'tx'`): 0 index builds, 0 `KeyMarker` renders.
- One commit: 1 index build <= 1 ms; selector pass for 30 rows <= 0.1 ms; only markers whose token changed render.
- 10 s of Play (`script.values` at 10 Hz, `timeline.state` events): 0 index builds, 0 `KeyMarker` renders when no token changes.
- The output frame-budget e2e (TBR2) still passes with the Inspector open on that entity.
- TBK1 bench: index <= 1 ms, state per row <= 10 µs.

### 4. Deferred-item triage (items 0031 left for later)
- Done in B2b: `commands.list` `checked` (D14, TBK5); param rows with existing tracks (U4 b).
- Not needed: the stale-stamp tech-debt (D15).
- Later, not scheduled (each needs its own answer or trigger): non-numeric keys and `+ Track` choices (0031 U8 b; amends 0029 §7), edit journal (0031 U3 c; amends 0028 §11 / 0029 §7), param track creation from UI (0031 U10 b / c; amends 0028 §5), Pilot record (0031 U9 b; needs TBR3c), default key for `timeline.toggleRecord`, nested props (`+ Track` first, 0031 D3), real-time record (0031 U2 b; needs key thinning), timeline drag rebind cost.

## Relation to 0028 / 0029 / 0031

- 0028: none changed (§5 live writes and §11 focus-based undo stay; a click never writes the scene).
- 0029: none changed (§7 `K` and track choices stay; U4 b reuses `K`'s rule for param tracks).
- 0031: none changed. B2b is the follow-up it announced. D17's `checked` is delivered (D14); D12 (primary entity), D15 / D22 / D23 (binding, conflict) and the M1 / M2 amendments are reused as is.
- Would amend if later chosen: U1 b -> pinned `record-session.test.ts` behaviour (stale-stamp fix); U1 c -> 0031 D7 / D8; U5 b -> 0029 §7; U5 c -> 0028 §11 / 0029 §7.

## Rejected (design level)
- A `toggle` action in the session / UI: a value committed between pointerdown and click would turn an add into a removal; actions are `add` | `remove` only.
- Notice from recorder echoes for clicks: clicks have no echo and Record-off has no `state.file`; steps carry the file.
- Per-action `effects` on one command: not supported; two commands.
- Seeking on source `api`: the API has no panel playhead; it takes `frame` or the director's current key frame.

## Tasks

TBK1-TBK7 (table and order in the plan f2-timeline): TBK1 pure model (`clipAtTick`, `fieldTrackIndex`, `markerState`, `keyFieldOps`), TBK2 session + commands + notice from steps (characterization tests for `press` refusals first), TBK3 marker hook + field map + render budget, TBK4 kit `KeyMarker`, TBK5 `commands.list` `checked`, TBK6 wiring, TBK7 e2e. Acceptance (B2b): (1) markers show the four states and the `blocked` flag with its reason for the primary entity against the panel's timeline, layout unchanged across states; (2) a click adds / removes at the key tick with Record on or off, one timeline undo step, notice with Undo in the Scene view, Console and Inspector overlay; (3) the editor render budget and the output frame budget hold; (4) `timeline.keyField` / `timeline.removeFieldKey` give the same file result through `commands.run`; (5) `commands.list` shows `checked`.

## Consequences

- Riskiest: splitting `press` (guarded by TBK2's characterization tests first); the notice moving from echoes to steps (B2a notice tests stay green); D6 freezing must release on every commit / cancel path.
- Revisit when:
  - The editor render budget (§3) is exceeded or the output frame budget regresses with the Inspector open.
  - Users need to fix a value with Preview off and key it (U1 b / c), per-channel markers (U2 c), or a track removed together with its last key (U3 b).
  - Non-numeric keys, the edit journal or param track creation are asked for (U5, §4).

## Amendments from the final review (2026-12-13)

- The action is fixed at pointerdown and sent on click, after a pending typed value commits on blur, so the key holds the committed value.
- Param markers work with nothing selected. The click passes the first authored entity as the carrier, because `pressTail` needs one; a refusal then shows only in the Console. Later: let `keyFieldAt` take param rows without an entity.
- Vector and colour params have one marker per row, on its first line; the other lines keep an empty slot so the sliders align (U2 c stays rejected).
- Locked rows (read-only, driven, Live lock, inactive) keep an empty slot of the same width, with no reason text.
- With Record off, markers follow the Timeline panel's shown file (selection follow, Select, close), so the tip and the click target agree.
- The API refuses script-driven fields with the marker's reason; the `timeline-driven` hint's `commandArgs` carry the director.

## Amendment (decision 0036, 2026-12-15)
- U4 b wording: a param marker without a track is `blocked` and points to `+ Track` > Scene params (the two-step picker), not the old flat menu. Behaviour is unchanged; Q8 (marker creates the param track) stays open.
