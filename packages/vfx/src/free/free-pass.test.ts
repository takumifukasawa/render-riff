import { describe, expect, it, vi } from 'vitest';
import type { FrameContext, FrameTargets } from '@render-riff/gpu-pass';
import { FreeParticlesGpu } from './free-gpu';
import { FREE_PARTICLES_LANE_ID, freeDrawCount, FreeParticlesPass } from './free-pass';
import { freeRenderWgsl } from './render';

function fakeDevice() {
  const created: { size: number; label?: string }[] = [];
  const device = {
    queue: { writeBuffer: vi.fn(), submit: vi.fn() },
    createBuffer: vi.fn((d: GPUBufferDescriptor) => {
      created.push({ size: d.size, ...(d.label ? { label: d.label } : {}) });
      return { size: d.size, destroy: vi.fn() };
    }),
    createBindGroupLayout: vi.fn(() => ({})),
    createPipelineLayout: vi.fn(() => ({})),
    createBindGroup: vi.fn(() => ({})),
    createShaderModule: vi.fn((d: GPUShaderModuleDescriptor) => ({ code: d.code })),
    createRenderPipeline: vi.fn(() => ({ kind: 'render' })),
  };
  return { device: device as unknown as GPUDevice, raw: device, created };
}

const targets = { colorFormat: 'bgra8unorm', depthFormat: 'depth32float' } as FrameTargets;

function passEncoder() {
  const draws: number[] = [];
  const pass = {
    setPipeline: vi.fn(),
    setBindGroup: vi.fn(),
    draw: (n: number) => draws.push(n),
    end: vi.fn(),
  };
  const encoder = { beginRenderPass: vi.fn(() => pass) } as unknown as GPUCommandEncoder;
  return { encoder, draws, pass };
}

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

describe('FreeParticlesGpu', () => {
  it('allocates 32 B x count + the 112 B Params uniform and seeds the buffer', () => {
    const f = fakeDevice();
    const g = new FreeParticlesGpu(f.device, { count: 1000, format: 'bgra8unorm' });
    expect(f.created.map((c) => c.size)).toEqual([32_000, 112]);
    expect(f.raw.queue.writeBuffer).toHaveBeenCalledTimes(1);
    expect(g.count).toBe(1000);
  });
});

describe('FreeParticlesPass (stage-3 draw of the host-owned lane)', () => {
  const ctxFor = (device: GPUDevice) =>
    ({ device, cameraBuffer: { id: 'cam' } as unknown as GPUBuffer }) as FrameContext;

  it('is a transparent-slot pass whose params are the lane `vfx.free-particles`', () => {
    const pass = new FreeParticlesPass({ source: () => null });
    expect(pass.slot).toBe('transparent');
    expect(pass.params.schema.id).toBe(`vfx.${FREE_PARTICLES_LANE_ID}`);
    expect(pass.params.get('throttle')).toBe(0);
  });

  it('draws nothing while off or without a host, the throttled count otherwise', () => {
    const f = fakeDevice();
    const g = new FreeParticlesGpu(f.device, { count: 1000, format: 'bgra8unorm' });
    let host: FreeParticlesGpu | null = null;
    const pass = new FreeParticlesPass({ source: () => host });
    const e = passEncoder();
    pass.encode(e.encoder, targets, ctxFor(f.device));
    host = g;
    pass.encode(e.encoder, targets, ctxFor(f.device)); // throttle 0
    expect(e.draws).toEqual([]);
    expect(e.encoder.beginRenderPass).not.toHaveBeenCalled();

    pass.params.setAny('throttle', 0.5);
    pass.encode(e.encoder, targets, ctxFor(f.device));
    expect(e.draws).toEqual([250]);
    expect(pass.drawn()).toBe(250);
    // The pipeline is created once per format pair and reused.
    pass.encode(e.encoder, targets, ctxFor(f.device));
    expect(f.raw.createRenderPipeline).toHaveBeenCalledTimes(1);
  });

  it('ignores a host on another device', () => {
    const f = fakeDevice();
    const other = fakeDevice();
    const g = new FreeParticlesGpu(f.device, { count: 10, format: 'bgra8unorm' });
    const pass = new FreeParticlesPass({ source: () => g, initialThrottle: 1 });
    const e = passEncoder();
    pass.encode(e.encoder, targets, ctxFor(other.device));
    expect(e.draws).toEqual([]);
  });
});

describe('free render WGSL', () => {
  it('orbit reads Params only; camera adds the shared Camera block at binding 2', () => {
    const orbit = freeRenderWgsl('orbit');
    const camera = freeRenderWgsl('camera');
    expect(orbit).not.toContain('Camera');
    expect(orbit).toContain('params.time * 0.15');
    expect(camera).toContain('struct Camera');
    expect(camera).toContain('@binding(2) var<uniform> cam: Camera');
    expect(camera).toContain('cam.viewProj');
    for (const w of [orbit, camera]) {
      expect(w).toContain('fn vs(');
      expect(w).toContain('fn fs(');
    }
  });
});
