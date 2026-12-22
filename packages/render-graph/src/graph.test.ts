import { describe, expect, it, vi } from 'vitest';
import {
  createRenderGraph,
  addGraphPass,
  graphPasses,
  setGraphPassEnabled,
  planGraphView,
  removeGraphPass,
  declareResource,
  executeGraph,
  graphHandle,
  releaseGraphView,
  runGraphFrame,
  graphErrors,
  rebindGraph,
  graphResource,
  validateGraph,
  resetGraphPass,
  graphToJSON,
  graphTimings,
  afterSubmitGraph,
} from './graph';
import { frameSteps, type GraphPass, type PassContext } from './pass';
import { fakeDevice, fakeEncoder } from './testing/fake-gpu';
import type { View } from './view';

const frame = { time: 0, dt: 0, frameIndex: 0 };
const silent = { warn: () => {} };

function pass(name: string, queue: string, extra: Partial<GraphPass> = {}): GraphPass {
  return { name, queue, encode: () => {}, ...extra };
}

const names = (ps: readonly { name: string }[]) => ps.map((p) => p.name);

const game: View = { name: 'game', camera: null, resolution: { width: 1920, height: 1080 } };
const scene: View = {
  name: 'scene',
  camera: null,
  resolution: { width: 1920, height: 1080 },
  scale: 0.5,
  exclude: ['bloom'],
};

describe('pass order', () => {
  it('keeps declaration order within a queue and queue rank across queues', () => {
    const g = createRenderGraph();
    addGraphPass(g, pass('tonemap', 'post'));
    addGraphPass(g, pass('cube', 'opaque'));
    addGraphPass(g, pass('bg', 'background'));
    addGraphPass(g, pass('bloom', 'post', {}), { before: 'tonemap' });
    addGraphPass(g, pass('particles', 'transparent'));
    addGraphPass(g, pass('cube2', 'opaque'));
    expect(names(graphPasses(g))).toEqual(['cube', 'cube2', 'bg', 'particles', 'bloom', 'tonemap']);
  });

  it('removing or disabling a pass never reorders the rest', () => {
    const g = createRenderGraph();
    for (const [n, q] of [
      ['a', 'opaque'],
      ['b', 'background'],
      ['c', 'transparent'],
      ['d', 'post'],
    ] as const)
      addGraphPass(g, pass(n, q));
    setGraphPassEnabled(g, 'b', false);
    expect(names(planGraphView(g, game))).toEqual(['a', 'c', 'd']);
    setGraphPassEnabled(g, 'b', true);
    expect(names(planGraphView(g, game))).toEqual(['a', 'b', 'c', 'd']);
    removeGraphPass(g, 'c');
    expect(names(graphPasses(g))).toEqual(['a', 'b', 'd']);
  });

  it('rejects an explicit position that breaks queue order', () => {
    const g = createRenderGraph();
    addGraphPass(g, pass('a', 'opaque'));
    addGraphPass(g, pass('p', 'post'));
    expect(() => addGraphPass(g, pass('x', 'post'), { before: 'a' })).toThrow(/cannot go before a/);
    expect(() => addGraphPass(g, pass('y', 'opaque'), { after: 'p' })).toThrow(/cannot go after p/);
    addGraphPass(g, pass('a0', 'opaque'), { before: 'a' });
    expect(names(graphPasses(g))).toEqual(['a0', 'a', 'p']);
  });

  it('rejects unknown queues and duplicate names; custom queue lists work', () => {
    const g = createRenderGraph();
    expect(() => addGraphPass(g, pass('a', 'gbuffer'))).toThrow(/unknown queue gbuffer/);
    addGraphPass(g, pass('a', 'opaque'));
    expect(() => addGraphPass(g, pass('a', 'opaque'))).toThrow(/duplicate pass/);
    const h = createRenderGraph({ queues: ['gbuffer', 'lighting', 'post'] });
    addGraphPass(h, pass('l', 'lighting'));
    addGraphPass(h, pass('g', 'gbuffer'));
    expect(names(graphPasses(h))).toEqual(['g', 'l']);
  });
});

