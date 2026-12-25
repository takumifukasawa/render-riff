import { describe, expect, it, vi } from 'vitest';

vi.stubGlobal('GPUBufferUsage', {
  MAP_READ: 1,
  COPY_SRC: 4,
  COPY_DST: 8,
  INDEX: 16,
  VERTEX: 32,
  UNIFORM: 64,
  STORAGE: 128,
  INDIRECT: 256,
  QUERY_RESOLVE: 512,
});
vi.stubGlobal('GPUTextureUsage', { TEXTURE_BINDING: 4, COPY_DST: 2 });
vi.stubGlobal('GPUMapMode', { READ: 1 });
vi.stubGlobal('GPUShaderStage', { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 });

import type { FrameContext, FrameTargets, SimContext } from '@render-riff/gpu-pass';
import {
  createVfxLayer,
  laneIdsVfxLayer,
  setThrottleVfxLayer,
  simulateVfxLayer,
  drawTransparentVfxLayer,
  resetVfxLayer,
  burstVfxLayer,
  clearBurstsVfxLayer,
  captureLiveVfxLayer,
  drawOpaqueVfxLayer,
  drawShadowVfxLayer,
  paramsVfxLayer,
  paramSetsVfxLayer,
  rebuildLaneVfxLayer,
  rebuildStateVfxLayer,
  addLaneVfxLayer,
  removeLaneVfxLayer,
  lanesOfEffectVfxLayer,
  statsVfxLayer,
  setLaneOverridesVfxLayer,
  droppedOverridesVfxLayer,
  laneDefVfxLayer,
  setLaneModelVfxLayer,
  setLaneHostParamsVfxLayer,
  afterSubmitVfxLayer,
  disposeVfxLayer,
  type VfxLaneInstance,
} from './vfx-layer';
import {
  applyControlSlots,
  createControlBindings,
  createParamRegistry,
  getParam,
  heldParam,
  holdParam,
  registerParamSet,
  releaseParam,
  writeHeldParam,
  setParamAny,
} from '@render-riff/params';
import { loadShaderCompiler } from '@render-riff/shader-compiler-wasm';
import { POINT_CLOUD } from './effects/point-cloud';
import {
  FREE_ACCELERATION_MODULE,
  FREE_ACCELERATION_MODULE_FILE,
  FREE_PARTICLES_VFX,
} from './effects/free-particles';
import { VOXELS } from './effects/voxels';
import { TRAILS } from './effects/trails';
import { effectModules, type EffectDef, type ResolvedEffect } from './schema';
import { DEFAULT_LANE_CONFIG, frameLaneController } from './lanes';
import { LANE_FLAG, LANE_UNIFORM_BYTES } from './layout';
import { LANE_MODEL_AT, LANE_MODEL_BYTES } from './lane-model';

const POINT_FREE: EffectDef = { ...POINT_CLOUD, render: FREE_PARTICLES_VFX.render };

const any = (): unknown => new Proxy(function () {}, { get: () => any(), apply: () => any() });

/** Lane uniform `flags` (u32 7) of every staged lane uniform write, in order. */
let laneFlags: number[] = [];
/** Throttle (f32 2) and capacity (u32 3) of the same writes. */
let laneThrottles: { throttle: number; capacity: number }[] = [];
/** The whole of the same writes, as f32. */
let laneWrites: Float32Array[] = [];
/** Lane model uniform writes, in order: the buffer, model and previous model x translation. */
let modelWrites: { buffer: unknown; x: number; prevX: number }[] = [];
function fakeDevice() {
  const d = {
    limits: {},
    features: new Set<string>(),
    /** Synchronous pipeline creations (G1a: a rebuilt lane must not cause any). */
    syncPipelines: 0,
    createBuffer: () => ({ destroy() {}, mapAsync: () => new Promise(() => {}) }),
    // G1a async builds: a module whose code contains BROKEN_TOKEN fails with a line-numbered error
    createShaderModule: ({ code }: { code: string }) => ({
      getCompilationInfo: async () => ({
        messages: code.includes('BROKEN_TOKEN')
          ? [{ type: 'error', lineNum: 7, linePos: 3, message: "unresolved value 'BROKEN_TOKEN'" }]
          : [],
      }),
    }),
    pushErrorScope() {},
    popErrorScope: async () => null,
    createComputePipelineAsync: async (x: { label?: string }) => ({ label: x.label }),
    createRenderPipelineAsync: async (x: { label?: string }) => ({ label: x.label }),
    createComputePipeline(x: { label?: string }) {
      d.syncPipelines++;
      return { label: x.label };
    },
    createRenderPipeline(x: { label?: string }) {
      d.syncPipelines++;
      return { label: x.label };
    },
    queue: {
      onSubmittedWorkDone: () => Promise.resolve(),
      writeBuffer(buffer: unknown, _o: number, data: ArrayBuffer | ArrayBufferView) {
        const buf = ArrayBuffer.isView(data) ? data.buffer : data;
        if (buf.byteLength === LANE_MODEL_BYTES) {
          const f = new Float32Array(buf);
          modelWrites.push({ buffer, x: f[12]!, prevX: f[LANE_MODEL_AT.prevModel + 12]! });
        }
        if (buf.byteLength !== LANE_UNIFORM_BYTES) return;
        const u = new Uint32Array(buf);
        laneWrites.push(new Float32Array(buf.slice(0)));
        laneFlags.push(u[7]!);
        laneThrottles.push({ throttle: new Float32Array(buf)[2]!, capacity: u[3]! });
      },
    },
  };
  const dev = new Proxy(d, { get: (t, k) => (k in t ? (t as never)[k] : any()) });
  return dev as unknown as GPUDevice;
}

/** Counts what a frame's encoder receives: compute passes, copies, draws. */
function fakeEncoder() {
  const c = { compute: 0, copies: 0, renderPasses: 0, drawn: 0 };
  const encoder = {
    beginComputePass: () => {
      c.compute++;
      return new Proxy({}, { get: (_t, k) => (k === 'end' ? () => {} : () => {}) });
    },
    beginRenderPass: () => {
      c.renderPasses++;
      return {
        setPipeline() {},
        setBindGroup() {},
        drawIndirect: () => c.drawn++,
        draw: () => c.drawn++,
        end() {},
      };
    },
    copyBufferToBuffer: () => c.copies++,
    resolveQuerySet() {},
  };
  return { encoder: encoder as unknown as GPUCommandEncoder, c };
}

