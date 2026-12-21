import { describe, expect, it } from 'vitest';
import {
  createRenderGraph,
  declareResource,
  addGraphPass,
  runGraphFrame,
  graphToJSON,
  graphPasses,
  validateGraph,
} from '../graph';
import { fakeDevice } from '../testing/fake-gpu';
import {
  BLOOM_COMBINE_WGSL,
  BLOOM_DOWNSAMPLE_WGSL,
  DEFAULT_BLOOM_SETTINGS,
  bloomLevelCount,
  type BloomSettings,
} from './bloom';
import { clearPass } from './clear';
import { declarePost, POST_NAMES } from './post';
import { bloomLevelWeights, BLOOM_MAX_LEVELS } from './post-math';
import { GRADE_UNIFORM_FLOATS } from './grade-math';
import { DEFAULT_TONEMAP_SETTINGS, tonemapUniform, type TonemapSettings } from './tonemap';

function setup(
  bloom: Partial<BloomSettings> = {},
  tone: Partial<TonemapSettings> = {},
  viewOpts: { width?: number; height?: number; activeScale?: number } = {},
) {
  const device = fakeDevice();
  const g = createRenderGraph({ device });
  declareResource(g, { kind: 'texture', name: 'scene' });
  addGraphPass(g, clearPass({ color: 'scene' }));
  const settings = {
    bloom: { ...DEFAULT_BLOOM_SETTINGS, ...bloom },
    tone: { ...DEFAULT_TONEMAP_SETTINGS, ...tone },
  };
  declarePost(g, 'scene', { bloom: () => settings.bloom, tonemap: () => settings.tone });
  const view = {
    name: 'v',
    camera: null,
    resolution: { width: viewOpts.width ?? 256, height: viewOpts.height ?? 144 },
    ...(viewOpts.activeScale ? { activeScale: viewOpts.activeScale } : {}),
  };
  const frame = () => {
    device.log.calls.length = 0;
    (device.queue as unknown as { writes: unknown[] }).writes.length = 0;
    runGraphFrame(g, [view], { time: 0, dt: 0, frameIndex: 0 });
    return device.log.calls.filter((c) => c.startsWith('render '));
  };
  const writes = () => (device.queue as unknown as { writes: Array<[string, ArrayBuffer]> }).writes;
  return { device, g, settings, frame, writes };
}

