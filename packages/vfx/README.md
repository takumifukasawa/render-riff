# @render-riff/vfx

VFX-Graph-like particle lanes on WebGPU (decision 0008): graph-shaped effect data, GLSL-editable
`update`, lanes with Throttle and sleep, one `Pass` in the `transparent` slot. Depends only on
WebGPU types, `@render-riff/gpu-pass` (Pass / FrameContext / Camera block / pipeline build) and
`@render-riff/params` (lane params). No Electron, React, capture or compiler imports (enforced by
`scripts/check-package-deps.mjs`, harness check "package dependency direction").

| File                                               | Role                                                                                                                                                                             |
| -------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `schema.ts`, `blocks.ts`                           | Effect definition (`render-riff.vfx-effect` v1) + block registry, `validateEffect`                                                                                               |
| `blocks-field.ts`                                  | `SplatDensity` / `AvoidDensity` (3D grid field, T308) via shared buffers in `@group(1)`                                                                                          |
| `codegen.ts`, `layout.ts`                          | WGSL kernels per lane; GPU layout (mirrors the compiler's vfxUpdate template, `layout.test.ts`)                                                                                  |
| `lanes.ts`, `spawn.ts`, `filter.ts`, `pool-sim.ts` | Lane config (v2), LaneController (throttle, sleep, spawn request), CPU mirrors                                                                                                   |
| `lane-params.ts`                                   | A lane's ParamSet `vfx.<effect id>`: `throttle` + live node params (`<node>.<param>`)                                                                                            |
| `gpu/lane-gpu.ts`, `gpu/timing.ts`                 | Buffers, kernels, `update` hot swap by revision, draw, counters / timestamp readback                                                                                             |
| `vfx-layer.ts`                                     | `VfxLayer`: all lanes as one `Pass`; plain data + functions: `paramsVfxLayer(layer, id)`, `paramSetsVfxLayer(layer)`, `applyUpdateVfxLayer`, `statsVfxLayer`                     |
| `free/*`, `effects/free-particles.ts`              | Free-particles lane (stage 1's 1M particles): `FreeParticlesGpu` (buffer, layouts, compute / draw helpers), `FreeParticlesPass` (stage-3 draw), layout mirror, seed, render WGSL |

## Host contract

- Register `createVfxLayer(options)` (plain data implementing `Pass`; operated by the `*VfxLayer` functions) on a `PassRegistry`; the host supplies `FrameContext` (device,
  Camera buffer, capture textures, `cam.hasCapture`) and colour + depth targets.
- **Live `update` editing is injected**: `options.liveUpdate: (target, onDiagnostics) => { apply(glsl) }`.
  `target.applyCompute(wgsl, revision)` / `target.supersede(revision)` build and swap the compiled
  WGSL. The app wires its compiler host + apply controller (`apps/desktop/.../stage3/vfx/vfx-layer.ts`);
  without it the lanes run the effect's built-in update.
- **Shared buffers** (T308): pass `options.shared` (the host's `SharedResourceRegistry`); lanes
  whose blocks bind shared buffers register as users `vfx:<lane>` in `createVfxLayer` (a mismatch
  throws there). Without it the field blocks see zeroed fallbacks and do nothing.
- **Params**: register `paramSetsVfxLayer(layer)` on a `ParamRegistry`; MIDI / UI / presets address
  `vfx.<lane>.throttle`, `vfx.<lane>.size.size`, ... Lane config v2 has no MIDI field.

## Example (no Electron)

`npm run example -w @render-riff/vfx` starts Vite on `examples/` (open the URL in a WebGPU
browser): a synthetic depth / mask / RGB capture (wall + masked sphere, `examples/synthetic.ts`)
feeds the PointCloud lane, the viewer orbits, and sliders are generated from the lane's param
declarations. `npm run example:build -w @render-riff/vfx` builds it to `packages/vfx/dist/example`.
`examples/synthetic.test.ts` checks the synthetic scene and camera block in vitest.
