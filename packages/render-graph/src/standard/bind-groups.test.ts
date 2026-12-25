import { describe, expect, it } from 'vitest';
import {
  addGraphPass,
  createRenderGraph,
  declareResource,
  releaseGraphView,
  runGraphFrame,
} from '../graph';
import { fakeDevice } from '../testing/fake-gpu';
import { DEFAULT_BLOOM_SETTINGS } from './bloom';
import { clearPass } from './clear';
import { DEFAULT_FULL_PASS_SETTINGS } from './full-pass';
import { createFxaaPass } from './fxaa';
import { createLutHolder, setLut } from './grade';
import { identityLut } from './lut';
import { declarePost, type PostUser } from './post';
import { DEFAULT_TONEMAP_SETTINGS } from './tonemap';
import type { UserFragment } from './user-fragment';

const slot = (): UserFragment => ({
  label: 'stub',
  apply: () => Promise.reject(new Error('unused')),
  supersede: () => {},
  swap: () => {},
  current: () => ({ label: 'user' }) as unknown as GPURenderPipeline,
  revision: () => 1,
  dispose: () => {},
});

/** grade, gradeUser, the full pass and FXAA; `made()` = bind groups and views made since the last call. */
function setup() {
  const device = fakeDevice();
  let made: string[] = [];
  const group = device.createBindGroup.bind(device);
  device.createBindGroup = (d) => (made.push(`group ${d.label}`), group(d));
  const texture = device.createTexture.bind(device);
  device.createTexture = (d) => {
    const t = texture(d);
    const view = t.createView.bind(t);
    t.createView = (v) => (made.push(`view ${d.label}`), view(v));
    return t;
  };
  const g = createRenderGraph({ device });
  declareResource(g, { kind: 'texture', name: 'scene' });
  declareResource(g, { kind: 'texture', name: 'encoded', format: 'bgra8unorm' });
  addGraphPass(g, clearPass({ color: 'scene' }));
  const user: PostUser = {
    gradeSlot: slot(),
    fullSlot: slot(),
    lut: createLutHolder(),
    inputs: {},
  };
  const full = { ...DEFAULT_FULL_PASS_SETTINGS, enabled: true };
  const names = declarePost(
    g,
    'scene',
    {
      bloom: () => ({ ...DEFAULT_BLOOM_SETTINGS, enabled: false }),
      tonemap: () => DEFAULT_TONEMAP_SETTINGS,
      fullPass: () => full,
    },
    undefined,
    user,
  );
  addGraphPass(g, createFxaaPass({ source: names.graded, target: 'encoded' }));
  const frame = (o: { width?: number; views?: string[]; activeScale?: number } = {}) => {
    made = [];
    device.log.calls.length = 0;
    runGraphFrame(
      g,
      (o.views ?? ['v']).map((name) => ({
        name,
        camera: null,
        resolution: { width: o.width ?? 256, height: 144 },
        ...(o.activeScale ? { activeScale: o.activeScale } : {}),
      })),
      { time: 1, dt: 0.016, frameIndex: 0 },
    );
    return made;
  };
  const groups = () => made.filter((m) => m.startsWith('group ')).map((m) => m.slice(6));
  return { device, g, user, frame, groups };
}

describe('bind groups of grade, fxaa and the user fragment passes (RA2)', () => {
  it('are made once: a frame like the one before makes no group and no view', () => {
    const { frame, groups } = setup();
    frame({ views: ['v', 'w'] });
    expect(new Set(groups())).toEqual(
      new Set(['fullPass.scene', 'fullPass.scene shader', 'tonemap', 'grade', 'gradeUser', 'fxaa']),
    );
    expect(frame({ views: ['v', 'w'] })).toEqual([]);
    expect(frame({ views: ['w', 'v'] })).toEqual([]);
  });

  it('are made again when a resource of theirs changes', () => {
    const { frame, groups, user } = setup();
    frame();
    setLut(user.lut, identityLut(2));
    frame();
    expect(groups()).toEqual(['grade']);
    expect(frame()).toEqual([]);
    frame({ width: 320 }); // new targets
    expect(new Set(groups())).toEqual(
      new Set(['fullPass.scene', 'fullPass.scene shader', 'tonemap', 'grade', 'gradeUser', 'fxaa']),
    );
    expect(frame({ width: 320 })).toEqual([]);
  });

  it('a dynamic-resolution step swaps the feedback textures: the shader reads the resampled one', () => {
    const { frame, groups } = setup();
    frame({ activeScale: 0.5 });
    frame({ activeScale: 0.75 });
    expect(groups()).toContain('fullPass.scene shader');
    expect(frame({ activeScale: 0.75 })).toEqual([]);
  });

  it('a view that goes gives its uniforms back; the others keep theirs', () => {
    const { frame, device, g } = setup();
    frame({ views: ['v', 'w'] });
    device.log.calls.length = 0;
    releaseGraphView(g, 'v');
    const gone = device.log.calls.filter((c) => c.startsWith('destroy '));
    for (const label of ['grade', 'gradeUser frame v', 'fxaa active'])
      expect(gone.filter((c) => c === `destroy ${label}`)).toHaveLength(1);
    expect(frame({ views: ['w'] })).toEqual([]);
    frame();
    expect(device.log.calls).toContain('createBuffer gradeUser frame v 192');
  });
});
