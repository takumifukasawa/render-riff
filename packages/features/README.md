# @render-riff/features

The backend-free renderer feature catalogue (decision `docs/decisions/0030-x1-renderer-neutral-layer.md`
§2 / §3). Plain data + functions, no live state, no GPU identifiers (ratchet C5); runtime
dependencies `@render-riff/params` and `@render-riff/scene` only (C7, `scripts/check-package-deps.mjs`
`RUNTIME_ALLOWLIST`). Renderer packages (`render-graph`, `vfx`, `field`) may read it.

| Module         | What                                                                                                                                                                                                     |
| -------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `catalogue.ts` | `FeatureId`, `FEATURES` (id + label), `FEATURE_IDS`, `isFeatureId`, lane effects (`LANE_EFFECTS`, `laneEffectFeature` -> `vfx.effect.<name>`), editable slots (`SLOT_IDS`, `slotFeature` -> `slot:<id>`) |
| `profiles.ts`  | `TargetProfile`, `WEBGPU_PROFILE` (every feature), provisional `WEBGL2_PALEGL_PROFILE` / `THREE_PROFILE` (export players, fixed in F6), `targetProfile(id)`, `profileProblems(p)`                        |
| `coverage.ts`  | C8: `CORE_COMPONENT_TYPES` (drawn by every target), `featureCoverageProblems({components, laneEffects, slots})`                                                                                          |

Adding a renderer feature: an entry in `catalogue.ts` first, then the WebGPU implementation, then
the id in `WEBGPU_PROFILE` (the tests fail until it is there). A scene component that only a
renderer feature gives meaning sets `ComponentTypeDef.feature` (`packages/scene`).

Planned (X1-4 / X1-5): renderer param declarations and defaults (post, lighting, shadow, SDF,
field, VFX throttles, background, camera), the default GLSL bodies per slot, the lane-config schema
and parser.
