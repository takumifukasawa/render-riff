# 0024: Scene v6 / v7: an entity is a transform + components; rotation stored in degrees

Status: accepted (2026-12-08; Fable-reviewed, the user answered the Open items and accepted the rest).

## Context
- Scene version 5 (decision 0015, 0022 A): an entity is `{id, name, parent, transform, actor: {type, sub?, data}, components: [{id, type, data}]}`. The actor holds the entity's role (Mesh, Light, Camera, ...) and that role's data; components hold generic behaviours (Orbit, Follow, script components).
- That gives two places for the same kind of thing, and every consumer handles both:
  - paths `actor.data.<key>` and `components.<id>.data.<key>` (ops, the F7 API, the override patch);
  - registries `actors` and `components` (one shared id space already);
  - the script API: `e.actor.data[key]` and `ctx.getComponent(e, ...)`;
  - validation, inspector sections, Missing handling.
- UE: an Actor is a container of components, and its role comes from its components (`UStaticMeshComponent`, `ULightComponent`). UE6's Scene Graph (UEFN, Verse) keeps only entities and components. Unity: a GameObject is a transform + components. The user asked (2026-12-08) to fold the actor into components, after F1 slice B and before slice C.
- Rotation is stored as a quaternion (`transform.r: [x, y, z, w]`).
  - The inspector shows XYZ Euler degrees and keeps the last typed value as an unsaved hint (0014 addendum). The quaternion cannot say "720 degrees", or which of two equal Euler triples the user typed.
  - F2's timeline needs multi-turn keys.
  - UE stores `FRotator` (degrees, pitch / yaw / roll) in assets and in Sequencer, and uses quaternions at run time.
  - The user agreed (2026-12-08) to store degrees in the file, with one fixed rotation order proposed here.
- AI clients (F7, decision 0021) read the scene as JSON. One way to address a value, and degrees a person would type, make that JSON easier to read and write.

## Decision

### A. Entity = transform + components (scene version 6)

**Entity shape**
- Entity v6: `{id, name, parent, transform, components: [{id, type, data}], source?}`. The `actor` field is gone.
- Each v5 actor type becomes a component type with the same id:
  - core: `mesh`, `light`, `sdf`, `grid`, `particles`, `camera`, `virtualCamera`, `postProcess`;
  - iPhone extension: `iphoneSource`, `iphoneCamera`.
- Its data is the old actor data. `empty` has no component: an entity with no primary component is an Empty.

**Primary component**
- A component type that gives an entity its role is marked `primary` in the registry.
- The entity's primary is its first component whose type is a registered primary type.
- At most one registered primary per entity (validation). This is the same rule as today's single actor: the renderer, Camera Live and the icon assume one role per entity.
- What the primary component gives:
  - the hierarchy icon and label, and the inspector header;
  - what `ActorTypeDef` carried: `requires` (a rename of `requiredComponents`; no type uses it today, and no new rule is added), `systems`, `camera`, `driven`, the Add-menu presets.
- The list order is not validated: an op that adds a component appends it, as today (`ops.ts` `set ['components', <new id>]`). Only the migration and the Add-menu presets put the primary first.

**Missing types**
- An entity that has no registered primary but has a Missing component (its extension is not loaded) has an unknown role:
  - its icon and label are Missing;
  - adding a primary component to it is refused (remove the Missing one first).
- Known limit (review 2026-12-08): a project script component is registered only after its module compiles, so before that (or while compile fails) it looks like any Missing component, and an Empty carrying one cannot get a primary until the scripts compile. Accepted: it clears on compile, and telling the two apart would need a marker in the file.
- The entity itself stays editable (name, parent, transform, other components); only the Missing component's data is locked (V604, as Unity with a missing script).
- This keeps today's lock on Missing actors (`ops.ts` 191-197) for the case it guards: the extension loads later and the entity would have two roles.

**Kinds (sub-types)**
- A sub-type becomes a data field of the component: `kind`. Examples: Light `directional` / `point` / `spot`, Mesh `cube`.
  - It is what v1 had and what Unity's `Light.type` is.
  - A path reads it like any other field.
- The registry still lists the kinds (icon, label, default data per kind) for the Add menu, the icon and the inspector's kind switch.
- Switching the kind replaces the component's whole `data`, as today's sub-type switch replaces the actor: each kind has its own required keys (spot: `range` / `innerAngle` / `outerAngle`). Consequences:
  - a write of `kind` alone is refused;
  - scripts cannot write `kind` (the override patch writes leaves);
  - the icon comes from the authored kind.

**One path form and one registry**
- One path form for every value: `components.<id>.data.<key>...`, in ops, the F7 API, the override patch and scripts.
  - A path starting `actor` is refused, and so is an added entity with an `actor` key.
  - Both errors name the new form: "use components.<id>.data...; the role is the primary component".
