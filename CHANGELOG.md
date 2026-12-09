# Changelog

Changes that affect scene files, scripts or the API (F7) clients. Format: [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [Unreleased]

### Changed (breaking)

- The iPhone Camera is posed in Play by the iPhone module's `IphoneCamera` script component (SC01): its capture pose is a script write (the override patch), so during Play its transform shows "Driven by script" (read-only, `scene.apply` refuses a set of it) and can be kept with Keep after Stop; the Scene view draws it once at that pose (no ghost of the authored pose, decision 0023). A disabled iPhone Camera keeps its last pose instead of following the capture. `ctx.getComponent(e, 'iphoneCamera')` now returns its instance (no props) instead of a view of its data.
- Scene version 7 (decision 0024 B, V605): `transform.r` is Euler degrees `[x, y, z]`, not a quaternion, in scene files, `scene.apply` ops, the F7 API, the script override patch and scripts. Order YXZ: roll around Z first, then pitch around X, then yaw around Y (R = Ry * Rx * Rz; the composition of Unity's Z, X, Y and three.js `'YXZ'`), with this scene's right-handed signs (+x looks up, +y turns left, +z rolls counter-clockwise seen from behind; Unity's pitch / yaw and UE's yaw / roll have the opposite sign). Values are kept as given (720 stays 720), each |v| <= 1e6. A 4-number `r` is refused with "rotation is Euler degrees (YXZ); convert a quaternion with fromQuat".
- Scripts: `e.transform.r = [x, y, z]` (degrees) replaces the whole tuple; there is no per-axis write. A quaternion goes through `fromQuat(q)` / `toQuat(r)`, exported from `render-riff` (in the regenerated script types).
- The inspector's rotation fields show the stored degrees as they are (720 shows 720; V606); rotate-gizmo, Pilot and Align to View drags continue past 180 instead of jumping to -179.
- Scene version 6 (decision 0024 A, V604): an entity has no `actor` any more. Its role (Mesh, Light, Camera, ...) is its primary component, the first component of a registered `primary` type (at most one per entity; none = Empty). A sub-type is the component's `data.kind` (Light `directional` / `point` / `spot`, Mesh `cube`); switching it replaces the whole data, and `kind` alone cannot be written.
- Every value has one path form: `components.<id>.data.<key>...`, in `scene.apply` ops, `scene.keep`, the F7 API and the script override patch. A path starting `actor`, or an added entity with an `actor` key, is refused with "use components.<id>.data...; the role is the primary component". There is no compatibility alias.
- Scripts: `EntityView.actor` is removed. Reach the role like any component: `ctx.getComponent(e, 'light')` (untyped view; its `props` write to the override patch). Regenerated script types (`render-riff` d.ts) follow on project open.
- A `set` that gives a known component an unregistered type (e.g. `components.<id>.type`) is refused ("would become Missing"), and a script cannot write the data of a Missing component (only the editor removes it). Scene files and saves are checked in main with the built-in extensions' types too, so a file with two primary components (e.g. Mesh + iPhone Source) is refused there as in the windows.
- During Play, a component a script drives (any field of it) cannot have its kind switched or be removed in the inspector; when a component's stored kind changes, the scripts' override fields on it are dropped.

### Added

- Scripts: `render-riff/midi` (a plugin module, on by default): `cc(channel, controller)` (0..1) and `ccRaw(channel, controller)` (0..127) give the latest CC value, `notes()` the note on / off events of the current frame (`{type, channel, note, velocity, velocityRaw}`). Channels are 1..16 as in the MIDI panel. Values are latched at the start of each frame, so every hook of a frame reads the same ones. When the module is disabled, its types are not written and importing it is a Play diagnostic with file:line. The MIDI panel, mapping and slot bindings are unchanged.
- Scripts: the iPhone plugin module `render-riff/iphone` (decision 0022 D, SC01). `getPose()` gives this frame's capture pose in the scene's conventions (`position`, `rotation` in Euler degrees YXZ as `transform.r`, `quaternion`, `matrix`; null before a pose, the last pose while lost), `getTrackingState()` gives `disconnected` / `connected` / `tracking` / `lost`, `IphoneCamera` is the iPhone Camera's component. Its `.d.ts` is written into `.render-riff/types/modules/iphone.d.ts` while the module is enabled; a disabled module has no types and importing it is a Play diagnostic.
- `enabled` on every component (`data.enabled`, absent = on): a Mesh switched off is not drawn, a Light switched off gives no light; the inspector shows an Enabled row (not on the Camera). Scripts may write `enabled` of a non-script component (Play only), not a script component's own.
- Inspector: Add Component offers the primary types while the entity is an Empty (Empty -> Light); the primary can be removed (Light -> Empty). Both are refused on an entity with a Missing component.

### Project side

- None: scene files of version 1..6 migrate on open (the actor becomes the first component; v6 -> v7: each quaternion becomes the principal YXZ triple, x in [-90, 90], y / z in (-180, 180], rounded to 1e-6; at pitch +-90, z = 0 with the roll folded into y). Scripts or API clients that write `transform.r` as a quaternion must convert it (`fromQuat`). Scripts or API clients that used `actor` paths or `e.actor` must move to `components.<id>.data...` / `ctx.getComponent`.
