import { type SimContext, createSharedResourceRegistry } from '@render-riff/gpu-pass';
import { describe, expect, it, vi } from 'vitest';

vi.stubGlobal('GPUBufferUsage', {
  MAP_READ: 1,
  COPY_SRC: 4,
  COPY_DST: 8,
  UNIFORM: 64,
  STORAGE: 128,
  QUERY_RESOLVE: 512,
});

import {
  FieldPass,
  simulateFieldPass,
  releaseUpdateFieldPass,
  updateSentFieldPass,
  createFieldPass,
  gridFieldPass,
  statsFieldPass,
  recenterFieldPass,
  applyUpdateFieldPass,
  afterSubmitFieldPass,
  destroyFieldPass,
} from './field-pass';
import {
  depthSplatAdd,
  FIELD_DEPTH_SPLAT_BUDGET,
  FIELD_MAX_ADD,
  FIELD_MAX_FIXED,
  guardedAdd,
} from './fixed-point';
import { FIELD_MAX_CELLS, fitGrid } from './grid';
import {
  createPassTimers,
  beginFramePassTimers,
  writesPassTimers,
  endFramePassTimers,
  afterSubmitPassTimers,
  disposePassTimers,
} from './timer';
import { setParam, paramValues } from '@render-riff/params';

function fakeDevice() {
  const buffers: { size: number; destroyed: boolean; destroy(): void }[] = [];
  const device = {
    features: new Set<string>(),
    createBuffer: (d: { size: number }) => {
      const b = {
        size: d.size,
        destroyed: false,
        destroy() {
          b.destroyed = true;
        },
      };
      buffers.push(b);
      return b;
    },
    createBindGroupLayout: () => ({}),
    createPipelineLayout: () => ({}),
    createShaderModule: () => ({ getCompilationInfo: async () => ({ messages: [] }) }),
    createComputePipeline: () => ({}),
    createComputePipelineAsync: async () => ({ id: 'live' }),
    createBindGroup: () => ({}),
    pushErrorScope: () => {},
    popErrorScope: async () => null,
    queue: { writeBuffer() {} },
  };
  return { device: device as unknown as GPUDevice, buffers };
}

/** Records what the compute node encodes. */
function fakeEncoder() {
  const log: string[] = [];
  const encoder = {
    clearBuffer: () => log.push('clear'),
    copyBufferToBuffer: () => log.push('copy'),
    beginComputePass: (d: { label?: string }) => {
      log.push(`pass:${d.label}`);
      return {
        setPipeline() {},
        setBindGroup() {},
        dispatchWorkgroups() {},
        end() {},
      };
    },
    writeTimestamp() {},
    resolveQuerySet() {},
  };
  return { encoder: encoder as unknown as GPUCommandEncoder, log };
}

/** A frame with no simulated time (steps 0) unless asked: the per-frame uploads still run. */
function ctx(
  device: GPUDevice,
  steps = 0,
): { device: GPUDevice; sim: SimContext; enc: ReturnType<typeof fakeEncoder> } {
  return {
    device,
    enc: fakeEncoder(),
    sim: {
      device,
      cam: { hasCapture: false },
      cameraBuffer: {} as GPUBuffer,
      capture: { hasDepth: false, frameId: null, version: 0 } as unknown as SimContext['capture'],
      time: 0,
      fixedDt: 1 / 120,
      steps,
      frameIndex: 0,
    },
  };
}

function simulate(pass: FieldPass, device: GPUDevice, steps = 0) {
  const c = ctx(device, steps);
  simulateFieldPass(pass, c.enc.encoder, c.sim);
  return c.enc.log;
}

const quiet = { info() {}, warn() {} };

describe('field compute node (T406)', () => {
  it('records exactly one update pass per fixed step due, none for a frame without a step', () => {
    for (const steps of [0, 1, 2, 3]) {
      const { device } = fakeDevice();
      const pass = createFieldPass({ shared: createSharedResourceRegistry(), log: quiet });
      const log = simulate(pass, device, steps);
      expect(log.filter((l) => l === 'pass:field update')).toHaveLength(steps);
      // each step also copies its params slot and the scratch back into the density
      expect(log.filter((l) => l === 'copy')).toHaveLength(steps * 2);
    }
  });
});

