# 0036: F2 adding tracks in two steps: `+ Track` adds an entity or a scene param, a `+` on each entity row adds its properties, one search + tree picker (amends 0029 §7 track choices; refines 0032 U4 b text; no file format change)

- Date: 2026-12-15
- Status: adopted (user answers 2026-12-15 to draft r1 and review `0036-review`: Q1 c, Q2 a, Q3 a, Q4 a, Q5 directly, Q6 keep only `+ Track`-made rows, Q7 no; Q8 left open)
- Related: 0017 (kit, layout stability, design reference), 0026 (frame budget), 0028 (§2, §5), 0029 (§1, §4, §7, D2, D4, UX2, UX4 / H3 amendment), 0031 (D3, U5 a, U8), 0032 (U4 b), 0033, 0035, plan [f2-timeline](../plans/active/f2-timeline.md)

## Context

- Today the toolbar `+ Track` is one flat menu (`trackMenuItems`, `edit-tracks.ts`): the selected entity's choices, then "Scene params" with one sub-header per first id segment. The output declares hundreds of params (`vfx.pointcloudAvoid.color.alpha`); the menu is long and hard to read. The kit `Menu` is flat (headings, prefix type-ahead), with no submenu and no search field.
- The file has no binding list: a binding row exists while a track names it (`buildRows`). A property track with `clips: []` is already valid (`checkClips`; used in `commands-clip.test.ts`, `curves-press.test.ts`), shows as an empty binding row (red when unresolved) and has no targets (`trackTargets` = `[]`), so UX2 is not disturbed.
- Each param track is a top-level row labelled with the full id; the per-prefix headers exist only in the menu.
- The Inspector marker (0032) and Record (0031 D3) create a property track per field directly. A param without a track is `blocked` ("add the param track with + Track first").
- User direction (2026-12-15): two steps, UE Sequencer-like; the user finds Unity Timeline hard to use.
- References (official docs, 2026-12-15; "unconfirmed" = not found on an official page):
  - UE Sequencer: `+ Track` > Actor To Sequencer lists actors with the level selection on top and a search bar; each binding has its own Track (+) (Components; a component track has its own Track (+) for its properties); typing filters the `+ Track` menu; the binding menu shows common properties first; unbound tracks (Camera Cut, Audio, Event) are added straight from `+ Track`. (dev.epicgames.com/documentation/en-us/unreal-engine/sequencer-track-list-in-unreal-engine, .../cinematic-actor-tracks-in-unreal-engine.) "Animated only" filter: unconfirmed.
  - After Effects: no add step; every property is in the twirl-down with a stopwatch; U reveals properties with keyframes or expressions, UU modified ones (Animation > Reveal Animating / Modified Properties; helpx returned 403, confirmed via manual excerpt and community answers). Timeline search field: unconfirmed.
  - Cinema 4D: Create > Add Property Tracks on the item selected in the Timeline; Show Animated hides items without tracks; Link View to Object Manager; Show Search Bar is a live display filter (help.maxon.net/c4d/r21/us/html/10613.html, help.maxon.net/c4d/2027/en-us/Content/html/10610.html).
  - Blender: no add step (inserting a key makes the F-curve); channels nest object > action > group > F-curve; Only Show Selected, Only Show Errors, channel search with Multi-Word Match (docs.blender.org/manual/en/4.0/editors/dope_sheet/introduction.html, via search snippets; the page returned 403).

## Decision

1. **Empty entity row = a property track without clips (Q1 c).** No new key, no format or API change.
   - `+ Track` > entity inserts `{id: <binding> (made unique by uniqueFileId), kind: 'property', binding, clips: []}` (one undo step "Add <name>"). The placeholder stays when real tracks arrive; it is what keeps the row.
   - After the last real track under an entity goes, the row stays only when its placeholder exists (it was added through `+ Track`, Q6). Rows the Inspector marker, Record, `K` or the API created disappear with their last track, as today. Nothing writes a placeholder on removal.
   - Binding-row actions go by binding name: Remove removes every track with that binding (placeholder included); Rebind renames all of them. This works on empty and unresolved rows (today `rowTrackIds` gives `[]` there).
   - Known costs: `timeline.list` `tracks` and `MAX_TIMELINE_TRACKS` count the placeholder; adding / removing it is a full bind once (as any track); API readers learn "a property track without clips = a bound entity with nothing animated" (MCP tool text says so).
