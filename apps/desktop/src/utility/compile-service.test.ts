import { describe, expect, it, vi } from 'vitest';
import { loadShaderCompiler, wasmEntryPath } from '@render-riff/shader-compiler-wasm';
import { existsSync } from 'node:fs';
import { pairedCode } from '../shared/shader-variant';
import { createCompileService } from './compile-service';

describe('createCompileService (fake compiler)', () => {
  it('passes no options for stage 1 and a template for the slot fragment ids', () => {
    const calls: unknown[][] = [];
    const svc = createCompileService(() => ({
      compile: (...args: unknown[]) => {
        calls.push(args);
        return { ok: true, wgsl: '', map: [], diagnostics: [], assembledGlsl: '', fragments: [] };
      },
      templateLayout: () => {
        throw new Error('unused');
      },
      fieldTemplateLayout: () => {
        throw new Error('unused');
      },
      fragmentTemplateLayout: () => {
        throw new Error('unused');
      },
      validateWgsl: () => {
        throw new Error('unused');
      },
      compileVfxModule: () => {
        throw new Error('unused');
      },
      parseMaterial: () => {
        throw new Error('unused');
      },
      parsePost: () => {
        throw new Error('unused');
      },
    }));
    svc.handle({ id: 1, fragmentId: 'acceleration', code: 'a' });
    svc.handle({ id: 2, fragmentId: 'update', code: 'b' }); // G2a: no lane template any more
    svc.handle({ id: 3, fragmentId: 'fieldUpdate', code: 'c' });
    svc.handle({ id: 4, fragmentId: 'grade', code: 'd' });
    svc.handle({ id: 5, fragmentId: 'fragmentPass', code: 'e' });
    svc.handle({ id: 6, fragmentId: 'material.stripes', code: 'f' });
    svc.handle({ id: 7, fragmentId: 'post.scanlines', code: 'g' });
    // M4A: the textured variant, and an SDF map with a material
    svc.handle({ id: 8, fragmentId: 'tex:material.stripes', code: 'h' });
    svc.handle({ id: 9, fragmentId: 'sdfMaterial:ball:wood', code: pairedCode('i', 'j') });
    svc.handle({ id: 10, fragmentId: 'tex:map', code: 'k' });
    expect(calls).toEqual([
      ['a'],
      ['b'],
      ['c', { template: 'fieldUpdate' }],
      ['d', { template: 'fragmentGrade' }],
      ['e', { template: 'fragmentFull' }],
      ['f', { template: 'fragmentMaterial', fragmentId: 'material.stripes' }],
      ['g', { template: 'fragmentPost', fragmentId: 'post.scanlines' }],
      ['h', { template: 'fragmentMaterial', fragmentId: 'material.stripes', textures: true }],
      [
        'i',
        {
          template: 'fragmentSdfMaterial',
          fragmentId: 'map',
          material: { fragmentId: 'material.wood', code: 'j' },
        },
      ],
      ['k', { template: 'fragmentSdf', textures: true }],
    ]);
  });

  it('loads once across many compiles', () => {
    const load = vi.fn(() => ({
      compile: (src: string) => ({
        ok: true,
        wgsl: src,
        map: [],
        diagnostics: [],
        assembledGlsl: '',
        fragments: [],
      }),
      templateLayout: () => {
        throw new Error('unused');
      },
      fieldTemplateLayout: () => {
        throw new Error('unused');
      },
      fragmentTemplateLayout: () => {
        throw new Error('unused');
      },
      validateWgsl: () => {
        throw new Error('unused');
      },
      compileVfxModule: () => {
        throw new Error('unused');
      },
      parseMaterial: () => {
        throw new Error('unused');
      },
      parsePost: () => {
        throw new Error('unused');
      },
    }));
    const svc = createCompileService(load);
    for (let i = 0; i < 25; i++) {
      const m = svc.handle({ id: i, fragmentId: 'f', code: 'x' });
      expect(m.type).toBe('result');
    }
    expect(load).toHaveBeenCalledTimes(1);
    expect(svc.wasmLoads).toBe(1);
  });

  it('reports thrown errors as error messages', () => {
    const svc = createCompileService(() => ({
      compile: () => {
        throw new Error('boom');
      },
      templateLayout: () => {
        throw new Error('unused');
      },
      fieldTemplateLayout: () => {
        throw new Error('unused');
      },
      fragmentTemplateLayout: () => {
        throw new Error('unused');
      },
      validateWgsl: () => {
        throw new Error('unused');
      },
      compileVfxModule: () => {
        throw new Error('unused');
      },
      parseMaterial: () => {
        throw new Error('unused');
      },
      parsePost: () => {
        throw new Error('unused');
      },
    }));
    expect(svc.handle({ id: 7, fragmentId: 'f', code: '' })).toEqual({
      type: 'error',
      id: 7,
      message: 'boom',
    });
  });
});

describe.skipIf(!existsSync(wasmEntryPath))('createCompileService (real WASM)', () => {
  it('compiles repeatedly with a single WASM load', () => {
    const load = vi.fn(() => loadShaderCompiler(wasmEntryPath));
    const svc = createCompileService(load);
    let last = 0;
    for (let i = 0; i < 10; i++) {
      const m = svc.handle({
        id: i,
        fragmentId: 'accel',
        code: 'vec3 acceleration(vec3 position, vec3 velocity, float time) { return -position; }',
      });
      expect(m.type).toBe('result');
      if (m.type === 'result') last = m.wasmLoads;
    }
    expect(last).toBe(1);
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('compiles a `vfxModule:<id>` request with compileVfxModule (G2a)', () => {
    const svc = createCompileService(() => loadShaderCompiler(wasmEntryPath));
    const code = `/* rr-module
{ "reads": ["particle.velocity"], "writes": ["particle.velocity"] }
*/
void module(inout Particle particle, inout Ctx ctx, float time, float deltaTime) {
    particle.velocity.y += 1.0 * deltaTime;
}
`;
    const m = svc.handle({ id: 1, fragmentId: 'vfxModule:lift', code });
    expect(m.type).toBe('result');
    if (m.type !== 'result') return;
    expect(m.result.ok).toBe(true);
    expect(m.vfxModule?.entry).toBe('vm_lift_module');
    expect(m.result.wgsl).toBe(m.vfxModule?.wgsl);
    const bad = svc.handle({
      id: 2,
      fragmentId: 'vfxModule:lift',
      code: code.replace('1.0 *', 'nope *'),
    });
    expect(bad.type === 'result' && bad.vfxModule?.diagnostics[0]?.line).toBe(5);
  });

  it('compiles the field update fragment with the fieldUpdate template (T308)', () => {
    const svc = createCompileService(() => loadShaderCompiler(wasmEntryPath));
    const m = svc.handle({
      id: 1,
      fragmentId: 'fieldUpdate',
      code: 'float fieldUpdate(float density, float neighborMean, vec3 position, float time) { return mix(density, neighborMean, 0.5); }',
    });
    expect(m.type).toBe('result');
    if (m.type !== 'result') return;
    expect(m.result.ok).toBe(true);
    expect(m.result.wgsl).toContain('struct Dst');
    expect(m.result.fragments[0]?.fragmentId).toBe('fieldUpdate');
  });
});