const sim = (device: GPUDevice, steps: number): SimContext => ({
  device,
  cam: { hasCapture: false },
  cameraBuffer: {} as GPUBuffer,
  capture: { hasRgb: false, hasDepth: false, frameId: null, version: 0 } as never,
  time: 1,
  fixedDt: 1 / 120,
  steps,
  frameIndex: 0,
});

function layer(device: GPUDevice) {
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  const l = createVfxLayer({ log: { info() {}, warn() {} } });
  // wake every lane (throttle 0 = asleep)
  for (const id of laneIdsVfxLayer(l)) setThrottleVfxLayer(l, id, 1);
  simulateVfxLayer(l, fakeEncoder().encoder, sim(device, 0)); // attach GPU, no steps
  return l;
}

describe('VfxLayer compute node + draw hooks (T406)', () => {
  const lanes = DEFAULT_LANE_CONFIG.lanes.length;

  it('records one compute pass per lane per fixed step due (0, 1, 2, 3)', () => {
    for (const steps of [0, 1, 2, 3]) {
      const dev = fakeDevice();
      const l = layer(dev);
      const { encoder, c } = fakeEncoder();
      simulateVfxLayer(l, encoder, sim(dev, steps));
      expect(c.compute).toBe(steps * lanes);
      // each step copies its staged lane uniform into place first
      // (plus the throttled counter readback copies)
      expect(c.copies).toBeGreaterThanOrEqual(steps * lanes);
      if (steps === 0) expect(c.copies).toBe(0);
      expect(c.renderPasses).toBe(0); // simulating never draws
    }
  });

  it('draw hooks draw per view without simulating', () => {
    const dev = fakeDevice();
    const l = layer(dev);
    const sim2 = fakeEncoder();
    simulateVfxLayer(l, sim2.encoder, sim(dev, 2));
    const before = { ...sim2.c };
    const ctx = (cam: unknown) => ({ cameraBuffer: cam }) as unknown as FrameContext;
    const targets = {} as FrameTargets;
    const draws = fakeEncoder();
    drawTransparentVfxLayer(l, draws.encoder, targets, ctx({ id: 'game' }));
    drawTransparentVfxLayer(l, draws.encoder, targets, ctx({ id: 'scene' }));
    expect(draws.c.compute).toBe(0);
    expect(draws.c.copies).toBe(0);
    expect(draws.c.renderPasses).toBeGreaterThanOrEqual(2); // both views drew
    expect(sim2.c).toEqual(before);
  });

  it('a frame with no step still draws the current state', () => {
    const dev = fakeDevice();
    const l = layer(dev);
    simulateVfxLayer(l, fakeEncoder().encoder, sim(dev, 1));
    simulateVfxLayer(l, fakeEncoder().encoder, sim(dev, 0));
    const draws = fakeEncoder();
    drawTransparentVfxLayer(l, draws.encoder, {} as FrameTargets, { cameraBuffer: {} } as never);
    expect(draws.c.renderPasses).toBeGreaterThan(0);
  });

  it('R416: resetVfxLayer sets the reset flag on the next step of every lane, once', () => {
    const dev = fakeDevice();
    const l = layer(dev);
    laneFlags = [];
    simulateVfxLayer(l, fakeEncoder().encoder, sim(dev, 1));
    expect(laneFlags).toHaveLength(lanes);
    expect(laneFlags.every((f) => (f & LANE_FLAG.reset) === 0)).toBe(true);
    resetVfxLayer(l);
    laneFlags = [];
    simulateVfxLayer(l, fakeEncoder().encoder, sim(dev, 2));
    // per lane: step 1 resets, step 2 does not
    expect(laneFlags.map((f) => (f & LANE_FLAG.reset) !== 0)).toEqual(
      Array.from({ length: lanes }, () => [true, false]).flat(),
    );
  });
});

describe('Throttle of a lane whose drawn count it is, while time is stopped (FU3)', () => {
  const free = (dev: GPUDevice, throttle: number) => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const l = createVfxLayer({ instances: [], log: { info() {}, warn() {} } });
    addLaneVfxLayer(l, { id: 'cloud', def: { ...POINT_CLOUD, render: FREE_PARTICLES_VFX.render } });
    setThrottleVfxLayer(l, 'cloud', throttle);
    const run = (steps: number) => {
      const e = fakeEncoder();
      laneThrottles = [];
      simulateVfxLayer(l, e.encoder, sim(dev, steps));
      drawTransparentVfxLayer(l, e.encoder, {} as FrameTargets, { cameraBuffer: {} } as never);
      return { ...e.c, writes: laneThrottles };
    };
    return { l, run };
  };

  it('moving it reaches the draw without a step, once per change; steps write nothing extra', () => {
    const { l, run } = free(fakeDevice(), 0.5);
    expect(run(0)).toMatchObject({ compute: 0, drawn: 0, writes: [] }); // no particles yet
    expect(run(1)).toMatchObject({ compute: 1, drawn: 1, writes: [{ throttle: 0.5 }] });
    expect(run(0)).toMatchObject({ drawn: 1, writes: [] });
    setThrottleVfxLayer(l, 'cloud', 0.25);
    expect(run(0)).toMatchObject({
      compute: 0,
      copies: 0,
      drawn: 1,
      writes: [{ throttle: 0.25, capacity: POINT_CLOUD.capacity }],
    });
    expect(run(0).writes).toEqual([]);
    setThrottleVfxLayer(l, 'cloud', 0);
    expect(run(0)).toMatchObject({ drawn: 0 });
    setThrottleVfxLayer(l, 'cloud', 1);
    expect(run(0)).toMatchObject({ compute: 0, drawn: 1, writes: [{ throttle: 1 }] });
  });

  it('asleep: no compute, no draw; raised while time is stopped, the last state is drawn', () => {
    const { l, run } = free(fakeDevice(), 1);
    run(1);
    setThrottleVfxLayer(l, 'cloud', 0);
    for (let i = 0; i < 130; i++) run(1); // > 1 s of steps
    expect(run(2)).toMatchObject({ compute: 0, drawn: 0, writes: [] });
    expect(run(0)).toMatchObject({ compute: 0, drawn: 0 });
    setThrottleVfxLayer(l, 'cloud', 0.5);
    expect(run(0)).toMatchObject({ compute: 0, drawn: 1, writes: [{ throttle: 0.5 }] });
  });

  it('a lane swapped in on a frame without a step gets its whole uniform, whatever its output', async () => {
    for (const def of [POINT_CLOUD, VOXELS, TRAILS, POINT_FREE]) {
      const dev = fakeDevice();
      vi.spyOn(console, 'warn').mockImplementation(() => {});
      const l = createVfxLayer({ instances: [{ id: 'a', def }], log: { info() {}, warn() {} } });
      setThrottleVfxLayer(l, 'a', 0.7);
      laneWrites = [];
      simulateVfxLayer(l, fakeEncoder().encoder, sim(dev, 1));
      const stepped = laneWrites.at(-1)!;
      expect(await rebuildLaneVfxLayer(l, 'a', def)).toMatchObject({
        status: 'staged',
        kept: true,
      });
      laneWrites = [];
      simulateVfxLayer(l, fakeEncoder().encoder, { ...sim(dev, 0), time: 9 });
      // what the last step gave the draws: time, dt, Throttle, params, ...
      expect(laneWrites, def.id).toEqual([stepped]);
      laneWrites = [];
      simulateVfxLayer(l, fakeEncoder().encoder, sim(dev, 0));
      expect(laneWrites).toEqual([]); // once
    }
  });

  it('any other lane is left alone between steps', () => {
    const dev = fakeDevice();
    const l = layer(dev);
    simulateVfxLayer(l, fakeEncoder().encoder, sim(dev, 1));
    for (const id of laneIdsVfxLayer(l)) setThrottleVfxLayer(l, id, 0.3);
    laneThrottles = [];
    simulateVfxLayer(l, fakeEncoder().encoder, sim(dev, 0));
    expect(laneThrottles).toEqual([]);
  });
});

