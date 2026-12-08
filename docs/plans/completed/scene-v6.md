# Scene v6 / v7 (decision 0024)

Goal: an entity is a transform + components (v6, the actor folded into a primary component), and `transform.r` is stored as YXZ Euler degrees (v7). Before F1 slice C.

Acceptance (per task in `.harness/state/stages.json`; the whole):
- v1..v5 files open and migrate to v7; saved files are v7; the round-trip fixtures agree.
- No `actor` left in the scene model, the F7 API, scripts or the override patch; `actor` paths are refused with a message naming the new form.
- The inspector shows and edits stored degrees; a gizmo drag through 180 continues past it.
- `--full` green.

## Tasks

| id | title | status | commit |
|---|---|---|---|
| V601 | scene: accessors (`roleOf`, `primaryDataPath`, `findByPrimary`, rotation read / write); the package's own code onto them (still v5) | done | 0a77ed2..9d1cf17 |
| V602 | desktop src onto the accessors, no behaviour change (still v5) | done | 6bf2016..5acb271 |
| V603 | test / e2e scene literals and paths onto builders / helpers (still v5) | done | 3af268b..abc2a30 |
| V604 | storage v6: actor -> primary component, registry merge, Missing rule, `kind`, `enabled` on every component, migration v5 -> v6 (frozen defaults for v1..v4), schema / file / script types / API docs | done | 2ba5566..5db4fb8 |
| V605 | rotation v7, scene side: YXZ degree functions, `localMatrix`, validation / override, migration v6 -> v7, Orbit / Follow, defaults | done | 302321b..46bb552 |
| V606 | rotation v7, desktop side: inspector (hint removed), gizmo / Pilot / Align to View nearest-triple writes, e2e | done | d499b9b |

## Progress log
- 2026-12-08: decision 0024 accepted (Fable review; user: YXZ = Z, X, Y applied, right-handed signs, `enabled` on every component, primary add / remove in the inspector).
- 2026-12-08: V601 done (0a77ed2..9d1cf17): accessors in packages/scene, package code reads through them; check 20/0.
- 2026-12-08: V602 done (6bf2016..5acb271): desktop reads roles via role-def.ts and the accessors; findByActor / actorData removed; 7 direct actor places left for V604 (listed in the report); check 19/1 (grade A7, known, passed alone).
- 2026-12-08: V603 done (3af268b..abc2a30): tests build entities / paths / rotations through packages/scene/src/test-builders.ts (e2e imports it by relative path); keepPathOfRow takes the entity; counts unchanged (vitest 3499, e2e 278 listed); check 19/1 (window-split A11, known, passed alone).
- 2026-12-08: V604 done (2ba5566..5db4fb8): scene v6 (no actor, primary component, kind, enabled on every component, Missing rule, actor paths refused, migration with frozen defaults, schema / script types / F7 docs / CHANGELOG.md created); design-ref baselines for the role sections regenerated (Enabled / Remove rows); check 20/0, e2e 276/276, vitest 3499 -> 3524. A Missing-role entity's transform is now editable (recorded in 0024 A).
- 2026-12-08: V605 done (302321b..46bb552): scene v7, transform.r is YXZ degrees (eulerDegToQuat / quatToEulerDeg with near, singularity keeps near's z), migration v6 -> v7, defaults in degrees, fromQuat / toQuat for scripts, schema / docs / CHANGELOG; check 19/1 (window-split A11 and hud toggle, watch list, passed alone).
- 2026-12-08: V606 done (d499b9b): inspector shows and writes stored degrees (720 stays 720), Euler hint and renderer scene/rotation.ts removed, unit + e2e tests for drags through 180 / pitch 90 and undo; check 19/1 (restart and stage3-panel, watch list, passed alone). All tasks done; final review next.
- 2026-12-08: final review: --full 24/0 (e2e 276) at fb84b6c; 4 perspectives -> 0 high, 1 medium, rest low; fixed in V6R01 (a392c32..b69e7b5: Missing type set refused, script writes to Missing data refused, scene.keep new-form message, dead Missing flag, measure-budget v7 entity, v7 wording / schema text, e2e for Add / Remove primary, Play lock on kind / Remove + stale leaves dropped, gizmo near only on success, main registers the extensions' scene types); accepted limit: uncompiled script component blocks adding a primary (0024 A). Done.