describe('post chain (bloom -> tonemap -> grade)', () => {
  it('passes in queue post, in order; textures as declared', () => {
    const { g, frame, device } = setup();
    frame();
    const json = graphToJSON(g);
    expect(json.passes.map((p) => [p.name, p.queue])).toEqual([
      ['clear', 'opaque'],
      ['fullPass.scene', 'post'],
      ['bloom', 'post'],
      ['tonemap', 'post'],
      ['fullPass.post', 'post'],
      ['grade', 'post'],
      ['gradeUser', 'post'],
    ]);
    expect(json.passes.find((p) => p.name === 'tonemap')).toMatchObject({
      reads: ['scene', POST_NAMES.bloomCombine],
      writes: [POST_NAMES.tonemapped],
    });
    expect(json.passes.find((p) => p.name === 'grade')).toMatchObject({
      reads: [POST_NAMES.tonemapped],
      writes: [POST_NAMES.gradeBuiltin],
    });
    expect(json.passes.find((p) => p.name === 'gradeUser')).toMatchObject({
      reads: [POST_NAMES.gradeBuiltin],
      writes: [POST_NAMES.graded],
    });
    expect(json.passes.find((p) => p.name === 'fullPass.scene')).toMatchObject({
      reads: ['scene'],
      writes: ['scene'],
    });
    const created = device.log.calls.filter((c) => c.startsWith('createTexture'));
    expect(created).toEqual(
      expect.arrayContaining([
        'createTexture v/bloom 128x72 rgba16float',
        'createTexture v/bloomCombine 128x72 rgba16float',
        'createTexture v/tonemapped 256x144 rgba16float',
        'createTexture v/graded 256x144 rgba16float',
      ]),
    );
    // the panic bypass skips the passes that run user code (T410 / T409)
    expect(
      graphPasses(g)
        .filter((p) => p.user)
        .map((p) => p.name),
    ).toEqual(['fullPass.scene', 'fullPass.post', 'gradeUser']);
    expect(validateGraph(g, [{ name: 'v' }])).toEqual({ errors: [], warnings: [] });
  });

  it('bloom records prefilter, per-level downsample + separable blur, then the combine coarsest first', () => {
    const { frame } = setup({ levels: 3 });
    expect(frame()).toEqual([
      'render graph clear',
      'render bloom prefilter',
      'render bloom blur h 0',
      'render bloom blur v 0',
      'render bloom downsample 1',
      'render bloom blur h 1',
      'render bloom blur v 1',
      'render bloom downsample 2',
      'render bloom blur h 2',
      'render bloom blur v 2',
      'render bloom combine 2',
      'render bloom combine 1',
      'render bloom combine 0',
      'render tonemap',
      'render grade',
      'render gradeUser',
    ]);
  });

  it('levels are capped by the texture mips; disabled bloom records nothing', () => {
    const { frame, settings } = setup({ levels: 99 });
    const n = frame().filter((c) => c.startsWith('render bloom combine')).length;
    expect(n).toBe(BLOOM_MAX_LEVELS);
    expect(bloomLevelCount({ ...DEFAULT_BLOOM_SETTINGS, levels: 99 }, 4)).toBe(4);
    expect(bloomLevelCount({ ...DEFAULT_BLOOM_SETTINGS, levels: 0 }, 4)).toBe(1);
    settings.bloom = { ...settings.bloom, enabled: false };
    expect(frame()).toEqual([
      'render graph clear',
      'render tonemap',
      'render grade',
      'render gradeUser',
    ]);
  });

  it('uniforms: threshold / knee, the level weights from spread, the tonemap block', () => {
    const { frame, writes } = setup({ levels: 4, spread: 0.6, threshold: 2, knee: 0.25 });
    frame();
    const w = writes();
    const f32 = (label: string) => new Float32Array(w.find(([l]) => l === label)![1]);
    expect(Array.from(f32('bloom prefilter'))).toEqual([2, 0.25, 0, 0]);
    const want = bloomLevelWeights(0.6, 4);
    for (let i = 0; i < 4; i++) {
      const u = f32(`bloom combine 4/${i}`);
      expect(u[0]).toBeCloseTo(want[i]!, 6);
      expect(u[1]).toBe(i < 3 ? 1 : 0); // the coarsest has no coarser level to add
    }
    const t = new Uint32Array(w.find(([l]) => l === 'tonemap')![1]);
    expect(t[5]).toBe(0); // aces
    expect(t[6]).toBe(1); // bloom on
  });

  it('V402: the tonemap block is per view: `bloomFor` can switch the bloom term off in one view only', () => {
    const device = fakeDevice();
    const g = createRenderGraph({ device });
    declareResource(g, { kind: 'texture', name: 'scene' });
    addGraphPass(g, clearPass({ color: 'scene' }));
    declarePost(g, 'scene', {
      bloom: () => DEFAULT_BLOOM_SETTINGS,
      bloomFor: (view) => ({ ...DEFAULT_BLOOM_SETTINGS, enabled: view !== 'b' }),
      tonemap: () => DEFAULT_TONEMAP_SETTINGS,
    });
    const views = ['a', 'b'].map((name) => ({
      name,
      camera: null,
      resolution: { width: 64, height: 36 },
    }));
    runGraphFrame(g, views, { time: 0, dt: 0, frameIndex: 0 });
    const w = (device.queue as unknown as { writes: Array<[string, ArrayBuffer]> }).writes;
    // one block per view, written in view order
    const flags = w.filter(([l]) => l === 'tonemap').map(([, b]) => new Uint32Array(b)[6]);
    expect(flags).toEqual([1, 0]);
  });

  it('tonemapUniform packs tint, intensity, exposure (EV -> scale), mode, bloom flag', () => {
    const b = tonemapUniform(
      { mode: 'none', exposure: -2 },
      { ...DEFAULT_BLOOM_SETTINGS, tint: [1, 0.5, 0.25], intensity: 3, enabled: false },
    );
    const f = new Float32Array(b);
    const u = new Uint32Array(b);
    expect(Array.from(f.slice(0, 5))).toEqual([1, 0.5, 0.25, 3, 0.25]);
    expect(u[5]).toBe(3);
    expect(u[6]).toBe(0);
  });
});