describe('burstVfxLayer (SC04b)', () => {
  it('queues n on the named lane for its next step; an unknown lane is false', () => {
    const l = createVfxLayer({ log: { info() {}, warn() {} } });
    expect(burstVfxLayer(l, 'pointcloud', 25)).toBe(true);
    expect(burstVfxLayer(l, 'nope', 25)).toBe(false);
    const pc = l.lanes.find((x) => x.ctl.effect.def.id === 'pointcloud')!;
    const other = l.lanes.find((x) => x.ctl.effect.def.id !== 'pointcloud')!;
    expect(frameLaneController(pc.ctl, 1 / 120, false)).toEqual({ run: true, spawnRequest: 25 });
    expect(frameLaneController(other.ctl, 1 / 120, false).spawnRequest).toBe(0);
  });
});

describe('RC01: bursts handed to a lane end with the run (C2)', () => {
  const pending = (l: ReturnType<typeof createVfxLayer>) =>
    l.lanes.find((x) => x.ctl.effect.def.id === 'pointcloud')!.ctl.burst;

  it('resetVfxLayer drops a burst no step consumed yet', () => {
    const l = createVfxLayer({ log: { info() {}, warn() {} } });
    burstVfxLayer(l, 'pointcloud', 25);
    expect(pending(l)).toBe(25);
    resetVfxLayer(l);
    expect(pending(l)).toBe(0);
  });

  it('clearBurstsVfxLayer drops it too', () => {
    const l = createVfxLayer({ log: { info() {}, warn() {} } });
    burstVfxLayer(l, 'pointcloud', 25);
    clearBurstsVfxLayer(l);
    expect(pending(l)).toBe(0);
  });

  it('CC2: captureLiveVfxLayer is false until a frame with a live capture was simulated', () => {
    const l = createVfxLayer({ log: { info() {}, warn() {} } });
    expect(captureLiveVfxLayer(l)).toBe(false);
    l.lastFrameId = 3; // what simulateVfxLayer records for a live capture
    expect(captureLiveVfxLayer(l)).toBe(true);
  });
});

// --- G1a: rebuilding a lane (rebuildLaneVfxLayer) -----------------------------------------

