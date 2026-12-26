# shader-compiler

GLSL 450 **compute** -> WGSL compiler with a **WGSL -> GLSL source map** and
structured GLSL error ranges, plus the host-side particle template
([Host template](#host-template)) and a WASM build for Node ([WASM](#wasm)).
Decision: [`docs/decisions/0002-shader-compiler.md`](../../docs/decisions/0002-shader-compiler.md).

## API

```rust
compile_glsl_compute(src: &str) -> Result<CompileOutput, Vec<Diagnostic>>
map_wgsl_to_glsl(map: &[MapEntry], wgsl_offset: usize) -> Option<(Range<usize>, MapKind)>
```

- `CompileOutput { wgsl, map: Vec<MapEntry { wgsl_range, glsl_range, kind }> }`,
  `kind` is `Expr | Stmt | Function | Global`.
- `Diagnostic { stage: Parse | Validate | Write | Template, message, glsl_range: Option<_> }`
  (`Template` only comes from the host template, see below).
- **Units: all ranges are half-open UTF-8 byte offsets** (into the GLSL source
  or the generated WGSL). WebGPU's `GPUCompilationMessage.offset/length` are
  UTF-16 code units; convert at the boundary. Naga's WGSL output is ASCII for
  GLSL input (GLSL identifiers are ASCII, comments are not emitted), so in
  practice WGSL UTF-16 offset == UTF-8 offset; GLSL ranges **do** differ when
  the source has multibyte comments (tested).
- `map_wgsl_to_glsl` picks the narrowest containing entry (WGSL length, then
  Expr > Stmt > Function > Global, then GLSL length), with one rule: an `Expr`
  is used only if its GLSL range lies inside the innermost enclosing `Stmt`'s
  GLSL range (variable-reference expressions carry the _declaration's_ span;
  see below). Returns `None` when there is no evidence — never a guessed line.
- Debug helper: `cargo run -p shader-compiler --example dump_map -- file.comp`
  prints the WGSL and every map entry.

## Host template

`src/template.rs`. The user edits only **fragments**; stage 1 has one, the
`acceleration` function (fragment id `"acceleration"`):

```glsl
vec3 acceleration(vec3 position, vec3 velocity, float time) { ... }
```

The template owns `#version 450`, the structs and buffers, bindings,
`layout(local_size_x = 64)`, `const uint PARTICLE_COUNT` (option, default
1,000,000, max 65535 \* 64 = 4,194,240 for a 1-D dispatch), the bounds check,
and `main` (`v += acceleration(p, v, time) * deltaTime; p += v * deltaTime;`,
`.w` of both vec4 preserved). Visible to the fragment: `time`, `deltaTime`,
`resolution`, `float audio[8]`, `float midi[16]` (stage 1: audio/midi are 0),
`timelineTime` / `timelineDeltaTime` (main director seconds; `time` / `deltaTime`
when there is none, TL09).

```rust
assemble_particle_compute(fragment, &TemplateOptions) -> Result<Assembly { glsl, fragments }, LocatedDiagnostic>
compile_particle_fragment(fragment, &TemplateOptions) -> ParticleCompile {
    assembled_glsl, fragments, wgsl: Option<_>, map: Vec<LocatedMapEntry>, diagnostics: Vec<LocatedDiagnostic> }
Assembly::locate(assembled_byte_range) -> Location { fragment_id: Option<String>, bytes, utf16, assembled_bytes }
```

- `fragments` is a list of `FragmentInsertion { fragment_id, assembled_range }`
  (not a line offset), so more fragments can be spliced in later.
- `Location` is fragment-relative when `fragment_id` is `Some`, otherwise
  relative to the assembled GLSL (template-owned text). Ownership is decided by
  `range.start`; a range running past a fragment's end is clipped to it.
- `bytes` are UTF-8, `utf16` are UTF-16 code units (CodeMirror / JS strings);
  they differ with Japanese comments (tested).
- A call-site error caused by the fragment (e.g. wrong `acceleration`
  signature) is reported where naga reports it: in the template's `main`,
  `fragment_id: None`.
- **Test hook** `TemplateOptions::inject_template_defect` puts
  `float renderRiffDefect = renderRiffTemplateDefect;` into `main`, giving a
  parse error located in the template. An out-of-range particle count is a
  `Stage::Template` diagnostic with no location.

### GPU layout (mirror this in TS; also returned by `templateLayout()`)

Bind group 0, all used by the compute stage:

| binding | GLSL                                                        | WebGPU                                |
| ------- | ----------------------------------------------------------- | ------------------------------------- |
| 0       | `layout(std430) buffer Particles { Particle particles[]; }` | `storage` (read_write), 32 B/particle |
| 1       | `layout(std140) uniform Params { ... }`                     | `uniform`, 112 B                      |
| 2       | `layout(std430) buffer Reseeds { uint reseeded; }`          | `storage` (read_write), 4 B (R416)    |

**Re-seed (R416).** After `p += v * deltaTime`, `main` calls the host-owned
`renderRiffNeedsReseed(p, v)` (declared after the fragment, before `main`, so the
fragment's naga expression numbering and the recorded WebGPU message offsets of
the fragment are not shifted by more than the `Reseeds` declarations): true when
a position component has `|x| >= 2^RESEED_BOUND_EXP` m (20: 1,048,576 m) or is
Inf / NaN, or a velocity component is Inf / NaN. The test is on the f32 exponent
bits (`(floatBitsToUint(x) >> 23) & 255`), not `x != x`: fast-math shader
compilers may fold NaN compares. Such a particle is re-seeded by
`renderRiffSpawn(index)`, the same per-index rule as the host's
`seedFreeParticles` (`PARTICLE_SEED` = 1; mulberry32 is counter based, so
particle `i`'s draws 3i+1..3i+3 are computed directly; the GPU's sin / cos / pow
differ from JS only in the last bits), and `reseeded = 1` is stored (a flag,
not a count: naga's GLSL front end has no atomics). The host reads the flag
back and clears it. `templateLayout()` returns `reseedsBinding`, `particleSeed`,
`reseedBoundExp`.

`struct Particle` (stride 32): `vec4 position` @0, `vec4 velocity` @16.

`Params` (std140, 128 bytes, f32 little-endian):

| offset | size | member                    | meaning                                |
| ------ | ---- | ------------------------- | -------------------------------------- |
| 0      | 4    | `float time`              | seconds                                |
| 4      | 4    | `float deltaTime`         | seconds                                |
| 8      | 8    | `vec2 resolution`         | pixels                                 |
| 16     | 32   | `vec4 audioPacked[2]`     | `audio[i] = audioPacked[i / 4][i % 4]` |
| 48     | 64   | `vec4 midiPacked[4]`      | `midi[i] = midiPacked[i / 4][i % 4]`   |
| 112    | 4    | `float timelineTime`      | main director seconds (TL09)           |
| 116    | 4    | `float timelineDeltaTime` | main director dt (TL09)                |

As a `Float32Array(32)`: `[0]=time, [1]=deltaTime, [2..4]=resolution,
[4..12]=audio[0..8], [12..28]=midi[0..16], [28]=timelineTime, [29]=timelineDeltaTime`. Why packed: WGSL rejects uniform
arrays whose element stride is not a multiple of 16 (`array<f32, 8>`), and
naga writes std140 `float[8]` as exactly that; `main` unpacks into private
`float audio[8]` / `midi[16]`. `tests/template.rs` checks these offsets against
naga's IR.

## VFX update template

`src/vfx_template.rs` (T304) is a **second template kind**; the particle
template above is unchanged. One fragment, `update` (fragment id `"update"`):

```glsl
vec3 update(vec3 position, vec3 velocity, float age, float lifetime, float time) { ... }
```

It returns an acceleration. `main` runs once per **alive** particle of a stage-3
VFX lane: `i = gl_GlobalInvocationID.x`, bounds `i < counters[0]` (alive
count; the renderer dispatches indirectly), `index = alive[i]`, then
`v += update(p, v, age, lifetime, time) * deltaTime; p += v * deltaTime`.
Ageing / killing / spawning are renderer-owned WGSL kernels sharing the same
buffers (`packages/vfx/src`). Visible to the
fragment: `time`, `deltaTime`, `timelineTime`, `timelineDeltaTime` (TL09),
`throttle`, `float midi[16]`, `uint particleIndex`, `float particleSeed` (0..1), `vec4 particleColor`.

```rust
assemble_vfx_update(fragment, &VfxTemplateOptions) -> Result<Assembly, LocatedDiagnostic>
compile_vfx_update(fragment, &VfxTemplateOptions) -> ParticleCompile   // same shape as stage 1
```

| binding | GLSL                                         | WebGPU                                                     |
| ------- | -------------------------------------------- | ---------------------------------------------------------- |
| 0       | `buffer Particles { Particle particles[]; }` | storage rw, 64 B/particle                                  |
| 1       | `buffer AliveList { uint alive[]; }`         | storage rw (read only in practice)                         |
| 2       | `buffer Counters { uint counters[]; }`       | storage rw (`[0]` = alive count; atomics on the WGSL side) |
| 3       | `uniform Params { ... }`                     | uniform, 96 B                                              |

`Particle` (AoS, stride 64): `vec4 position` (w = age s) @0, `vec4 velocity`
(w = lifetime s) @16, `vec4 color` @32, `vec4 attrib` (x = size m, y = seed) @48.
`Params`: `time` @0, `deltaTime` @4, `throttle` @8, `laneSeed` @12,
`vec4 midiPacked[4]` @16, `timelineTime` @80, `timelineDeltaTime` @84.
`tests/vfx_template.rs` checks them against naga's
IR. WASM: `compile(src, { template: 'vfxUpdate' })`, layout via
`vfxTemplateLayout()`. The desktop compiler utility selects the template from
the request's fragment id (`compileOptionsFor`, `shared/compiler-protocol.ts`),
so stage-1 requests are called exactly as before.

## Field update template

`src/field_template.rs` (T308, decision 0009) is a **third template kind**; the
particle and VFX update templates are unchanged. One fragment, `fieldUpdate`
(fragment id `"fieldUpdate"`):

```glsl
float fieldUpdate(float density, float neighborMean, vec3 position, float time) { ... }
```

It returns the cell's new density (decay + diffusion step of the stage-3 3D
grid, `packages/field`). `main` runs once per cell (`i < dims.w`), decodes the
cell and its in-bounds 6-neighbours from the fixed-point `src` buffer
(`density = float(src[i]) / 256.0`; `neighborMean` = mean of the in-bounds
neighbours, so a uniform field stays uniform at the box faces), calls the
fragment and writes `dst[i] = uint(clamp(d, 0, 2^31 / 256) * 256 + 0.5)`
(NaN -> 0). Cell index `i = x + dims.x * (y + dims.y * z)`, `position` = cell
centre (world m). Visible to the fragment: `time`, `deltaTime`, `decay`,
`diffusion` (1/s, the field's params), `cellSize` (m), `uvec3 cell`,
`float midi[16]`, `timelineTime`, `timelineDeltaTime` (TL09).

| binding | GLSL                         | WebGPU                                  |
| ------- | ---------------------------- | --------------------------------------- |
| 0       | `buffer Src { uint src[]; }` | storage rw (read in practice), 4 B/cell |
| 1       | `buffer Dst { uint dst[]; }` | storage rw, 4 B/cell                    |
| 2       | `uniform Params { ... }`     | uniform, 128 B                          |

`Params` (std140): `vec4 originCell` @0 (xyz = min corner m, w = cell m),
`uvec4 dims` @16 (x, y, z, total cells), `time` @32, `deltaTime` @36, `decay`
@40, `diffusion` @44, `vec4 midiPacked[4]` @48, `timelineTime` @112,
`timelineDeltaTime` @116. Fixed point: scale 256,
max stored value 2^31 (`FIELD_FIXED_SCALE`, `FIELD_MAX_FIXED`).
`tests/field_template.rs` checks the offsets against naga's IR. WASM:
`compile(src, { template: 'fieldUpdate' })`, layout via
`fieldTemplateLayout()`. The desktop compiler utility routes fragment id
`fieldUpdate` to it (`compileOptionsFor`).

## Fragment templates

`src/fragment_template.rs` (T401, decision 0011 #7 / #8) adds the stage-4
fragment path. `compile_glsl(src, naga::ShaderStage)` is the generic entry (vertex /
fragment / compute; `compile_glsl_compute` is a wrapper); the templates assemble the
user GLSL into a host-owned fragment shader and compile it with `ShaderStage::Fragment`.
Errors from naga and Tint map back through the same WGSL -> GLSL map.

Two modes, one input contract (`FRAGMENT_PRELUDE`, bind group 0):

| binding | GLSL                                                                                                                                                                                              | WebGPU                                  |
| ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------- |
| 0       | `uniform Frame { vec2 resolution; float time; float deltaTime; vec4 audioPacked[2]; vec4 midiPacked[4]; vec4 paramsPacked[4]; float timelineTime; float timelineDeltaTime; vec2 rrSceneActive; }` | uniform, 192 B                          |
| 1       | `texture2D rrPrevTex` (previous frame)                                                                                                                                                            | float, filterable                       |
| 2       | `texture2D rrCaptureTex` (capture RGB)                                                                                                                                                            | float, filterable                       |
| 3       | `texture2D rrDepthTex` (capture depth)                                                                                                                                                            | unfilterable-float, `rrDepthFetch` only |
| 4       | `sampler rrSmp`                                                                                                                                                                                   | filtering                               |
| 5       | `texture2D rrSceneTex` (pass input; the slot's source)                                                                                                                                            | float, filterable                       |

In: `vec2 vUv` (location 0, from the library full-screen vertex shader
`FULLSCREEN_VERTEX_WGSL`, entry `vs`). Out: `vec4 outColor` (location 0).
Helpers (explicit LOD / texelFetch only): `rr{Scene,Prev,Capture}Lod(uv, lod)`,
`rr{Scene,Prev,Capture}Fetch(ivec2)`, `rrDepthFetch(ivec2)`; `rrParam(i)` (16),
`rrMidi(i)` (16), `rrAudio(i)` (8) read the packed arrays.

Dynamic resolution (T419R2): `vUv` 0..1 spans the image the pass draws, and `resolution` is
its size in pixels (a view at scale < 1 draws only the origin-anchored active rect of its
targets). `rrSceneLod(uv)` maps `uv` 0..1 into the active rect of `rrSceneTex`
(`rrSceneActive`, texels; 0 = the whole texture) and `rrPrevLod(uv)` into the first
`resolution` texels of `rrPrevTex`; both clamp to the rect's edge texels, so a shader
written for 0..1 sees the same image at any scale. At scale 1 the mapping is the identity
(unchanged pixels). `rr*Fetch(ivec2)` take texel coordinates (the active rect starts at
0,0). `rrCaptureLod` takes a whole-texture UV (the capture is not scaled with the view).

- **Slot `grade`** (`compile(src, { template: 'fragmentGrade' })`, fragment id `grade`):
  `vec3 grade(vec3 color, vec2 uv)`. The template `main` reads `rrSceneTex` at the pixel,
  calls the slot in uniform control flow, replaces NaN with 0 and clamps to `[0, 65000]`
  (decision 0011 #15), keeps alpha. A slot fragment may not use `texture*`, `dFdx/dFdy`,
  `fwidth` (list: `SLOT_FORBIDDEN`): a located `template` diagnostic names the helpers to use.
  New slots (`map(p)`) add a `FragmentKind` variant with its own `main`; the lint and compile
  path are shared.
- **Slot `surface`** (T414, `template: 'fragmentSurface'`, fragment id `surface`): `Surface
surface(Surface s)` for the scene meshes' G-buffer pass. Own prelude (`surface_prelude()`):
  inputs = the host mesh vertex shader's varyings (`vWorldPos` 0, `vNormal` 1, `vColor` 2,
  `vObjectPos` 3, `rrClip` 4, `rrPrevClip` 5) + `gl_FrontFacing`; outputs = the four G-buffer
  targets of gpu-pass `gbuffer.ts` (`outScene` emissive, `outAlbedo` + shading id, `outNormal`
  oct normal + roughness + metallic, `outVelocity`); the same `Frame` block but in group
  `SURFACE_FRAME_GROUP` (1; group 0 is the host's Camera block); no textures. `struct Surface {
vec3 albedo; float roughness; float metallic; vec3 emissive; vec3 normal; }`, defaults
  colour / 0.5 / 0 / 0 / the face normal (`SURFACE_DEFAULT_*`). The template `main` guards
  non-finite values, normalises the normal (falls back to the face normal) and encodes exactly
  like the host's built-in WGSL (e2e `lighting.spec.ts` compares the two). Same lint as `grade`.
- **Material file** (M2a, `src/material.rs`, `template: 'fragmentMaterial'`, option `fragmentId:
'material.<name>'` = the id in locations): an optional leading declaration comment, then
  `surface()` with the declared params as arguments, by value, in declaration order and under
  their names:

  ```glsl
  /* rr-material
  {"doc": "World-space stripes.",
   "params": {"width": {"type": "float", "default": 0.1, "unit": "m", "doc": "Stripe width.", "min": 0.001}}}
  */
  Surface surface(Surface s, float width) {
      s.albedo *= step(0.5, fract(vWorldPos.y / width));
      return s;
  }
  ```

  Keys: `doc`, `textures` ("Material variants"), `params` (param keys as in `rr-module`: `type` float / vec2-4 / int / bool,
  `default`, `doc`, `unit`, `min`, `max`; and `ui`: only `"color"`, only on a vec3 = an editor
  shows the value as a colour (hex + scale; a range with a `min` other than 0 or a `max` below 1
  does not fit one and keeps three number fields). The value is linear RGB, as the shader receives it; the WGSL and
  the packing do not change). No declaration = no params, so a `surface` slot file
  compiles unchanged. `color` / `roughness` / `metallic` / `emissive` /
  `emissiveIntensity` are not available as param names: they are the instance's built-in values and
  arrive in `s` (`s.emissive` = `emissive` x `emissiveIntensity`, multiplied by the packer). Prelude = the `surface`
  slot's plus `flat uint rrInstance` (location 6) and group 2 binding 0 `readonly buffer
RrMaterials { MeshMaterial rrMaterials[]; }` (std430, 112 B: `vec4 color`, `vec4 emissive`,
  `vec4 rm` = roughness, metallic, `vec4 user[4]`; the free floats: "Material variants"). The params fill the 16 floats of `user`
  tightly in declaration order (vecN = N floats, no padding; `int` / `bool` stored as floats).
  Same lint and G-buffer encode as the `surface` slot. The result carries `material` (`doc`,
  `params` with `offset` / `size` in floats) as soon as the declaration parses, and `line`
  (1-based, in the file) on every diagnostic located in the file; `parseMaterial(src)` returns
  the declaration without compiling.

- **Post file** (G5P2, `src/post.rs`, `template: 'fragmentPost'`, option `fragmentId:
'post.<name>'`): as a material file (shared code: `src/slot_file.rs`), for a full-screen pass at a
  post point (render-graph `standard/user-post.ts`):

  ```glsl
  /* rr-post
  {"doc": "Horizontal scanlines.",
   "params": {"density": {"type": "float", "default": 240, "doc": "Lines per screen height."}}}
  */
  vec3 post(vec3 color, vec2 uv, float density) {
      return color * (0.5 + 0.5 * sin(uv.y * density * 6.2831853));
  }
  ```

  Keys: `doc`, `params`, `reads` (only `"prev"`: the pass's previous output, `rrPrevLod` /
  `rrPrevFetch`). `mix` / `enabled` / `priority` / `point` are not available as param names. Same
  prelude, bindings (group 0) and lint as `grade`. The params fill `paramsPacked` tightly from
  float 0, at most 15 floats; float 15 is the pass's `mix`. `main` reads the input texel, calls
  `post()`, makes the result finite, mixes it with the input, makes that finite and keeps the
  input's alpha (at `mix` 0 the input shows even if `post()` returned NaN). The result carries
  `post` (`doc`, `params`, `reads`) and `line`; `parsePost(src)` returns the declaration only.

- **SDF object** (T416, `template: 'fragmentSdf'`, fragment id `map`): `float map(vec3 p)` in
  object space, optionally `Surface surface(Surface s)` in the same text (`defines_function`
  finds it; absent = identity). Own prelude (`sdf_prelude()`): inputs `rrClip` (0, the proxy
  box fragment's clip position) and `flat uint rrObject` (1, the record index) from the library
  vertex stage (render-graph `standard/sdf.ts` `SDF_VERTEX_WGSL`); the G-buffer outputs +
  `gl_FragDepth`; group 0 the Camera block (gpu-pass `CAMERA_WGSL` layout, fields `rr*`), group 1
  `Frame`, group 2 binding 0 `readonly buffer RrSdfObjects { SdfObject rrObjects[]; }` (std430,
  `SDF_OBJECT_SIZE` 176 B: `model`, `invModel`, `halfSize`, `color`, `march` = steps, hit epsilon,
  early-out 0/1, normal step), binding 1 `texture2D rrSceneDepth` (the real depth before the pass,
  unfilterable), binding 2 `sampler rrDepthSmp`, binding 3 `readonly buffer RrMaterials` (M4A: one
  `MeshMaterial` per object, same index and layout as a mesh instance's; the `Surface` starts from
  it, `SdfObject.color` is not read by the template). `main` (`sdf_main()`): the ray unprojected
  through `rrInvViewProj` at the fragment's NDC (z 0 and 1), to object space, slab-clipped to the
  box and the far plane, clipped to the real depth (`texelFetch` at the pixel, clamped to the
  texture), sphere-traced up to `SDF_MAX_STEPS` (512), central-difference normal, frag depth, then
  `surface()` and the same G-buffer encode as the `surface` slot (`GBUFFER_ENCODE_GLSL`). Same
  lint as the slots.
- **Full pass** (`template: 'fragmentFull'`, fragment id `fragmentPass`): the user fragment
  is the whole shader (`void main()`), raw texture objects included. WebGPU may reject it
  (uniformity); the error maps to the GLSL line. Probe set: `docs/references/tint-probes.md`.

`fragmentTemplateLayout()` (WASM) returns the bindings, the `Frame` layout, the library
vertex shader and the forbidden list (+ T414 the surface slot's id, frame group and
defaults; + T416 the SDF template's id, groups, bindings, record size and step cap; + M2a the material
record, its group / binding / location, the float budget and the reserved names; + G5P2 the post files' float
budget, `mix` param and reserved names). The desktop utility routes fragment ids `grade`, `fragmentPass`, `surface`, `map`, `material.<name>` and `post.<name>` to
these templates (`compileOptionsFor`). The passes that use them are T409 (post) and T414 (scene
meshes).

### Material variants (M4A)

What the hosts of materials on SDF objects and of textures build on. Constants:
`fragmentTemplateLayout()` (`materialTexture*`, `material*Texture*`, `materialUvLocation`,
`sdfMaterialsBinding`), mirrored in render-graph `fragment-contract.ts` / `sdf.ts`.

| template (`compile` options)                           | request `fragmentId`               | groups |
| ------------------------------------------------------ | ---------------------------------- | ------ |
| `fragmentSdf`                                          | `map`                              | 0 - 2  |
| `fragmentSdf` + `textures`                             | `tex:map`                          | 0 - 3  |
| `fragmentMaterial`                                     | `material.<name>`                  | 0 - 2  |
| `fragmentMaterial` + `textures`                        | `tex:material.<name>`              | 0 - 3  |
| `fragmentSdfMaterial` + `material: {fragmentId, code}` | `sdfMaterial:<map>:<material>`     | 0 - 2  |
| the same + `textures`                                  | `tex:sdfMaterial:<map>:<material>` | 0 - 3  |

Requests (`apps/desktop/src/shared/shader-variant.ts`): one `fragmentId` and one `code`. For a pair
`code` = `pairedCode(map, material)`, so the export's table key (`<kind>/<fragmentId>/<sha256 of
code>`) changes with either file and with the variant. The locations of a result carry `map` and
`material.<material>`, never `tex:` or the pair's id.

**Record** (`MeshMaterial`, 112 B, the free floats): `emissive.w` = bit mask of the ASSIGNED built-in
textures (1 color, 2 normal, 4 roughness, 8 metallic; 0 = none), `rm.zw` = `uvScale` (a 0 component
means 1). A slot whose bit is not set is never sampled; its binding still needs a texture (1x1).

**Group 3** (textured variants only): binding 0 `sampler rrTexSmp` (filtering, repeat), 1 - 4
`texture2D` color, normal, roughness, metallic, 5 - 8 the declared textures in order (only as many as
the file declares are in the shader). A mesh also gets its uv at location 7 (`vec2`). Color multiplies
the record's colour, roughness (G) and metallic (B) its values, before `surface()`. On an SDF they are
projected from three sides.

**Normal texture** (M4N): glTF's convention: tangent space, `rgb = n * 0.5 + 0.5`, linear, +X = image
right, +Y (more green) = image up, although texture v goes down. It changes `s.normal` before
`surface()`; the geometric normal stays in `vNormal`. The texel is normalised after filtering. There
is no strength value and no flip.

- Mesh (`rrMeshNormal`): no tangents in the vertex buffer. The directions of the image come from
  `dFdx` / `dFdy` of the world position and `vUv` (cotangent frame) and are of unit length, so a
  mirrored or unevenly scaled mesh keeps the tilt the image has. Where the uv does not change the
  normal stays. On the back of a plane the image keeps its directions and the normal is the one
  towards the viewer.
- SDF (`rrTriNormal`): each side's image tilts the normal along the world directions of that side's
  plane (whiteout blend, weights as for the colour), also of unit length.
- The built-in mesh material does the same in hand-written WGSL
  (`stage3/scene/mesh-fragment-wgsl.ts`): change both.

**Declaration**: `"textures": {"mask": {"doc": "...", "colorSpace": "srgb" | "linear"}}` (default
linear, at most 4; not a param's name and not one of `materialTextureReserved`). Parsed as
`textures: [{name, doc, colorSpace, slot}]` (absent when there are none). Compiled without
`textures`, such a file gives a `template` diagnostic at the first texture's name.

**What the material file can use** in a textured variant (it may call these in a loop or an `if`:
gradients or an explicit lod, never the implicit one):

- `vec2 vUv`: on a mesh the mesh's uv x `uvScale`; on an SDF the object position seen along the
  largest axis of the normal, x `uvScale` (texture v goes down). An untextured variant has no `vUv`.
- `vec4 tex_<name>(vec2 uv)`: mips from the change of `vUv`, so scale with `uvScale`, not in GLSL.
- `vec4 texLod_<name>(vec2 uv, float lod)`.
- `vec4 texTri_<name>(vec3 p, vec3 n)`: from three sides, `p` and `n` in one space; `p` is multiplied by
  `uvScale` here. Mips from the change of `vObjectPos`.
- The lod inputs, per pixel in screen x / y: `vec2 rrUvDx`, `rrUvDy` (of `vUv`), `vec3 rrPosDx`,
  `rrPosDy` (of `vObjectPos`, before `uvScale`). E.g. `texLod_mask(uv * 4.0, log2(4.0 * size *
max(length(rrUvDx), length(rrUvDy))))` with `size` = the texture's size in texels.

On a mesh `main` takes `dFdx` / `dFdy` of the uv and of `vObjectPos` in its first statements. On an
SDF the changes are those of the hit point between this pixel's ray and its neighbours' on the tangent
plane, with the pixel size of the Camera block (`rrNearFarSize.zw`), not `Frame.resolution`.

**SDF + material** (`src/sdf_material.rs`): the map file comes first with every name it declares at
global scope prefixed (`src/file_rename.rs`; positions map back, messages show the user's names), so
both files may declare the same names and neither sees the other's. The map's own `surface()` is not
called. The material sees `vWorldPos`, `vObjectPos`, `vNormal` (world normal of the hit) and `vColor`
(the record's colour) as globals. Limits: a name that only a macro call declares is not renamed; a
statement with a `#define`d name may be located at the `#define` (naga's spans, as in every template).
Shadow and depth-only draws need only the `map` module.

### std140 uniform arrays

`compile_glsl` rejects `float` / `int` / `uint` / `vec2` arrays in any `uniform` block
(`uniform_layout_diagnostics`): Chromium's `uniform_buffer_standard_layout` makes Tint accept
the tight WGSL stride while GLSL std140 pads to 16 bytes, so the shader would read wrong
data. Pack into `vec4` arrays. (`matCx2` is already refused by naga's parser.)

## Library WGSL validation

`validate_wgsl(src)` (T416) parses + validates hand-written WGSL with naga's WGSL front end
(feature `wgsl-in`) and returns the first problem with its byte range; WASM `validateWgsl(src)`
-> `{ ok, message, bytes }`. The desktop vitest `utility/library-wgsl.test.ts` runs the library
WGSL through it (a reserved word, a type error or a bad binding fails a unit test instead of the
whole command buffer). naga is not Tint (uniformity, some limits): the e2e still builds the real
pipelines.

## WASM

`crates/shader-compiler-wasm` (cdylib, wasm-bindgen `=0.2.130`,
serde-wasm-bindgen) -> `packages/shader-compiler-wasm/dist/` (gitignored):

```sh
npm run build:wasm   # = bash scripts/build-wasm.sh
```

The script adds the `wasm32-unknown-unknown` target if missing, runs
`cargo build --target wasm32-unknown-unknown --release -p shader-compiler-wasm`,
installs `wasm-bindgen-cli` into repo-local `.tools/` (gitignored) at the
**exact** `wasm-bindgen` version in `Cargo.lock` if it is not there yet, and runs
`wasm-bindgen --target nodejs` (CommonJS; `dist/package.json` marks it so inside
the `"type": "module"` workspace). No wasm-pack; nothing runs cargo/npx at app
runtime. To bump wasm-bindgen, change the `=` pin in the crate's `Cargo.toml`.

`--target nodejs` because the consumer is an Electron `utilityProcess` (Node):
the module reads the `.wasm` next to it with `fs` and instantiates
synchronously on `require`.

JS API (`packages/shader-compiler-wasm/src/index.ts` has the TS types and
`loadShaderCompiler()`):

- `compile(fragmentSrc, options?: { particleCount?, injectTemplateDefect? })`
  -> `{ ok, wgsl: string | null, map, diagnostics, assembledGlsl, fragments }`
  as plain objects (serde-wasm-bindgen JSON-compatible serializer: `null`, not
  `undefined`; camelCase). Ranges are `{ start, end }`; locations are
  `{ fragmentId: string | null, bytes, utf16, assembledBytes }`. Shader errors
  never throw; malformed options (unknown key, wrong type) throw.
  `template: 'fragmentMaterial'` adds `material` (the declaration) and `line` on diagnostics.
- `templateLayout()` -> workgroup size, bindings, particle/params byte layout.
- `parseMaterial(src)` -> `{ declaration | null, diagnostics }` (declaration only, no compile).

Checks: `.harness/checks.sh` has `wasm build` (runs when `crates/`, the package,
the script or Cargo files change) before `vitest`, and the vitest check builds
the WASM itself when `dist/` is missing (fresh clone).

## Approach

naga **=30.0.2** (`glsl-in`, `wgsl-out`) parses and validates. WGSL is written
by a **vendored copy of naga 30.0.2's `back/wgsl`** in
[`vendor/naga-wgsl-writer/`](vendor/naga-wgsl-writer/) (a separate path crate,
`naga-wgsl-writer`), patched to record `(output byte range, IR span, kind)`
while writing.

Why vendor only `back/wgsl` (not the whole naga crate as a `[patch]`): it is
~2.3k lines and compiles against naga's public API after replacing four
crate-private items (`Baked`, `NamedExpressions`, `AtomicFunction::to_wgsl`,
the `polyfill` path). The rest of naga stays the crates.io build, so the diff
we own is small and upgrades are a re-copy + re-apply.

What is patched (details and changed-function list:
[`vendor/naga-wgsl-writer/UPSTREAM.md`](vendor/naga-wgsl-writer/UPSTREAM.md)):

| Patch                                                                                                  | What                                                                                                                                                |
| ------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| [`patches/0001-build-against-naga-public-api.patch`](patches/0001-build-against-naga-public-api.patch) | Build standalone against naga's public API (mechanical; no behaviour change)                                                                        |
| [`patches/0002-record-span-map.patch`](patches/0002-record-span-map.patch)                             | `span_map.rs` + recording in `write`, `write_function`, `write_stmt(_spanned)`, `Emit`, `write_expr_with_indirection`; `write_string_with_span_map` |

Git history shows the same thing: the first commit adding the vendor dir is a
byte-for-byte copy; later commits are the two patches. A test asserts the
patched writer's WGSL is byte-identical to stock `naga::back::wgsl::write_string`.

### Vendored code and checks

`vendor/naga-wgsl-writer/Cargo.toml` sets `[lints.clippy] all = "allow"` so the
repo-wide `cargo clippy --workspace -- -D warnings` stays strict for our crates
while the copy stays close to upstream. (Cargo makes a path dependency nested in
a member a workspace member, and `workspace.exclude` does not undo that, so
lints are scoped per crate instead.) Rustc warnings are not silenced; `cargo fmt`
applies to the vendored code too (it is already rustfmt-formatted upstream).

## Coverage found (sample particle shader, `tests/source_map.rs`)

Every byte of every WGSL line in the user functions maps back into the
corresponding GLSL statement (or the function signature), except one generated
line. Specifics of naga's GLSL frontend:

| IR construct                                                                   | Span evidence                                                                                                             | Map result                                                                                                                                       |
| ------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| Binary ops, user calls, constructors, literals, swizzles, member/index access  | own expression span                                                                                                       | `Expr`, exact (`velocity * 0.1` -> `velocity * 0.1`)                                                                                             |
| Built-in calls (`Math`: `smoothstep`, `ldexp`, `sin`, ...)                     | none (the frontend passes `Span::default()`); located by `src/call_spans.rs`: name + each argument's span in its position | `Expr`, exact; no entry when no argument has a position inside the call (`smoothstep(EDGE, EDGE, EDGE)`)                                         |
| Decomposed expressions (`vec4(p, 1.0)` -> `vec4(_e43.x, _e43.y, _e43.z, 1f)`)  | components get the argument's span                                                                                        | `Expr` -> `p` (not 1:1, but evidence-based)                                                                                                      |
| Baked temporaries `let _eN = ...;`                                             | the baked expression's span                                                                                               | `Expr`                                                                                                                                           |
| `Emit` statements                                                              | span of a _sub-range_ of the GLSL statement (e.g. `[index].position.xyz`)                                                 | `Stmt` (inside the statement)                                                                                                                    |
| Stores / compound assignment (`v += ...` -> `v = (_e27 + ...)`)                | statement span                                                                                                            | `Stmt`                                                                                                                                           |
| Variable references (`LocalVariable`, `GlobalVariable`, uniform-block members) | span of the **declaration**                                                                                               | the lookup rule rejects them outside the enclosing statement; falls back to the statement or a narrower expression (`global_1.count` -> `count`) |
| Function parameters                                                            | GLSL frontend copies them to locals (`var position_1`, `position_1 = position;`) spanned by the parameter name            | `Stmt` -> parameter name in the signature                                                                                                        |
| Functions                                                                      | span = **signature only** (`vec3 acceleration(...)`), not the body                                                        | `Function`                                                                                                                                       |
| Implicit `return;` at the end of a `void` function                             | none                                                                                                                      | only `Function` (signature)                                                                                                                      |
| GLSL `main`                                                                    | lowered to `main_1` + a generated `@compute fn main(@builtin ...)` wrapper with no spans                                  | wrapper is **unmapped** (`None`)                                                                                                                 |
| Struct / global / uniform / storage decls                                      | type span; global span = block name only (`Particles`)                                                                    | `Global`                                                                                                                                         |
| Global constant initialisers (`write_const_expression`)                        | not recorded                                                                                                              | only the enclosing `Global`                                                                                                                      |

Not exercised yet: loops, `switch`, atomics, textures, overrides. Their
statement call sites are patched (`write_stmt_spanned`) but untested.

### Diagnostics

- Undefined variable -> `Stage::Parse`, range = the identifier (e.g. `vel`).
- `vec3 swirl = vec2(...) * sin(t);` -> the GLSL frontend accepts it;
  **`Stage::Validate`** reports it (`The type of [28] doesn't match the type
stored in [29]`). naga labels the function and the expressions; we return
  the narrowest label (the `vec2(...) * sin(t)` initialiser).
- `Stage::Write` errors carry no range.
- Validation messages mention IR handles (`[28]`); turning them into friendlier
  text is future work.

## Verdict: **go**

Decision 0002's approach works: a small, isolated patch (~160 added lines in
the vendored writer, output unchanged) yields statement-level or better
evidence for every user-written WGSL line, and expression-level for most.
Gaps are explicit (entry-point wrapper, implicit return, declarations-only
spans), and the lookup returns `None` or the enclosing function rather than a
fabricated line.