describe('field grid robustness (F301-1)', () => {
  it('fitGrid enlarges the cell instead of exceeding FIELD_MAX_CELLS', () => {
    const { grid, clamped } = fitGrid({ size: [16, 16, 16], cell: 0.02, center: [0, 0, 0] });
    expect(clamped).toBe(true);
    expect(grid.cells).toBeLessThanOrEqual(FIELD_MAX_CELLS);
    expect(grid.cell).toBeGreaterThan(0.02);
    expect(fitGrid({ size: [4, 2.5, 4], cell: 0.125, center: [0, 0, 0] }).clamped).toBe(false);
    expect(() => fitGrid({ size: [4, 4, 4], cell: Number.NaN, center: [0, 0, 0] })).toThrow();
  });

  it('the declared param ranges alone can never exceed the cap', () => {
    const p = createFieldPass({ shared: createSharedResourceRegistry(), log: quiet });
    setParam(p.params, 'size', [1e9, 1e9, 1e9] as never);
    setParam(p.params, 'cell', 1e-9);
    const v = paramValues(p.params);
    const dims = (v.size as unknown as number[]).map((s) => Math.ceil(s / v.cell));
    expect(dims[0]! * dims[1]! * dims[2]!).toBeLessThanOrEqual(FIELD_MAX_CELLS);
  });

  it('prepare() with oversized params keeps working: no throw, cells <= cap, error reported', () => {
    const { device } = fakeDevice();
    const errors: (string | null)[] = [];
    const pass = createFieldPass({
      shared: createSharedResourceRegistry(),
      log: quiet,
      onError: (m) => errors.push(m),
    });
    simulate(pass, device);
    // bypass the declared range (a host hook or a stale saved value)
    Object.assign(pass.params.vals, {
      enabled: true,
      size: [16, 16, 16],
      cell: 0.02,
      decay: 4,
      diffusion: 6,
      recenterDistance: 2,
      'depth.enabled': true,
      'depth.weight': 0.02,
      'depth.gridCols': 160,
      'depth.gridRows': 120,
      'depth.minConfidence': 1,
      'depth.includeHuman': true,
      'depth.includeNonHuman': true,
    });
    (pass as unknown as { regridPending: boolean }).regridPending = true;
    expect(() => simulate(pass, device)).not.toThrow();
    expect(gridFieldPass(pass).cells).toBeLessThanOrEqual(FIELD_MAX_CELLS);
    expect(statsFieldPass(pass).error).toMatch(/too large/);
    expect(errors.at(-1)).toMatch(/too large/);
    expect(() => simulate(pass, device)).not.toThrow();
  });

  it('an invalid grid (NaN cell) keeps the last valid grid and reports, every frame', () => {
    const { device } = fakeDevice();
    const pass = createFieldPass({ shared: createSharedResourceRegistry(), log: quiet });
    simulate(pass, device);
    const before = gridFieldPass(pass);
    Object.assign(pass.params.vals, {
      enabled: true,
      size: [4, 2.5, 4],
      cell: Number.NaN,
      decay: 4,
      diffusion: 6,
      recenterDistance: 2,
      'depth.enabled': false,
      'depth.weight': 0.02,
      'depth.gridCols': 1,
      'depth.gridRows': 1,
      'depth.minConfidence': 1,
      'depth.includeHuman': true,
      'depth.includeNonHuman': true,
    });
    (pass as unknown as { regridPending: boolean }).regridPending = true;
    expect(() => simulate(pass, device)).not.toThrow();
    expect(gridFieldPass(pass).dims).toEqual(before.dims);
    expect(gridFieldPass(pass).cell).toBe(before.cell);
    expect(statsFieldPass(pass).error).toMatch(/keeping the last one/);
    recenterFieldPass(pass, [1, 1, 1]);
    expect(gridFieldPass(pass).center).toEqual([1, 1, 1]);
    expect(gridFieldPass(pass).dims).toEqual(before.dims);
  });
});

