# Third-party notices

render-riff is MIT-licensed (see `LICENSE`). This file lists code that was copied or adapted from
other people's work, with its license and where it lives in this repo. Dependencies installed by
npm / Cargo / SwiftPM carry their own licenses in their packages and are not repeated here.

Rule (docs/spec/lidar-livecoding.md, ライセンス): only MIT-compatible sources come in. Code under
CC BY-NC-SA, CC BY-SA or "All Rights Reserved" without a grant is rewritten from the idea instead.
When adding a snippet, add a row here and a short source comment next to it.

| What                                                                                                              | Where                                                                                                                                    | Source                                                                                                                                                                                                                             | License                                                                                                                                  |
| ----------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| Naga WGSL writer (vendored, patched for source maps)                                                              | `crates/shader-compiler/vendor/naga-wgsl-writer/`                                                                                        | gfx-rs/wgpu, naga 30.0.2 (`UPSTREAM.md`)                                                                                                                                                                                           | MIT OR Apache-2.0 (`LICENSE.MIT`, `LICENSE.APACHE` in that folder)                                                                       |
| 3D value-noise hash `vfxHash3`                                                                                    | `packages/vfx/src/blocks.ts`                                                                                                             | Inigo Quilez, value noise shaders on Shadertoy                                                                                                                                                                                     | MIT (iq's noise shaders state MIT; the header could not be fetched automatically on 2026-11-26 — confirm in a browser)                   |
| PCG integer hash `pcgHash` / `bgHash01`                                                                           | `apps/desktop/src/renderer/src/stage3/background/`                                                                                       | Algorithm from M. Jarzynski, M. Olano, "Hash Functions for GPU Rendering", JCGT 2020                                                                                                                                               | Re-implemented from the paper (algorithm, no code copied)                                                                                |
| ACES fit matrices + `RRTAndODTFit` (Stephen Hill's fit)                                                           | `packages/render-graph/src/standard/post-math.ts` (TS + WGSL)                                                                            | MJP / David Neubelt, BakingLab `ACES.hlsl` (fit by Stephen Hill), github.com/TheRealMJP/BakingLab                                                                                                                                  | MIT (notice below)                                                                                                                       |
| ACES filmic curve (Narkowicz fit)                                                                                 | `packages/render-graph/src/standard/post-math.ts` (TS + WGSL)                                                                            | Krzysztof Narkowicz, "ACES Filmic Tone Mapping Curve", knarkowicz.wordpress.com, 2016                                                                                                                                              | Author states "free to use under public domain CC0 or MIT license" (used under MIT; notice below)                                        |
| PBR Neutral tone mapper                                                                                           | `packages/render-graph/src/standard/post-math.ts` (TS + WGSL)                                                                            | KhronosGroup/ToneMapping `PBR_Neutral/pbrNeutral.glsl`, Copyright 2024 The Khronos Group Inc.                                                                                                                                      | Apache-2.0 (notice below; full text `LICENSES/Apache-2.0.txt`)                                                                           |
| PBR-lite BRDF (Lambert + GGX / Smith-Schlick / Schlick), cube-mip "fake IBL" ambient                              | `packages/render-graph/src/standard/brdf.ts`, `ambient.ts` (TS + WGSL)                                                                   | Ported from PaleGL (the project owner's own engine, decision 0012); formulas from B. Walter et al. EGSR 2007 (GGX), B. Karis "Real Shading in Unreal Engine 4" SIGGRAPH 2013 (Smith-Schlick k, point falloff), C. Schlick CGF 1994 | Own code, MIT (decision 0012); formulas only from the papers. PaleGL's lighting layout follows the three.js shader chunks (notice below) |
| Lighting code layout (incident light -> direct diffuse / specular + indirect terms)                               | `packages/render-graph/src/standard/brdf.ts`, `lighting.ts`, `ambient.ts`                                                                | three.js shader chunks (`lights_pars_begin`, `bsdfs`), via PaleGL                                                                                                                                                                  | MIT (notice below)                                                                                                                       |
| Octahedral normal encoding `gbOctEncode` / `gbOctDecode`                                                          | `packages/gpu-pass/src/gbuffer.ts` (TS + WGSL)                                                                                           | Z. Cigolle et al., "A Survey of Efficient Representations for Independent Unit Vectors", JCGT 2014                                                                                                                                 | Re-implemented from the paper (algorithm, no code copied)                                                                                |
| Directional shadow map: stable fit (bounding sphere + texel snapping), normal-offset + depth bias, comparison PCF | `packages/render-graph/src/standard/shadow.ts`, `shadow-fit.ts` (TS + WGSL)                                                              | Techniques from M. Valient, "Stable Rendering of Cascaded Shadow Maps", ShaderX6 2008 (sphere fit, texel snapping) and D. Holbert, "Normal Offset Shadows" (GDC 2011 poster); T415, not ported from PaleGL                         | Own code, re-implemented from the descriptions (no code copied)                                                                          |
| Object-space SDF raymarch: proxy box, sphere tracing, real-depth early-out, central-difference normal             | `crates/shader-compiler/src/fragment_template.rs` (`fragmentSdf` template GLSL), `packages/render-graph/src/standard/sdf.ts` (TS + WGSL) | Structure after the author's own PaleGL object-space raymarch material (decision 0012: same author), sphere tracing from J. C. Hart, "Sphere Tracing", The Visual Computer 12, 1996; T416                                          | Own code, rewritten (no PaleGL file copied; no Shadertoy / third-party distance functions)                                               |
| UI sans font Inter (variable, Latin + Latin Extended subsets)                                                     | `apps/desktop/src/renderer/src/assets/fonts/Inter-*.woff2`, `Inter-OFL.txt`                                                              | The Inter Project Authors (github.com/rsms/inter), taken unmodified from npm `@fontsource-variable/inter@5.3.0`                                                                                                                    | SIL Open Font License 1.1 (`Inter-OFL.txt`; the font may be bundled and redistributed with software)                                     |
| UI sans font Noto Sans JP (variable, whole face in 124 unicode-range slices)                                      | `apps/desktop/src/renderer/src/assets/fonts/noto-sans-jp/*.woff2`, `NotoSansJP-OFL.txt`                                                  | Google Inc. (Noto CJK / Noto Sans JP), taken unmodified from npm `@fontsource-variable/noto-sans-jp@5.3.1`                                                                                                                         | SIL Open Font License 1.1 (`NotoSansJP-OFL.txt`; the font may be bundled and redistributed with software)                                |

## Notice for MIT-licensed snippets

The MIT License (MIT). Copyright © 2013 Inigo Quilez. Permission is hereby granted, free of
charge, to any person obtaining a copy of this software and associated documentation files (the
"Software"), to deal in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software,
and to permit persons to whom the Software is furnished to do so, subject to the following
conditions: The above copyright notice and this permission notice shall be included in all copies
or substantial portions of the Software. THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY
KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS
FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE
LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR
OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN
THE SOFTWARE.

The MIT License (MIT). Copyright (c) 2016 MJP (BakingLab, `ACES.hlsl`; the fit was written by Stephen
Hill, who is credited in the original file). Permission is hereby granted, free of charge, to any
person obtaining a copy of this software and associated documentation files (the "Software"), to
deal in the Software without restriction, including without limitation the rights to use, copy,
modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit
persons to whom the Software is furnished to do so, subject to the following conditions: The above
copyright notice and this permission notice shall be included in all copies or substantial portions
of the Software. THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED,
INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND
NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES
OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN
CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.

The MIT License. Copyright © 2010-2024 three.js authors (https://github.com/mrdoob/three.js,
`LICENSE`). Permission is hereby granted, free of charge, to any person obtaining a copy of this
software and associated documentation files (the "Software"), to deal in the Software without
restriction, including without limitation the rights to use, copy, modify, merge, publish,
distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the
Software is furnished to do so, subject to the following conditions: The above copyright notice and
this permission notice shall be included in all copies or substantial portions of the Software. THE
SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT
LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT.
IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION
WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE. (T414: the deferred lighting keeps
the three.js-style split into direct and indirect diffuse / specular terms that PaleGL's lighting
was built on; no three.js source is copied.)

The Narkowicz curve carries no licence file; the author's blog post offers the HLSL source as "free to
use under public domain CC0 or MIT license". It is used here under the MIT option, with attribution:
Krzysztof Narkowicz, https://knarkowicz.wordpress.com/2016/01/06/aces-filmic-tone-mapping-curve/ (2016).

## Notice for Apache-2.0 snippets

PBR Neutral tone mapper: Copyright 2024 The Khronos Group Inc., licensed under the Apache License,
Version 2.0 (SPDX-License-Identifier: Apache-2.0; the licence of `PBR_Neutral/pbrNeutral.glsl` per the
repository's `.reuse/dep5`). You may obtain a copy of the License at
http://www.apache.org/licenses/LICENSE-2.0 (also `LICENSES/Apache-2.0.txt` in this repo). Unless
required by applicable law or agreed to in writing, software distributed under the License is
distributed on an "AS IS" BASIS, WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or
implied. Changes: translated from GLSL to TypeScript (CPU reference) and WGSL (shader), with a final
`saturate` added.