describe('views', () => {
  it('select passes by queue, exclude and per-pass views', () => {
    const g = createRenderGraph();
    addGraphPass(g, pass('cube', 'opaque'));
    addGraphPass(g, pass('gizmo', 'overlay', { views: ['scene'] }));
    addGraphPass(g, pass('bloom', 'post'));
    addGraphPass(g, pass('hud', 'hud'));
    expect(names(planGraphView(g, game))).toEqual(['cube', 'bloom', 'hud']);
    expect(names(planGraphView(g, scene))).toEqual(['cube', 'gizmo', 'hud']);
    expect(names(planGraphView(g, { name: 'x', queues: ['opaque', 'hud'] }))).toEqual([
      'cube',
      'hud',
    ]);
  });

  it('executes every given view with its own render size and resources', () => {
    const device = fakeDevice();
    const g = createRenderGraph({ device });
    declareResource(g, { kind: 'texture', name: 'scene' });
    declareResource(g, { kind: 'texture', name: 'depth', format: 'depth32float' });
    const seen: string[] = [];
    addGraphPass(
      g,
      pass('draw', 'opaque', {
        writes: ['scene', 'depth'],
        encode: (_e, ctx: PassContext) => {
          const t = ctx.resources.texture('scene');
          seen.push(`${ctx.view.name} ${t.width}x${t.height} ${t.format}`);
        },
      }),
    );
    executeGraph(g, fakeEncoder(), [game, scene], frame);
    expect(seen).toEqual(['game 1920x1080 rgba16float', 'scene 960x540 rgba16float']);
    expect(graphHandle(g, 'scene', 'depth')).toMatchObject({ width: 960, format: 'depth32float' });
    // a frame with only the game view (scene at half rate) keeps the scene's targets
    executeGraph(g, fakeEncoder(), [game], frame);
    expect(graphHandle(g, 'scene', 'scene')).toBeDefined();
    releaseGraphView(g, 'scene');
    expect(graphHandle(g, 'scene', 'scene')).toBeUndefined();
  });

  it('rejects duplicate view names', () => {
    const g = createRenderGraph({ device: fakeDevice() });
    expect(() => executeGraph(g, fakeEncoder(), [game, game], frame)).toThrow(/duplicate view/);
  });
});

