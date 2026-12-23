// VX3: the value table's probe on a lane (setLaneProbeVfxLayer), on a fake device that keeps what
// is written to buffers and resolves pipelines only when told to.
import { describe, expect, it, vi } from 'vitest';

vi.stubGlobal('GPUBufferUsage', {
  MAP_READ: 1,
  COPY_SRC: 4,
  COPY_DST: 8,
  UNIFORM: 64,
  STORAGE: 128,
  INDIRECT: 256,
  QUERY_RESOLVE: 512,
});
vi.stubGlobal('GPUTextureUsage', { TEXTURE_BINDING: 4, COPY_DST: 2 });
vi.stubGlobal('GPUMapMode', { READ: 1 });
vi.stubGlobal('GPUShaderStage', { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 });

import type { SimContext } from '@render-riff/gpu-pass';
import { POINT_CLOUD } from './effects/point-cloud';
import { TRAILS } from './effects/trails';
import { COUNTERS_BYTES, probeBytes } from './layout';
import type { EffectDef } from './schema';
import {
  afterSubmitVfxLayer,
  createVfxLayer,
  laneDefVfxLayer,
  laneProbeVfxLayer,
  laneRunningVfxLayer,
  rebuildLaneVfxLayer,
  rebuildStateVfxLayer,
  removeLaneVfxLayer,
  setLaneProbeVfxLayer,
  setThrottleVfxLayer,
  simulateVfxLayer,
} from './vfx-layer';

type Buf = { label: string; size: number; data: Uint32Array; destroyed: boolean };
const any = (): unknown => new Proxy(function () {}, { get: () => any(), apply: () => any() });

function fakeDevice() {
  const buffers: Buf[] = [];
  const held: (() => void)[] = [];
  const ctl = { buffers, hold: false, held, broken: false };
  const pipeline = (x: { label?: string }) =>
    new Promise((ok) => (ctl.hold ? held.push(() => ok(x)) : ok(x)));
  const d = {
    limits: { maxStorageBuffersPerShaderStage: 8 },
    features: new Set<string>(),
    createBuffer({ label, size }: { label: string; size: number }) {
      const b = {
        label,
        size,
        data: new Uint32Array(Math.ceil(size / 4)),
        destroyed: false,
        mapAsync: async () => {},
        getMappedRange: () => b.data.buffer,
        unmap() {},
        destroy: () => void (b.destroyed = true),
      };
      buffers.push(b);
      return b;
    },
    createShaderModule: () => ({
      getCompilationInfo: async () => ({
        messages: ctl.broken ? [{ type: 'error', lineNum: 7, linePos: 3, message: 'broken' }] : [],
      }),
    }),
    pushErrorScope() {},
    popErrorScope: async () => null,
    createComputePipelineAsync: pipeline,
    createRenderPipelineAsync: pipeline,
    queue: {
      onSubmittedWorkDone: () => Promise.resolve(),
      writeBuffer(b: Buf, o: number, data: ArrayBuffer | ArrayBufferView) {
        const buf = ArrayBuffer.isView(data) ? data.buffer : data;
        if (b.label.endsWith(' probe')) b.data.set(new Uint32Array(buf), o / 4);
      },
    },
  };
  const dev = new Proxy(d, { get: (t, k) => (k in t ? (t as never)[k] : any()) });
  return { dev: dev as unknown as GPUDevice, ctl };
}

const flush = () => new Promise((r) => setTimeout(r, 0));

function setup(def: EffectDef = POINT_CLOUD) {
  let gpu = fakeDevice();
  let copies = 0;
  const encoder = {
    beginComputePass: () => any(),
    copyBufferToBuffer(from: Buf, fo: number, to: Buf, o: number, n: number) {
      if (from.label?.endsWith(' probe')) copies++;
      to.data?.set(from.data.subarray(fo / 4, (fo + n) / 4), o / 4);
    },
    resolveQuerySet() {},
  } as unknown as GPUCommandEncoder;
  const l = createVfxLayer({ instances: [{ id: 'a', def }], log: { info() {}, warn() {} } });
  setThrottleVfxLayer(l, 'a', 1);
  const frame = async (steps = 1) => {
    simulateVfxLayer(l, encoder, {
      device: gpu.dev,
      cam: { hasCapture: false },
      cameraBuffer: {},
      capture: { hasRgb: false, hasDepth: false, frameId: null, version: 0 },
      time: 1,
      fixedDt: 1 / 60,
      steps,
      frameIndex: 0,
    } as unknown as SimContext);
    afterSubmitVfxLayer(l);
    await flush();
  };
  const probes = () => gpu.ctl.buffers.filter((b) => b.label.endsWith(' probe') && !b.destroyed);
  return {
    l,
    frame,
    probes,
    lane: () => l.lanes[0]!,
    status: () => laneProbeVfxLayer(l, 'a').status,
    copies: () => copies,
    ctl: () => gpu.ctl,
    newDevice: () => (gpu = fakeDevice()),
  };
}
const drag = (coefficient: number): EffectDef => ({
  ...POINT_CLOUD,
  update: [{ id: 'drag', module: 'Drag', params: { coefficient } }, ...POINT_CLOUD.update],
});

