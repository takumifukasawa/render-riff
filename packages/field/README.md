# @render-riff/field

World-space 3D grid field (decision 0009, stage 3): a world-anchored box of cells holding a
fixed-point density that depth points and particles splat into, decayed and diffused every frame
by a live-editable GLSL `fieldUpdate`. Depends only on WebGPU types, `@render-riff/gpu-pass`
(Pass, shared-buffer contract) and `@render-riff/params`. No Electron, React, capture or
compiler imports (`scripts/check-package-deps.mjs`).

| File             | Role                                                                                         |
| ---------------- | -------------------------------------------------------------------------------------------- |
| `grid.ts`        | Box config (default 4 x 2.5 x 4 m, cell 0.125 m -> 32 x 20 x 32), index math, recentre       |
| `fixed-point.ts` | Density <-> u32 (scale 256), add clamp, overflow bound                                       |
| `step-cpu.ts`    | CPU mirror of one decay + diffusion step (template `main` + default fragment)                |
| `layout.ts`      | Shared contracts `field.density` / `field.grid`, `FieldGrid` uniform, template layout mirror |
| `params.ts`      | `FIELD_PARAMS` (namespace `field`): decay, diffusion, depth splat, size / cell, debug view   |
| `shaders.ts`     | Built-in update WGSL, depth splat kernel, debug slice / boxes                                |
| `field-pass.ts`  | `FieldPass` (transparent slot, before the VFX lanes), live `fieldUpdate`, recentre           |
| `debug-pass.ts`  | `FieldDebugPass` (overlay slot): slice heatmap + boxes above a threshold, default off        |
| `timer.ts`       | GPU ms per named pass (timestamp-query, CPU fallback)                                        |

## Grid

Axis-aligned in world space, `size` rounded up to whole cells, centred on `center`. Cell index
`i = x + dims.x * (y + dims.y * z)` (x fastest) everywhere (template, kernels, CPU). `recenter(c)`
/ `recenterFromPose()` (= `recenterDistance` m ahead of the phone along the horizontal forward, at
the phone's height) moves the box and clears it; the first frame with a capture pose recentres
automatically (`autoRecenter`, default on). Changing `size` / `cell` reallocates the buffers
(re-`provide`, readers see a new `generation`) and clears.

## Density: fixed point

WGSL has only integer atomics, so the density is `atomic<u32>`: stored = `round(d * 256)`.
Every update step clamps to `[0, 2^31]` stored (NaN -> 0); one splat add is clamped to 2^12
(density 16), so 524288 adds per cell and frame can never wrap. Splats also skip a cell already
above 2^31 (`atomicLoad` guard), so only adds racing between that load and the add can exceed it.

## Frame (one encoder)

1. `field update` (compute): `fieldUpdate` per cell, `density -> scratch`; copy back.
2. `field splat` (compute, only on a **new capture frame**): `depth.gridCols x depth.gridRows`
   depth samples, the VFX `SpawnFromDepth` filter (valid depth, confidence, people / background)
   and the same Rcam4 unprojection; `atomicAdd(weight)` into the cell.
3. VFX lanes (after the field in the transparent slot): `SplatDensity` adds `weight * dt` per
   particle, `AvoidDensity` pushes particles down the gradient (vfx `blocks-field.ts`).
4. `field-debug` (overlay): slice / boxes.

## Live `fieldUpdate`

```glsl
float fieldUpdate(float density, float neighborMean, vec3 position, float time) {
    float d = mix(density, neighborMean, 1.0 - exp(-diffusion * deltaTime));
    return d * exp(-decay * deltaTime);
}
```

Template kind `fieldUpdate` (`crates/shader-compiler/README.md#field-update-template`). The
compiler is injected (`FieldPassOptions.liveUpdate`, same shape as the VFX `LiveUpdateFactory`);
until it delivers, the built-in WGSL equivalent runs. `applyUpdate(glsl)` compiles + swaps at a
frame boundary, latest revision wins.

## Shared-buffer contract

`FieldPass` declares `field.density` (storage, 4 B / cell, `u32 fixed-point density x256 ...`,
v1) and `field.grid` (uniform, 48 B `FieldGrid { originCell, dims, info }`, v1) on the host's
`SharedResourceRegistry` in its constructor; readers (`FieldDebugPass`, VFX lanes using the field
blocks) register with what they expect, any mismatch throws at registration. More quantities
(velocity) become their own `field.<quantity>` contracts over the same grid.

## Example

`npm run example -w @render-riff/field` runs `examples/cpu-sim.ts` with no app, GPU or DOM: it
splats a ring of points into the default grid (fixed-point guarded add), steps decay + diffusion
with the CPU mirror (`fieldStepCpu`), prints a horizontal slice as text and pushes a particle down
the density gradient (the `AvoidDensity` idea). Tested by `examples/cpu-sim.test.ts` (picked up by
the root vitest config).