describe('execute', () => {
  it('runs prepareFrame once, prepare+encode per view, afterSubmit once', () => {
    const device = fakeDevice();
    const g = createRenderGraph({ device });
    const calls: string[] = [];
    addGraphPass(g, {
      name: 'a',
      queue: 'opaque',
      prepareFrame: () => calls.push('frame a'),
      prepare: (c) => calls.push(`prepare a ${c.view.name}`),
      encode: (_e, c) => calls.push(`encode a ${c.view.name}`),
      afterSubmit: () => calls.push('after a'),
    });
    addGraphPass(g, {
      name: 'b',
      queue: 'post',
      prepare: (c) => calls.push(`prepare b ${c.view.name}`),
      encode: (_e, c) => calls.push(`encode b ${c.view.name}`),
    });
    runGraphFrame(g, [game, { ...scene, exclude: ['b'] }], frame);
    expect(calls).toEqual([
      'frame a',
      'prepare a game',
      'prepare b game',
      'encode a game',
      'encode b game',
      'prepare a scene',
      'encode a scene',
      'after a',
    ]);
  });

  it('records the compute node once per frame, before any view draws, per fixed step', () => {
    const device = fakeDevice();
    const g = createRenderGraph({ device });
    const calls: string[] = [];
    addGraphPass(g, {
      name: 'sim',
      queue: 'transparent',
      compute: (_e, f) => {
        const { steps, fixedDt } = frameSteps(f);
        for (let i = 0; i < steps; i++) calls.push(`dispatch ${fixedDt.toFixed(4)}`);
      },
      encode: (_e, c) => calls.push(`draw ${c.view.name}`),
    });
    addGraphPass(g, { name: 'only-draw', queue: 'post', encode: () => calls.push('draw only') });
    const f = { time: 0, dt: 2 / 120, frameIndex: 0, steps: 2, fixedDt: 1 / 120 };
    const enc = fakeEncoder();
    executeGraph(g, enc, [game, { ...scene, exclude: ['only-draw'] }], f);
    // two dispatches (not one with the summed dt), then every view draws the same state
    expect(calls).toEqual([
      'dispatch 0.0083',
      'dispatch 0.0083',
      'draw game',
      'draw only',
      'draw scene',
    ]);
    calls.length = 0;
    executeGraph(g, enc, [game], { ...f, steps: 0 });
    expect(calls).toEqual(['draw game', 'draw only']); // no step: nothing simulates, draws go on
    // a frame without host steps counts as one step of dt
    calls.length = 0;
    executeGraph(g, enc, [game], { time: 0, dt: 0.01, frameIndex: 1 });
    expect(calls[0]).toBe('dispatch 0.0100');
  });

  it('a compute node that throws is disabled, its draw skipped, the rest runs', () => {
    const device = fakeDevice();
    const g = createRenderGraph({ device, log: silent });
    const calls: string[] = [];
    addGraphPass(g, {
      name: 'bad',
      queue: 'opaque',
      compute: () => {
        throw new Error('boom');
      },
      encode: () => calls.push('draw bad'),
    });
    addGraphPass(g, pass('ok', 'post', { encode: () => calls.push('draw ok') }));
    executeGraph(g, fakeEncoder(), [game], frame);
    expect(calls).toEqual(['draw ok']);
    expect(graphErrors(g)[0]).toMatchObject({ pass: 'bad', phase: 'compute', disabled: true });
  });

  it('rebind (device recovery): keeps declarations and passes, drops handles and failure state', () => {
    const d1 = fakeDevice();
    const g = createRenderGraph({ device: d1, log: silent });
    declareResource(g, { kind: 'texture', name: 'scene' });
    let boom = true;
    const seen: GPUDevice[] = [];
    addGraphPass(
      g,
      pass('a', 'opaque', {
        writes: ['scene'],
        encode: (_e, c) => {
          seen.push(c.device);
          if (boom) throw new Error('boom');
        },
      }),
    );
    executeGraph(g, fakeEncoder(), [game], frame);
    expect(graphErrors(g)[0]).toMatchObject({ pass: 'a', disabled: true });
    expect(graphHandle(g, 'game', 'scene')).toBeDefined();
    const d2 = fakeDevice();
    rebindGraph(g, d2);
    expect(graphErrors(g)).toEqual([]); // another try on the new device
    expect(graphHandle(g, 'game', 'scene')).toBeUndefined();
    expect(names(graphPasses(g))).toEqual(['a']);
    expect(graphResource(g, 'scene')).toBeDefined();
    boom = false;
    executeGraph(g, fakeEncoder(), [game], frame);
    expect(seen.at(-1)).toBe(d2);
    expect(graphErrors(g)).toEqual([]);
  });

  it('hands out only declared resources', () => {
    const g = createRenderGraph({ device: fakeDevice(), log: silent });
    declareResource(g, { kind: 'texture', name: 'scene' });
    declareResource(g, { kind: 'texture', name: 'other' });
    addGraphPass(
      g,
      pass('a', 'opaque', {
        writes: ['scene'],
        encode: (_e, c) => void c.resources.texture('other'),
      }),
    );
    executeGraph(g, fakeEncoder(), [game], frame);
    expect(graphErrors(g)[0]).toMatchObject({ pass: 'a', phase: 'encode', disabled: true });
    expect(graphErrors(g)[0]!.message).toMatch(/did not declare other/);
  });

  it('throws on undeclared resources before running anything', () => {
    const g = createRenderGraph({ device: fakeDevice() });
    addGraphPass(g, pass('a', 'opaque', { writes: ['nope'] }));
    expect(validateGraph(g).errors).toEqual(['pass a uses undeclared resource nope']);
    expect(() => executeGraph(g, fakeEncoder(), [game], frame)).toThrow(/undeclared resource nope/);
  });

  it('isolates failures: prepare skips one frame, encode disables until reset', () => {
    const onError = vi.fn();
    const g = createRenderGraph({ device: fakeDevice(), onError, log: silent });
    let failPrepare = true;
    let failEncode = false;
    const encoded: string[] = [];
    addGraphPass(g, {
      name: 'p',
      queue: 'opaque',
      prepare: () => {
        if (failPrepare) throw new Error('boom');
      },
      encode: () => encoded.push('p'),
    });
    addGraphPass(g, {
      name: 'e',
      queue: 'post',
      encode: () => {
        if (failEncode) throw new Error('bad');
        encoded.push('e');
      },
    });
    executeGraph(g, fakeEncoder(), [game], frame);
    expect(encoded).toEqual(['e']);
    failPrepare = false;
    failEncode = true;
    executeGraph(g, fakeEncoder(), [game], frame);
    expect(encoded).toEqual(['e', 'p']);
    expect(graphErrors(g)).toEqual([expect.objectContaining({ pass: 'e', disabled: true })]);
    expect(names(planGraphView(g, game))).toEqual(['p']);
    failEncode = false;
    resetGraphPass(g, 'e');
    executeGraph(g, fakeEncoder(), [game], frame);
    expect(encoded).toEqual(['e', 'p', 'p', 'e']);
    expect(onError).toHaveBeenCalledTimes(2);
  });

  it('requires external textures from the view', () => {
    const device = fakeDevice();
    const g = createRenderGraph({ device, log: silent });
    declareResource(g, { kind: 'texture', name: 'canvas', external: true });
    addGraphPass(g, pass('blit', 'hud', { writes: ['canvas'] }));
    expect(() => executeGraph(g, fakeEncoder(), [game], frame)).toThrow(/external texture canvas/);
    const canvas = device.createTexture({
      label: 'canvas',
      size: { width: 800, height: 450 },
      format: 'bgra8unorm',
      usage: 0x10,
    });
    executeGraph(g, fakeEncoder(), [{ ...game, external: { canvas } }], frame);
    expect(graphHandle(g, 'game', 'canvas')).toMatchObject({ width: 800, format: 'bgra8unorm' });
  });
});

