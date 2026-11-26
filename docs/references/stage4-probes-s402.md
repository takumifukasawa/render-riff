# Stage-4 probes: shader language, Tint uniformity, HDR + bloom bandwidth (spike S402, agent part)

Facts for the stage-4 design questions Q8 (pipeline shader language), Q9 (editable slots and Tint mitigations), Q10 (sRGB encode), Q12 (HDR format), Q14 (resolution / 4K) and Q19 (bloom). These are the agent-measurable items S402-4 / -5 / -6. Measured 2026-11-27 on branch `takumifukasawa/s402-probes` (not merged). The human items S402-1 / -2 / -3 / -7 (second display, foreground throttling, projector) are not covered here.

- Setup: Electron 45.5.0 (Chromium 156.0.8078.109), Apple Silicon Mac (adapter `apple` / `metal-3`), one built-in 120 Hz display, background mode (`RENDER_RIFF_BACKGROUND=1`, LSUIElement copy, off-screen window per T318). Device features requested: `timestamp-query` and `rg11b10ufloat-renderable` (both available). No Chromium unsafe or developer flags.
- GLSL compiler: naga `=30.0.2` GLSL frontend + validator + the vendored, patched WGSL writer (`crates/shader-compiler/vendor/naga-wgsl-writer`), i.e. the project's pipeline, run with the fragment stage.
- Code (dev-only, flag-gated, spike quality):
  - `crates/shader-compiler/examples/s402_fragment.rs`: compiles every `*.frag` in a directory to `*.wgsl` (or `*.err`). This is an example, not crate API.
  - `apps/desktop/src/renderer/src/spike/s402/sources.ts` holds every probe in both forms: GLSL 450, and hand-written WGSL.
  - `spike/s402/glsl/*.frag` holds the generated GLSL, and `spike/s402/naga/*.wgsl` holds naga's output. Both are committed so that the naga output can be read.
  - `spike/s402/probes.ts` creates the shader modules and pipelines, renders 256x144 and compares the readbacks. `spike/s402/bloom.ts` runs the pass chain and the sRGB view probe.
  - `apps/desktop/src/renderer/src/main.tsx`: `VITE_SPIKE_PROBES=1` replaces the app UI (the flag is in `shared/build-flags.ts`, so it is forced off in production builds).
  - Driver: `apps/desktop/e2e/s402-probes.spike.ts` + `apps/desktop/playwright.spike.config.ts`. It matches `*.spike.ts`, not `*.spec.ts`, so the harness e2e check does not run it.
- Re-run (from the repo root):

  ```sh
  npx tsx apps/desktop/e2e/s402-gen-glsl.ts
  S=apps/desktop/src/renderer/src/spike/s402
  cargo run -p shader-compiler --example s402_fragment -- $S/glsl $S/naga
  cd apps/desktop
  VITE_SPIKE_PROBES=1 npx electron-vite build --mode e2e
  RENDER_RIFF_BACKGROUND=1 npx playwright test -c playwright.spike.config.ts
  # S402_ONLY=shaders | bandwidth, S402_REPEAT=n
  ```

  The run writes `apps/desktop/e2e/.results/spike/s402.json` (gitignored) and prints `[S402] <name> <json>` lines.

## 1. Shader language probe (S402-4, S402-5)

### Probes

All probes are fragment shaders. They use a hand-written WGSL full-screen vertex shader that outputs `@location(0) vUv`, and fixed, explicit bind group layouts:

- lit: `0` uniform `U`, `1` `texture_2d<f32>` albedo, `2` filtering sampler, `3` `texture_depth_2d` shadow map (depth32float, rendered), `4` comparison sampler (`less-equal`, linear).
- march: bindings 0-2 only.

Targets:

- lit and ubo: two `rgba16float` attachments (color, and emissive HDR up to 10.0).
- march: one `rgba16float` attachment plus `depth32float` written through `frag_depth`.

Each probe was compiled in both forms. For each form the run recorded:

1. the `getCompilationInfo()` messages,
2. the `validation` error scope around `createShaderModule`,
3. `createRenderPipelineAsync`,
4. the render result.

The two readbacks were then compared (max abs diff over every texel and channel).

