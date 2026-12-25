import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  effectDefForLane,
  effectLaneIds,
  laneSettled,
  rebuildEffectLanes,
  whenEffectLanesLive,
  resetActiveVfxLayer,
  setActiveVfxLayer,
} from './active-layer';
import { effectTemplate, type EffectDef } from '@render-riff/vfx';
import type { AppVfxLayer } from './vfx-layer';

// The seam only needs `laneIds` / rebuilds: faked over a stub object.
type FakeLayer = { ids: string[] };
vi.mock('@render-riff/vfx', async (importActual) => {
  const actual = await importActual<typeof import('@render-riff/vfx')>();
  const fake = (p: unknown) => p as FakeLayer;
  return {
    ...actual,
    laneIdsVfxLayer: (p: unknown) => fake(p).ids,
    // lane id = effect id in these fakes (one lane per effect)
    lanesOfEffectVfxLayer: (p: unknown, effect: string) => fake(p).ids.filter((i) => i === effect),
    rebuildLaneVfxLayer: (p: unknown, id: string, def: unknown) =>
      (p as { rebuild: (id: string, def: unknown) => Promise<unknown> }).rebuild(id, def),
    rebuildStateVfxLayer: (p: unknown, id: string) => ({
      revision: (p as { live: Map<string, number> }).live.get(id) ?? null,
      error: null,
    }),
  };
});

afterEach(() => resetActiveVfxLayer());

describe('G1c rebuildEffectLanes', () => {
  it('rebuilds every lane of the effect and answers once each runs it', async () => {
    const live = new Map<string, number>();
    const defs: [string, EffectDef][] = [];
    let rev = 0;
    const layer = {
      ids: ['sparks', 'dust'],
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
    const r = await whenEffectLanesLive(await rebuildEffectLanes('sparks', def));
    expect(r).toEqual([{ lane: 'sparks', revision: rev, status: 'applied' }]);
    expect(defs.at(-1)![1].capacity).toBe(1000);
    const f = await rebuildEffectLanes('sparks', { ...def, capacity: 7 });
    expect(f).toEqual([
      { lane: 'sparks', revision: rev, status: 'failed', errors: ['post: 1:1 x'] },
    ]);
    const slow = await whenEffectLanesLive(await rebuildEffectLanes('sparks', def), 0);
    expect(slow[0]!.status).toBe('staged');
  });
});

describe('VI1c laneSettled', () => {
  it('a lane is settled once it runs its latest rebuild, or that rebuild failed', async () => {
    const live = new Map<string, number>();
    let rev = 0;
    const layer = {
      ids: ['mine'],
      live,
      rebuild: async (_id: string, def: EffectDef) =>
        def.capacity === 7
          ? { revision: ++rev, status: 'failed', errors: ['x'] }
          : { revision: ++rev, status: 'staged', kept: true, reason: null },
    } as unknown as AppVfxLayer;
    setActiveVfxLayer(layer);
    expect(laneSettled('mine')).toBe(true);
    const building = rebuildEffectLanes('mine', effectTemplate('mine'));
    expect(laneSettled('mine')).toBe(false);
    await building;
    expect(laneSettled('mine')).toBe(false); // staged: swaps in at a frame
    live.set('mine', rev);
    expect(laneSettled('mine')).toBe(true);
    await rebuildEffectLanes('mine', { ...effectTemplate('mine'), capacity: 7 });
    expect(laneSettled('mine')).toBe(true);
  });
});

describe('G-R1 review fixes', () => {
  it('F5: a definition whose lane build fails is not the one new lanes start from', async () => {
    let rev = 0;
    const layer = {
      ids: ['mine'],
      live: new Map(),
      rebuild: async (_id: string, def: EffectDef) =>
        def.capacity === 7
          ? { revision: ++rev, status: 'failed', errors: ['x'] }
          : { revision: ++rev, status: 'applied' },
    } as unknown as AppVfxLayer;
    setActiveVfxLayer(layer);
    const good = { ...effectTemplate('mine'), capacity: 1000 };
    await rebuildEffectLanes('mine', good);
    expect(effectDefForLane('mine')).toBe(good);
    await rebuildEffectLanes('mine', { ...good, capacity: 7 });
    expect(effectDefForLane('mine')).toBe(good);
  });

  it('F6: a staged lane is answered at once; whenEffectLanesLive waits for it outside', async () => {
    const live = new Map<string, number>();
    let rev = 0;
    const layer = {
      ids: ['sparks'],
      live,
      rebuild: async () => ({ revision: ++rev, status: 'staged', kept: true, reason: null }),
    } as unknown as AppVfxLayer;
    setActiveVfxLayer(layer);
    const t0 = Date.now();
    const r = await rebuildEffectLanes('sparks', effectTemplate('sparks'));
    expect(r).toEqual([{ lane: 'sparks', revision: 1, status: 'staged' }]);
    expect(Date.now() - t0).toBeLessThan(1000);
    setTimeout(() => live.set('sparks', 1), 30);
    expect(await whenEffectLanesLive(r, 2000)).toEqual([
      { lane: 'sparks', revision: 1, status: 'applied' },
    ]);
    expect(
      await whenEffectLanesLive([{ lane: 'sparks', revision: 5, status: 'staged' }], 0),
    ).toEqual([{ lane: 'sparks', revision: 5, status: 'staged' }]);
  });
});

describe('RA1: Stage 3 closes while an edit is being built', () => {
  /** A layer whose rebuilds end when `end` is called. */
  const layerOf = (defs: EffectDef[] = []) => {
    let end!: (status: string) => void;
    const ended = new Promise<string>((r) => (end = r));
    const layer = {
      ids: ['mine'],
      live: new Map(),
      rebuild: async (_id: string, def: EffectDef) => {
        defs.push(def);
        return { revision: 1, status: await ended };
      },
    } as unknown as AppVfxLayer;
    return { layer, end, defs };
  };
  const cap = (capacity: number) => ({ ...effectTemplate('mine'), capacity });

  it('the interrupted definition is the one the next view starts from', async () => {
    const a = layerOf();
    setActiveVfxLayer(a.layer);
    const r = rebuildEffectLanes('mine', cap(1000));
    setActiveVfxLayer(null);
    a.end('stale');
    expect(await r).toEqual([{ lane: 'mine', revision: 1, status: 'stale' }]);
    expect(effectDefForLane('mine')).toEqual(cap(1000));
  });

  it('a view opened before the build ended gets the definition then', async () => {
    const a = layerOf();
    setActiveVfxLayer(a.layer);
    const r = rebuildEffectLanes('mine', cap(1000));
    setActiveVfxLayer(null);
    const b = layerOf();
    setActiveVfxLayer(b.layer);
    a.end('stale');
    await r;
    expect(b.defs).toEqual([cap(1000)]);
  });

  it('an older edit that ends last replaces neither the definition nor the lanes', async () => {
    const a = layerOf();
    setActiveVfxLayer(a.layer);
    const older = rebuildEffectLanes('mine', cap(1000));
    const b = layerOf();
    setActiveVfxLayer(b.layer);
    const newer = rebuildEffectLanes('mine', cap(2000));
    b.end('staged');
    await newer;
    a.end('stale');
    await older;
    expect(effectDefForLane('mine')).toEqual(cap(2000));
    expect(b.defs).toEqual([cap(2000)]);
  });
});