describe('validate', () => {
  it('warns about reads with no earlier writer in a view', () => {
    const g = createRenderGraph();
    declareResource(g, { kind: 'texture', name: 'scene' });
    declareResource(g, { kind: 'texture', name: 'bloom', mips: 'full' });
    addGraphPass(g, pass('bloom', 'post', { reads: ['scene'], writes: ['bloom'] }));
    addGraphPass(g, pass('draw', 'opaque', { writes: ['scene'] }));
    addGraphPass(g, pass('tonemap', 'post', { reads: ['scene', 'bloom'] }));
    expect(validateGraph(g, [game]).warnings).toEqual([]);
    expect(validateGraph(g, [scene]).warnings).toEqual([
      'view scene: pass tonemap reads bloom before any pass writes it',
    ]);
  });
});

describe('toJSON', () => {
  it('exports passes, resources and views as plain data', () => {
    const g = createRenderGraph();
    declareResource(g, { kind: 'texture', name: 'scene' });
    declareResource(g, {
      kind: 'texture',
      name: 'depth',
      format: 'depth32float',
      usage: ['render'],
    });
    declareResource(g, {
      kind: 'buffer',
      name: 'camera',
      size: 256,
      usage: ['uniform', 'copy-dst'],
    });
    addGraphPass(g, pass('draw', 'opaque', { reads: ['camera'], writes: ['scene', 'depth'] }));
    addGraphPass(g, pass('bloom', 'post', { reads: ['scene'], writes: ['scene'] }));
    setGraphPassEnabled(g, 'bloom', false);
    const json = graphToJSON(g, [game, scene]);
    expect(JSON.parse(JSON.stringify(json))).toEqual(json);
    expect(json.resources[1]).toEqual({
      kind: 'texture',
      name: 'depth',
      format: 'depth32float',
      size: { scale: 1 },
      mips: 1,
      usage: ['render', 'copy-src'],
      scope: 'view',
      external: false,
    });
    expect(json.passes.map((p) => [p.name, p.queue, p.enabled])).toEqual([
      ['draw', 'opaque', true],
      ['bloom', 'post', false],
    ]);
    expect(json.views[1]).toMatchObject({
      name: 'scene',
      scale: 0.5,
      renderSize: { width: 960, height: 540 },
      passes: ['draw'],
    });
  });
});

describe('active rect (T419)', () => {
  function rectsFor(views: View[]): Record<string, unknown> {
    const g = createRenderGraph({ device: fakeDevice() });
    const seen: Record<string, unknown> = {};
    addGraphPass(
      g,
      pass('p', 'opaque', { encode: (_e, ctx) => void (seen[ctx.view.name] = ctx.activeRect) }),
    );
    executeGraph(g, fakeEncoder(), views, frame);
    return seen;
  }
  it('is the full render target unless the view has an activeScale (off = identical)', () => {
    expect(rectsFor([game, scene])).toEqual({
      game: { x: 0, y: 0, width: 1920, height: 1080 },
      scene: { x: 0, y: 0, width: 960, height: 540 },
    });
  });
  it('shrinks to activeScale of the render size', () => {
    expect(rectsFor([{ ...game, activeScale: 0.5 }]).game).toEqual({
      x: 0,
      y: 0,
      width: 960,
      height: 540,
    });
  });
});

