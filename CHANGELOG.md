# Changelog

Changes that affect scene files, scripts or the API (F7) clients. Format: [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [Unreleased]

### Changed (breaking)

- Scene version 6 (decision 0024 A, V604): an entity has no `actor` any more. Its role (Mesh, Light, Camera, ...) is its primary component, the first component of a registered `primary` type (at most one per entity; none = Empty). A sub-type is the component's `data.kind` (Light `directional` / `point` / `spot`, Mesh `cube`); switching it replaces the whole data, and `kind` alone cannot be written.
- Every value has one path form: `components.<id>.data.<key>...`, in `scene.apply` ops, `scene.keep`, the F7 API and the script override patch. A path starting `actor`, or an added entity with an `actor` key, is refused with "use components.<id>.data...; the role is the primary component". There is no compatibility alias.
- Scripts: `EntityView.actor` is removed. Reach the role like any component: `ctx.getComponent(e, 'light')` (untyped view; its `props` write to the override patch). Regenerated script types (`render-riff` d.ts) follow on project open.

### Added

- `enabled` on every component (`data.enabled`, absent = on): a Mesh switched off is not drawn, a Light switched off gives no light; the inspector shows an Enabled row (not on the Camera). Scripts may write `enabled` of a non-script component (Play only), not a script component's own.
- Inspector: Add Component offers the primary types while the entity is an Empty (Empty -> Light); the primary can be removed (Light -> Empty). Both are refused on an entity with a Missing component.

### Project side

- None: scene files of version 1..5 migrate on open (the actor becomes the first component). Scripts or API clients that used `actor` paths or `e.actor` must move to `components.<id>.data...` / `ctx.getComponent`.