- One registry kind: `ActorTypeDef` merges into `ComponentTypeDef` (`primary?`, `kinds?`, `requires?`, `systems?`, `camera?`, `driven?`). `AddPreset` names a component type and a kind. Missing handling is the component one only, plus the rule above.

**Scripts and the F7 API**
- Script API: `EntityView.actor` is removed. A core component is reached like any other: `ctx.getComponent(e, 'light')` returns the untyped view. Its props write to the override patch, checked against the stored shape (as SA05c).
- No compatibility alias for `actor` in the F7 API or in scripts:
  - the app is pre-1.0 with one user, and slice B's scripts are hours old;
  - an alias would keep both forms in every consumer;
  - the errors above say what to use, and `CHANGELOG.md` names the change.

**Removing the actor reads**
- Code that names `['actor', 'data', ...]` directly moves to accessors in `packages/scene`:
  - `roleOf(e)`: the primary type and kind, or Empty / Missing;
  - `primaryDataPath(e, ...keys)`;
  - `findByPrimary(scene, type)`, which replaces `findByActor` / `actorData` in `hierarchy.ts`.
- Examples of such code: rename refs, project drop, Post Process rows, keep paths.

### B. Rotation stored in degrees (scene version 7)

**Values and order**
- `transform.r` is Euler degrees `[x, y, z]` in the file, ops, the F7 API, the override patch and scripts.
  - Values are kept as given: no wrap to [-180, 180), and 720 stays 720 (multi-turn keys for F2).
  - Validation: finite numbers with |v| <= 1e6.
  - A 4-element array gets the error "rotation is Euler degrees (YXZ); convert a quaternion with fromQuat".
