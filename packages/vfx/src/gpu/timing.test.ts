import { describe, expect, it, vi } from 'vitest';

vi.stubGlobal('GPUBufferUsage', { MAP_READ: 1, COPY_SRC: 4, COPY_DST: 8, QUERY_RESOLVE: 512 });
vi.stubGlobal('GPUMapMode', { READ: 1 });

import { LaneTimer, createLaneTimer, afterPassLaneTimer, afterSubmitLaneTimer, disposeLaneTimer } from './timing';

describe('LaneTimer dispose guard (F301-5)', () => {
  it('a map that resolves after dispose() does not touch the destroyed buffer', async () => {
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
    const t = createLaneTimer(dev, 'x');
    const enc = { resolveQuerySet() {}, copyBufferToBuffer() {} } as unknown as GPUCommandEncoder;
    afterPassLaneTimer(t, enc, true);
    afterSubmitLaneTimer(t);
    disposeLaneTimer(t);
    const unhandled = vi.fn();
    process.on('unhandledRejection', unhandled);
    resolveMap();
    await new Promise((r) => setTimeout(r, 5));
    process.off('unhandledRejection', unhandled);
    expect(read.getMappedRange).not.toHaveBeenCalled();
    expect(unhandled).not.toHaveBeenCalled();
  });
});

describe('LaneTimer averaging', () => {
  function setup(window?: number) {
    let ns = 0n;
    const read = {
      mapAsync: () => Promise.resolve(),
      getMappedRange: () => new BigInt64Array([0n, ns]).buffer,
      unmap() {},
      destroy() {},
    };
    const dev = {
      features: new Set(['timestamp-query']),
      createQuerySet: () => ({ destroy() {} }),
      createBuffer: (d: { usage: number }) => (d.usage & 1 ? read : { destroy() {} }),
    } as unknown as GPUDevice;
    const t = createLaneTimer(dev, 'x', window);
    const enc = { resolveQuerySet() {}, copyBufferToBuffer() {} } as unknown as GPUCommandEncoder;
    const frame = async (v: bigint, wantSample: boolean) => {
      ns = v;
      afterPassLaneTimer(t, enc, wantSample);
      afterSubmitLaneTimer(t);
      await new Promise((r) => setTimeout(r, 0));
    };
    return { t, frame };
  }

  it('reports the mean of the readings (sub-step) and keeps the latest raw one', async () => {
    const { t, frame } = setup(4);
    for (const v of [0n, 65000n, 0n, 0n]) await frame(v, false); // not throttled by the caller
    expect(t.ms).toBeCloseTo(0.065 / 4, 6);
    expect(t.msRaw).toBe(0);
  });

  it('window 1 is the raw per-frame path, gated by wantSample', async () => {
    const { t, frame } = setup(1);
    await frame(65000n, false);
    expect(t.ms).toBeNull();
    await frame(65000n, true);
    expect(t.ms).toBeCloseTo(0.065, 6);
    await frame(0n, true);
    expect(t.ms).toBe(0);
  });
});
