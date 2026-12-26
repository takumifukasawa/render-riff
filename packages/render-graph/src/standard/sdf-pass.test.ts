// M4S: which pipeline draws an SDF object: the G-buffer one of (map, material GLSL) when there is
// one, else the map file's own; shadows and the selection mask always with the map file's.
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { fakeDevice } from '../testing/fake-gpu';
import {
  buildSdfMaterialPipeline,
  buildSdfPipeline,
  createSdfPass,
  drawDepthSdfPass,
  drawShadowSdfPass,
  prepareFrameSdfPass,
  sdfShadowPipeline,
  type SdfObjectInput,
} from './sdf';

beforeAll(() => {
  const flags = new Proxy({}, { get: () => 1 });
  for (const name of ['GPUBufferUsage', 'GPUTextureUsage', 'GPUShaderStage'])
    vi.stubGlobal(name, flags);
});

const IDENTITY = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
const object = (map: string, shader?: string | null): SdfObjectInput => ({
  ...{ map, model: IDENTITY, halfSize: [1, 1, 1], color: [1, 1, 1] },
  ...(shader === undefined ? {} : { shader }),
});

async function setup() {
  const fake = fakeDevice();
  let made = 0;
  const device = Object.assign(fake, {
    createRenderPipelineAsync: async (d: GPURenderPipelineDescriptor) => ({
      label: `${d.label} ${made++}`,
      targets: [...(d.fragment?.targets ?? [])].length,
    }),
    queue: { ...fake.queue, writeTexture: () => {}, writeBuffer: () => {} },
  }) as unknown as GPUDevice;
  const module = {} as GPUShaderModule;
  const own = await buildSdfPipeline(device, module);
  const pair = await buildSdfMaterialPipeline(device, module);
  const live = { map: own as GPURenderPipeline | null, pair: pair as GPURenderPipeline | null };
  const objects: SdfObjectInput[] = [];
  const asked: string[] = [];
  const pass = createSdfPass({
    objects: () => objects,
    pipeline: () => live.map,
    shaded: (map, shader) => {
      asked.push(`${map} ${shader}`);
      return live.pair;
    },
    camera: () => ({}) as GPUBuffer,
  });
  const frame = () => prepareFrameSdfPass(pass, { time: 0, dt: 0, frameIndex: 7 } as never, device);
  /** The pipelines a depth-only draw binds. */
  const depthDraws = (draw: (rp: GPURenderPassEncoder, encoder: GPUCommandEncoder) => unknown) => {
    const bound: unknown[] = [];
    const rp = new Proxy({} as Record<string, unknown>, {
      get: (_, key) => (key === 'setPipeline' ? (p: unknown) => void bound.push(p) : () => {}),
    });
    const encoder = { beginRenderPass: () => rp } as unknown as GPUCommandEncoder;
    draw(rp as unknown as GPURenderPassEncoder, encoder);
    return bound;
  };
  return { ...{ device, own, pair, live, objects, asked, pass, frame, depthDraws } };
}

describe('the pipeline of an SDF object with a material shader (M4S)', () => {
  it('the pair draws it; without one, or without a shader, the map file`s own does', async () => {
    const t = await setup();
    t.objects.push(object('a.glsl', 'm.glsl'), object('a.glsl', null), object('a.glsl'));
    t.frame();
    expect(t.pass.draws).toEqual([t.pair, t.own, t.own]);
    expect(t.asked).toEqual(['a.glsl m.glsl']);
    t.live.pair = null;
    t.frame();
    expect(t.pass.draws).toEqual([t.own, t.own, t.own]);
    t.live.map = null; // a map file that never compiled: nothing to cast a shadow with either
    t.frame();
    expect(t.pass.draws).toEqual([]);
    expect(t.pass.stats.skipped).toBe(3);
  });

  it('shadow and selection mask are the map file`s, whatever draws the surface', async () => {
    const t = await setup();
    const depth = sdfShadowPipeline(t.own);
    expect(depth).not.toBeNull();
    expect(sdfShadowPipeline(t.pair)).toBeNull();
    t.objects.push(object('a.glsl', 'm.glsl'), object('a.glsl'));
    t.frame();
    const camera = {} as GPUBuffer;
    const target = { depth: {} as GPUTextureView, depthFormat: 'depth32float' as const };
    const shadow = t.depthDraws((_, encoder) =>
      drawShadowSdfPass(t.pass, encoder, target, camera, t.device, 7),
    );
    expect(shadow).toEqual([depth, depth]);
    const mask = t.depthDraws((rp) =>
      drawDepthSdfPass(t.pass, rp, camera, t.device, 7, (x) => x.shader === 'm.glsl'),
    );
    expect(mask).toEqual([depth]);
  });
});
