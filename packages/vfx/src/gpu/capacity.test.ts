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

import { maxLaneCapacity, createLaneGpu, capacityLaneGpu, getStatsLaneGpu } from './lane-gpu';
import { POINT_CLOUD } from '../effects/point-cloud';
import { resolveEffect } from '../schema';
import { VFX_PARTICLE_BYTES } from '../layout';

function device(limits: Partial<GPUSupportedLimits>) {
  const sizes: Record<string, number> = {};
  const any = (): unknown => new Proxy(function () {}, { get: () => any(), apply: () => any() });
  const d = {
    limits,
    features: new Set<string>(),
    createBuffer: (x: { label: string; size: number }) => {
      sizes[x.label] = x.size;
      return { destroy() {} };
    },
    queue: { writeBuffer() {} },
  };
  const dev = new Proxy(d, { get: (t, k) => (k in t ? (t as never)[k] : any()) });
  return { dev: dev as unknown as GPUDevice, sizes };
}

describe('VFX lane capacity vs device limits (F301-7)', () => {
  it('maxLaneCapacity follows the smaller of the storage binding and buffer limits', () => {
    expect(
      maxLaneCapacity({
        limits: { maxStorageBufferBindingSize: 128 * 2 ** 20, maxBufferSize: 256 * 2 ** 20 },
      } as GPUDevice),
    ).toBe(Math.floor((128 * 2 ** 20) / VFX_PARTICLE_BYTES));
  });

  it('a capacity above the limit is clamped and reported, not silently oversized', () => {
    const effect = resolveEffect({
      ...POINT_CLOUD,
      capacity: 4_000_000,
    });
    const { dev, sizes } = device({
      maxStorageBufferBindingSize: 128 * 2 ** 20,
      maxBufferSize: 256 * 2 ** 20,
    });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const gpu = createLaneGpu(dev, effect);
    expect(capacityLaneGpu(gpu)).toBe(1_677_721);
    expect(sizes['vfx:pointcloud particles']).toBeLessThanOrEqual(128 * 2 ** 20);
    expect(getStatsLaneGpu(gpu).error).toMatch(/clamped to 1677721/);
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  it('a capacity within the limit is untouched', () => {
    const { dev } = device({ maxStorageBufferBindingSize: 128 * 2 ** 20 });
    const gpu = createLaneGpu(dev, resolveEffect(POINT_CLOUD));
    expect(capacityLaneGpu(gpu)).toBe(POINT_CLOUD.capacity);
    expect(getStatsLaneGpu(gpu).error).toBeNull();
  });
});
