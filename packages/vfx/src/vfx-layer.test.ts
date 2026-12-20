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
} from './vfx-layer';
import { DEFAULT_LANE_CONFIG, frameLaneController } from './lanes';
import { LANE_FLAG, LANE_UNIFORM_BYTES } from './layout';

const any = (): unknown => new Proxy(function () {}, { get: () => any(), apply: () => any() });

/** Lane uniform `flags` (u32 7) of every staged lane uniform write, in order. */
let laneFlags: number[] = [];
function fakeDevice() {
  const d = {
    limits: {},
    features: new Set<string>(),
    createBuffer: () => ({ destroy() {} }),
    queue: {
      writeBuffer(_b: unknown, _o: number, data: ArrayBuffer | ArrayBufferView) {
        const buf = ArrayBuffer.isView(data) ? data.buffer : data;
        if (buf.byteLength === LANE_UNIFORM_BYTES) laneFlags.push(new Uint32Array(buf)[7]!);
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
      // each step copies its staged uniforms (lane + update params) into place first
      // (plus the throttled counter readback copies)
      expect(c.copies).toBeGreaterThanOrEqual(steps * lanes * 2);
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
