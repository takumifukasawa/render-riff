/// <reference types="node" />
// G2c: the stage-1 acceleration apply on the freeParticles lane, with the real WASM compiler.
import { describe, expect, it } from 'vitest';
import { loadShaderCompiler } from '@render-riff/shader-compiler-wasm';
import { FREE_PARTICLES_VFX, accelerationModuleSource } from '@render-riff/vfx';
import { backmapWebGpuMessage } from '../live/wgsl-backmap';
import { substituteWgsl } from '../live/wgsl-substitution';
import { FREE_FRAGMENT_ID, freeKernelCompile } from './free-particles-apply';

const sc = loadShaderCompiler();
const compile = (text: string) =>
  freeKernelCompile(text, sc.compileVfxModule('acceleration', accelerationModuleSource(text)));

const BASE = `vec3 acceleration(vec3 position, vec3 velocity, float time) {
    vec3 swirl = vec3(-position.z, 0.0, position.x) * 0.5;
    return swirl - velocity * 0.1;
}
`;

describe('freeKernelCompile (G2c)', () => {
  it('a good text: the post kernel, its effect, and a map into the user text', () => {
    const r = compile(BASE);
    expect(r.result.diagnostics).toEqual([]);
    expect(r.effect?.def.id).toBe('freeParticles');
    expect(r.result.wgsl).toContain('fn main(');
    const mine = r.result.map.filter((e) => e.glsl.fragmentId === FREE_FRAGMENT_ID);
    expect(mine.length).toBeGreaterThan(0);
    // an identifier expression: the kernel text there is the WGSL of the user's identifier
    const ident = mine.find(
      (e) => e.kind === 'expr' && BASE.slice(e.glsl.utf16.start, e.glsl.utf16.end) === 'swirl',
    );
    expect(ident).toBeDefined();
    expect(r.result.wgsl!.slice(ident!.wgslUtf16.start, ident!.wgslUtf16.end)).toContain('swirl');
  });

  it('a Naga error ranges over the user text (undefined `vel`)', () => {
    const text = BASE.replace('velocity * 0.1', 'vel * 0.1');
    const r = compile(text);
    expect(r.effect).toBeNull();
    const d = r.result.diagnostics[0]!;
    expect(d.location?.fragmentId).toBe(FREE_FRAGMENT_ID);
    expect(text.slice(d.location!.utf16.start, d.location!.utf16.end)).toBe('vel');
  });

  it('a WebGPU message on the kernel back-maps to the user text (the substitution test path)', () => {
    const r = compile(BASE);
    const compiled = { wgsl: r.result.wgsl!, map: r.result.map };
    const s = substituteWgsl('undefined-identifier', compiled, FREE_FRAGMENT_ID);
    const t = s.target!;
    const b = backmapWebGpuMessage(
      {
        type: 'error',
        message: 'unresolved value',
        offset: t.wgslRange.from,
        length: t.wgslRange.to - t.wgslRange.from,
        lineNum: 1,
        linePos: 1,
      },
      compiled,
      FREE_FRAGMENT_ID,
    );
    expect(b.range).toEqual(t.glslRange);
    expect(BASE.slice(b.range!.from, b.range!.to)).toMatch(/^[A-Za-z_]\w*$/);
    // the positionless substitution renames the kernel's entry point
    expect(substituteWgsl('no-entry-point', compiled, FREE_FRAGMENT_ID).wgsl).toContain('fn nain(');
  });

  it('no acceleration() at all: a diagnostic without a range', () => {
    const r = compile('vec3 other() { return vec3(0.0); }\n');
    expect(r.effect).toBeNull();
    expect(r.result.diagnostics.length).toBeGreaterThan(0);
    expect(r.result.diagnostics.every((d) => d.location?.fragmentId !== FREE_FRAGMENT_ID)).toBe(
      true,
    );
  });

  it('VX1c: an effect without the acceleration entry builds; nothing maps into the text', () => {
    const def = {
      ...FREE_PARTICLES_VFX,
      update: [{ id: 'push', module: 'Accelerate', params: { accelX: 1 } }],
    };
    const r = freeKernelCompile(
      BASE,
      sc.compileVfxModule('acceleration', accelerationModuleSource(BASE)),
      def,
    );
    expect(r.effect?.update.map((m) => m.id)).toEqual(['push']);
    expect(r.result).toMatchObject({ ok: true, map: [], diagnostics: [] });
  });
});
