import { describe, expect, it, vi } from 'vitest';
import { isSmokeMode, runSmoke } from './smoke';
import type { CompileResponse } from '../shared/compiler-protocol';

function resp(over: Partial<CompileResponse>): CompileResponse {
  return {
    sketchPath: 's',
    fragmentId: 'acceleration',
    revision: 1,
    result: { ok: true, wgsl: 'fn x(){}' } as CompileResponse['result'],
    hostError: null,
    timing: { convertMs: 0, utilityRoundTripMs: 0, ipcRoundTripMs: 0 },
    wasmLoads: 1,
    ...over,
  };
}

describe('smoke', () => {
  it('is opt-in via env', () => {
    expect(isSmokeMode({ RENDER_RIFF_SMOKE: '1' })).toBe(true);
    expect(isSmokeMode({})).toBe(false);
  });

  it('prints ok=true and exits 0 on a successful compile', async () => {
    const log = vi.fn();
    const code = await runSmoke({
      compile: () => Promise.resolve(resp({})),
      loadDefaultSketch: () => Promise.resolve('vec3 acceleration(){}'),
      wasmEntry: '/R/shader.js',
      isPackaged: true,
      log,
    });
    expect(code).toBe(0);
    expect(log.mock.calls[0]?.[0]).toContain('ok=true wgslLen=8');
  });

  it('exits 1 on host error', async () => {
    const code = await runSmoke({
      compile: () => Promise.resolve(resp({ result: null, hostError: 'boom' })),
      loadDefaultSketch: () => Promise.resolve(''),
      wasmEntry: 'x',
      isPackaged: false,
      log: () => {},
    });
    expect(code).toBe(1);
  });
});