describe('setLaneProbeVfxLayer', () => {
  it('closed: no probe buffer, no copy, the counter stays 0', async () => {
    const t = setup();
    for (let i = 0; i < 3; i++) await t.frame();
    expect(t.status()).toBe('off');
    expect(t.probes()).toEqual([]);
    expect(t.copies()).toBe(0);
    expect(t.lane().gpu!.probeCopies).toBe(0);
    expect(t.lane().gpu!.countersRead.size).toBe(COUNTERS_BYTES);
  });

  it('open and close swap at a frame boundary with the pool; closing stops the copies', async () => {
    const t = setup();
    await t.frame();
    const old = t.lane().gpu!;
    setLaneProbeVfxLayer(t.l, 'a', true);
    expect(t.status()).toBe('preparing');
    await t.frame(); // starts the build
    expect(t.lane().gpu).toBe(old);
    await t.frame(); // swaps, steps, copies
    const on = t.lane().gpu!;
    expect(on).not.toBe(old);
    expect(on.particles).toBe(old.particles);
    expect(on.frame).toBe(3);
    expect(old.dead_).toBe(true);
    expect(t.probes().map((b) => b.size)).toEqual([probeBytes(0)]);
    expect(t.copies()).toBe(1);
    const r = laneProbeVfxLayer(t.l, 'a');
    expect(r).toMatchObject({ status: 'ok', frame: 2, stride: 1, columns: [] });
    expect(r.status === 'ok' && r.rows.every((x) => x.state === 'empty')).toBe(true);
    setLaneProbeVfxLayer(t.l, 'a', false);
    expect(t.status()).toBe('off');
    await t.frame();
    await t.frame();
    expect(t.lane().gpu!.particles).toBe(old.particles);
    expect(t.probes()).toEqual([]);
    expect(t.lane().gpu!.probeCopies).toBe(t.copies());
  });

  it('time stopped: the kernels swap in, nothing is copied', async () => {
    const t = setup();
    await t.frame();
    setLaneProbeVfxLayer(t.l, 'a', true);
    await t.frame(0);
    await t.frame(0);
    expect(t.status()).toBe('waiting');
    expect(t.copies()).toBe(0);
  });

  it('laneRunningVfxLayer: true while steps run, false once time stops; kept through the switch', async () => {
    const t = setup();
    expect(laneRunningVfxLayer(t.l, 'a')).toBe(false);
    await t.frame();
    expect(laneRunningVfxLayer(t.l, 'a')).toBe(true);
    const old = t.lane().gpu!;
    setLaneProbeVfxLayer(t.l, 'a', true);
    await t.frame(0);
    await t.frame(0); // the probe kernels swapped in without a step of their own
    expect(t.lane().gpu).not.toBe(old);
    expect(laneRunningVfxLayer(t.l, 'a')).toBe(true);
    t.lane().gpu!.ranAt -= 501;
    expect(laneRunningVfxLayer(t.l, 'a')).toBe(false);
    await t.frame();
    expect(laneRunningVfxLayer(t.l, 'a')).toBe(true);
  });

  it('opened while an edit builds: the edit goes in first (not stale), then the probe', async () => {
    const t = setup();
    await t.frame();
    t.ctl().hold = true;
    const edit = rebuildLaneVfxLayer(t.l, 'a', drag(2));
    await flush();
    setLaneProbeVfxLayer(t.l, 'a', true);
    await t.frame();
    t.ctl().hold = false;
    for (const f of t.ctl().held.splice(0)) f();
    expect(await edit).toMatchObject({ revision: 1, status: 'staged' });
    await t.frame(); // the edit swaps in; the probe build starts from it
    expect(rebuildStateVfxLayer(t.l, 'a').revision).toBe(1);
    await t.frame();
    expect(t.status()).toBe('ok');
    expect(laneDefVfxLayer(t.l, 'a').update[0]!.id).toBe('drag');
  });

  it('an edit while the probe builds supersedes it and brings the probe itself', async () => {
    const t = setup();
    await t.frame();
    t.ctl().hold = true;
    setLaneProbeVfxLayer(t.l, 'a', true);
    await t.frame();
    t.ctl().hold = false;
    const edit = rebuildLaneVfxLayer(t.l, 'a', drag(2));
    expect((await edit).status).toBe('staged');
    for (const f of t.ctl().held.splice(0)) f();
    await flush();
    await t.frame();
    expect(t.status()).toBe('ok');
    expect(laneDefVfxLayer(t.l, 'a').update[0]!.id).toBe('drag');
    expect(t.probes()).toHaveLength(1); // the superseded one is gone
  });

  it('a failed edit keeps its error through opening and closing; the open table keeps running', async () => {
    const t = setup();
    await t.frame();
    const fail = async () => {
      t.ctl().broken = true;
      expect((await rebuildLaneVfxLayer(t.l, 'a', drag(2))).status).toBe('failed');
      t.ctl().broken = false;
    };
    await fail();
    const error = rebuildStateVfxLayer(t.l, 'a').error;
    setLaneProbeVfxLayer(t.l, 'a', true);
    await t.frame();
    await t.frame();
    expect(t.status()).toBe('ok');
    expect(rebuildStateVfxLayer(t.l, 'a').error).toEqual(error);
    await fail();
    await t.frame();
    expect(t.status()).toBe('ok');
  });

  it('a probe build that fails is reported and not repeated every frame; the lane runs on', async () => {
    const t = setup();
    await t.frame();
    const old = t.lane().gpu!;
    t.ctl().broken = true;
    setLaneProbeVfxLayer(t.l, 'a', true);
    for (let i = 0; i < 4; i++) await t.frame();
    expect(laneProbeVfxLayer(t.l, 'a')).toMatchObject({ status: 'failed' });
    expect(t.lane().revision).toBe(1);
    expect(t.lane().gpu).toBe(old);
    expect(rebuildStateVfxLayer(t.l, 'a').error).toBeNull();
    t.ctl().broken = false;
    setLaneProbeVfxLayer(t.l, 'a', false);
    setLaneProbeVfxLayer(t.l, 'a', true);
    await t.frame();
    await t.frame();
    expect(t.status()).toBe('ok');
  });

  it('a new device builds the lane with the probe at once, rows from empty', async () => {
    const t = setup();
    await t.frame();
    setLaneProbeVfxLayer(t.l, 'a', true, { stride: 3 });
    await t.frame();
    await t.frame();
    const before = t.probes();
    t.newDevice();
    await t.frame();
    expect(before.every((b) => b.destroyed)).toBe(true);
    expect(t.probes()).toHaveLength(1);
    expect(laneProbeVfxLayer(t.l, 'a')).toMatchObject({ status: 'ok', frame: 0, stride: 3 });
  });

  it('removing the lane while open (or while the probe builds) leaves no buffer', async () => {
    for (const building of [false, true]) {
      const t = setup();
      await t.frame();
      t.ctl().hold = building;
      setLaneProbeVfxLayer(t.l, 'a', true);
      await t.frame();
      if (!building) await t.frame();
      removeLaneVfxLayer(t.l, 'a');
      for (const f of t.ctl().held.splice(0)) f();
      await t.frame();
      await flush();
      expect(t.ctl().buffers.filter((b) => !b.destroyed)).toEqual([]);
      expect(() => laneProbeVfxLayer(t.l, 'a')).toThrow(/no VFX lane/);
    }
  });

  it('an effect without a free storage buffer: the reason, no rebuild; an edit that frees one opens it', async () => {
    const both: EffectDef = {
      ...TRAILS,
      update: [{ id: 'splat', module: 'SplatDensity' }, ...TRAILS.update],
    };
    const t = setup(both);
    await t.frame();
    const old = t.lane().gpu;
    setLaneProbeVfxLayer(t.l, 'a', true);
    await t.frame();
    await t.frame();
    expect(laneProbeVfxLayer(t.l, 'a')).toMatchObject({
      status: 'unsupported',
      reason: expect.stringContaining('uses 8 of 8 storage buffers'),
    });
    expect(t.lane().gpu).toBe(old);
    expect(t.lane().revision).toBe(0);
    await rebuildLaneVfxLayer(t.l, 'a', TRAILS);
    await t.frame();
    expect(t.status()).toBe('ok');
  });

  it('the stride: from the alive count; opening again keeps it, a given one moves the rows without a rebuild', async () => {
    const t = setup();
    await t.frame();
    t.lane().gpu!.stats.alive = 640;
    setLaneProbeVfxLayer(t.l, 'a', true);
    await t.frame();
    await t.frame();
    const gpu = t.lane().gpu!;
    expect(gpu.probe!.stride).toBe(20);
    setLaneProbeVfxLayer(t.l, 'a', true);
    await t.frame();
    expect(gpu.probe!.stride).toBe(20);
    setLaneProbeVfxLayer(t.l, 'a', true, { stride: 7 });
    await t.frame();
    expect(t.lane().gpu).toBe(gpu);
    expect(t.probes()[0]!.data[0]).toBe(7);
    expect(t.status()).toBe('waiting'); // no copy of the new slots yet
    // a smaller pool: every row stays inside it
    setLaneProbeVfxLayer(t.l, 'a', true, { stride: 1000 });
    await rebuildLaneVfxLayer(t.l, 'a', { ...POINT_CLOUD, capacity: 64 });
    await t.frame();
    expect(t.lane().gpu!.probe!.stride).toBe(2);
  });
});