GLSL texture syntax that naga accepts: separate objects, `uniform texture2D t; uniform sampler s; texture(sampler2D(t, s), uv)`, and for shadows `uniform samplerShadow` with `texture(sampler2DShadow(t, s), vec3(uv, ref))`. naga infers `texture_depth_2d` from the `sampler2DShadow(...)` use. Combined `sampler2D` uniforms are not supported by naga's GLSL frontend.

### Results (naga accepted every GLSL probe; all `.err` files are absent)

| Probe | What | GLSL -> naga -> Tint | Hand WGSL -> Tint | GLSL vs WGSL readback |
|---|---|---|---|---|
| `lit_base` | Lambert, albedo `texture()`, shadow compare, emissive HDR, all in uniform flow | ok | ok | 0 / 0 |
| `lit_if_sample` | `if (vUv.x > 0.5) albedo = texture(...)` | **error** | **error** | - |
| `lit_if_sample_diag_off` | same + `diagnostic(off, derivative_uniformity);` prepended to the WGSL | ok | ok | 0 / 0 |
| `lit_if_sample_diag_warn` | same + `diagnostic(warning, derivative_uniformity);` | ok, 1 warning | ok, 1 warning | 0 / 0 |
| `lit_if_sample_level` | `textureLod(.., 0.0)` / `textureSampleLevel` inside the if | ok | ok | 0 / 0 |
| `lit_if_grad` | `dFdx`/`dFdy` before the if, `textureGrad` / `textureSampleGrad` inside | ok | ok | 0 / 0 |
| `lit_if_dfdx` | `dFdx` inside the if | **error** | **error** | - |
| `lit_discard_then_sample` | `if (vUv.y < 0.05) discard;` then `texture()` | ok | ok | 0 / 0 |
| `lit_if_compare` | shadow compare (implicit LOD) inside the if | **error** | **error** | - |
| `lit_if_compare_level` | `textureLod(sampler2DShadow(..), vec3, 0.0)` -> naga emits `textureSampleCompareLevel` | ok | ok | 0 / 0 |
| `march_base` | SDF `map(p)`, `for (i < 64)` with `break` on hit / far, `gl_FragDepth` | ok | ok | color 0 / depth 0 |
| `march_sample_in_map` | `texture()` inside `map(p)` (called in the loop) | **error** | **error** | - |
| `march_sample_in_map_diag_off` | same + `diagnostic(off, derivative_uniformity);` | ok | ok | 0 / 0 |
| `march_sample_level_in_map` | `textureLod(.., 0.0)` inside `map(p)` | ok | ok | 0 / 0 |
| `march_grad_in_map` | `dFdx(vUv)` / `dFdy(vUv)` into private globals before the loop, `textureGrad` in `map(p)` | ok | ok | 0 / 0 |
| `march_hoisted` | one `texture()` before the loop into a private global, `map(p)` reads it | ok | ok | 0 / 0 |
| `march_shade_after_loop` | `texture()` (implicit LOD) after the loop, at the hit point | ok | ok | 0 / 0 |
| `slot splice` (S402-4) | naga WGSL of a GLSL module with only the uniform block + `map(p)`, spliced into the hand-written WGSL march host | ok | - | 0 / 0 vs `march_base` WGSL |

Every rendered probe also produced a plausible image. lit color has mean 0.41 and max 1.0, emissive has max 10.0, the march probes hit 12 % of the pixels, and the shadow compare produced both lit and shadowed texels. No uncaptured errors occurred, and the device was not lost.

#### Notes