2. **Toolbar `+ Track` picker** (search + tree, §5):
   - "Entities": every authored scene entity in Hierarchy order and indentation (kit `ListRow` tree look), the Hierarchy selection first and active, so `+ Track`, Enter adds it (Q4). In Play the list is the authored scene.
   - "Scene params": an expandable branch holding the param tree (§4). A leaf creates the param track at once (today's `addTrackFromChoice`), one undo step (Q5). No group step, no empty params row.
   - Taken: an entity is "Already in the timeline" when a binding of this timeline resolves to its id through the panel's current director (table first, then name), or, for an unresolved duplicate, the binding equals its name. Two entities named `Cube` both show; adding one makes one red row (0029 D4) and both taken. A renamed entity shows as not taken; the red row's tip points at Rebind. A param with a track is "Already has a track".
   - After adding an entity, its row is selected and its property picker opens (Q3); Escape leaves the empty row.
3. **Per-row `+`** on binding rows, in a reserved slot at the row's right end (dim, full on hover / selection; 0017 layout stability), and "Add track…" in the row's context menu. The picker lists Transform (Position, Rotation, Scale), one group per component, then Activation (today's `entityTrackChoices`), for the row's resolved entity (not the Hierarchy selection). Group and property labels are the Inspector's (registry labels, the Inspector's naming of a second component of a type); the created rows use the same labels. Taken items keep their place, disabled with "Already has a track" (UX2). Unresolved row: `+` disabled with the resolver's reason ("Rebind first"). The first key follows today's rule (playhead, value shown; Play: the output's live value of the row's entity, RB2).
4. **Scene params tree and row.**
   - Keyable params (`isKeyableParam`) split at `.`: `vfx.free-particles.opacity` = vfx › free-particles › opacity. A level with one child merges with it (`camera.fov` as one leaf when `camera` has nothing else). An id that is both a leaf and a prefix (`bloom`, `bloom.intensity`) shows a leaf and a level side by side. Siblings: levels first, then leaves; levels by name, leaves in declared order. A vector / colour param is one leaf.
   - States: "Asking the output…" while `params.declared` has not answered; "Start the output to list scene params" when no output is linked; "No keyable params"; "No match".
   - The track list shows a "Scene params" row holding every param track (child ids stay `param:<track id>`), present while at least one param track exists; its `+` opens the same tree.
5. **Picker part (kit `TreePicker`, Q2): ARIA combobox + tree in one popup.**
   - Focus stays in the search field (`aria-activedescendant`). Up / Down / Home / End move the active item; the first enabled item is active on open and after each filter change; Enter runs a leaf or toggles a level. Left / Right expand / collapse only while the query is empty. Escape clears a non-empty query, else closes. Enter / Escape are ignored while `isComposing` (IME).
   - Search: case-insensitive substring, words in any order, on the displayed path and the raw dotted id (`vfx.free` hits vfx › free-particles); results are a flat list of leaves with their path, match highlighted. Taken leaves stay with their reason (PF03 status line). Substring, not the palette's `fuzzyScore`: ids are structured, fuzzy hits would be noise.
   - Fixed popup size (filtering does not resize it), flips upward near the window bottom (`kit/position.ts`), long paths truncate with the full text in a tooltip, rendered rows bounded (windowed list). The query and expanded branches are kept per picker for the session.
6. **`K` on the Scene params row keys nothing (Q7).** It has no key targets; `K` there shows the hint "Select a property row to key". `K` on an entity row keeps 0029 §7 (keys every curve under it; an empty entity row has none and shows the same hint).
7. **Empty states.** A timeline with no rows shows "`+ Track` adds an entity or a scene param; a key marker in the Inspector adds a track for its field" in the track list. An empty entity row shows a lane hint ("+ adds a property").
8. **Inspector marker and Record unchanged.** Only the blocked text for a param without a track becomes "add it with + Track › Scene params".
9. **Commands and API.** `timeline.addTrack` (opens the toolbar picker) and `timeline.addTrackToRow` (the selected binding row's picker) for the palette, `commands.run` and keys (0029 §7). Adding an entity over the API is `timeline.apply` `insert ['tracks']` with a clipless property track.

## Options

- Empty entity row:
  - Adopted c, a clipless property track: no format, validation, mirror or API work; costs in §1.
  - Rejected a, a top-level `groups` list: `TOP_KEYS`, type, validation, `file.ts` key order, fixtures, 0028 file section, MCP text; a second source of truth for which rows exist and their order, kept in step by every writer that renames or removes bindings (`timeline.apply` would leave orphans); first add must be `set` not `insert`; other worktrees / older checkouts mark the file `bad`. Worth it only if per-binding state (drag order, folders, mute / lock / colour) is planned.
  - Rejected b, panel-only rows: no file, API, undo or mirror work, but Mod+Z right after "Add Cube" undoes the previous edit, the row is lost on reload / timeline switch / remount, and keeping a `+ Track`-made row after its last track cannot survive a reload.
- Scene params: adopted direct from `+ Track` (UE unbound tracks); rejected a group step (three interactions before the first param, stores only the step).
- Toolbar: adopted entities + param tree only; rejected keeping entity properties there too (two routes, the long menu stays).
- Picker: adopted combobox + tree; rejected cascading submenus (four hover levels in a 280 px dock, no search) and drill-down pages (loses the overview).
- Merge single-child levels; rejected one level per segment (deep clicks for lone params).
- `K` on the Scene params row: adopted nothing; rejected keying all params under it (40 param tracks = 40+ keys from one press). Entity rows keep keying their curves (0029 §7); changing that was not asked by the user.
- Auto-adding Transform on entity add (UE default tracks, from memory, not re-checked): rejected, it writes keys nobody asked for.
- "Only show animated" (AE U, C4D Show Animated): not needed; the list holds only tracked properties.

## Not in this decision

- Q8 (open, amends 0032 U4 b): let the Inspector param marker create the param track when there is none, the one-click path entity fields already have. Recommended yes; to be asked after 0036 ships.
- Track list search / filters, nesting param rows by prefix, non-numeric choices (0031 U8 b), nested component props, event tracks from the picker, row drag order, folders.

## Test plan

- Model: add entity (placeholder id unique), undo / redo; Remove / Rebind by name on empty, unresolved and duplicate rows; keep-row only with a placeholder; marker-made row disappears with its last track; rebind onto an existing row; `timeline.apply` adding a clipless track; `bindTimeline` binds it without a warning; `K` on the Scene params row has no targets; `K` on an entity row keys its curves (empty row: hint).
- Tree: merge, leaf-and-prefix, sibling order, taken disabled with reason, multi-word search on path and raw id, highlight; taken rule for entities under a director table, duplicates, renamed.
- Kit part (jsdom): active item on open and after filtering, Up / Down / Enter, Left / Right only with an empty query, Escape clears then closes, composition ignored, ARIA roles, fixed size.
- e2e: empty timeline > `+ Track` > Enter (selected entity) > picker opens > Position > key appears, one undo each; param from the toolbar branch; row `+` disabled on an unresolved row; picker near the window bottom stays on screen; Play: the first key takes the live value; blocked-marker text; commands open both pickers.
- Frame budget (0026): opening the toolbar picker with the full declared set and typing drops no output frames.

## Tasks

| Task | Scope (files) | Content |
|---|---|---|
| AT1 menu model | new `timeline/track-menus.ts` + test; `packages/timeline/src/bind.test.ts` (clipless track) | entity list + taken rule, param tree (§4), binding groups with Inspector labels |
| AT2 rows + edits | `timeline/view-model-rows.ts`, `edit-tracks.ts` (placeholder builder, Remove / Rebind by name, `rowKeyTargets` none on group rows), `key-field.ts` (text); tests | §1, §4 Scene params row, §6, registry labels on rows (S9) |
| AT3 kit picker | `kit/TreePicker.tsx`, `kit/tree-picker-model.ts`, `kit.css`, `kit/Gallery*.tsx`, `design-ref/` usage map + stability cases | §5 |
| AT4 wiring | `TimelineEditBar.tsx`, `TimelinePanel.tsx` (`TrackRows` `+`, context menu, empty states), `kit/TrackRow.tsx` (end slot), `timeline/commands.ts` + `commands/keymap.ts`; delete `trackMenuItems` + its tests; migrate test ids in `TimelineEdit.test.tsx`, `TimelineCurves.test.tsx` | §2, §3, §7, §9; RB2 Play path for the row's entity |
| AT5 e2e + baselines | `apps/desktop/e2e/timeline-panel.spec.ts` (+ test-id migration), `design-ref.spec.ts` snapshots, frame-budget check; capture-result of the panel | test plan e2e / budget |
| AT6 docs | 0029 §7 amended note, 0032 U4 b text, `tools/rr-mcp/src/tools.ts` text (clipless track), CHANGELOG, plan | after AT5 |

Order: AT1 and AT3 in parallel; AT2 beside them; AT4 after AT1-AT3; AT5, AT6 last.

## Amendments

- 2026-12-15 (RA1, review AT S2): Remove on the Scene params row removes nothing. The button is disabled with the tip "Remove each param track". Adopted: §1 defines Remove for binding rows only, and one press on the group row would drop every param track (the blast radius §6 rejected for `K`). Rejected: keep it removing every param track (no confirmation, 40 tracks from one press, only undo brings them back).
- 2026-12-15 (RA1, review AT C3): deleting the last clip of a property track removes the track in the same undo step. A clipless property track is the `+ Track` placeholder (§1), so a K / marker / Record track left without clips would keep its entity row for good, `rebindRowOps` could drop it on a merge and `newEntityTrack` would refuse the entity. A `+ Track`-made row keeps its placeholder, so it stays (§1 Q6). Activation and param tracks keep the earlier rule (they stay without clips; they are never read as a placeholder). Rejected: mark placeholders with a new key (a file format change, §1 option a's costs).