describe('FieldPass revision slot across re-attach (F301-2)', () => {
  it('fieldUpdate edits after destroy() + re-attach are applied, not stale', async () => {
    const { device } = fakeDevice();
    let nextRev = 0;
    const targets: { applyCompute(w: string, r: number): Promise<{ status: string }> }[] = [];
    const pass = createFieldPass({
      shared: createSharedResourceRegistry(),
      log: quiet,
      liveUpdate: (target) => {
        nextRev = 0; // a fresh apply controller restarts at revision 1
        targets.push(target);
        return {
          apply: async () => {
            const r = ++nextRev;
            const res = await target.applyCompute('// wgsl', r);
            return { revision: r, status: res.status };
          },
        };
      },
    });
    simulate(pass, device);
    for (let i = 0; i < 3; i++) {
      const p = applyUpdateFieldPass(pass, 'x');
      await new Promise((r) => setTimeout(r, 0));
      simulate(pass, device); // swap
      afterSubmitFieldPass(pass);
      expect((await p)?.status).toBe('applied');
    }
    destroyFieldPass(pass);
    simulate(pass, device); // re-attach: new controller, revision 1 again
    await new Promise((r) => setTimeout(r, 0));
    const p = applyUpdateFieldPass(pass, 'y');
    await new Promise((r) => setTimeout(r, 0));
    simulate(pass, device);
    afterSubmitFieldPass(pass);
    expect((await p)?.status).toBe('applied');
  });
});

describe('an apply while the grid is reallocated (RA1)', () => {
  const setup = () => {
    const { device } = fakeDevice();
    let built!: () => void;
    const wait = new Promise<void>((r) => (built = r));
    Object.assign(device, {
      createComputePipelineAsync: async () => {
        await wait;
        return { id: 'live' };
      },
    });
    const pass = createFieldPass({
      shared: createSharedResourceRegistry(),
      log: quiet,
      holdUpdate: true,
      liveUpdate: (target) => ({
        apply: async () => ({
          revision: 1,
          status: (await target.applyCompute('// wgsl', 1)).status,
        }),
      }),
    });
    simulate(pass, device);
    return { device, pass, built };
  };
  const tick = () => new Promise((r) => setTimeout(r, 0));

  it('goes live on the new grid', async () => {
    const { device, pass, built } = setup();
    const done = applyUpdateFieldPass(pass, 'x');
    const cells = gridFieldPass(pass).cells;
    setParam(pass.params, 'cell', 0.25);
    simulate(pass, device);
    expect(gridFieldPass(pass).cells).not.toBe(cells);
    built();
    await tick();
    simulate(pass, device);
    afterSubmitFieldPass(pass);
    expect((await done)?.status).toBe('applied');
  });

  it('is still disposed when the pass was released meanwhile, also after it attached again', async () => {
    const { device, pass, built } = setup();
    const done = applyUpdateFieldPass(pass, 'x');
    destroyFieldPass(pass);
    simulate(pass, device);
    built();
    expect((await done)?.status).toBe('disposed');
  });
});