describe('rebuildLaneVfxLayer (G1a)', () => {
  const PC = POINT_CLOUD;
  /** PointCloud with a Drag in front of its update stack and a module in front of `size`. */
  const edited = (over: Partial<EffectDef> = {}): EffectDef => ({
    ...PC,
    initialize: [
      PC.initialize[0]!,
      { id: 'life0', module: 'SetLifetime', params: { min: 1, max: 2 } },
      ...PC.initialize.slice(1),
    ],
    update: [{ id: 'drag', module: 'Drag', params: { coefficient: 2 } }, ...PC.update],
    ...over,
  });
  const slotOf = (e: ResolvedEffect, mod: string, p: string) =>
    effectModules(e).find((n) => n.id === mod)!.slots[p]!;
  const gpuLayer = (o: Parameters<typeof createVfxLayer>[0] = {}) => {
    const dev = fakeDevice();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const l = createVfxLayer({ log: { info() {}, warn() {} }, ...o });
    for (const id of laneIdsVfxLayer(l)) setThrottleVfxLayer(l, id, 1);
    simulateVfxLayer(l, fakeEncoder().encoder, sim(dev, 1));
    return { l, dev: dev as GPUDevice & { syncPipelines: number } };
  };
  const lane = (l: ReturnType<typeof createVfxLayer>, id: string) =>
    l.lanes.find((x) => x.ctl.effect.def.id === id)!;
  const flush = () => new Promise((r) => setTimeout(r, 0));

  it('without a GPU: applies now; live values carry by id even when slots move', async () => {
    const l = createVfxLayer({ log: { info() {}, warn() {} } });
    const params = paramsVfxLayer(l, 'pointcloud');
    setParamAny(params, 'size.size', 0.02);
    setParamAny(params, 'life.min', 0.03);
    const before = slotOf(lane(l, 'pointcloud').ctl.effect, 'size', 'size');
    const def = edited();
    // the file changed life.min: the file wins over the live value for that param
    def.initialize = def.initialize.map((n) =>
      n.id === 'life' ? { ...n, params: { ...n.params, min: 0.05 } } : n,
    );
    const r = await rebuildLaneVfxLayer(l, 'pointcloud', def);
    expect(r).toMatchObject({ revision: 1, status: 'applied' });
    const e = lane(l, 'pointcloud').ctl.effect;
    expect(paramsVfxLayer(l, 'pointcloud')).toBe(params); // same set (registry, bindings)
    expect(slotOf(e, 'size', 'size')).not.toBe(before);
    expect(getParam(params, 'size.size')).toBeCloseTo(0.02);
    expect(e.paramValues[slotOf(e, 'size', 'size')]).toBeCloseTo(0.02);
    expect(getParam(params, 'life.min')).toBeCloseTo(0.05);
    expect(getParam(params, 'drag.coefficient')).toBe(2);
    expect(rebuildStateVfxLayer(l, 'pointcloud')).toEqual({ revision: 1, error: null });
  });

  it('a MIDI binding drives the swapped lane’s slot', async () => {
    const { l } = gpuLayer();
    const reg = createParamRegistry();
    for (const s of paramSetsVfxLayer(l)) registerParamSet(reg, s);
    const b = createControlBindings(reg, ['vfx.pointcloud.size.size']);
    expect((await rebuildLaneVfxLayer(l, 'pointcloud', edited())).status).toBe('staged');
    simulateVfxLayer(l, fakeEncoder().encoder, sim(lane(l, 'pointcloud').gpu!.device, 1));
    const e = lane(l, 'pointcloud').ctl.effect;
    expect(lane(l, 'pointcloud').gpu!.effect).toBe(e);
    applyControlSlots(b, [0.5]); // SetSize.size 0..10
    expect(e.paramValues[slotOf(e, 'size', 'size')]).toBeCloseTo(5);
  });

  it('builds async, swaps at the next simulated frame, keeps the pool, retires the old lane', async () => {
    const { l, dev } = gpuLayer();
    const old = lane(l, 'pointcloud').gpu!;
    const sync = dev.syncPipelines;
    const r = await rebuildLaneVfxLayer(l, 'pointcloud', edited());
    expect(r).toEqual({ revision: 1, status: 'staged', kept: true, reason: null });
    expect(lane(l, 'pointcloud').gpu).toBe(old); // not before the frame boundary
    simulateVfxLayer(l, fakeEncoder().encoder, sim(dev, 1));
    const next = lane(l, 'pointcloud').gpu!;
    expect(next).not.toBe(old);
    expect(next.particles).toBe(old.particles);
    expect(next.alive).toBe(old.alive);
    expect(dev.syncPipelines).toBe(sync);
    expect(old.dead_).toBe(false); // until the GPU is done with the submitted work
    await flush();
    expect(old.dead_).toBe(true);
    expect(next.poolRef.n).toBe(1);
    expect(rebuildStateVfxLayer(l, 'pointcloud').revision).toBe(1);
  });

  it('resets on capacity and render kind; mesh / blend changes keep the particles', async () => {
    const { l, dev } = gpuLayer();
    const cases: [EffectDef, boolean, string | null][] = [
      [
        edited({ render: [{ id: 'out', module: 'OutputQuad', params: { blend: 'additive' } }] }),
        true,
        null,
      ],
      [edited({ capacity: 1024 }), false, 'capacity 98304 -> 1024'],
      [
        edited({ capacity: 1024, render: [{ id: 'out', module: 'OutputPoint' }] }),
        false,
        'render OutputQuad -> OutputPoint',
      ],
    ];
    for (const [def, kept, reason] of cases) {
      const before = lane(l, 'pointcloud').gpu!;
      const r = await rebuildLaneVfxLayer(l, 'pointcloud', def);
      expect(r).toMatchObject({ status: 'staged', kept, reason });
      simulateVfxLayer(l, fakeEncoder().encoder, sim(dev, 1));
      expect(lane(l, 'pointcloud').gpu!.particles === before.particles).toBe(kept);
    }
  });

  it('a broken change fails with line-numbered errors; the old lane keeps running', async () => {
    const { l, dev } = gpuLayer();
    const old = lane(l, 'pointcloud').gpu!;
    const r = await rebuildLaneVfxLayer(l, 'pointcloud', edited(), {
      patchShaders: (s) => ({ ...s, post: `${s.post}\nBROKEN_TOKEN` }),
    });
    expect(r).toEqual({
      revision: 1,
      status: 'failed',
      errors: ["post: 7:3 unresolved value 'BROKEN_TOKEN'"],
    });
    simulateVfxLayer(l, fakeEncoder().encoder, sim(dev, 1));
    expect(lane(l, 'pointcloud').gpu).toBe(old);
    expect(old.dead_).toBe(false);
    expect(old.poolRef.n).toBe(1); // the failed lane let go of the adopted pool
    expect(rebuildStateVfxLayer(l, 'pointcloud').error?.errors[0]).toContain('post: 7:3');
    expect(getParam(paramsVfxLayer(l, 'pointcloud'), 'size.size')).toBeDefined();
    expect(() => getParam(paramsVfxLayer(l, 'pointcloud'), 'drag.coefficient')).toThrow();
    // an invalid definition fails before any GPU work
    const bad = await rebuildLaneVfxLayer(l, 'pointcloud', {
      ...PC,
      update: [{ id: 'x', module: 'NoSuchModule' }],
    });
    expect(bad).toMatchObject({ revision: 2, status: 'failed' });
  });

  describe('a rebuild the GPU went away from (RA1)', () => {
    /** A layer on a device whose async pipelines wait for `built`, and that can be lost. */
    const held = () => {
      const { l, dev } = gpuLayer();
      let built!: () => void;
      let fail!: (e: Error) => void;
      const wait = new Promise<void>((r, j) => ((built = r), (fail = j)));
      wait.catch(() => {});
      Object.assign(dev, {
        createComputePipelineAsync: async (x: { label?: string }) => {
          await wait;
          return { label: x.label };
        },
      });
      return { l, dev, built, fail };
    };
    const frame = (l: ReturnType<typeof createVfxLayer>, dev: GPUDevice) =>
      simulateVfxLayer(l, fakeEncoder().encoder, sim(dev, 1));

    it('the view closes during the build: stale, no error', async () => {
      const { l, built } = held();
      const r = rebuildLaneVfxLayer(l, 'pointcloud', edited());
      disposeVfxLayer(l);
      built();
      expect(await r).toEqual({ revision: 1, status: 'stale' });
      expect(rebuildStateVfxLayer(l, 'pointcloud').error).toBeNull();
    });

    it('the view closes during the build of a broken edit: still failed', async () => {
      const { l, built } = held();
      const r = rebuildLaneVfxLayer(l, 'pointcloud', edited(), {
        patchShaders: (s) => ({ ...s, post: `${s.post}\nBROKEN_TOKEN` }),
      });
      disposeVfxLayer(l);
      built();
      expect(await r).toMatchObject({ status: 'failed' });
    });

    it('the lane is removed during the build: stale', async () => {
      const { l, built } = held();
      const r = rebuildLaneVfxLayer(l, 'pointcloud', edited());
      removeLaneVfxLayer(l, 'pointcloud');
      built();
      expect((await r).status).toBe('stale');
    });

    it('a new device comes during the build: stale, and the lane gets the edit there', async () => {
      const { l, built } = held();
      const r = rebuildLaneVfxLayer(l, 'pointcloud', edited());
      const next = fakeDevice();
      frame(l, next);
      built();
      expect((await r).status).toBe('stale');
      await flush();
      frame(l, next);
      expect(laneDefVfxLayer(l, 'pointcloud').update[0]!.id).toBe('drag');
    });

    it('the build fails because the device is lost: stale, and the next device gets the edit', async () => {
      const { l, dev, fail } = held();
      let lose!: () => void;
      Object.assign(dev, { lost: new Promise<void>((r) => (lose = r)) });
      const r = rebuildLaneVfxLayer(l, 'pointcloud', edited());
      fail(new Error('device lost'));
      lose();
      expect((await r).status).toBe('stale');
      expect(rebuildStateVfxLayer(l, 'pointcloud').error).toBeNull();
      const next = fakeDevice();
      frame(l, next);
      await flush();
      frame(l, next);
      expect(laneDefVfxLayer(l, 'pointcloud').update[0]!.id).toBe('drag');
    });

    it('a built edit whose frame never came is built again on the next device', async () => {
      const { l } = gpuLayer();
      expect((await rebuildLaneVfxLayer(l, 'pointcloud', edited())).status).toBe('staged');
      const next = fakeDevice();
      frame(l, next);
      await flush();
      frame(l, next);
      expect(laneDefVfxLayer(l, 'pointcloud').update[0]!.id).toBe('drag');
    });

    it('an edit made after the interrupted one wins', async () => {
      const { l, built } = held();
      const r = rebuildLaneVfxLayer(l, 'pointcloud', edited());
      const next = fakeDevice();
      frame(l, next);
      const r2 = rebuildLaneVfxLayer(l, 'pointcloud', edited({ capacity: 2048 }));
      built();
      await Promise.all([r, r2]);
      await flush();
      frame(l, next);
      expect(laneDefVfxLayer(l, 'pointcloud').capacity).toBe(2048);
    });
  });

  it('latest wins: a rebuild superseded before the frame boundary is discarded', async () => {
    const { l, dev } = gpuLayer();
    const old = lane(l, 'pointcloud').gpu!;
    const p1 = rebuildLaneVfxLayer(l, 'pointcloud', edited());
    const p2 = rebuildLaneVfxLayer(l, 'pointcloud', edited({ capacity: 2048 }));
    expect((await p1).status).toBe('stale');
    expect((await p2).status).toBe('staged');
    simulateVfxLayer(l, fakeEncoder().encoder, sim(dev, 1));
    expect(lane(l, 'pointcloud').gpu!.cap).toBe(2048);
    await flush();
    expect(old.dead_).toBe(true);
  });

  it('G1b: Trails keeps its strip ring + event buffers when the pool params match, async pipelines', async () => {
    const { l, dev } = gpuLayer();
    const targets = { colorFormat: 'rgba16float', depthFormat: 'depth32float' } as FrameTargets;
    const ctx = { cameraBuffer: {} } as unknown as FrameContext;
    drawTransparentVfxLayer(l, fakeEncoder().encoder, targets, ctx); // records the format
    const sync = dev.syncPipelines;
    const T = TRAILS;
    const out = T.render[0]!;
    const old = lane(l, 'trails').gpu!;
    const oldTrails = old.trails!;
    const r = await rebuildLaneVfxLayer(l, 'trails', {
      ...T,
      update: [{ id: 'drag2', module: 'Drag', params: { coefficient: 2 } }, ...T.update],
    });
    expect(r).toEqual({ revision: 1, status: 'staged', kept: true, reason: null });
    const parity = oldTrails.parity;
    simulateVfxLayer(l, fakeEncoder().encoder, sim(dev, 1));
    drawTransparentVfxLayer(l, fakeEncoder().encoder, targets, ctx);
    const next = lane(l, 'trails').gpu!;
    const tr = next.trails!;
    expect(next).not.toBe(old);
    expect(next.particles).toBe(old.particles);
    expect(tr.state).toBe(oldTrails.state);
    expect(tr.points).toBe(oldTrails.points);
    expect(tr.ev).toEqual(oldTrails.ev);
    expect(tr.parity).toBe(1 - parity); // continued from the old lane's parity, one step later
    expect(tr.renderP).not.toBeNull();
    expect(dev.syncPipelines).toBe(sync);
    await flush();
    expect(old.dead_).toBe(true);
    expect(tr.ring.n).toBe(1);
    // a pool param change resets the strips (new ring) and the particles
    const r2 = await rebuildLaneVfxLayer(l, 'trails', {
      ...T,
      render: [{ ...out, params: { ...out.params, stripCount: 256 } }],
    });
    expect(r2).toMatchObject({ status: 'staged', kept: false });
    expect((r2 as { reason: string }).reason).toContain('OutputStrip.stripCount');
    simulateVfxLayer(l, fakeEncoder().encoder, sim(dev, 1));
    const reset = lane(l, 'trails').gpu!;
    expect(reset.trails!.state).not.toBe(tr.state);
    expect(reset.particles).not.toBe(next.particles);
    expect(reset.trails!.ring.n).toBe(1);
  });

  it('a lit lane on a deferred host: lit + shadow pipelines are built async with the lane', async () => {
    const { l, dev } = gpuLayer({ deferred: true });
    const targets = {
      colorFormat: 'rgba16float',
      depthFormat: 'depth32float',
      gbuffer: any(),
      color: any(),
      depth: any(),
    } as unknown as FrameTargets;
    const ctx = { cameraBuffer: {} } as unknown as FrameContext;
    const draw = () => {
      drawOpaqueVfxLayer(l, fakeEncoder().encoder, targets, ctx);
      drawShadowVfxLayer(
        l,
        fakeEncoder().encoder,
        { depthFormat: 'depth32float', depth: any() } as never,
        ctx,
      );
      drawTransparentVfxLayer(l, fakeEncoder().encoder, targets, ctx);
    };
    draw(); // first draws create the pipelines synchronously (attach), and record the formats
    const sync = dev.syncPipelines;
    const v = VOXELS;
    const r = await rebuildLaneVfxLayer(l, 'voxels', {
      ...v,
      update: [{ id: 'drag2', module: 'Drag', params: { coefficient: 2 } }, ...v.update],
    });
    expect(r).toMatchObject({ status: 'staged' });
    simulateVfxLayer(l, fakeEncoder().encoder, sim(dev, 1));
    draw();
    expect(lane(l, 'voxels').gpu!.renderLitP).not.toBeNull();
    expect(dev.syncPipelines).toBe(sync);
  });
});

