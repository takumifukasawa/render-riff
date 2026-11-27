# @render-riff/scene

Stage-4 scene data (decision 0011 #21). Types and pure helpers only: no Electron / WebGPU / React, no dependencies.

- State (`types.ts`): `Scene { version: 1, entities }`, flat `Entity { id, name, parent, transform {t, r(quat xyzw), s}, components }`. Component types: `mesh`, `light`, `camera`, `output`, `vfxLane`, `sdf`. Tweakable values are `{ param: '<namespace>.<id>' }` strings (packages/params ids). Plain JSON; no functions.
- Helpers (`hierarchy.ts`, `math.ts`): `buildIndex`, `traverse`, `worldMatrices` (column-major `Float32Array`, `m[col*4+row]`, same as the stage-3 camera math), `findByComponent`.
- Behaviour (`behaviour.ts`): `BehaviourRegistry` (component type -> `{ start, fixedUpdate(dt), update(time, deltaTime) }`) and `BehaviourRunner` (`fixedUpdate(dt)` per fixed step, `update(time, dt)` per frame; `start` once per entity/component). Never serialized.
- No validation or migrations yet (stage 5 E2).