- **The uniformity errors are the same for naga's output and for hand-written WGSL.** naga does not introduce or remove any of them. naga's WGSL keeps the control flow (`if`, `loop` + `break`) and turns `vUv` into a private global `vUv_1`. Tint still tracks that global as non-uniform ("reading from module-scope private variable 'vUv_1' may result in a non-uniform value").
- **The analysis crosses functions.** A sample inside `map(p)` is reported at the sample, with notes "called by 'map' from 'main_1'" and "return value of 'map' may be non-uniform". The reason is that `map`'s return value decides the loop's `break`.
- **After the loop, control flow is uniform again**: `march_shade_after_loop` compiles. So the template can shade at the hit point with an implicit-LOD sample after the march.
- **`discard` does not make the rest of the shader non-uniform** (WGSL demote-to-helper semantics): `lit_discard_then_sample` compiles.
- **`diagnostic(off, derivative_uniformity);` is accepted by Electron 45 / Chromium 156** as a module-scope directive at the very top of the WGSL. That covers naga's output too: it is prepended to naga's text, which starts with `struct ...`.
  - The output was identical to the explicit-LOD variant. The albedo has one mip, so implicit LOD = level 0.
  - With mipmapped textures, implicit derivatives in divergent flow are undefined (helper / inactive lanes), so the directive hides a real correctness issue. It is a fallback, not the mitigation.
  - `diagnostic(warning, ...)` keeps the same positioned message as a `warning` in `getCompilationInfo()`. That is usable for a "this will be blurry / wrong LOD" hint in the editor without failing the compile.
- **Error positions.**
  - For naga's output, `getCompilationInfo()` gives line and column in the generated WGSL (`45:24` in `let _e51 = textureSample(...)`). Mapping that back to the GLSL needs the existing WGSL -> GLSL span map (`compile_glsl_compute` + `map_wgsl_to_glsl`). The fragment path (T401) must build the same map.
  - The `info` notes, such as the `if` and the `vUv_1` read, have their own WGSL positions. These are useful secondary underlines.

#### Verbatim messages

Hand-written WGSL (`lit_if_sample`):

```text
error 15:33 'textureSample' must only be called from uniform control flow
info 15:5 control flow depends on possibly non-uniform value
info 15:9 user-defined input 'vUv' of 'main' may be non-uniform
```

naga output (`lit_if_sample`). The error scope message is:

```text
Error while parsing WGSL: :45:24 error: 'textureSample' must only be called from uniform control flow
            let _e51 = textureSample(albedoTex, linearSmp, _e50);
:42:5 note: control flow depends on possibly non-uniform value
    if (_e46.x > 0.5f) {
:41:16 note: reading from module-scope private variable 'vUv_1' may result in a non-uniform value
    let _e46 = vUv_1;
 - While calling [Device].CreateShaderModule([ShaderModuleDescriptor ""lit_if_sample (naga)""]).
```

`createRenderPipelineAsync` then rejects with:

```text
[Invalid ShaderModule "lit_if_sample (naga)"] is invalid due to a previous error.
 - While validating fragment stage ([Invalid ShaderModule "lit_if_sample (naga)"], entryPoint: "main").
 - While validating fragment state.
```

naga output (`march_sample_in_map`):

```text
error 35:16 'textureSample' must only be called from uniform control flow
info 66:24 called by 'map' from 'main_1'
info 69:13 control flow depends on possibly non-uniform value
info 66:24 return value of 'map' may be non-uniform
```

`lit_if_dfdx` gives `'dpdx' must only be called from uniform control flow`. `lit_if_compare` gives `'textureSampleCompare' must only be called from uniform control flow`. The note lines are the same as above.

#### Snippets

GLSL that fails at Tint (naga accepts it):

```glsl
if (vUv.x > 0.5) { albedo = texture(sampler2D(albedoTex, linearSmp), vUv).rgb; }
if (vUv.x > 0.5) { extra = abs(dFdx(vUv.x)) * 100.0; }
if (vUv.x > 0.5) { sh = texture(sampler2DShadow(shadowTex, shadowSmp), vec3(vUv, u.shadowRef)); }
float map(vec3 p) { return ... + 0.05 * texture(sampler2D(albedoTex, linearSmp), p.xy).r; } // called in the march loop
```

GLSL that passes:

```glsl
if (vUv.x > 0.5) { albedo = textureLod(sampler2D(albedoTex, linearSmp), vUv, 0.0).rgb; }
vec2 gx = dFdx(vUv); vec2 gy = dFdy(vUv);          // uniform flow
if (vUv.x > 0.5) { albedo = textureGrad(sampler2D(albedoTex, linearSmp), vUv, gx, gy).rgb; }
if (vUv.x > 0.5) { sh = textureLod(sampler2DShadow(shadowTex, shadowSmp), vec3(vUv, u.shadowRef), 0.0); }
float map(vec3 p) { return ... + 0.05 * textureLod(sampler2D(albedoTex, linearSmp), p.xy, 0.0).r; }
gDx = dFdx(vUv); gDy = dFdy(vUv);                   // before the loop; map uses textureGrad(.., gDx, gDy)
if (vUv.y < 0.05) { discard; }  albedo = texture(...);   // discard does not break uniformity
// after the march loop: col *= texture(sampler2D(albedoTex, linearSmp), p.xy).rgb;
```