describe('instances: one lane per scene entity (G1d)', () => {
  const two = () =>
    createVfxLayer({
      log: { info() {}, warn() {} },
      instances: [
        { id: 'left', def: TRAILS },
        { id: 'right', def: TRAILS },
      ],
    });

  it('two entities on the same effect file hold their own params (ids vfx.<entity>.<module>.<param>)', () => {
    const l = two();
    expect(laneIdsVfxLayer(l)).toEqual(['left', 'right']);
    expect(lanesOfEffectVfxLayer(l, 'trails')).toEqual(['left', 'right']);
    const reg = createParamRegistry();
    for (const s of paramSetsVfxLayer(l)) registerParamSet(reg, s);
    expect([...reg.sets.keys()]).toEqual(['vfx.left', 'vfx.right']);
    const id = paramsVfxLayer(l, 'left')
      .schema.params.map((d) => d.id)
      .find((k) => k.includes('.') && paramsVfxLayer(l, 'left').schema.get(k)!.type === 'float')!;
    const before = getParam(paramsVfxLayer(l, 'right'), id);
    setParamAny(paramsVfxLayer(l, 'left'), id, typeof before === 'number' ? before + 1 : !before);
    setParamAny(paramsVfxLayer(l, 'left'), 'throttle', 1);
    expect(getParam(paramsVfxLayer(l, 'left'), id)).not.toEqual(before);
    expect(getParam(paramsVfxLayer(l, 'right'), id)).toEqual(before);
    expect(getParam(paramsVfxLayer(l, 'right'), 'throttle')).toBe(0);
    // the lane controllers follow their own set
    const st = statsVfxLayer(l);
    expect(st.map((x) => [x.id, x.throttle])).toEqual([
      ['left', 1],
      ['right', 0],
    ]);
  });

  it('each entity owns its pool: two LaneGpus; add / remove at run time', () => {
    const dev = fakeDevice();
    const l = two();
    simulateVfxLayer(l, fakeEncoder().encoder, sim(dev, 0)); // attach
    const gpus = l.lanes.map((x) => x.gpu);
    expect(gpus[0]).not.toBeNull();
    expect(gpus[0]).not.toBe(gpus[1]);
    expect(gpus[0]!.poolRef).not.toBe(gpus[1]!.poolRef);
    const set = addLaneVfxLayer(l, { id: 'third', def: POINT_CLOUD });
    expect(set.id).toBe('vfx.third');
    expect(l.lanes.at(-1)!.gpu).not.toBeNull(); // attached at once (the layer has a device)
    expect(() => addLaneVfxLayer(l, { id: 'left', def: POINT_CLOUD })).toThrow(/exists/);
    expect(removeLaneVfxLayer(l, 'left')).toBe(true);
    expect(removeLaneVfxLayer(l, 'left')).toBe(false);
    expect(laneIdsVfxLayer(l)).toEqual(['right', 'third']);
  });

  it('a removed lane keeps its buffers until the frame that recorded it is submitted', () => {
    const run = () => {
      const dev = fakeDevice();
      const made: { destroyed: boolean }[] = [];
      Object.assign(dev, {
        createBuffer: () => {
          const b = { destroyed: false, mapAsync: () => new Promise(() => {}) };
          made.push(b);
          return Object.assign(b, { destroy: () => void (b.destroyed = true) });
        },
      });
      const l = createVfxLayer({
        log: { info() {}, warn() {} },
        instances: [{ id: 'left', def: TRAILS, throttle: 1 }],
      });
      simulateVfxLayer(l, fakeEncoder().encoder, sim(dev, 1)); // recorded, not submitted yet
      removeLaneVfxLayer(l, 'left');
      expect(made.length).toBeGreaterThan(0);
      expect(made.filter((b) => b.destroyed)).toEqual([]);
      const left = () => made.filter((b) => !b.destroyed).length;
      return { l, dev, left };
    };
    const a = run();
    afterSubmitVfxLayer(a.l);
    expect(a.left()).toBe(0);
    // the view closes before any submit
    const b = run();
    disposeVfxLayer(b.l);
    expect(b.left()).toBe(0);
    // the next frame is another device's
    const c = run();
    simulateVfxLayer(c.l, fakeEncoder().encoder, sim(fakeDevice(), 1));
    expect(c.left()).toBe(0);
  });

  it('beforeSteps runs before a lane steps for the first time, also on a new device', () => {
    const seen: number[] = [];
    const compiled = loadShaderCompiler().compileVfxModule(
      'acceleration',
      FREE_ACCELERATION_MODULE,
    );
    const module = {
      path: FREE_ACCELERATION_MODULE_FILE,
      source: FREE_ACCELERATION_MODULE,
      compiled,
    };
    const modules = new Map([['acceleration', module]]);
    const l = createVfxLayer({
      log: { info() {}, warn() {} },
      instances: [{ id: 'free', def: FREE_PARTICLES_VFX, modules, throttle: 1 }],
      beforeSteps: (x) => {
        seen.push(laneWrites.length);
        setLaneHostParamsVfxLayer(x, 'free', { width: 640, height: 360, midi: [0.25] });
      },
    });
    for (let i = 0; i < 2; i++) {
      laneWrites = [];
      simulateVfxLayer(l, fakeEncoder().encoder, sim(fakeDevice(), 1));
      expect(laneWrites).toHaveLength(1);
      expect([...laneWrites[0]!]).toEqual(expect.arrayContaining([640, 360, 0.25]));
    }
    expect(seen).toEqual([0, 0]);
  });

  it('a rebuild checks the effect id, not the lane id', async () => {
    const l = two();
    const r = await rebuildLaneVfxLayer(l, 'left', TRAILS);
    expect(r.status).toBe('applied');
    const bad = await rebuildLaneVfxLayer(l, 'left', POINT_CLOUD);
    expect(bad.status === 'failed' && bad.errors[0]).toMatch(/expected "trails"/);
  });
});

