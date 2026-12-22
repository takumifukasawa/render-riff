// The stage-1 draw side of the free particles (free-gpu.ts, render.ts) and the drawn count.
import { describe, expect, it } from 'vitest';
import { createFreeParticlesGpu, packFreeParticles } from './free-gpu';
import { freeRenderWgsl } from './render';
import { freeDrawCount } from './world';

describe('freeDrawCount', () => {
  it('is count x throttle^2, clamped, 0 for non-finite', () => {
    expect(freeDrawCount(1000, 0)).toBe(0);
    expect(freeDrawCount(1000, 1)).toBe(1000);
    expect(freeDrawCount(1000, 0.5)).toBe(250);
    expect(freeDrawCount(1000, 3)).toBe(1000);
    expect(freeDrawCount(1000, -1)).toBe(0);
    expect(freeDrawCount(1000, Number.NaN)).toBe(0);
  });
});

describe('FreeParticlesGpu (G2c: draws the lane buffer)', () => {
  it('binds the given lane buffer and allocates only the 128 B Params uniform', () => {
    const created: { size: number; label?: string }[] = [];
    const device = {
      createBuffer: (d: GPUBufferDescriptor) => {
        created.push({ size: d.size, ...(d.label ? { label: d.label } : {}) });
        return {};
      },
      createBindGroupLayout: () => ({}),
      createPipelineLayout: () => ({}),
      createBindGroup: () => ({}),
    } as unknown as GPUDevice;
    const particles = { size: 1000 * 80 } as GPUBuffer;
    const g = createFreeParticlesGpu(device, { count: 1000, particles, format: 'bgra8unorm' });
    expect(g.particles).toBe(particles);
    expect(created).toEqual([{ size: 128, label: 'params' }]);
  });

  it('packs 80 B VFX particles into 8 floats each (position + age, velocity + lifetime)', () => {
    const raw = new Float32Array(2 * 20).map((_, i) => i);
    expect([...packFreeParticles(raw, 2)]).toEqual([
      0, 1, 2, 3, 4, 5, 6, 7, 20, 21, 22, 23, 24, 25, 26, 27,
    ]);
  });
});

describe('free render WGSL', () => {
  it('the stage-1 view reads Params only and orbits the origin', () => {
    const w = freeRenderWgsl();
    expect(w).not.toContain('Camera');
    expect(w).toContain('params.time * 0.15');
    expect(w).toContain('fn vs(');
    expect(w).toContain('fn fs(');
  });
});
