# 0031: F2 B2 Record mode: field edits become keys at the playhead, B2a now, key markers / Pilot / params / journal later (refines 0028 §5, 0029 §7 / §8; amends nothing)

- Date: 2026-12-13
- Status: adopted (user answers U1-U10 to design draft r2, 2026-12-13: all recommendations accepted, i.e. U1 a, U2 a, U3 b, U4 a, U5 a, U6 a, U7 a, U8 a, U9 a, U10 a; designer defaults D1-D27 not objected to)
- Related: 0028 (§3, §5, §7, §11), 0029 (§1, §5, §7, §8 D2 / D5), 0026 (frame budget), 0021 (API), plan [f2-timeline](../plans/active/f2-timeline.md) (B2-1..3, tasks TBR1-TBR6), tech-debt (held set is display-only)

## Context

- B2 acceptance (plan): B2-1 an inspector / gizmo edit while recording becomes a key op at the playhead; B2-2 without Record, driven fields stay read-only; B2-3 recording a field with no track creates the track and clip.
- Facts from the code that shape the design (design draft r2, F1-F19):
  - `setEntityValue` / `beginValueDrag` are the scene's generic write functions, used by many non-field callers (component add / remove, DnD, Align to View, structural edits). Routing inside `scene-edits.ts` would also route those, and `scene-edits.ts` imports nothing from `timeline/`.
  - The editor never sees timeline values: frame `overrides` are the script patch, and the timeline layer stores per-channel numbers / weights, not a patch. Gizmo drags start from authored values.
  - `addTrackFromChoice` keys every channel from the document value at a tick clamped to `duration - tpf`; it offers top-level `def.props` only.
  - Undo is per file; `scene.undo` is off inside the Timeline panel; source `api` counts as outside text.
  - `beginValueDrag` opens a scene transaction: `scene.apply` is busy, undo / delete are off, load / Play / Stop closes the drag.
  - `resolveBinding` checks the director table before the unique name. `pilot.ts` knows nothing of the timeline.
- Process: draft r1 -> Fable review (33 findings: 7 high / 17 medium / 9 low; 32 applied, 1 answered) -> draft r2 -> user answers (above) -> this record.

## Decision

### 1. User answers (chosen option, rejected options)
- **U1 a: slice.** B2a is built now: router, recorder, effective values, inspector + gizmo record, toolbar Record button + Scene view REC badge, U3 b Undo action, one e2e. B2b follows directly: key markers + click-to-key, then the items U3 c / U9 b / U10 / U8 b leave for later (see "B2b").
  - Rejected b (everything in one B2): delays the first usable version and drags the risky undo rework into it. Rejected c (B2a only, B2b re-asked later): the follow-up is already scoped, re-asking costs a round trip.
- **U2 a: Record in Play.** Record works in Edit Preview and in paused Play. While a clock runs Record is suspended (the button shows the reason) and driven fields are read-only again.
  - Rejected b (real-time record while playing): needs key reduction / thinning, its own slice. Rejected c (Edit only): loses the "pause Play, fix a value" flow.
- **U3 b: undo of a record step outside the panel.** Status quo (Cmd+Z in the Inspector / Scene view is the scene undo; timeline undo needs Timeline panel focus) plus, after each record step, "Keyed <field> at f<frame>" with an Undo action (runs `timeline.undo` on that file) in the Scene view badge and the Console. Source `api` always uses the scene history.
  - Rejected a (nothing): the target of Cmd+Z stays invisible. Rejected c (edit journal: one stamp counter over scene and record commits, Cmd+Z outside the panel takes the newest): amends 0028 §11 / 0029 §7 and touches every scene edit's Cmd+Z; needs opus and its own vitest matrix. Left for after B2a if users ask (TBR5).
- **U4 a: which channels of a tuple get keys.** Channels whose value changed (against the gesture's own start value, tolerance half the field's display step) plus channels that already have a curve in that clip. A gizmo rotation usually changes all three Euler channels, so it keys all three.
  - Rejected b (always all channels): a small X move would pin Y and Z.