describe('toJSON for the render graph view (F3-1)', () => {
  it('lists the phases of each pass', () => {
    const g = createRenderGraph();
    addGraphPass(g, pass('draw', 'opaque'));
    addGraphPass(g, { name: 'sim', queue: 'opaque', compute: () => {}, encode: () => {} });
    addGraphPass(g, { name: 'only-sim', queue: 'opaque', compute: () => {} });
    expect(graphToJSON(g).passes.map((p) => [p.name, p.phases])).toEqual([
      ['draw', ['encode']],
      ['sim', ['compute', 'encode']],
      ['only-sim', ['compute']],
    ]);
  });

  it('carries the last error of a pass (prepare failures too), omitted when none', () => {
    const g = createRenderGraph({ device: fakeDevice(), log: silent });
    addGraphPass(g, pass('ok', 'opaque'));
    addGraphPass(
      g,
      pass('prep', 'opaque', {
        prepare: () => {
          throw new Error('no mesh');
        },
      }),
    );
    addGraphPass(g, {
      name: 'sim',
      queue: 'opaque',
      compute: () => {
        throw new Error('bad dispatch');
      },
    });
    executeGraph(g, fakeEncoder(), [game], frame);
    executeGraph(g, fakeEncoder(), [game], frame);
    const json = graphToJSON(g, [game]);
    const byName = Object.fromEntries(json.passes.map((p) => [p.name, p]));
    expect('error' in byName.ok!).toBe(false);
    expect(byName.prep).toMatchObject({
      failed: false,
      error: { phase: 'prepare', message: 'no mesh', count: 2 },
    });
    expect(byName.sim).toMatchObject({
      failed: true,
      error: { phase: 'compute', message: 'bad dispatch', count: 1 },
    });
    expect(JSON.parse(JSON.stringify(json))).toEqual(json);
  });

  it('gives each view its active scale and active rect', () => {
    const g = createRenderGraph();
    addGraphPass(g, pass('draw', 'opaque'));
    const json = graphToJSON(g, [{ ...game, activeScale: 0.75 }, scene]);
    expect(json.views[0]).toMatchObject({
      activeScale: 0.75,
      active: { x: 0, y: 0, width: 1440, height: 810 },
    });
    expect(json.views[1]).toMatchObject({
      activeScale: 1,
      active: { x: 0, y: 0, width: 960, height: 540 },
    });
  });

  it('includes the validateGraph issues for the given views', () => {
    const g = createRenderGraph();
    declareResource(g, { kind: 'texture', name: 'scene' });
    declareResource(g, { kind: 'texture', name: 'bloom' });
    addGraphPass(g, pass('bloom', 'post', { reads: ['scene'], writes: ['bloom'] }));
    addGraphPass(g, pass('draw', 'opaque', { writes: ['scene'] }));
    addGraphPass(g, pass('tonemap', 'post', { reads: ['scene', 'bloom'] }));
    expect(graphToJSON(g, [game, scene]).issues).toEqual({
      errors: [],
      warnings: ['view scene: pass tonemap reads bloom before any pass writes it'],
    });
    expect(graphToJSON(g).issues).toEqual({ errors: [], warnings: [] });
  });
});