describe('per-entity overrides (params, throttle)', () => {
  const inst = (id: string, over: Partial<VfxLaneInstance> = {}): VfxLaneInstance => ({
    id,
    def: POINT_CLOUD,
    ...over,
  });
  const make = (...instances: VfxLaneInstance[]) => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    return createVfxLayer({ log: { info() {}, warn() {} }, instances });
  };
  const attach = (l: ReturnType<typeof createVfxLayer>) => {
    const dev = fakeDevice();
    simulateVfxLayer(l, fakeEncoder().encoder, sim(dev, 1));
    return () => simulateVfxLayer(l, fakeEncoder().encoder, sim(dev, 1));
  };
  const val = (l: ReturnType<typeof createVfxLayer>, id: string, p: string) =>
    getParam(paramsVfxLayer(l, id), p);
  /** What the kernels get for `<module>.<param>`. */
  const uniform = (l: ReturnType<typeof createVfxLayer>, id: string, mod: string, p: string) => {
    const e = l.lanes.find((x) => x.ctl.id === id)!.ctl.effect;
    return e.paramValues[effectModules(e).find((n) => n.id === mod)!.slots[p]!];
  };
  const withSize = (size: number): EffectDef => ({
    ...POINT_CLOUD,
    initialize: POINT_CLOUD.initialize.map((n) =>
      n.id === 'size' ? { ...n, params: { size } } : n,
    ),
  });

  it('are the defaults of a new lane; a bad one is dropped, the lane runs', () => {
    const l = make(
      inst('a', { params: { size: { size: 2 }, gone: { x: 1 } }, throttle: 0.5 }),
      inst('b'),
    );
    expect(val(l, 'a', 'size.size')).toBe(2);
    expect(paramsVfxLayer(l, 'a').schema.get('size.size')!.default).toBe(2);
    expect(uniform(l, 'a', 'size', 'size')).toBe(2);
    expect(statsVfxLayer(l).map((x) => x.throttle)).toEqual([0.5, 0]);
    expect(droppedOverridesVfxLayer(l, 'a').map((d) => d.id)).toEqual(['gone.x']);
    expect(val(l, 'b', 'size.size')).toBeCloseTo(0.004);
    expect(laneDefVfxLayer(l, 'a')).toBe(POINT_CLOUD); // the file's, no override baked in
    expect(getParam(addLaneVfxLayer(l, inst('c', { throttle: 0.25 })), 'throttle')).toBe(0.25);
  });

  it('initialThrottle is a live value over the override; 0 / absent leaves the override', () => {
    const l = createVfxLayer({
      instances: [inst('a', { throttle: 0.5 }), inst('b', { throttle: 0.5 })],
      initialThrottle: [1, 0],
    });
    expect(statsVfxLayer(l).map((x) => x.throttle)).toEqual([1, 0.5]);
    expect(paramsVfxLayer(l, 'a').schema.get('throttle')!.default).toBe(0.5);
  });

  it('a change keeps the lane GPU and other live values, resets what changed', () => {
    const l = make(inst('a', { params: { size: { size: 2 }, life: { min: 0.02 } } }));
    attach(l);
    const gpu = l.lanes[0]!.gpu!;
    const p = paramsVfxLayer(l, 'a');
    for (const [k, v] of [
      ['size.size', 7],
      ['life.min', 0.03],
      ['life.max', 0.9],
      ['throttle', 0.8],
    ] as const)
      setParamAny(p, k, v);
    // life.min keeps its override, size.size changes
    const dropped = setLaneOverridesVfxLayer(l, 'a', {
      params: { size: { size: 3 }, life: { min: 0.02 }, out: { blend: 'additive' } },
    });
    expect(dropped.map((d) => d.id)).toEqual(['out.blend']);
    expect(l.lanes[0]!.gpu).toBe(gpu);
    expect(gpu.effect).toBe(l.lanes[0]!.ctl.effect);
    expect(uniform(l, 'a', 'size', 'size')).toBe(3);
    expect(val(l, 'a', 'life.min')).toBe(0.03);
    expect(val(l, 'a', 'life.max')).toBe(0.9);
    expect(val(l, 'a', 'throttle')).toBe(0.8);
    // removed: back to the file's value, not to what a live write left in the running effect
    setParamAny(p, 'size.size', 7);
    setLaneOverridesVfxLayer(l, 'a', { throttle: 0.4 });
    expect(val(l, 'a', 'size.size')).toBeCloseTo(0.004);
    expect(uniform(l, 'a', 'size', 'size')).toBeCloseTo(0.004);
    expect(val(l, 'a', 'life.min')).toBe(0.045);
    expect(statsVfxLayer(l)[0]!.throttle).toBe(0.4);
    setLaneOverridesVfxLayer(l, 'a', {});
    expect(statsVfxLayer(l)[0]!.throttle).toBe(0);
  });

  it('an override equal to the file value still replaces the live value', () => {
    const l = make(inst('a'));
    setParamAny(paramsVfxLayer(l, 'a'), 'size.size', 7);
    setLaneOverridesVfxLayer(l, 'a', { params: { size: { size: 0.004 } } });
    expect(val(l, 'a', 'size.size')).toBe(0.004);
    expect(uniform(l, 'a', 'size', 'size')).toBeCloseTo(0.004);
  });

  it('a timeline hold stays held and shown; release shows the new override', () => {
    const l = make(inst('a', { params: { size: { size: 2 } } }));
    const p = paramsVfxLayer(l, 'a');
    holdParam(p, 'size.size');
    writeHeldParam(p, 'size.size', 5);
    // the second one equals the file's value after a removal: same default, base still moves
    for (const [o, base] of [
      [{ params: { size: { size: 3 } } }, 3],
      [{}, 0.004],
      [{ params: { size: { size: 0.004 } } }, 0.004],
    ] as const) {
      const h = heldParam(p, 'size.size')!;
      h.base = 9;
      setLaneOverridesVfxLayer(l, 'a', o);
      expect(heldParam(p, 'size.size')).toBe(h);
      expect(h).toMatchObject({ base, liveWrites: 0 });
      expect(val(l, 'a', 'size.size')).toBe(5);
      expect(uniform(l, 'a', 'size', 'size')).toBe(5);
    }
    releaseParam(p, 'size.size');
    expect(uniform(l, 'a', 'size', 'size')).toBeCloseTo(0.004);
  });

  it('an effect file edit: the overridden lane keeps its value, the other takes the new one', async () => {
    const l = make(inst('a', { params: { size: { size: 2 } }, throttle: 0.5 }), inst('b'));
    for (const id of ['a', 'b']) await rebuildLaneVfxLayer(l, id, withSize(4));
    expect(uniform(l, 'a', 'size', 'size')).toBe(2);
    expect(uniform(l, 'b', 'size', 'size')).toBe(4);
    expect(statsVfxLayer(l).map((x) => x.throttle)).toEqual([0.5, 0]);
    // the override goes: the edited file's value
    setLaneOverridesVfxLayer(l, 'a', {});
    expect(uniform(l, 'a', 'size', 'size')).toBe(4);
  });

  it('a rebuild drops the override of a module that went, and says so', async () => {
    const l = make(inst('a', { params: { drag: { coefficient: 3 } } }));
    const withDrag: EffectDef = {
      ...POINT_CLOUD,
      update: [...POINT_CLOUD.update, { id: 'drag', module: 'Drag' }],
    };
    expect(droppedOverridesVfxLayer(l, 'a')).toHaveLength(1);
    const back = await rebuildLaneVfxLayer(l, 'a', withDrag);
    expect(back).not.toHaveProperty('dropped');
    expect(val(l, 'a', 'drag.coefficient')).toBe(3);
    expect(droppedOverridesVfxLayer(l, 'a')).toEqual([]);
    const gone = await rebuildLaneVfxLayer(l, 'a', POINT_CLOUD);
    expect(gone).toMatchObject({ status: 'applied', dropped: [{ id: 'drag.coefficient' }] });
  });

  it('a rebuild in flight swaps in with the overrides of that moment', async () => {
    const l = make(inst('a', { params: { size: { size: 2 } } }));
    const step = attach(l);
    const p = paramsVfxLayer(l, 'a');
    const building = rebuildLaneVfxLayer(l, 'a', {
      ...withSize(4),
      update: [{ id: 'drag', module: 'Drag' }, ...POINT_CLOUD.update],
    });
    setLaneOverridesVfxLayer(l, 'a', {
      params: { size: { size: 3 }, drag: { coefficient: 6 } },
      throttle: 0.5,
    });
    expect(await building).toMatchObject({ status: 'staged', kept: true });
    setParamAny(p, 'life.max', 0.9);
    step();
    const lane = l.lanes[0]!;
    expect(lane.gpu!.effect).toBe(lane.ctl.effect);
    expect(uniform(l, 'a', 'size', 'size')).toBe(3);
    expect(uniform(l, 'a', 'drag', 'coefficient')).toBe(6); // new module: fits only now
    expect(val(l, 'a', 'life.max')).toBe(0.9);
    expect(statsVfxLayer(l)[0]!.throttle).toBe(0.5);
    expect(droppedOverridesVfxLayer(l, 'a')).toEqual([]);
    // removed while the next one builds: the new file's value
    const next = rebuildLaneVfxLayer(l, 'a', withSize(5));
    setLaneOverridesVfxLayer(l, 'a', {});
    await next;
    step();
    expect(uniform(l, 'a', 'size', 'size')).toBe(5);
  });

  it('lane config overrides stay strict and may name codegen params, also across a rebuild', async () => {
    const config = (params: Record<string, Record<string, number | string>>) => ({
      ...DEFAULT_LANE_CONFIG,
      lanes: [{ effect: 'pointcloud', params }],
    });
    expect(() => createVfxLayer({ config: config({ nope: { x: 1 } }) })).toThrow(/no module/);
    const l = createVfxLayer({ config: config({ out: { blend: 'additive' }, size: { size: 2 } }) });
    await rebuildLaneVfxLayer(l, 'pointcloud', withSize(4));
    expect(l.lanes[0]!.ctl.effect.render.raw['blend']).toBe('additive');
    expect(uniform(l, 'pointcloud', 'size', 'size')).toBe(2);
  });
});

