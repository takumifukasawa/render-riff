// T416: the hand-written library WGSL parsed + validated with naga (the shader-compiler WASM's
// `validateWgsl`) in unit tests. T415 shipped a WGSL reserved word that only the e2e caught (it
// broke the whole command buffer). naga is not Tint (uniformity and some limits differ), so the
// e2e still builds the real pipelines; this catches syntax, reserved words, types and bindings.
// Modules whose WGSL is assembled at run time are covered by their builders' exported strings.
import { describe, expect, it } from 'vitest';
import { GBUFFER_WGSL } from '@render-riff/gpu-pass';
import { FRAGMENT_VERTEX_WGSL, SDF_VERTEX_WGSL } from '@render-riff/render-graph/standard';
import { loadShaderCompiler } from '@render-riff/shader-compiler-wasm';
import { MESH_TEXTURED_FRAGMENT_WGSL } from '../renderer/src/stage3/scene/mesh-fragment-wgsl';
import { MESH_FRAGMENT_WGSL, MESH_VERTEX_WGSL } from '../renderer/src/stage3/scene/mesh-pass';
import { AA_LINES_WGSL } from '../renderer/src/stage3/view/shaders';

const sc = loadShaderCompiler();

const check = (name: string, src: string) => {
  const r = sc.validateWgsl(src);
  expect(r.ok, `${name}: ${r.message ?? ''}`).toBe(true);
};

describe('library WGSL validates with naga (T416)', () => {
  it('the SDF proxy vertex stage', () => check('SDF_VERTEX_WGSL', SDF_VERTEX_WGSL));
  it('the scene mesh vertex / fragment stages', () => {
    check('MESH_VERTEX_WGSL', MESH_VERTEX_WGSL);
    check('MESH_FRAGMENT_WGSL', MESH_FRAGMENT_WGSL);
    check('MESH_TEXTURED_FRAGMENT_WGSL', MESH_TEXTURED_FRAGMENT_WGSL);
  });
  it('the full-screen vertex + the G-buffer helpers', () => {
    check('FRAGMENT_VERTEX_WGSL', FRAGMENT_VERTEX_WGSL);
    check(
      'GBUFFER_WGSL',
      `${GBUFFER_WGSL}\n@fragment fn main() -> GBufferOut { return gbufferUnlit(vec3f(0.0)); }\n`,
    );
  });
  it('the anti-aliased line renderer (SV02b)', () => check('AA_LINES_WGSL', AA_LINES_WGSL));
  it('a reserved word is caught at its place (the T415 failure shape)', () => {
    const src = 'fn f() -> f32 { let target = 1.0; return target; }\n';
    const r = sc.validateWgsl(src);
    expect(r.ok).toBe(false);
    expect(src.slice(r.bytes!.start, r.bytes!.end)).toBe('target');
  });
});
