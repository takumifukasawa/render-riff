import { describe, expect, it } from 'vitest';
import {
  fullMipCount,
  resolveTexture,
  scaleSize,
  TEXTURE_USAGE_BITS,
  validateDecl,
  createResourcePool,
  poolTexture,
  poolBuffer,
} from './resources';
import { fakeDevice } from './testing/fake-gpu';

const hd = { width: 1920, height: 1080 };

describe('sizing', () => {
  it('scales relative to the view and rounds, at least 1', () => {
    expect(scaleSize(hd, 0.5)).toEqual({ width: 960, height: 540 });
    expect(scaleSize(hd, 1 / 3)).toEqual({ width: 640, height: 360 });
    expect(scaleSize({ width: 3, height: 1 }, 0.1)).toEqual({ width: 1, height: 1 });
    expect(() => scaleSize(hd, 0)).toThrow();
  });

  it('resolves defaults: rgba16float, view size, 1 mip, render|sampled|copy-src', () => {
    const r = resolveTexture({ kind: 'texture', name: 's' }, hd);
    expect(r).toMatchObject({ format: 'rgba16float', width: 1920, height: 1080, mipLevelCount: 1 });
    expect(r.usage).toBe(
      TEXTURE_USAGE_BITS.render | TEXTURE_USAGE_BITS.sampled | TEXTURE_USAGE_BITS['copy-src'],
    );
  });

  it('full mips and clamped mip counts', () => {
    expect(fullMipCount(1920, 1080)).toBe(11);
    expect(fullMipCount(1, 1)).toBe(1);
    expect(resolveTexture({ kind: 'texture', name: 'b', mips: 'full' }, hd).mipLevelCount).toBe(11);
    expect(
      resolveTexture({ kind: 'texture', name: 'b', mips: 20, size: { width: 4, height: 4 } }, hd)
        .mipLevelCount,
    ).toBe(3);
    expect(
      resolveTexture({ kind: 'texture', name: 'h', size: { scale: 0.5 }, mips: 'full' }, hd),
    ).toMatchObject({ width: 960, height: 540, mipLevelCount: 10 });
  });

  it('validates declarations', () => {
    expect(() =>
      validateDecl({ kind: 'texture', name: 'g', scope: 'global', size: { scale: 1 } }),
    ).toThrow(/global texture needs an absolute size/);
    expect(() => validateDecl({ kind: 'texture', name: 'm', mips: 0 })).toThrow(/mips/);
    expect(() => validateDecl({ kind: 'buffer', name: 'b', size: 0, usage: [] })).toThrow(/size/);
  });
});

describe('ResourcePool', () => {
  it('allocates per view, reuses while unchanged, reallocates on size change', () => {
    const device = fakeDevice();
    const pool = createResourcePool(device);
    const d = { kind: 'texture' as const, name: 'scene' };
    const a = poolTexture(pool, d, 'game', hd);
    expect(poolTexture(pool, d, 'game', hd)).toBe(a);
    const s = poolTexture(pool, d, 'scene', { width: 960, height: 540 });
    expect(s).not.toBe(a);
    expect(pool.allocations).toBe(2);
    const b = poolTexture(pool, d, 'game', { width: 1280, height: 720 });
    expect(b.version).toBeGreaterThan(a.version);
    expect(b.width).toBe(1280);
    expect(device.log.calls).toContain('destroy game/scene');
    expect(pool.allocations).toBe(3);
  });

  it('shares global resources between views and never aliases two declarations', () => {
    const pool = createResourcePool(fakeDevice());
    const lut = {
      kind: 'texture' as const,
      name: 'lut',
      scope: 'global' as const,
      size: { width: 32, height: 32 },
    };
    expect(poolTexture(pool, lut, 'game', hd)).toBe(poolTexture(pool, lut, 'scene', hd));
    const x = poolTexture(pool, { kind: 'texture', name: 'x' }, 'game', hd);
    const y = poolTexture(pool, { kind: 'texture', name: 'y' }, 'game', hd);
    expect(x.texture).not.toBe(y.texture);
  });

  it('buffers reallocate on size change; mip views are cached and range checked', () => {
    const pool = createResourcePool(fakeDevice());
    const b1 = poolBuffer(
      pool,
      { kind: 'buffer', name: 'cam', size: 256, usage: ['uniform'] },
      'game',
    );
    expect(
      poolBuffer(pool, { kind: 'buffer', name: 'cam', size: 256, usage: ['uniform'] }, 'game'),
    ).toBe(b1);
    const b2 = poolBuffer(
      pool,
      { kind: 'buffer', name: 'cam', size: 512, usage: ['uniform'] },
      'game',
    );
    expect(b2).not.toBe(b1);
    const t = poolTexture(pool, { kind: 'texture', name: 'bloom', mips: 3 }, 'game', hd);
    expect(t.mip(1)).toBe(t.mip(1));
    expect(() => t.mip(3)).toThrow(/out of range/);
  });
});