- **U5 a: field with no track.** The recorder creates the track and a clip `[0, duration)` and keys the playhead (same shape as `+ Track`).
  - Rejected b (only fields with a track record; others edit the scene): B2-3 would not be met. Rejected c (ask each time): a prompt per first edit; an unwanted track is one undo / delete.
- **U6 a: first key at a non-zero frame.** Only that key; its value holds over the whole clip, frame 0 included (UE-like, from memory).
  - Rejected b (also key the previous value at the clip start, Unity-like): creates motion the user did not make; a second key gives motion when wanted.
- **U7 a: track exists, playhead outside every clip.** Extend the previous clip to the right up to playhead + 1 frame (no key shift); with no previous clip extend the next clip to the left (its keys shift; only when it has at most 2000 keys, else the b behaviour). `none` extrapolation does not block it; an `easeIn` region moves with the start.
  - Rejected b (new 1-key clip in the gap): no interpolation to neighbours, the value jumps. Rejected c (refuse): dead end for a normal edit.
- **U8 a: numeric fields only** in B2 (Transform and numeric component properties, as `+ Track` offers).
  - Rejected b (constant keys for bool / string / binding values, plus `+ Track` choices): extends 0029 §7 track choices and costs one more task; left for B2b or later (TBR1b).
- **U9 a: Pilot.** Not in B2: on a camera held by the timeline Pilot refuses to start and shows the lock reason (as the existing lock note). B2b may add it.
  - Rejected b (Pilot records `t` + `r` in one step): today's Pilot does not know the timeline and its view follows the document pose; needs the view to follow the effective pose first (TBR3c).
- **U10 a: params edited in the editor UI** (palette, param rows) never record; the live-write rule stays (timeline wins when a track holds the param). MIDI and Game view mouse never record in any option.
  - Rejected b (key into existing param tracks) and c (also create param tracks): both change 0028 §5 "live writes update base" for UI writes only (TBR1c if asked later).