describe('dynamic resolution in the post chain (T419b)', () => {
  const viewports = (o: Parameters<typeof setup>[2]) => {
    const { device, frame } = setup({ enabled: true }, {}, o);
    device.log.viewports = [];
    frame();
    return device.log.viewports.filter((v) => v.startsWith('viewport'));
  };
  it('full rect: every draw covers its whole attachment (= no viewport, pixel-identical)', () => {
    const vp = viewports({});
    expect(vp.length).toBeGreaterThan(0);
    // tonemap / grade / gradeUser at the render size, bloom levels at the mip sizes of 128x72
    const mips = Array.from(
      { length: 8 },
      (_, k) => `viewport ${Math.max(1, 128 >> k)}x${Math.max(1, 72 >> k)}`,
    );
    for (const v of vp) expect(['viewport 256x144', ...mips]).toContain(v);
    expect(vp).toContain('viewport 256x144');
    expect(vp).toContain('viewport 128x72');
  });
  it('256x144 at scale 0.5 draws exactly what a native 128x72 view draws', () => {
    expect(viewports({ activeScale: 0.5 })).toEqual(viewports({ width: 128, height: 72 }));
  });
  it('T419R: the bloom active-size uniforms are written only when the rect changed', () => {
    const { frame, writes } = setup({ enabled: true }, {}, {});
    const bloomActs = () => writes().filter(([l]) => l.startsWith('bloom active')).length;
    frame();
    expect(bloomActs()).toBeGreaterThan(0);
    frame();
    expect(bloomActs()).toBe(0);
  });
  it('T419R: with the full rect, bloom downsample / combine run the pre-T419 bilinear taps verbatim', () => {
    // the pre-T419 expressions (pixel-identical off path): uv +- one source texel, clamp-to-edge
    expect(BLOOM_DOWNSAMPLE_WGSL).toContain(
      'textureSampleLevel(src, samp, uv + vec2f(-t.x, -t.y), 0.0).rgb',
    );
    expect(BLOOM_COMBINE_WGSL).toContain(
      'textureSampleLevel(coarse, samp, uv + vec2f(f32(i), f32(j)) * t, 0.0).rgb',
    );
  });
  it('grade uniform carries the active size per view (T419R: vignette / CA centre on the active rect)', () => {
    const grade = (o: Parameters<typeof setup>[2]) => {
      const { frame, writes } = setup({}, {}, o);
      frame();
      const w = writes().filter(([l]) => l === 'grade');
      expect(w.length).toBe(1);
      return [...new Float32Array(w[0]![1]).slice(GRADE_UNIFORM_FLOATS - 4)];
    };
    expect(grade({ activeScale: 0.5 })).toEqual([128, 72, 0, 0]);
    expect(grade({ width: 128, height: 72 })).toEqual([128, 72, 0, 0]);
  });
  it('tonemap uniform carries the active sizes of scene and bloom (absent = 0 = whole texture)', () => {
    const f = new Float32Array(
      tonemapUniform(DEFAULT_TONEMAP_SETTINGS, DEFAULT_BLOOM_SETTINGS, {
        scene: { width: 128, height: 72 },
        bloom: { width: 64, height: 36 },
      }),
    );
    expect([...f.slice(8, 12)]).toEqual([128, 72, 64, 36]);
    expect([
      ...new Float32Array(tonemapUniform(DEFAULT_TONEMAP_SETTINGS, DEFAULT_BLOOM_SETTINGS)).slice(
        8,
        12,
      ),
    ]).toEqual([0, 0, 0, 0]);
  });
});
