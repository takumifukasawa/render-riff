# Third-party notices

render-riff is MIT-licensed (see `LICENSE`). This file lists code that was copied or adapted from
other people's work, with its license and where it lives in this repo. Dependencies installed by
npm / Cargo / SwiftPM carry their own licenses in their packages and are not repeated here.

Rule (docs/spec/lidar-livecoding.md, ライセンス): only MIT-compatible sources come in. Code under
CC BY-NC-SA, CC BY-SA or "All Rights Reserved" without a grant is rewritten from the idea instead.
When adding a snippet, add a row here and a short source comment next to it.

| What                                                 | Where                                              | Source                                                                               | License                                                                                                                |
| ---------------------------------------------------- | -------------------------------------------------- | ------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------- |
| Naga WGSL writer (vendored, patched for source maps) | `crates/shader-compiler/vendor/naga-wgsl-writer/`  | gfx-rs/wgpu, naga 30.0.2 (`UPSTREAM.md`)                                             | MIT OR Apache-2.0 (`LICENSE.MIT`, `LICENSE.APACHE` in that folder)                                                     |
| 3D value-noise hash `vfxHash3`                       | `packages/vfx/src/blocks.ts`                       | Inigo Quilez, value noise shaders on Shadertoy                                       | MIT (iq's noise shaders state MIT; the header could not be fetched automatically on 2026-11-26 — confirm in a browser) |
| PCG integer hash `pcgHash` / `bgHash01`              | `apps/desktop/src/renderer/src/stage3/background/` | Algorithm from M. Jarzynski, M. Olano, "Hash Functions for GPU Rendering", JCGT 2020 | Re-implemented from the paper (algorithm, no code copied)                                                              |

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
