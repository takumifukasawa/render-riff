# @render-riff/features

The backend-free renderer feature catalogue (decision `docs/decisions/0030-x1-renderer-neutral-layer.md`
§2 / §3). Plain data + functions, no live state, no GPU identifiers (ratchet C5); runtime
dependencies `@render-riff/params` and `@render-riff/scene` only (C7, `scripts/check-package-deps.mjs`
`RUNTIME_ALLOWLIST`). Renderer packages (`render-graph`, `vfx`, `field`) may read it.

| Module                                     | What                                                                                                                                                                                                                                                                                                                                           |
| ------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `catalogue.ts`                             | `FeatureId`, `FEATURES` (id + label), `FEATURE_IDS`, `isFeatureId`, lane effects (`LANE_EFFECTS`, `LANE_EFFECT_NAMES` = the one display name per effect, not feature ids), VFX module types (`VFX_MODULES`, `vfxModuleFeature` -> `vfx.module.<Module>`, 0030 C8 as revised by G0d), editable slots (`SLOT_IDS`, `slotFeature` -> `slot:<id>`) |
| `post.ts`                                  | Post param declarations (`BLOOM_PARAMS`, `TONEMAP_PARAMS`, `GRADE_PARAMS`, `FULL_PASS_PARAM_DECLS`), settings types, `DEFAULT_*_SETTINGS`, `PostSettingsSource` (X1-4)                                                                                                                                                                         |
| `lighting.ts` / `shadow.ts` / `sdf.ts`     | `LIGHTING_PARAMS` / `SHADOW_PARAMS` / `SDF_PARAMS`, settings types and defaults (X1-4)                                                                                                                                                                                                                                                         |
| `slots.ts`                                 | Default GLSL bodies `DEFAULT_{SURFACE,SDF_MAP,GRADE,FULL_PASS}_GLSL`, `FUNCTION_SLOTS` / `slotOfFunctionId` (X1-4)                                                                                                                                                                                                                             |
| `lanes.ts`                                 | Lane-config schema + `parseLaneConfig`, `THROTTLE_PARAM`, `FREE_PARTICLES_LANE_ID` (= scene's `FREE_PARTICLES_LANE`), per-effect name + default `update` body, `laneEffectInfo` (X1-5)                                                                                                                                                         |
| `field.ts` / `background.ts` / `camera.ts` | `FIELD_PARAMS` + grid defaults + `DEFAULT_FIELD_UPDATE`; background and camera declarations (incl. `ORIENTATION_MODES`) (X1-5)                                                                                                                                                                                                                 |
| `profiles.ts`                              | `TargetProfile`, `WEBGPU_PROFILE` (every feature), provisional `WEBGL2_PALEGL_PROFILE` / `THREE_PROFILE` (export players, fixed in F6), `targetProfile(id)`, `profileProblems(p)`                                                                                                                                                              |
| `coverage.ts`                              | C8: `CORE_COMPONENT_TYPES` (drawn by every target), `featureCoverageProblems({components, laneEffects, slots})`                                                                                                                                                                                                                                |

Adding a renderer feature: an entry in `catalogue.ts` first, then the WebGPU implementation, then
the id in `WEBGPU_PROFILE` (the tests fail until it is there). A scene component that only a
renderer feature gives meaning sets `ComponentTypeDef.feature` (`packages/scene`).

Not in the catalogue: the `lane.acceleration` default body (free particles). It is the project's
`sketches/default/acceleration.glsl`, a user-editable file read from disk, so a second copy would
drift; `docs/tech-debt.md` records it as an F6 item.