### Slot splice (S402-4): a GLSL user function called from a WGSL host works

GLSL slot module (`SLOT_MAP_GLSL` in `sources.ts`): the template's uniform block, the user's `float map(vec3 p)`, and `void main() { float keep = map(vec3(0.0)); }`.

The `main` is needed for two reasons. naga needs an entry point, and calling `map` from it keeps the function referenced. Whether naga drops uncalled functions was not tested.

naga's output keeps the names `struct U`, `var<uniform> u: U` and `fn map(p: vec3<f32>) -> f32`. Inside the function body it uses `p_1` and `_eN` temporaries.

The splice (`spliceSlot` in `probes.ts`) works like this:

1. Cut naga's text at `fn main_1()`. That drops `main_1` and the `@fragment fn main`.
2. Append the host's module-scope declarations, without `struct U` and `u`, which naga already emitted.
3. Append the hand-written WGSL march host, which calls `map(rd * t)`.

Result: it compiles, the pipeline is created, and the output is bit-identical (color and depth diff 0) to the all-WGSL `march_base`.

What the template has to own:

- The template owns the block declarations. Either the slot module declares them (as here) and the host omits them, or the host declares them and strips naga's copies.
- Host symbols need a prefix (for example `rr_`). A user helper with the same name as a host function would be a WGSL redeclaration error.
- naga's generated names (`main_1`, `vUv_1`, `global`, `_eN`) must not be used by the host.

### Uniform array strides (std140 GLSL vs WGSL)

Chromium 156 exposes the WGSL language feature **`uniform_buffer_standard_layout`**. Tint therefore no longer rejects 4- and 8-byte array strides in `var<uniform>`, and **naga's output for scalar / vec2 uniform arrays compiles but reads the wrong bytes.**

| GLSL block (std140 data uploaded) | naga emits | Tint | naga form reads | hand WGSL (vec4-packed) reads |
|---|---|---|---|---|
| `float w[4]; float after;` | `w: array<f32, 4>, after: f32` | ok (no message) | floats 0,1,2,3 and `after` = float 4 (**wrong**; std140 is 0,4,8,12 / 16) | correct |
| `vec2 v[2]; float after;` | `v: array<vec2<f32>, 2>, after: f32` | ok (no message) | 0,1,2,3 / 4 (**wrong**; std140 is 0,1,4,5 / 8) | correct |
| `vec3 v[2]; float after;` | `array<vec3<f32>, 2>` | ok | correct (stride 16 both) | correct |
| `vec4 v[2]; float after;` | `array<vec4<f32>, 2>` | ok | correct | correct |

The naga validator accepts all four. The silent mismatch only shows in the data. On a Chromium without `uniform_buffer_standard_layout`, the first two would be a compile error instead.

The particle template already avoids this by packing `audio[8]` / `midi[16]` into `vec4` arrays (`crates/shader-compiler/src/template.rs`, `PARAMS_FIELDS`). The stage-4 templates must do the same, and T401 should reject `float`/`int`/`vec2` arrays in any user-declared uniform block. One way is a Template diagnostic when an IR array's stride differs from WGSL's natural stride.

### sRGB encode (Q10)

- `bgra8unorm` texture with `viewFormats: ['bgra8unorm-srgb']`, rendering through the srgb view: ok.
- Canvas `configure({ format: 'bgra8unorm', viewFormats: ['bgra8unorm-srgb'] })`, rendering to `getCurrentTexture().createView({ format: 'bgra8unorm-srgb' })`: ok, no validation error.

So both encode paths are available on this setup. The handwritten-OETF default in the draft is not forced by a missing feature.

## 2. HDR + bloom bandwidth (S402-6)

### Chain

The chain is `bloom.ts`: off-screen render targets only, each pass is one full-screen triangle, and the chain is driven by rAF (120 Hz) like the app.

