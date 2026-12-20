# Tint probe set (T401)

Shapes that naga's GLSL frontend accepts but WebGPU's compiler (Tint, inside Chromium) rejects, the accepted workarounds, and the e2e that checks both on the real path. Background and measurements: `stage4-probes-s402.md`; decision 0011 #8.

- Code: `apps/desktop/e2e/tint-probes.ts` (the list), `apps/desktop/e2e/tint-probes.spec.ts` (the test).
- Path under test: renderer -> main -> compiler utility process -> WASM naga (full-pass template, fragment id `fragmentPass`) -> `createShaderModule` + `getCompilationInfo` in Electron -> `backmapWebGpuMessage` back to the GLSL line.
- **Re-run after an Electron update** (or a naga bump): `npm run test:tint-probes -w @render-riff/desktop` (builds the e2e app, runs only this spec; it is also part of the normal e2e check). A probe that flips (a reject now passes, a workaround now fails) means Tint changed: read the new message, update `tint-probes.ts` and `stage4-probes-s402.md`.
- Each reject marks its expected line with `// @error`; the test asserts the mapped GLSL line equals it.

| probe | expect | what / workaround |
|---|---|---|
| `if_sample` | tint-reject | `texture()` inside `if (vUv.x > 0.5)` |
| `if_dfdx`, `if_fwidth` | tint-reject | `dFdx` / `fwidth` inside an `if` on a varying |
| `sample_in_map_loop` | tint-reject | `texture()` in `map(p)` called in a loop whose `break` depends on it (analysis crosses functions) |
| `sample_after_varying_break` | tint-reject | `texture()` in a loop body after a `break` on a varying |
| `sample_in_switch` | tint-reject | `texture()` in a `switch` on a varying |
| `std140_float_array`, `std140_vec2_array` | compiler-reject | silently misread (stride 4/8 vs std140 16); our compiler refuses, pack into `vec4` |
| `if_sample_lod` | accept | `textureLod(.., 0.0)` |
| `if_sample_helper` | accept | template helper `rrPrevLod(uv, 0.0)` |
| `if_sample_grad` | accept | `dFdx/dFdy` in uniform flow, `textureGrad` in the branch |
| `hoisted_sample`, `dfdx_hoisted` | accept | sample / derivative before the branch |
| `discard_then_sample` | accept | `discard` does not break uniformity |
| `map_loop_lod` | accept | `textureLod` inside `map(p)` |
| `sample_after_loop` | accept | after the loop control flow is uniform again |
| `std140_vec4_array` | accept | packed `vec4` array |

Result on Electron 45.5.0 (Chromium 156), 2026-11-27: all 17 behave as listed. The last test builds a render pipeline from the fixed fragment-template contract (`fragmentTemplateLayout()`: bind group layout, library vertex shader, `grade` slot) and checks that a slot calling `dFdx` is refused with a located `template` diagnostic before it reaches Tint.

Slots avoid the whole class: `grade()` (and later `surface()` / `map(p)`) gets only explicit-LOD / `texelFetch` helpers (`rr*Lod`, `rr*Fetch`) and the slot lint forbids `texture*` / derivatives (`crates/shader-compiler/README.md#fragment-templates`). Full-pass users can still hit the rejects; the error is underlined at the GLSL line.