describe('fixed-point headroom (F301-6)', () => {
  it('depth splat add shrinks so 1M samples in one cell cannot wrap', () => {
    const samples = 1024 * 1024;
    const add = depthSplatAdd(16, samples);
    expect(add).toBeLessThan(FIELD_MAX_ADD);
    expect(add * samples).toBeLessThanOrEqual(FIELD_DEPTH_SPLAT_BUDGET);
    // worst case: a saturated cell (<= 2^31 after the update clamp) takes every sample's add
    expect(FIELD_MAX_FIXED + add * samples).toBeLessThan(2 ** 32);
    // the default grid keeps its full resolution
    expect(depthSplatAdd(0.02, 160 * 120)).toBe(5);
    expect(depthSplatAdd(16, 160 * 120)).toBe(FIELD_MAX_ADD);
  });

  it('guardedAdd saturates on the value the add saw', () => {
    expect(guardedAdd(100, 5)).toBe(105);
    expect(guardedAdd(FIELD_MAX_FIXED, 5)).toBe(FIELD_MAX_FIXED + 5);
    expect(guardedAdd(FIELD_MAX_FIXED + 5, 5)).toBe(FIELD_MAX_FIXED + 5);
  });

  it('the depth kernel and the SplatDensity block use the atomicAdd result', async () => {
    const { DEPTH_SPLAT_WGSL } = await import('./shaders');
    expect(DEPTH_SPLAT_WGSL).toMatch(/let old = atomicAdd/);
    expect(DEPTH_SPLAT_WGSL).not.toMatch(/atomicLoad\(&density/);
  });
});

describe('PassTimers dispose guard (F301-5)', () => {
  it('a map that resolves after dispose() does not touch the destroyed buffer', async () => {
    vi.stubGlobal('GPUMapMode', { READ: 1 });
    let resolveMap!: () => void;
    const read = {
      mapAsync: () => new Promise<void>((r) => (resolveMap = r)),
      getMappedRange: vi.fn(() => {
        throw new Error('destroyed');
      }),
      unmap: vi.fn(),
      destroy: vi.fn(),
    };
    const dev = {
      features: new Set(['timestamp-query']),
      createQuerySet: () => ({ destroy() {} }),
      createBuffer: (d: { usage: number }) => (d.usage & 1 ? read : { destroy() {} }),
    } as unknown as GPUDevice;
    const t = createPassTimers(dev, ['a'], 'x');
    const enc = { resolveQuerySet() {}, copyBufferToBuffer() {} } as unknown as GPUCommandEncoder;
    beginFramePassTimers(t, 1000);
    writesPassTimers(t, 'a');
    endFramePassTimers(t, enc);
    afterSubmitPassTimers(t);
    disposePassTimers(t);
    const unhandled = vi.fn();
    process.on('unhandledRejection', unhandled);
    resolveMap();
    await new Promise((r) => setTimeout(r, 5));
    process.off('unhandledRejection', unhandled);
    expect(read.getMappedRange).not.toHaveBeenCalled();
    expect(unhandled).not.toHaveBeenCalled();
  });
});

describe('RX1 updateSentFieldPass', () => {
  it('is false until the first frame hands fieldUpdate to the compiler, and again after destroy', () => {
    const { device } = fakeDevice();
    const apply = vi.fn(async () => ({ revision: 1, status: 'compile-failed' }));
    const shared = createSharedResourceRegistry();
    const pass = createFieldPass({ shared, log: quiet, liveUpdate: () => ({ apply }) });
    expect(updateSentFieldPass(pass)).toBe(false);
    simulate(pass, device);
    expect(apply).toHaveBeenCalledTimes(1);
    expect(updateSentFieldPass(pass)).toBe(true);
    destroyFieldPass(pass);
    expect(updateSentFieldPass(pass)).toBe(false);
  });
  it('is true without a compiler', () => {
    const pass = createFieldPass({ shared: createSharedResourceRegistry(), log: quiet });
    expect(updateSentFieldPass(pass)).toBe(true);
  });

  it('holdUpdate: the default is never compiled when the saved text comes; released without one, it is', () => {
    const { device } = fakeDevice();
    const setupHeld = () => {
      const apply = vi.fn<(glsl: string) => Promise<{ revision: number; status: string }>>(
        async () => ({
          revision: 1,
          status: 'compile-failed',
        }),
      );
      const shared = createSharedResourceRegistry();
      const o = { shared, log: quiet, liveUpdate: () => ({ apply }), holdUpdate: true };
      return { apply, pass: createFieldPass(o) };
    };
    const a = setupHeld();
    simulate(a.pass, device);
    expect(a.apply).not.toHaveBeenCalled();
    expect(updateSentFieldPass(a.pass)).toBe(false);
    void applyUpdateFieldPass(a.pass, '// saved');
    releaseUpdateFieldPass(a.pass);
    expect(a.apply.mock.calls).toEqual([['// saved']]);
    expect(updateSentFieldPass(a.pass)).toBe(true);

    const b = setupHeld();
    simulate(b.pass, device);
    releaseUpdateFieldPass(b.pass);
    expect(b.apply).toHaveBeenCalledTimes(1);

    const c = setupHeld(); // the text is known before the first frame
    void applyUpdateFieldPass(c.pass, '// saved');
    simulate(c.pass, device);
    expect(c.apply.mock.calls).toEqual([['// saved']]);
  });
});
