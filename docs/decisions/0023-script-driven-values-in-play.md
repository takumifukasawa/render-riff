# 0023: Script-driven values during Play: no ghost, not editable

- Date: 2026-12-07
- Status: adopted (2026-12-07, user). Changes 0022 C ("a script write wins over a Play-time gizmo drag (ghost + Driven by script)").
- Related: 0022 C (override patch), plans/active/f1-scripts.md (SA04, SA04b), P404 (Play edits are dropped on Stop)

## Context

SA04 shipped 0022 C as written: during Play the Scene view drew a ghost of the authored pose for an entity a script writes to, the gizmo / picking sat on the ghost, a drag moved the authored value, and the rendered object kept following the script. In the look check (2026-12-07) the user asked whether the ghost is needed at all. Dragging a script-driven value is a Unity / UE habit during development Play; during a VJ performance the user does not picture editing the scene that way. Tuning a script's motion happens in Edit (scripts run in Play only) or through props, which are read every frame and can be kept with "Keep this value" (SA07).

## Decision

- **Adopted: one pose, script-driven values are read-only in Play.** In Play the Scene view gizmo, picking and selection outline all follow the effective (rendered) pose; no ghost is drawn. A gizmo handle that would change a script-driven field is disabled. The inspector shows "Driven by script" for those fields and their effective values, read-only. Entities and fields no script writes stay editable in Play as before (dropped on Stop, P404); Edit is unchanged. The API follows the same rule: `scene.apply` that sets a script-driven field during Play is refused with `invalid` (user 2026-12-07).
- Rejected: **ghost of the authored pose** (SA04 as shipped). Two things on screen for one entity and the gizmo away from the object; the benefit (moving the base a relative script swings around) is rare during a performance and available in Edit.
- Rejected: **gizmo on the effective pose, a drag adds its delta to the authored value**. No ghost, but it keeps a Play-time authored edit path for driven fields that the user does not need, and with an absolute script the drag has no visible effect.

## Consequences

- Task SA04b removes the ghost and makes driven fields read-only in Play (before SA05).
- 0022 C now says script-driven values are read-only during Play (this decision).
