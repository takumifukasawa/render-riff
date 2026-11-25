import { describe, expect, it, vi } from 'vitest';
import { loadShaderCompiler, wasmEntryPath } from '@render-riff/shader-compiler-wasm';
import { existsSync } from 'node:fs';
import { createCompileService } from './compile-service';

describe('createCompileService (fake compiler)', () => {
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
});