### 2. Designer defaults (rules)
- **D1 Key tick.** One shared helper "the frame the picture shows" (`subFrame`: nearest frame; `frameLocked`: floor), used by `K` and Record, clamped to the last frame `duration - tpf` for keys and track creation. Edit Preview: an off-frame playhead seeks there first. Paused Play: no seek (no `onSeek`, a `liveOverride` pause stays); the key goes to that frame. `K` in B1 changes from round to this rule (wording of 0029 §7 / D5; behaviour change is small and stated here).
- **D2 Key value.** Existing key: value only. Insert: take the neighbour's interpolation / ease. New curve: `cubic` + `auto`. Refines 0029 D2 (the value source is shared with Record).
- **D3 New tracks** are built by the recorder with its own channels and values, through a builder shared with (and extracted from) `addTrackFromChoice`, which keeps its behaviour. Id `<binding>.<prop>`, clip `[0, duration)`, `hold`. Top-level props only (nested props need `+ Track` first).
- **D4 Ease weight.** A typed inspector value is the key value. A gizmo / scrub record where the clip's ease weight `w < 1` is refused ("inside the clip's ease; move the playhead"), because the object would move by `w`·drag.
- **D5 No scene write.** A recordable edit never writes the scene; with Record on, the authored value of a recordable field cannot be edited. In Play the badge / row tip distinguishes "keyed" (stays) from "Play edit" (dropped at Stop). Refines the 0028 §5 exception.
- **D6 One owner for a record gesture.** It pins `(file, director, entity id, target track / clip, tick)` and the resolver at the press, and holds the timeline replace transaction and a scene gesture lock (`editorSceneBusy` true, so the scene-transaction guards hold). One `end` / `cancel`; cancel on Escape, pointer capture lost, panel close / another file shown, Record off, Play / Stop, scene load, project switch, file bad / dropped, output link lost. At most one move per animation frame; Escape returns the start document (`===`); a refused move keeps the last valid state.
- **D7 Record state.** Off at startup, not persisted. Turns off when: the panel closes, Preview turns off, the shown timeline changes to any other file (another director's selection included), project switch, bad / unassigned file. Suspended (button shows the reason) while a clock runs (U2 a), there is no output link, or the shown director is disabled / unresolved. Gizmo record also needs a Scene view frame at the record tick; inspector record does not.
- **D8** Record on turns Preview on (Edit).
- **D9 Indicators in B2a.** Toolbar Record button (red, `aria-pressed`), red playhead / ruler, Scene view badge "REC <timeline> f<frame>" (+ the U3 b Undo action). Inspector key markers and click-to-key are B2b.
- **D10 Not recordable:** script-driven-only fields (Play), param-bound rows, params (U10 a), anything MIDI / palette / mouse writes.
- **D11** `enabled` / Activation are not recordable (0028 §7).
- **D12** Authored entities only; the first selected entity only.
- **D13** Pilot per U9.
- **D14** Gizmo rotation continuity (V605) starts from the stamped frame rotation.
- **D15 Binding** (through `createBindingResolver` / `resolveBinding`): (1) an existing track whose binding resolves to the entity and has the field; (2) else the first table key (key order) that resolves to the entity; (3) else the name, if it resolves to this entity; (4) else refuse with the resolver's problem text.
- **D16 Effective values.** The output adds the selected entities' held fields (from the effective scene it renders) to the frame `overrides` and the values event, stamped `{director: tick}`; in Play and Edit Preview; nothing is computed or allocated when nothing is selected. Only the primary (first) selected entity is computed (D12 records the primary only; cost does not grow with the selection). While something is selected and the timeline evaluates, `script.values` is re-sent at most every 100 ms in Play even when nothing is held, because the stamp's ticks change each frame and a record start needs them (RR3 corrected the text to the implementation). The stamp also carries the timeline snapshot version and the primary's id, and a consumer may require both to match the editor's current values. The inspector shows the written value locally until a values event with a matching tick arrives.
- **D17** `timeline.toggleRecord` (palette / `commands.run`), no default key (a key binding is deferred, recorded here); enabled / checked state visible in `commands.list`; `timeline.state` stays output state.
- **D18** Routing uses the editor's bind of the shown asset (resolution only), cached by (asset, scene, director data identity). The held set stays display-only (tech-debt note kept).
- **D19** Refuse (Console + inspector refusal) while the file has an open lane transaction, a bad-file banner, `timeline.apply` in flight, or a scene transaction is open; a refusal never cancels the other transaction.
- **D20 Docs.** This record is written before the tasks. Other docs touched by the tasks: tech-debt status line, architecture row, `scene_apply` MCP hint.
- **D21** One editor-wide Record toggle in the Timeline toolbar; the target is the timeline the panel shows.
- **D22** A field whose entity does not resolve by D15 is refused with the resolver's text ("make the name unique or add a director binding"); no track is created (0029 D4 stays for `+ Track`).
- **D23** Refuse when any later enabled director's timeline has a track on the same field of the same entity (static, resolution only; may refuse where the later track does not hold at this tick). Two tracks of the shown timeline on one field: record into the winning (later) track.
- **D24** The API never records: `scene.apply` is unchanged (`timeline-driven` + hint `timeline.apply`); commands with source `api` never record.
- **D25** Router `edit/field-edit.ts` (`setFieldValue`, `beginFieldDrag`, with a `source`); only the field call sites (inspector rows, post-process rows, gizmo) switch to it. `scene-edits.ts` gains no timeline import.
- **D26** Sub-frame keys from the API: a record at the next display frame adds a second key; no special case.
- **D27** Two directors on one file: the record edits the file for both; a binding chosen from the panel director's table may not resolve for the other (the existing red row).

## Contracts shared by TBR1 / TBR2 / TBR3

- **`{director: tick}` stamp.** TBR2 attaches to every effective-value payload (frame `overrides`, values event) a map from director to the tick it was evaluated at. TBR3 starts a gizmo / scrub gesture only when the stamp for the pinned director equals the record tick; it waits up to 2 frames, else refuses ("waiting for the picture"). Typed inspector edits need no start value. The payload is a plain DTO (no class, no engine types).
- **Pinned target type.** One plain-data type produced by TBR1 and held by TBR3's session for the whole gesture: `(file, director, entity id, target track / clip, tick)` plus the resolver pinned at the press. TBR1's pure functions take it as input and return ops; TBR3 owns lifetime, locks and cancel; nothing re-resolves mid-gesture.
- TBR1 owns D1 (shared frame helper), D3 (builder), D15 / D22 / D23, U4-U7. TBR2 owns D16. TBR3a owns D6 / D7 / D19 / D25; TBR3b the gizmo rules (D4, D14, U9 a refusal); TBR4 owns `timeline/commands.ts` (D17).

## B2b (follow-up, after B2a)

- First: Inspector row key markers (keyed / animated / not) + click-to-key (TBR4b).
- Then, left for later and not scheduled: U3 c edit journal (TBR5, opus), U9 b Pilot recording (TBR3c), U10 b / c param recorder (TBR1c), U8 b constant-key recorder + `+ Track` choices (TBR1b), a default key for `timeline.toggleRecord`, nested props, real-time record (U2 b). Each needs its own user answer or a trigger (see "Revisit when").

## Relation to 0028 / 0029

- Under these answers none of 0028 / 0029 is changed: U3 b keeps 0028 §11 / 0029 §7 (focus-based undo); U10 a keeps 0028 §5 (live writes update base); U8 a and U9 a add no track choices or Pilot behaviour.
- Refined, not changed: 0028 §5 exception (D5: a recordable edit writes a key, not the scene), 0029 D2 (value source shared with Record), 0029 §7 / D5 `K` tick rule (D1, round -> shared helper).
- Would amend if later chosen: U3 c -> 0028 §11 + 0029 §7; U10 b / c -> 0028 §5 params; U8 b -> 0029 §7 track choices.

## Rejected (design level)

- Routing inside `scene-edits.ts` (draft r1): the write functions are generic and shared with structural edits; a wrong route writes the wrong document.
- Editor-side evaluation of every held field per frame (r1): unbounded frame cost; effective values are restricted to the selection (D16).
- A gizmo starting from authored values: the object would jump to the authored pose; it starts from the stamped frame value.
- Reusing `addTrackFromChoice` as is: it keys every channel from the document value and clamps differently.
- Record that also cancels the other transaction on refusal: loses the user's open drag (D19).
- Persisting Record across sessions: surprising keys on the next edit (D7).

## Amendments after the B2a final review (user, 2026-12-13)

- **Paused Play off a frame (review spec M1 / state M4).** Adopted: a record press in paused Play starts when the shown frame's stamp tick rounds to the same display frame as the key tick; the key goes to that nearest frame (at most half a frame from the shown pose); no seek in Play (D1 unchanged). Rejected: refusing with "step to a frame (, / .) first" (correct keys, one more step every time); seeking to the frame on press in Play (changes D1, runs scripts' `onSeek`).
- **U7 extension into a clip ease (review spec M2).** Adopted: extending a clip sets the ease on the extended side to 0 (extend-start: `easeIn`, extend-end: `easeOut`), the key notice says so ("ease in removed"), and the same undo step restores it. Rejected: refusing with a reason (dead end for a normal edit, the reason U7 c was dropped); a new gap clip (the value jumps, U7 b was dropped).
- **Small typed changes (review spec L3, orchestrator).** A typed inspector value is keyed whenever it differs from the shown value by more than 1e-6 (float noise only), not by half a drag step: D4 makes the typed value the key value.

## Tasks

TBR1-TBR6 (B2a; table and order in the plan f2-timeline): TBR1 pure recorder, TBR2 effective values, TBR3a session + router + inspector, TBR3b gizmo, TBR4 UI, TBR6 e2e. TBR5 (journal) exists only if U3 c is chosen later; there is no TBR5 in B2a.

## Consequences

- The frame path changes (TBR2); guarded by the selection restriction and the frame-budget acceptance.
- `K` rounds by the shared helper (small behaviour change from B1).
- Revisit when:
  - One move with a left extension at 50 tracks / 10 000 keys exceeds 1 ms validate + apply.
  - The output cost of a 60 Hz record drag exceeds p95 0.8 ms at 50 tracks / 10 000 keys.
  - Users ask for undo of record steps from the Inspector / Scene view without the Undo action (U3 c), Pilot recording, param recording, or non-numeric keys.
