import { describe, expect, it } from 'vitest';
import { createRenderGraph, declareResource, addGraphPass, runGraphFrame } from '../graph';
import { fakeDevice } from '../testing/fake-gpu';
import { DEFAULT_BLOOM_SETTINGS } from './bloom';
import { clearPass } from './clear';
import { DEFAULT_FULL_PASS_SETTINGS, type FullPassSettings } from './full-pass';
import { createLutHolder } from './grade';
import { declarePost, type PostUser } from './post';
import { DEFAULT_TONEMAP_SETTINGS } from './tonemap';
import type { UserFragment } from './user-fragment';

const stubSlot = (live: boolean): UserFragment => ({
  label: 'stub',
  apply: () => Promise.reject(new Error('unused')),
  supersede: () => {},
  swap: () => {},
  current: () => (live ? ({ label: 'user' } as unknown as GPURenderPipeline) : null),
  revision: () => (live ? 1 : null),
  dispose: () => {},
});

function setup(full: Partial<FullPassSettings>, live = true) {
  const device = fakeDevice();
  const g = createRenderGraph({ device });
  declareResource(g, { kind: 'texture', name: 'scene' });
  addGraphPass(g, clearPass({ color: 'scene' }));
  const user: PostUser = {
    gradeSlot: stubSlot(false),
    fullSlot: stubSlot(live),
    lut: createLutHolder(),
    inputs: {},
  };
  const settings = { ...DEFAULT_FULL_PASS_SETTINGS, ...full };
  declarePost(
    g,
    'scene',
    {
      bloom: () => ({ ...DEFAULT_BLOOM_SETTINGS, enabled: false }),
      tonemap: () => DEFAULT_TONEMAP_SETTINGS,
      fullPass: () => settings,
    },
    undefined,
    user,
  );
  const frame = () => {
    device.log.calls.length = 0;
    runGraphFrame(g, [{ name: 'v', camera: null, resolution: { width: 256, height: 144 } }], {
      time: 1,
      dt: 0.016,
      frameIndex: 0,
    });
    return device.log.calls.filter((c) => c.startsWith('render '));
  };
  return { frame, device, settings };
}

describe('full fragment pass (T409)', () => {
  it('disabled (default): records nothing', () => {
    expect(
      setup({})
        .frame()
        .filter((c) => c.includes('fullPass')),
    ).toEqual([]);
  });

  it('enabled as scene source: shader, guard, composite before bloom / tonemap', () => {
    const calls = setup({ enabled: true, mode: 'scene' }).frame();
    expect(calls).toEqual([
      'render graph clear',
      'render fullPass.scene shader',
      'render fullPass.scene guard',
      'render fullPass.scene composite',
      'render tonemap',
      'render grade',
      'render gradeUser',
    ]);
  });

  it('as a post stage it runs after the tonemap, before grade', () => {
    const calls = setup({ enabled: true, mode: 'post' }).frame();
    expect(calls.indexOf('render tonemap')).toBeLessThan(
      calls.indexOf('render fullPass.post shader'),
    );
    expect(calls.indexOf('render fullPass.post composite')).toBeLessThan(
      calls.indexOf('render grade'),
    );
    expect(calls.some((c) => c.startsWith('render fullPass.scene'))).toBe(false);
  });

  it('no pipeline yet (nothing applied): nothing is recorded even when enabled', () => {
    expect(
      setup({ enabled: true }, false)
        .frame()
        .some((c) => c.includes('fullPass')),
    ).toBe(false);
  });

  it('own resolution scale: the shader runs at round(size * scale)', () => {
    const { frame, device } = setup({ enabled: true, scale: 0.5 });
    frame();
    // the first frame allocates the per-view textures at half size
    expect(device.log.calls).toContain('createTexture fullPass.scene v cur 128x72 rgba16float');
  });
});
