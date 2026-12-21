import { describe, expect, it, vi } from 'vitest';
import { loadShaderCompiler, wasmEntryPath } from '@render-riff/shader-compiler-wasm';
import { existsSync } from 'node:fs';
import { createCompileService } from './compile-service';

describe('createCompileService (fake compiler)', () => {
  it('passes no options for stage 1 and the vfxUpdate template for `update`', () => {
    const calls: unknown[][] = [];
    const svc = createCompileService(() => ({
      compile: (...args: unknown[]) => {
        calls.push(args);
        return { ok: true, wgsl: '', map: [], diagnostics: [], assembledGlsl: '', fragments: [] };
      },
      templateLayout: () => {
        throw new Error('unused');
      },
      vfxTemplateLayout: () => {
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
    }));
    svc.handle({ id: 1, fragmentId: 'acceleration', code: 'a' });
    svc.handle({ id: 2, fragmentId: 'update', code: 'b' });
    svc.handle({ id: 3, fragmentId: 'fieldUpdate', code: 'c' });
    svc.handle({ id: 4, fragmentId: 'grade', code: 'd' });
    svc.handle({ id: 5, fragmentId: 'fragmentPass', code: 'e' });
    expect(calls).toEqual([
      ['a'],
      ['b', { template: 'vfxUpdate' }],
      ['c', { template: 'fieldUpdate' }],
      ['d', { template: 'fragmentGrade' }],
      ['e', { template: 'fragmentFull' }],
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
      vfxTemplateLayout: () => {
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
      vfxTemplateLayout: () => {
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

  it('compiles the VFX update fragment with the vfxUpdate template (T304)', () => {
    const svc = createCompileService(() => loadShaderCompiler(wasmEntryPath));
    const m = svc.handle({
      id: 1,
      fragmentId: 'update',
      code: 'vec3 update(vec3 position, vec3 velocity, float age, float lifetime, float time) { return -velocity; }',
    });
    expect(m.type).toBe('result');
    if (m.type !== 'result') return;
    expect(m.result.ok).toBe(true);
    expect(m.result.wgsl).toContain('struct AliveList');
    expect(m.result.fragments[0]?.fragmentId).toBe('update');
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