1. **scene**: clear `rgba16float` + `depth32float` (depth test `less`, store `discard`) and one procedural full-screen draw with HDR highlights up to 20.0.
2. **prefilter**: scene -> mip 0 at half resolution. 4 bilinear taps (16 texels), NaN -> 0, clamp to 65000, quadratic threshold (threshold 1, knee 0.5).
3. **down** (6 levels): `blurH` (9-tap Gaussian, 2x downsample) + `blurV` (5-tap bilinear-optimised Gaussian) per level. Mips 1-6, 7 levels in all, URP shapes.
4. **up** (6 passes): `mix(high, bilinear(low), scatter 0.8)` from mip 6 up to mip 0. URP's non-HQ upsample (no bicubic).
5. **tonemap**: scene + bloom x 2, ACES (Stephen Hill fit), then a hand-written sRGB OETF into `bgra8unorm`.

That is 21 render passes per frame. The bloom textures (`down`, `tmp`, `up` per level) are either `rgba16float` or `rg11b10ufloat`.

Timing:

- **span** = GPU timestamp at the beginning of the first pass to the end of the last (`timestampWrites` on those two passes only), mean of 600 frames after 120 warm-up frames.
- **wall** = `performance.now()` from `queue.submit` to `onSubmittedWorkDone`.
- Per-group costs come from prefix runs: the chain cut after scene, after prefilter, after down and after up. Each group is the span difference.

### Results (span = GPU ms per frame, mean of 600 frames; the per-pass-timed and span-only runs of the full chain agreed within 0.03 ms at 1080p and within 0.16 ms at 4K)

| | 1920x1080 rgba16float | 1920x1080 rg11b10ufloat | 3840x2160 rgba16float | 3840x2160 rg11b10ufloat |
|---|---|---|---|---|
| scene (clear + draw, rgba16f + depth) | 0.16 | 0.16 | 0.55 | 0.55 |
| prefilter (full -> half) | 0.14 | 0.14 | 0.50 | 0.51 |
| down x 6 (12 passes) | 0.27 | 0.24 | 0.50 | 0.42 |
| up x 6 | 0.13 | 0.12 | 0.29 | 0.21 |
| tonemap (full res, -> bgra8unorm) | 0.18 | 0.18 | 0.71 | 0.71 |
| **whole chain, span mean / p95** | **0.88 / 1.05** | **0.85 / 0.92** | **2.55 / 2.62** | **2.40 / 2.42** |
| wall submit -> done, mean / p95 | 1.96 / 2.6 | 2.24 / 3.1 | 4.31 / 5.1 | 4.19 / 5.0 |
| rAF fps | 120.2 | 120.2 | 120.2 | 120.2 |

What the numbers show:

- **The format difference is small.** `rg11b10ufloat` saves 0.03 ms at 1080p and 0.15 ms at 4K, about 6 %.
  - The bloom chain runs at half resolution and below, so the full-resolution scene write, the prefilter read and the tonemap dominate. Those stay `rgba16float` either way.
  - `rg11b10ufloat-renderable` is available on this adapter, so it remains a cheap fallback param. It is not needed for the budget.
- **4K costs about 2.9 times 1080p** for 4 times the pixels. The tiny mips have a fixed per-pass cost.
- **wall is span plus about 1-1.5 ms of submit / completion latency.** Scene alone has a span of 0.16 ms and a wall of 1.5 ms. So wall is the conservative frame figure, and span is the GPU cost.

### Per-pass timestamps are misleading on this GPU (affects the "Σpass" definition)

With `timestampWrites` on every pass, the per-pass readings sum to **7.9 ms at 1080p and 26.4 ms at 4K**. The span of the same frames is 0.86 and 2.53 ms, and the frame still ran at 120 fps.

Every pass reads about the same value regardless of its size. For example, `down6.v` writes 30x16 texels at 4K and reads 1.24 ms, and `up5` reads 1.23 ms. The Apple GPU overlaps consecutive render passes. A pass's begin timestamp is taken early, and its end waits for the dependent work, so the intervals overlap and the sum counts the same time many times.

Consequences:

