// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { CapturedFrame, CaptureSource } from '../capture-source';

const gpu = vi.hoisted(() => ({ created: 0, destroyed: 0, draws: 0 }));
vi.mock('./depth-gpu', () => ({
  createDepthGpu: () => {
    gpu.created++;
    return { submits: 0 };
  },
  drawDepthGpu: (self: { submits: number }) => {
    self.submits++;
    gpu.draws++;
  },
  destroyDepthGpu: () => {
    gpu.destroyed++;
  },
}));
vi.mock('./jpeg', () => ({
  DEFAULT_DECODER: 'bitmap',
  decodeJpeg: async () => ({ source: {}, width: 4, height: 3, close() {} }),
}));

import {
  type Panels,
  createCaptureDebugView,
  showCaptureDebugView,
  skippedCaptureDebugView,
  hideCaptureDebugView,
  hasGpuResourcesCaptureDebugView,
  setRangeCaptureDebugView,
} from './debug-view';

function fakeSource() {
  const cbs = new Set<(f: CapturedFrame) => void>();
  const source: CaptureSource = {
    kind: 'live',
    onFrame: (cb) => (cbs.add(cb), () => cbs.delete(cb)),
    onControl: () => () => {},
    stats: () => ({ framesDecoded: 0, decodeErrors: 0 }),
    close() {},
  };
  const frame = (id: number): CapturedFrame => ({
    meta: {
      formatVersion: 1,
      frameId: id,
      timestamps: { arkit: 1, sentAt: 11_000, clockBase: { arkit: 'a', sentAt: 'b' } },
      intrinsics: { fx: 1, fy: 1, cx: 1, cy: 1, referenceWidth: 4, referenceHeight: 3 },
      cameraToWorld: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
      conventions: {} as never,
      trackingState: 'normal',
      sections: [],
    },
    sections: [
      {
        name: 'rgb',
        format: 'jpeg',
        width: 4,
        height: 3,
        rowStride: 0,
        offset: 0,
        length: 1,
        data: new Uint8Array(1),
      },
      {
        name: 'depth',
        format: 'f32',
        width: 2,
        height: 2,
        rowStride: 8,
        offset: 0,
        length: 16,
        data: new Uint8Array(16),
      },
    ],
    source: 'live',
    receivedAt: 10_040,
    clockOffsetMs: 1000,
  });
  return {
    source,
    emit: (id: number, orientation?: 'portrait') =>
      cbs.forEach((cb) => {
        const f = frame(id);
        if (orientation) f.meta.orientation = orientation;
        cb(f);
      }),
    count: () => cbs.size,
  };
}

// jsdom has no canvas backend; the controller tolerates a null context.
HTMLCanvasElement.prototype.getContext = (() => null) as never;

const panels = (): Panels => {
  const c = () => document.createElement('canvas');
  return { rgb: c(), overlay: c(), depth: c(), confidence: c(), mask: c(), pose: c() };
};

describe('CaptureDebugView hidden / shown', () => {
  beforeEach(() => {
    gpu.created = gpu.destroyed = gpu.draws = 0;
  });

  it('does no GPU work and holds no subscription while hidden', async () => {
    const { source, emit, count } = fakeSource();
    const raf: (() => void)[] = [];
    const view = createCaptureDebugView({
      source,
      panels: panels(),
      getDevice: () => ({}) as GPUDevice,
      onStats: () => {},
      requestFrame: (cb) => raf.push(cb),
      cancelFrame: () => {},
    });
    expect(count()).toBe(0);
    emit(1);
    expect(raf.length).toBe(0);
    expect(gpu.created).toBe(0);

    showCaptureDebugView(view);
    expect(count()).toBe(1);
    emit(2);
    emit(3);
    raf.splice(0).forEach((f) => f());
    await new Promise((r) => setTimeout(r, 0));
    expect(gpu.created).toBe(1);
    expect(gpu.draws).toBe(1); // newest frame only
    expect(skippedCaptureDebugView(view)).toBe(1);

    hideCaptureDebugView(view);
    expect(count()).toBe(0);
    expect(gpu.destroyed).toBe(1);
    expect(hasGpuResourcesCaptureDebugView(view)).toBe(false);
    const drawsAtHide = gpu.draws;
    emit(4);
    setRangeCaptureDebugView(view, 1, 2);
    raf.splice(0).forEach((f) => f());
    await new Promise((r) => setTimeout(r, 0));
    expect(gpu.draws).toBe(drawsAtHide);
    expect(gpu.created).toBe(1);
  });

  it('reports latency with the clock offset', async () => {
    const { source, emit } = fakeSource();
    const raf: (() => void)[] = [];
    const stats: number[] = [];
    const view = createCaptureDebugView({
      source,
      panels: panels(),
      getDevice: () => ({}) as GPUDevice,
      onStats: (s) => stats.push(s.latencyMs ?? NaN),
      requestFrame: (cb) => raf.push(cb),
      cancelFrame: () => {},
    });
    showCaptureDebugView(view);
    emit(1);
    raf.splice(0).forEach((f) => f());
    await new Promise((r) => setTimeout(r, 0));
    expect(stats).toEqual([40]);
  });

  it('does not touch the GPU for out-of-bounds section dims', async () => {
    const { source, emit } = fakeSource();
    const bad = vi.fn();
    const raf: (() => void)[] = [];
    const view = createCaptureDebugView({
      source: {
        ...source,
        onFrame: (cb) =>
          source.onFrame((f) => {
            cb({
              ...f,
              sections: f.sections.map((x) =>
                x.name === 'depth' ? { ...x, width: 0, height: 4294967296 } : x,
              ),
            });
            bad();
          }),
      },
      panels: panels(),
      getDevice: () => ({}) as GPUDevice,
      onStats: () => {},
      requestFrame: (cb) => raf.push(cb),
      cancelFrame: () => {},
    });
    showCaptureDebugView(view);
    emit(1);
    raf.splice(0).forEach((f) => f());
    await new Promise((r) => setTimeout(r, 0));
    expect(bad).toHaveBeenCalled();
    expect(gpu.draws).toBe(0);
    expect(gpu.created).toBe(0);
  });
});

describe('CaptureDebugView orientation', () => {
  it('sizes the panels to the upright image (portrait swaps width and height)', async () => {
    const { source, emit } = fakeSource();
    const raf: (() => void)[] = [];
    const p = panels();
    const view = createCaptureDebugView({
      source,
      panels: p,
      getDevice: () => ({}) as GPUDevice,
      onStats: () => {},
      requestFrame: (cb) => raf.push(cb),
      cancelFrame: () => {},
    });
    showCaptureDebugView(view);
    emit(1);
    raf.splice(0).forEach((f) => f());
    await new Promise((r) => setTimeout(r, 0));
    expect([p.rgb.width, p.rgb.height, p.depth.width, p.depth.height]).toEqual([4, 3, 2, 2]);
    emit(2, 'portrait');
    raf.splice(0).forEach((f) => f());
    await new Promise((r) => setTimeout(r, 0));
    expect([p.rgb.width, p.rgb.height]).toEqual([3, 4]);
  });
});
