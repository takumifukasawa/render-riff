import { afterEach, describe, expect, it, vi } from 'vitest';
import { applyLaneUpdate, resetActiveVfxLayer, setActiveVfxLayer } from './active-layer';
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