- A Σpass acceptance figure built from per-pass timestamps over a long chain of render passes would be about 9-10 times too high here. The draft's §2 defines Σpass as the sum of per-pass timestamps (16-reading mean).
- **Use the frame span (first begin -> last end) for the budget.** Use per-pass costs from prefix runs or from a debug mode that times one pass at a time.
- Per-pass timing on every pass did not change the span: 0.86 vs 0.88 ms, 2.53 vs 2.55 ms.
- Whether T320's per-lane compute timers overlap the same way was not tested. Those passes are fewer and heavier.

### Timer resolution

Every raw reading is a multiple of **65,536 ns (0.0655 ms)**: the smallest step seen between distinct readings was exactly 65,536 ns, and no reading was 0 in the per-pass run. This is the same step T311 / T320 saw (`docs/references/stage3-budget.md`). Because it is a power of two of nanoseconds, it looks like Chromium/Dawn's timestamp quantisation rather than the Metal counter's own tick. That is an inference, not checked against the source. Averaging 600 frames resolves well below the step.

## 3. Summary for the grilling

### Q8: language split

**(a) is viable: a WGSL library + GLSL user slots.** The probe that Q8 made the condition passes. A GLSL module containing only the template's blocks and the user's function compiles through naga, its function is spliced into a hand-written WGSL host, and the output is bit-identical to the all-WGSL shader.

The lit pieces also compile through naga and match hand-written WGSL exactly (diff 0): shadow compare sampler, two HDR targets, `frag_depth`, `discard`, explicit-LOD / grad sampling. So a full GLSL template (b) is not needed for any of the probed features.

Costs of (a):

1. The template owns all module-scope declarations, and splices by cutting naga's text at `main_1`. Better: drop naga's entry point in the IR before writing.
2. Host symbols are prefixed.
3. The WGSL -> GLSL span map must be built for fragment modules too, so that Tint's positions (in naga's WGSL) land on the right GLSL line.

### Q9: Tint pitfalls the template must avoid

These are the same for naga output and for hand-written WGSL.

1. Implicit-LOD `texture()` / `textureSampleCompare` and `dFdx` / `dFdy` / `fwidth` inside an `if` on a varying, or anywhere a data-dependent loop condition depends on them. In practice that means **inside `map(p)` or anything `map` calls**.
2. Mitigations that pass:
   - `textureLod(.., 0.0)` -> `textureSampleLevel`.
   - `textureLod(sampler2DShadow, .., 0.0)` -> `textureSampleCompareLevel`.
   - `textureGrad` with derivatives taken in uniform flow before the branch or loop (a private global works).
   - Hoisting the sample before the loop.
   - Shading after the loop.
3. Safe as they are: `discard` followed by sampling, and sampling after the march loop.
4. `diagnostic(off, derivative_uniformity);` works on Electron 45 for naga output as well. It is a last resort, because implicit LOD in divergent flow is undefined with mips. `diagnostic(warning, ...)` keeps the positioned message as a warning, which suits an editor hint.
5. Not a uniformity issue, but a silent one: **`float` / `vec2` arrays in a std140 uniform block** compile (`uniform_buffer_standard_layout`) and read the wrong data. Pack them into `vec4` and lint user blocks.

### Q12 / Q14 / Q19: does 4K `rgba16float` + bloom fit the 8 ms budget on this Mac?

**Yes for the post chain alone.**

- 4K: 2.55 ms GPU span (p95 2.62), wall p95 5.1 ms, 120 fps held.
- 1080p: 0.88 ms span (p95 1.05), wall p95 2.6 ms.

That leaves about 5.5 ms of GPU at 4K for the scene, VFX and SDF. Stage 3 alone already measured wall p95 7.30 ms at 2538x1428 (`stage3-budget.md`), so 4K render + bloom + the current effects would not fit. The draft's default stands: render at 1080p and upscale for 4K output, with bloom input at half resolution (as measured here). It is also cheap: the whole chain is 0.88 ms at 1080p. `rg11b10ufloat` saves only about 6 %, so `rgba16float` is the right default.

### Not covered

- Real scene geometry and overdraw (the scene here is one full-screen draw).
- Bicubic (HQ) upsample.
- The canvas blit and swapchain present at 4K.
- Windows / D3D12.
- Mipmapped textures in the diagnostic-off case.
- Whether naga drops uncalled functions in a slot module.
