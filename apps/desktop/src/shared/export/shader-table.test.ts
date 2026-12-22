import { describe, expect, it } from 'vitest';
import { sha256Hex, shaderKey, shaderTargetOf } from './shader-table';

describe('shader table keys (F6-3)', () => {
  it('names the kind of each compile request', () => {
    expect(shaderTargetOf('acceleration')).toEqual({ kind: 'slot', id: 'acceleration' });
    expect(shaderTargetOf('map')).toEqual({ kind: 'slot', id: 'map' });
    expect(shaderTargetOf('vfxModule:lift')).toEqual({ kind: 'vfxModule', id: 'lift' });
    expect(shaderTargetOf('vfxModule:xp_m_size')).toEqual({ kind: 'vfxExpr', id: 'xp_m_size' });
  });

  it('is stable for the same request and distinct per kind, id and code', async () => {
    const a = await shaderKey({ fragmentId: 'map', code: 'float map(vec3 p){return 1.0;}' });
    expect(a).toBe(await shaderKey({ fragmentId: 'map', code: 'float map(vec3 p){return 1.0;}' }));
    expect(a).toMatch(/^slot\/map\/[0-9a-f]{64}$/);
    const code = 'x';
    const keys = await Promise.all([
      shaderKey({ fragmentId: 'grade', code }),
      shaderKey({ fragmentId: 'surface', code }),
      shaderKey({ fragmentId: 'vfxModule:grade', code }),
      shaderKey({ fragmentId: 'vfxModule:xp_grade', code }),
      shaderKey({ fragmentId: 'grade', code: 'y' }),
    ]);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('hashes with sha256', async () => {
    expect(await sha256Hex('abc')).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    );
  });
});
