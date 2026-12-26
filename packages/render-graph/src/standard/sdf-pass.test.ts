// M4S: which pipeline draws an SDF object: the G-buffer one of (map, material GLSL) when there is
// one, else the map file's own; shadows and the selection mask always with the map file's.
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { fakeDevice } from '../testing/fake-gpu';
import {
  buildSdfMaterialPipeline,
  buildSdfPipeline,
  createSdfPass,
  encodeSdfPass,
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
const object = (map: string, shader?: string | null, images?: object): SdfObjectInput => ({
  ...{ map, model: IDENTITY, halfSize: [1, 1, 1], color: [1, 1, 1] },
  ...(shader === undefined ? {} : { shader }),
  ...(images ? { images } : {}),
});

async function setup() {
  const fake = fakeDevice();
  let made = 0;
  const device = Object.assign(fake, {
    createRenderPipelineAsync: async (d: GPURenderPipelineDescriptor) => ({
      label: `${d.label} ${made++}`,
      targets: [...(d.fragment?.targets ?? [])].length,
      layout: d.layout,
    }),
    queue: { ...fake.queue, writeTexture: () => {}, writeBuffer: () => {} },
  }) as unknown as GPUDevice;
  const module = {} as GPUShaderModule;
  const own = await buildSdfPipeline(device, module);
  const pair = await buildSdfMaterialPipeline(device, module);
  const textures = { label: 'images' } as unknown as GPUBindGroupLayout;
  const imaged = await buildSdfMaterialPipeline(device, module, textures);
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
    textureGroup: (images) => (images ?? 'white') as GPUBindGroup,
    camera: () => ({}) as GPUBuffer,
  });
  /** What the G-buffer pass records, in order: [call, ...arguments]. */
  const colorDraws = () => {
    const calls: unknown[][] = [];
    const rp = new Proxy({} as Record<string, unknown>, {
      get:
        (_, key) =>
        (...args: unknown[]) =>
          void calls.push([key, ...args]),
    });
    const target = { texture: {}, width: 1, height: 1, mip: () => ({}) };
    encodeSdfPass(
      pass,
      { beginRenderPass: () => rp, copyTextureToTexture: () => {} } as unknown as GPUCommandEncoder,
      {
        device,
        activeRect: { x: 0, y: 0, width: 1, height: 1 },
        resources: { texture: () => target },
      } as never,
    );
    return calls;
  };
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
  return {
    ...{ device, own, pair, live, objects, asked, pass, frame, depthDraws, imaged, colorDraws },
  };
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

describe('the images of a material (M4X)', () => {
  const A = { a: 1 };
  const B = { b: 1 };

  it('no images: three groups, no group more, one draw per object', async () => {
    const t = await setup();
    t.objects.push(object('a.glsl', 'm.glsl'), object('a.glsl'));
    t.frame();
    const calls = t.colorDraws().map(([name, at]) => (name === 'setBindGroup' ? `${name} ${String(at)}` : name)); // prettier-ignore
    expect(calls.filter((c) => c !== 'setViewport' && c !== 'setScissorRect')).toEqual([
      ...['setBindGroup 0', 'setBindGroup 1', 'setBindGroup 2', 'setVertexBuffer'],
      ...['setPipeline', 'draw', 'setPipeline', 'draw', 'end'],
    ]);
    expect(t.pass.stats).toMatchObject({ drawn: 2, textured: 0 });
    const layout = (p: unknown) => (p as { layout: object }).layout;
    expect(layout(t.pair)).toBe(layout(t.own));
    expect(layout(t.imaged)).not.toBe(layout(t.own));
  });

  it('a pipeline that reads them gets the group of each set, once in a row', async () => {
    const t = await setup();
    t.live.pair = t.imaged;
    t.objects.push(
      object('a.glsl', null, A),
      object('a.glsl', 'm.glsl', A),
      object('a.glsl'),
      object('a.glsl', 'm.glsl', B),
      object('a.glsl', 'm.glsl'),
    );
    t.frame();
    expect(t.asked).toEqual(['a.glsl null', ...Array<string>(3).fill('a.glsl m.glsl')]);
    expect(t.pass.draws).toEqual([t.imaged, t.imaged, t.own, t.imaged, t.imaged]);
    const groups = t.colorDraws().filter(([name, at]) => name === 'setBindGroup' && at === 3);
    expect(groups.map((c) => c[2])).toEqual([A, B, 'white']);
    expect(t.pass.stats).toMatchObject({ drawn: 5, textured: 4 });
    // shadow and selection mask: the map file's own, without the group
    expect(t.pass.depths).toEqual(t.pass.draws.map(() => sdfShadowPipeline(t.own)));
    // not compiled yet: the look without images
    t.live.pair = null;
    t.frame();
    expect(t.pass.draws).toEqual(t.objects.map(() => t.own));
    expect(t.pass.stats.textured).toBe(0);
  });
});
