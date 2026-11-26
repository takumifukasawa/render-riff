import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ApplyOutcome } from '../../live/apply-controller';
import {
  resetActiveVfxLayer,
  seedLaneSource,
  setActiveVfxLayer,
} from '../../stage3/vfx/active-layer';
import type { AppVfxLayer } from '../../stage3/vfx/vfx-layer';
import {
  FREE_PARTICLES_FUNCTION_ID,
  freeParticlesFunction,
  getFunctionRegistry,
  laneFunction,
  laneFunctions,
  loadLaneSources,
} from './app-functions';
import { functionPath } from './registry';

afterEach(() => resetActiveVfxLayer());

const outcome = (status: string, n = 0): ApplyOutcome =>
  ({
    revision: 1,
    status,
    diagnostics: status === 'applied' ? [] : Array.from({ length: n }, () => ({})),
  }) as unknown as ApplyOutcome;

function fakeLayer(ids: string[], sources: Record<string, string> = {}) {
  const applyUpdate = vi.fn(async (id: string, glsl: string) => {
    sources[id] = glsl;
    return outcome('applied');
  });
  const layer = {
    laneIds: () => ids,
    updateSource: (id: string) => sources[id] ?? '// built-in',
    applyUpdate,
  } as unknown as AppVfxLayer;
  return { layer, applyUpdate, sources };
}

describe('app editable functions', () => {
  it('registers the stage-1 acceleration first, then one update per configured lane', () => {
    const apply = vi.fn(async () => outcome('applied'));
    const reg = getFunctionRegistry({ apply, defaultText: () => '// accel' });
    const list = reg.list();
    expect(list[0]!.id).toBe(FREE_PARTICLES_FUNCTION_ID);
    expect(functionPath(list[0]!)).toBe('sketches/default/acceleration.glsl');
    expect(list.map((f) => f.id)).toContain('vfx.pointcloud.update');
    const pc = reg.get('vfx.pointcloud.update')!;
    expect(functionPath(pc)).toBe('sketches/vfx-pointcloud/update.glsl');
    expect(pc.defaultText()).toContain('vec3 update(vec3 position');
    // The registry is a singleton: later calls reuse it.
    expect(getFunctionRegistry()).toBe(reg);
  });

  it('the stage-1 function applies through the Engine apply controller and reports its outcome', async () => {
    const apply = vi.fn(async () => outcome('compile-failed', 2));
    const fn = freeParticlesFunction(apply, () => '');
    const r = await fn.apply('code');
    expect(apply).toHaveBeenCalledWith('code');
    expect(r).toEqual({ status: 'compile-failed', diagnostics: [{}, {}] });
  });

  it('a lane function is queued while no stage-3 layer runs and applied through it once it does', async () => {
    const fn = laneFunction('pointcloud', 'Point cloud', '// d');
    expect(await fn.apply('// v1')).toEqual({ status: 'queued', diagnostics: null });

    const f = fakeLayer(['pointcloud']);
    setActiveVfxLayer(f.layer);
    // The queued edit is handed to the layer that starts.
    expect(f.applyUpdate).toHaveBeenCalledWith('pointcloud', '// v1');
    expect(await fn.apply('// v2')).toEqual({ status: 'applied', diagnostics: [] });
    expect(f.applyUpdate).toHaveBeenLastCalledWith('pointcloud', '// v2');
    // An unknown lane id (config / layer mismatch) is queued, not thrown.
    expect(await laneFunction('nope', 'x', '').apply('x')).toEqual({
      status: 'queued',
      diagnostics: null,
    });
  });

  it('saved lane sources are seeded unless an editor edit is already newer', async () => {
    const f = fakeLayer(['pointcloud']);
    setActiveVfxLayer(f.layer);
    seedLaneSource('pointcloud', '// saved');
    expect(f.applyUpdate).toHaveBeenCalledWith('pointcloud', '// saved');
    seedLaneSource('pointcloud', '// older disk');
    expect(f.applyUpdate).toHaveBeenCalledTimes(1);
  });

  it('loadLaneSources reads each lane file with the effect default as fallback', async () => {
    const f = fakeLayer(['pointcloud']);
    setActiveVfxLayer(f.layer);
    const load = vi.fn(async (_n: string, _f?: string, fb?: string) => `${fb ?? ''}\n// mine`);
    await loadLaneSources({ load } as never);
    const cfg = laneFunctions();
    expect(load).toHaveBeenCalledTimes(cfg.length);
    expect(load.mock.calls[0]![0]).toBe('vfx-pointcloud');
    expect(load.mock.calls[0]![1]).toBe('update.glsl');
    expect(f.applyUpdate).toHaveBeenCalledTimes(1);
    expect(f.sources['pointcloud']).toContain('// mine');
  });
});