describe('setLaneModelVfxLayer: the lane follows its entity (VI3)', () => {
  const at = (x: number) => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, 0, 0, 1];
  const make = () => {
    const l = createVfxLayer({ instances: [{ id: 'a', def: POINT_CLOUD }] });
    setThrottleVfxLayer(l, 'a', 1);
    return l;
  };
  /** One host frame: the compute node, two views, the submit. */
  const frame = (l: ReturnType<typeof make>, dev: GPUDevice, steps: number) => {
    simulateVfxLayer(l, fakeEncoder().encoder, sim(dev, steps));
    for (const id of ['game', 'scene'])
      drawTransparentVfxLayer(
        l,
        fakeEncoder().encoder,
        {} as FrameTargets,
        {
          cameraBuffer: { id },
        } as never,
      );
    afterSubmitVfxLayer(l);
  };
  const last = () => {
    const { x, prevX } = modelWrites.at(-1)!;
    return [x, prevX];
  };

  it('a paused lane moves, its previous model advances once per frame, then nothing is written', () => {
    const l = make();
    const dev = fakeDevice();
    frame(l, dev, 1);
    setLaneModelVfxLayer(l, 'a', at(2));
    expect(last()).toEqual([2, 0]);
    modelWrites = [];
    frame(l, dev, 0);
    expect(modelWrites.map((w) => [w.x, w.prevX])).toEqual([[2, 2]]);
    modelWrites = [];
    setLaneModelVfxLayer(l, 'a', at(2));
    frame(l, dev, 0);
    expect(modelWrites).toEqual([]);
    expect(() => setLaneModelVfxLayer(l, 'nope', at(1))).toThrow('no VFX lane');
  });

  it('is kept by a rebuild and a GPU re-attach; the lane is not rebuilt by a move', async () => {
    const l = make();
    setLaneModelVfxLayer(l, 'a', at(3)); // before the GPU exists
    const dev = fakeDevice();
    frame(l, dev, 1);
    const gpu = l.lanes[0]!.gpu!;
    expect(last()).toEqual([3, 3]);
    setLaneModelVfxLayer(l, 'a', at(4));
    expect(l.lanes[0]!.gpu).toBe(gpu);
    frame(l, dev, 1);
    const def = { ...POINT_CLOUD, name: 'edited' };
    expect((await rebuildLaneVfxLayer(l, 'a', def)).status).toBe('staged');
    modelWrites = [];
    frame(l, dev, 1);
    const next = l.lanes[0]!.gpu!;
    expect(next).not.toBe(gpu);
    expect(modelWrites).toEqual([{ buffer: next.modelBuf, x: 4, prevX: 4 }]);
    modelWrites = [];
    frame(l, fakeDevice(), 1);
    expect(modelWrites.at(-1)).toEqual({ buffer: l.lanes[0]!.gpu!.modelBuf, x: 4, prevX: 4 });
  });
});