- **Order: YXZ** (R = Ry * Rx * Rz: roll around Z first, then pitch around X, then yaw around Y, in the parent's axes).
  - This is the same composition as Unity's (Z, X, Y), as UE's `FRotator` (roll, pitch, yaw) mapped to forward -Z / right +X / up +Y, and as three.js `'YXZ'`.
  - Gimbal lock is at pitch ±90 (looking straight up or down), where people expect it. With today's XYZ it is at y = ±90, a common yaw.

**Signs**
- The signs are this scene's right-handed ones:
  - +x looks up;
  - +y turns left;
  - +z rolls counter-clockwise seen from behind.
- Unity's pitch and yaw, and UE's yaw and roll, have the opposite sign: the order is shared, not the numbers.
- The Orbit component's `pitch` (positive = above the target) is opposite to `x`. It stays as it is, because it is a camera-rig control, not a transform.

**Conversion**
- Quaternions exist only at run time: world matrices, Orbit / Follow, blending, the gizmo.
- One pair of pure functions in `packages/scene` replaces the renderer's `scene/rotation.ts`:
  - `eulerDegToQuat`;
  - `quatToEulerDeg(q, near?)`.
- `localMatrix` (`math.ts`) is the one reader that builds a matrix from `r`.
- `quatToEulerDeg` and the singularity:
  - without `near`, it returns the principal triple;
  - at the singularity (|pitch| = 90) it sets z = 0 and folds the roll into y;
  - with `near`, it returns, among the equivalent triples (x + 360k, ... and the other branch (180 - x, y + 180, z + 180) + 360k), the one nearest `near`.
  - at the singularity with `near`, it keeps `near`'s z and folds the rest into y (the nearest member of the whole equivalent family; V605), so a gizmo drag through pitch 90 does not jump in z.

**Writers**
- The rotate gizmo, Pilot and Align to View compose as quaternions, then write `quatToEulerDeg(q, near = the value they wrote last)`. A drag through 180 continues to 181 instead of jumping to -179, and can go past ±180.
- Orbit / Follow write the principal triple each frame: a Play-time value going from 179 to -179 is accepted (it is not saved).
- Defaults (the Sun, the Spot preset pointing down) are written in degrees. `rotationFromZ` returns degrees.
- The inspector shows the stored degrees as they are, and the Euler hint (0014 addendum) is removed.
- Scripts: `e.transform.r = [x, y, z]` (degrees) replaces the whole tuple. A quaternion goes through the helpers `fromQuat(q)` / `toQuat(r)` from `render-riff`. There is no per-axis write in v7.

### C. Migrations (on load, pure, like 0015 / 0022)

**Earlier steps**
- The v1 -> v4 steps stop calling `defaults.ts`. The default entities they append (Main Camera, iPhone / Orbit Camera, Post Process Volume) are frozen v5-shaped copies inside `migrate.ts`, so a later change to `defaults.ts` cannot change an old step.

**v5 -> v6**
- Each entity's actor `{type, sub, data}` becomes a component `{id, type, data}` put first in `components`:
  - `kind: sub` is set when there is a sub; it overwrites a `kind` key only when the type is registered with kinds. A Missing type keeps its data as-is, and its sub goes into `kind` only when `kind` is free.
  - The id is `componentIdFor(type, taken)` (`components.ts`): `c-<type>`, or `c-<type>-2`, ... when that id is taken (v5 ids are free strings, so `c-light` may already exist). It is deterministic.
- `empty` becomes no component (its data, normally `{}`, is dropped).
- A Missing actor becomes a Missing component in the same place.
- On load, an entity with two registered primaries (possible only after a Missing type's extension loads) is refused with a message naming the entity and both components, as other invalid files are.

**v6 -> v7**
- `transform.r`: quaternion -> YXZ degrees (principal triple, singularity rule above), rounded to 1e-6 with the same constant the defaults use.
- The default Spot preset (pointing straight down) is in the migration tests.

**Versions and fixtures**
- `SCENE_VERSION = 7`. A newer file opened by an older build is refused as "newer scene version" (as today).
- The v1..v6 fixtures migrate to the same v7 scene (round-trip test).

## Rejected
- **Keep the actor, add components beside it (v5)**: the current state; two of everything (see Context).
- **Several primary components on one entity (Unity: Light + MeshRenderer on one GameObject)**: the renderer, Camera Live and the icon assume one role per entity, and v1 -> v2 split such entities into children for that reason. Revisit when a case needs it.
- **Validate that the primary is first in the list**: the generic op appends, so adding a Light to an Empty would fail validation; making the applier type-aware is worse.
- **Separate component types per kind (`directionalLight`, UE's light classes)**: 0015 kept one Light with a switchable kind for shows; the same holds.
- **`sub` on the component item (`{id, type, sub, data}`)**: a field only some types use, sitting outside `data`, so a path cannot read it.
- **Store a quaternion and keep the hint (v5)**: cannot keep 720 or the typed triple, and F2 needs both.
- **XYZ order (three.js default, today's inspector)**: gimbal lock at a common yaw; no engine the user knows uses it for authored rotation.
- **Quaternion accepted by array length in scripts**: a typo of one element changes the meaning silently.
- **Compatibility alias `actor` in the API / scripts**: see A.
- **One version for both changes**: the tasks land apart, and a file saved between them (no actor, quaternion rotation) could not be told apart later.

## Consequences
- Size: `actor` appears on about 240 non-test lines and 480 test / e2e lines (about 46 e2e specs). The work runs as six tasks, each keeping typecheck and tests green:
  1. `packages/scene`: the accessors (`roleOf`, `primaryDataPath`, `findByPrimary`, rotation read / write); the package's own code moves onto them (still v5).
  2. `apps/desktop` src moves onto the accessors, with no behaviour change (still v5).
  3. Test / e2e scene literals and paths move to builders / helpers (`e2e/ui.ts`), still v5 and green.
  4. Storage v6:
     - types, registry merge, validation, the Missing rule in ops, override, the runner's EntityView, migrations;
     - `file.ts` key order and error positions, `schemas/scene-file.schema.json`;
     - script types, the F7 API method docs, `packages/scene` README / examples, docs.
  5. Rotation v7, scene side: the Euler functions, `localMatrix`, validation / override, the migration, Orbit / Follow, defaults.
  6. Rotation v7, desktop side: the inspector (the hint removed), gizmo, Pilot / Align to View, e2e.
- Override paths `actor.data.*` written by slice B code change to `components.<id>.data.*`.
- The `gen:script-types` output changes (EntityView, Transform); projects regenerate their types on open (SB04).
- `docs/architecture.md`, decision 0015 (actor types), 0014 addendum (Euler hint) and 0022 C (paths) get a "superseded by 0024" note.

## Later (not in this decision)
- Typed definitions for core components in scripts (`getComponent(e, Light)`).
- Per-axis rotation writes in scripts.
- Scripts turning a script component on / off (user 2026-12-08: wanted; Unity `enabled` with `OnEnable` / `OnDisable`, UE `SetActive` / `SetComponentTickEnabled`): needs `onEnable` / `onDisable` hooks and a rule for state across off / on, designed with the hooks of 0022 B.
- Scene types generated for scripts (UEFN `Assets.digest.verse`), defaults omitted in files, entity paths in API ops, prefabs / file split (SD01; stage5-roadmap open questions).

## Open (for the user)
1. ~~Rotation order~~ decided 2026-12-08: YXZ (roll, then pitch, then yaw; the user's expected order). Today's XYZ applies roll, yaw, pitch.
2. ~~Signs~~ decided 2026-12-08: right-handed, as today (+y turns left); applied Z, then X, then Y.
3. ~~`enabled`~~ decided 2026-12-08: every component has `data.enabled` (absent = on), like Unity's component checkbox; Mesh off = not drawn, Light off = no light; the Camera shows no Enabled row (off would render nothing). Scripts may write `enabled` of any non-script component (override patch, Play only, 0023). A script component's own `enabled` stays not writable by scripts in v6 (see Later).
4. ~~Primary in the inspector~~ decided 2026-12-08: Add Component lists the primary types while the entity has none (Empty -> Light), and the primary can be removed (Light -> Empty), as in Unity; refused on an entity with a Missing component (A).