describe('compute GPU timers (F3-1, Q-F38 b)', () => {
  const MARKER = 'compute render-graph marker';
  const tick = async () => {
    for (let i = 0; i < 4; i++) await Promise.resolve();
  };
  function build(features: string[], withCompute: boolean) {
    const device = fakeDevice(features);
    const g = createRenderGraph({ device, log: silent });
    addGraphPass(g, pass('draw', 'opaque'));
    if (withCompute)
      addGraphPass(g, {
        name: 'sim',
        queue: 'opaque',
        compute: (e) => e.beginComputePass({ label: 'sim' }).end(),
        encode: () => {},
      });
    return { device, g };
  }

  it('times each compute pass as compute/<pass>, before the views and apart from <view>/<pass>', async () => {
    const { device, g } = build(['timestamp-query'], true);
    const enc = fakeEncoder();
    const writes: (GPUComputePassTimestampWrites | undefined)[] = [];
    const begin = enc.beginComputePass.bind(enc);
    enc.beginComputePass = (d?: GPUComputePassDescriptor) => {
      if (d?.label === 'sim') writes.push(d.timestampWrites);
      return begin(d);
    };
    executeGraph(g, enc, [game, scene], frame);
    const calls = enc.log.calls.filter((c) => c === MARKER || c === 'compute sim');
    // E2EFIX: no marker dispatch around the compute node (extra marker passes next to the compute
    // nodes scrambled every later stamp on Apple GPUs): its own pass carries the begin / end
    // stamps; then per view: start + one per pass
    expect(calls).toEqual(['compute sim', ...Array(6).fill(MARKER)]);
    expect(writes).toEqual([
      { querySet: expect.anything(), beginningOfPassWriteIndex: 0, endOfPassWriteIndex: 1 },
    ]);
    expect(g.timers_!.due).toEqual([
      null,
      'compute/sim',
      null,
      'game/draw',
      'game/sim',
      null,
      'scene/draw',
      'scene/sim',
    ]);
    afterSubmitGraph(g, device.queue);
    await tick();
    expect(Object.keys(graphTimings(g).passes).sort()).toEqual([
      'compute/sim',
      'game/draw',
      'game/sim',
      'scene/draw',
      'scene/sim',
    ]);
    expect(graphTimings(g).passes['compute/sim']).toMatchObject({ gpuMs: 0 });
  });

  it('adds no marker when no pass has a compute phase', () => {
    const { g } = build(['timestamp-query'], false);
    const enc = fakeEncoder();
    executeGraph(g, enc, [game], frame);
    expect(g.timers_!.due).toEqual([null, 'game/draw']);
    expect(enc.log.calls.filter((c) => c === MARKER)).toHaveLength(2);
  });

  it('writes no marker for a pass without encode (G1d: extra markers skew Apple stamps)', () => {
    const { g } = build(['timestamp-query'], false);
    const prepared: string[] = [];
    addGraphPass(g, { name: 'sync', queue: 'opaque', prepare: () => void prepared.push('sync') });
    const enc = fakeEncoder();
    executeGraph(g, enc, [game], frame);
    expect(prepared).toEqual(['sync']);
    expect(g.timers_!.due).toEqual([null, 'game/draw']);
    expect(enc.log.calls.filter((c) => c === MARKER)).toHaveLength(2);
  });

  it('writes no timestamp without timestamp-query', () => {
    const { g } = build([], true);
    const enc = fakeEncoder();
    executeGraph(g, enc, [game], frame);
    expect(enc.log.calls.filter((c) => c === MARKER)).toEqual([]);
    expect(graphTimings(g).passes['compute/sim']?.gpuMs ?? null).toBeNull();
  });

  it('leaves a compute pass that has its own timestamp writes alone (no compute/<pass> GPU time)', () => {
    const device = fakeDevice(['timestamp-query']);
    const g = createRenderGraph({ device, log: silent });
    addGraphPass(g, pass('draw', 'opaque'));
    const own = { querySet: {} as GPUQuerySet, beginningOfPassWriteIndex: 0 };
    let seen: unknown = null;
    addGraphPass(g, {
      name: 'sim',
      queue: 'opaque',
      compute: (e) => e.beginComputePass({ label: 'sim', timestampWrites: own }).end(),
      encode: () => {},
    });
    const enc = fakeEncoder();
    const begin = enc.beginComputePass.bind(enc);
    enc.beginComputePass = (d?: GPUComputePassDescriptor) => {
      if (d?.label === 'sim') seen = d.timestampWrites;
      return begin(d);
    };
    executeGraph(g, enc, [game], frame);
    expect(seen).toBe(own);
    expect(g.timers_!.due).toEqual([null, 'game/draw', 'game/sim']);
  });

  it('times a compute node with several passes from the first begin to the last end', () => {
    const device = fakeDevice(['timestamp-query']);
    const g = createRenderGraph({ device, log: silent });
    addGraphPass(g, pass('draw', 'opaque'));
    addGraphPass(g, {
      name: 'sim',
      queue: 'opaque',
      compute: (e) => {
        e.beginComputePass({ label: 'sim' }).end();
        e.beginComputePass({ label: 'sim' }).end();
      },
      encode: () => {},
    });
    const enc = fakeEncoder();
    const writes: (GPUComputePassTimestampWrites | undefined)[] = [];
    const begin = enc.beginComputePass.bind(enc);
    enc.beginComputePass = (d?: GPUComputePassDescriptor) => {
      if (d?.label === 'sim') writes.push(d.timestampWrites);
      return begin(d);
    };
    executeGraph(g, enc, [game], frame);
    expect(writes.map((w) => [w?.beginningOfPassWriteIndex, w?.endOfPassWriteIndex])).toEqual([
      [0, 1],
      [undefined, 1],
    ]);
    expect(g.timers_!.due).toEqual([null, 'compute/sim', null, 'game/draw', 'game/sim']);
  });

  it('skips the compute markers of a pass no view runs', () => {
    const { g } = build(['timestamp-query'], true);
    executeGraph(g, fakeEncoder(), [{ ...game, exclude: ['sim'] }], frame);
    expect(g.timers_!.due).toEqual([null, 'game/draw']);
  });
});
