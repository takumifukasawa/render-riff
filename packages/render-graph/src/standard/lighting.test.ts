// V402: the lighting pass keeps one params block per view, so the scene view can turn shadows
// off (Show Flags) while the game view keeps them.
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { fakeDevice } from '../testing/fake-gpu';
import { createLightList } from './lights';
import { createLightingPass, lightingWgsl } from './lighting';
import { NO_SHADOW_WGSL } from './shadow';

const ambient = {
  name: 'test',
  wgsl: 'fn ambientLight(n: vec3f, v: vec3f, d: vec3f, f0: vec3f, r: f32) -> vec3f { return d; }',
  layoutEntries: () => [],
  bindGroup: () => ({}) as GPUBindGroup,
  destroy: () => {},
};

describe('lighting pass per-view params (V402)', () => {
  beforeAll(() => {
    vi.stubGlobal('GPUBufferUsage', { STORAGE: 128, UNIFORM: 64, COPY_DST: 8 });
  });

  it('writes one params block per view; shadows off is word 3 = 0', () => {
    const device = fakeDevice();
    const pass = createLightingPass({
      camera: () => null,
      lights: () => createLightList(),
      ambient,
      settings: (view) => ({
        enabled: true,
        ambient: 1,
        direct: 1,
        shadows: view !== 'scene',
      }),
    });
    pass.prepareFrame!({ time: 0, dt: 0, frameIndex: 0 }, device);
    const rects = {
      game: { x: 0, y: 0, width: 128, height: 72 }, // T419b: active rect at scale 0.5
      scene: { x: 0, y: 0, width: 256, height: 144 },
    };
    for (const name of ['game', 'scene'] as const)
      pass.prepare!({ device, view: { name }, activeRect: rects[name] } as never);
    const w = (device.queue as unknown as { writes: Array<[string, ArrayBuffer]> }).writes;
    const blocks = w.filter(([l]) => l === 'lighting params').map(([, b]) => new Float32Array(b));
    expect(blocks.map((b) => b[3])).toEqual([1, 0]);
    // T419b: words 4..5 = the active size (the NDC reconstruction spans it)
    expect(blocks.map((b) => [b[4], b[5]])).toEqual([
      [128, 72],
      [256, 144],
    ]);
    expect(device.log.calls.filter((c) => c === 'createBuffer lighting params 32')).toHaveLength(2);
  });

  it('the shader only multiplies the shadow factor while the params ask for it', () => {
    const wgsl = lightingWgsl(ambient, { wgsl: NO_SHADOW_WGSL });
    expect(wgsl).toContain('params.shadows > 0.5');
  });
});
