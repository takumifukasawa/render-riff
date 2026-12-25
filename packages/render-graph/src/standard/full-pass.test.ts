import { describe, expect, it } from 'vitest';
import {
  createRenderGraph,
  declareResource,
  addGraphPass,
  releaseGraphView,
  runGraphFrame,
} from '../graph';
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

function setup(full: Partial<FullPassSettings>, live = true, activeScale?: number) {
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
  const frame = (scale = activeScale, name = 'v') => {
    device.log.calls.length = 0;
    writesOf(device).length = 0;
    const view = { name, camera: null, resolution: { width: 256, height: 144 } };
    runGraphFrame(g, [scale ? { ...view, activeScale: scale } : view], {
      time: 1,
      dt: 0.016,
      frameIndex: 0,
    });
    return device.log.calls.filter((c) => c.startsWith('render '));
  };
  return { frame, device, settings, g };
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

  it('T419b full rect: no copy, no smaller textures (unchanged)', () => {
    const { frame, device } = setup({ enabled: true });
    frame();
    expect(device.log.calls.some((c) => c.startsWith('copyTextureToTexture'))).toBe(false);
    expect(device.log.calls).toContain('createTexture fullPass.scene v cur 256x144 rgba16float');
  });

  it('T419b active rect: the user shader runs at the active size and reads the active scene', () => {
    const { frame, device } = setup({ enabled: true, scale: 0.5 }, true, 0.5);
    device.log.viewports = [];
    frame();
    // T419R2: cur / prev at the max size (256x144 x 0.5); only the active part is drawn
    expect(device.log.calls).toContain('createTexture fullPass.scene v cur 128x72 rgba16float');
    expect(device.log.calls).toContain('createTexture fullPass.scene v prev 128x72 rgba16float');
    // the scene is bound in place (rrSceneLod maps into rrSceneActive): no copy
    expect(device.log.calls.some((c) => c.startsWith('copyTextureToTexture'))).toBe(false);
    const fr = frameUniform(device);
    expect([fr[0], fr[1]]).toEqual([64, 36]); // resolution = the shader's active size
    expect([fr[46], fr[47]]).toEqual([128, 72]); // rrSceneActive = the view's active rect
    // composite: target active 128x72, source active 64x36 (inside the 128x72 history)
    expect([...sizeUniform(device)]).toEqual([128, 72, 64, 36]);
    expect(device.log.viewports).toContain('viewport 64x36');
    expect(device.log.viewports).toContain('viewport 128x72');
    expect(device.log.viewports).not.toContain('viewport 256x144');
  });

  it('T419R2 full rect: the scene active size is 0 (whole texture), sizes equal the textures', () => {
    const { frame, device } = setup({ enabled: true });
    frame();
    const fr = frameUniform(device);
    expect([fr[0], fr[1], fr[46], fr[47]]).toEqual([256, 144, 0, 0]);
    expect([...sizeUniform(device)]).toEqual([256, 144, 256, 144]);
  });

  it('T419R2 a dynamic-resolution step keeps the history (resampled, not recreated)', () => {
    const { frame, device } = setup({ enabled: true }, true, 0.5);
    frame();
    frame();
    expect(device.log.calls.some((c) => c.includes('resample'))).toBe(false);
    frame(0.75);
    expect(device.log.calls.some((c) => c.startsWith('createTexture fullPass'))).toBe(false);
    expect(device.log.calls.some((c) => c.startsWith('destroy fullPass'))).toBe(false);
    // last frame's 128x72 history is stretched into the new 192x108 rect before the shader runs
    const calls = device.log.calls.filter((c) => c.startsWith('render fullPass'));
    expect(calls.slice(0, 2)).toEqual([
      'render fullPass.scene resample',
      'render fullPass.scene shader',
    ]);
    const resize = writesOf(device).find(([l]) => l === 'fullPass.scene v resize');
    expect([...new Float32Array(resize![1])]).toEqual([192, 108, 128, 72]);
    frame(1);
    expect(device.log.calls.some((c) => c.startsWith('createTexture fullPass'))).toBe(false);
  });

  it('RD1 M1: a released view gives its feedback textures back and starts over; others keep theirs', () => {
    const { frame, device, g } = setup({ enabled: true });
    frame();
    frame(undefined, 'other');
    device.log.calls.length = 0;
    releaseGraphView(g, 'v');
    const gone = device.log.calls.filter((c) => c.startsWith('destroy fullPass.scene'));
    expect(gone).toContain('destroy fullPass.scene v cur');
    expect(gone).toContain('destroy fullPass.scene v prev');
    expect(gone.some((c) => c.includes(' other '))).toBe(false);
    frame();
    expect(device.log.calls).toContain('createTexture fullPass.scene v prev 256x144 rgba16float');
    frame(undefined, 'other');
    expect(device.log.calls.some((c) => c.startsWith('createTexture fullPass'))).toBe(false);
  });

  it('FP1: a view released while the pass is switched off starts over when it is on again', () => {
    const { frame, device, settings, g } = setup({ enabled: true });
    const drawn = () => frame().some((c) => c.startsWith('render fullPass'));
    expect(drawn()).toBe(true);
    settings.enabled = false; // the volume's switch
    expect(drawn()).toBe(false);
    releaseGraphView(g, 'v');
    settings.enabled = true;
    expect(drawn()).toBe(true);
    expect(device.log.calls).toContain('createTexture fullPass.scene v prev 256x144 rgba16float');
  });

  it.each([
    ['switched off', { enabled: false }],
    ['moved to the other place', { mode: 'post' }],
  ] as const)(
    'RA2: %s in an open view: its history goes, of every view, and it starts over',
    (_name, off) => {
      const { frame, device, settings } = setup({ enabled: true, mode: 'scene' });
      frame();
      frame(undefined, 'other');
      Object.assign(settings, off);
      frame();
      for (const view of ['v', 'other'])
        for (const t of ['cur', 'prev'])
          expect(device.log.calls).toContain(`destroy fullPass.scene ${view} ${t}`);
      Object.assign(settings, { enabled: true, mode: 'scene' });
      frame();
      expect(device.log.calls).toContain('createTexture fullPass.scene v prev 256x144 rgba16float');
      frame(); // on: the history goes on
      expect(device.log.calls.some((c) => c.includes('Texture fullPass'))).toBe(false);
    },
  );
});

function frameUniform(device: ReturnType<typeof fakeDevice>): Float32Array {
  const w = writesOf(device).find(([l]) => l === 'fullPass.scene v frame');
  return new Float32Array(w![1]);
}

function sizeUniform(device: ReturnType<typeof fakeDevice>): Float32Array {
  const w = writesOf(device).find(([l]) => l === 'fullPass.scene v size');
  return new Float32Array(w![1]);
}

function writesOf(device: ReturnType<typeof fakeDevice>): Array<[string, ArrayBuffer]> {
  return (device.queue as unknown as { writes: Array<[string, ArrayBuffer]> }).writes;
}
