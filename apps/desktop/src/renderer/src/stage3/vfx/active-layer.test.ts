import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  applyLaneUpdate,
  effectLaneIds,
  rebuildEffectLanes,
  resetActiveVfxLayer,
  setActiveVfxLayer,
} from './active-layer';
import { effectTemplate, type EffectDef } from '@render-riff/vfx';
import type { AppVfxLayer } from './vfx-layer';

// The seam only needs `laneIds` / `updateSource` / `applyUpdate`: faked over a stub object.
type FakeLayer = {
  ids: string[];
  src: Map<string, string>;
  applyUpdate: (id: string, glsl: string) => Promise<unknown>;
};
vi.mock('@render-riff/vfx', async (importActual) => {
  const actual = await importActual<typeof import('@render-riff/vfx')>();
  const fake = (p: unknown) => p as FakeLayer;
  return {
    ...actual,
    laneIdsVfxLayer: (p: unknown) => fake(p).ids,
    // lane id = effect id in these fakes (one lane per effect)
    lanesOfEffectVfxLayer: (p: unknown, effect: string) => fake(p).ids.filter((i) => i === effect),
    updateSourceVfxLayer: (p: unknown, id: string) => fake(p).src.get(id) ?? '',
    applyUpdateVfxLayer: (p: unknown, id: string, glsl: string) => fake(p).applyUpdate(id, glsl),
    rebuildLaneVfxLayer: (p: unknown, id: string, def: unknown) =>
      (p as { rebuild: (id: string, def: unknown) => Promise<unknown> }).rebuild(id, def),
    rebuildStateVfxLayer: (p: unknown, id: string) => ({
      revision: (p as { live: Map<string, number> }).live.get(id) ?? null,
      error: null,
    }),
  };
});

afterEach(() => resetActiveVfxLayer());

function fakeLayer() {
  const src = new Map<string, string>();
  const applyUpdate = vi.fn(async (id: string, glsl: string) => {
    src.set(id, glsl);
    const status = glsl.includes('broken') ? 'gpu-failed' : 'applied';
    return { revision: 1, status, diagnostics: [] };
  });
  const layer = { ids: ['sparks', 'dust'], src, applyUpdate } as unknown as AppVfxLayer;
  return { layer, applyUpdate };
}

describe('active VFX layer seam', () => {
  it('R401: a new layer (device restore) starts a lane from its last good text, not a newer failed one', async () => {
    const a = fakeLayer();
    setActiveVfxLayer(a.layer);
    expect(await applyLaneUpdate('sparks', '// good')).toMatchObject({ status: 'applied' });
    expect(await applyLaneUpdate('sparks', '// broken')).toMatchObject({ status: 'gpu-failed' });
    expect(await applyLaneUpdate('dust', '// dust')).toMatchObject({ status: 'applied' });
    setActiveVfxLayer(null);
    const b = fakeLayer();
    setActiveVfxLayer(b.layer);
    expect(b.applyUpdate).toHaveBeenCalledWith('sparks', '// good');
    expect(b.applyUpdate).toHaveBeenCalledWith('dust', '// dust');
    expect(b.applyUpdate).not.toHaveBeenCalledWith('sparks', '// broken');
  });

  it('a failed edit followed by a good one hands the newest to the next layer', async () => {
    const a = fakeLayer();
    setActiveVfxLayer(a.layer);
    await applyLaneUpdate('sparks', '// broken');
    await applyLaneUpdate('sparks', '// fixed');
    setActiveVfxLayer(null);
    const b = fakeLayer();
    setActiveVfxLayer(b.layer);
    expect(b.applyUpdate).toHaveBeenCalledWith('sparks', '// fixed');
  });
});

describe('G1c rebuildEffectLanes', () => {
  it('rebuilds every lane of the effect with its own update source and answers once each runs it', async () => {
    const live = new Map<string, number>();
    const defs: [string, EffectDef][] = [];
    let rev = 0;
    const layer = {
      ids: ['sparks', 'dust'],
      src: new Map([['sparks', 'void update() {}']]),
      applyUpdate: vi.fn(),
      live,
      rebuild: async (id: string, def: EffectDef) => {
        defs.push([id, def]);
        const revision = ++rev;
        if (def.capacity === 7) return { revision, status: 'failed', errors: ['post: 1:1 x'] };
        setTimeout(() => live.set(id, revision), 30); // swapped in at a later frame
        return { revision, status: 'staged', kept: true, reason: null };
      },
    } as unknown as AppVfxLayer;
    expect(await rebuildEffectLanes('sparks', effectTemplate('sparks'))).toEqual([]); // no layer
    setActiveVfxLayer(layer);
    defs.length = 0;
    expect(effectLaneIds('sparks')).toEqual(['sparks']);
    const def = { ...effectTemplate('sparks'), capacity: 1000 };
    const r = await rebuildEffectLanes('sparks', def);
    expect(r).toEqual([{ lane: 'sparks', revision: rev, status: 'applied' }]);
    expect(defs.at(-1)![1].capacity).toBe(1000);
    expect(defs.at(-1)![1].userUpdate.source).toBe('void update() {}');
    const f = await rebuildEffectLanes('sparks', { ...def, capacity: 7 });
    expect(f).toEqual([
      { lane: 'sparks', revision: rev, status: 'failed', errors: ['post: 1:1 x'] },
    ]);
    const slow = await rebuildEffectLanes('sparks', def, 0);
    expect(slow[0]!.status).toBe('staged');
  });
});
