import { describe, expect, it, vi } from 'vitest';
import type { FrameContext, FrameTargets } from '@render-riff/gpu-pass';
import { FreeParticlesGpu, createFreeParticlesGpu } from './free-gpu';
import { FREE_PARTICLES_LANE_ID, freeDrawCount, FreeParticlesPass } from './free-pass';
import { freeRenderWgsl } from './render';
import { FREE_WORLD_DEFAULTS, writeFreeWorld } from './world';
import { getParam, setParamAny } from '@render-riff/params';

function fakeDevice() {
  const created: { size: number; label?: string }[] = [];
  const device = {
    features: new Set<string>(),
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
    const g = createFreeParticlesGpu(f.device, { count: 1000, format: 'bgra8unorm' });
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
    expect(getParam(pass.params, 'throttle')).toBe(0);
  });

  it('draws nothing while off or without a host, the throttled count otherwise', () => {
    const f = fakeDevice();
    const g = createFreeParticlesGpu(f.device, { count: 1000, format: 'bgra8unorm' });
    let host: FreeParticlesGpu | null = null;
    const pass = new FreeParticlesPass({ source: () => host });
    const e = passEncoder();
    pass.encode(e.encoder, targets, ctxFor(f.device));
    host = g;
    pass.encode(e.encoder, targets, ctxFor(f.device)); // throttle 0
    expect(e.draws).toEqual([]);
    expect(e.encoder.beginRenderPass).not.toHaveBeenCalled();

    setParamAny(pass.params, 'throttle', 0.5);
    pass.encode(e.encoder, targets, ctxFor(f.device));
    expect(e.draws).toEqual([250 * 6]); // quads: 6 vertices per particle
    expect(pass.drawn()).toBe(250);
    // The pipeline is created once per format pair and reused.
    pass.encode(e.encoder, targets, ctxFor(f.device));
    expect(f.raw.createRenderPipeline).toHaveBeenCalledTimes(1);
  });

  it('ignores a host on another device', () => {
    const f = fakeDevice();
    const other = fakeDevice();
    const g = createFreeParticlesGpu(f.device, { count: 10, format: 'bgra8unorm' });
    const pass = new FreeParticlesPass({ source: () => g, initialThrottle: 1 });
    const e = passEncoder();
    pass.encode(e.encoder, targets, ctxFor(other.device));
    expect(e.draws).toEqual([]);
  });
});

describe('free-particles lane parity (F303): sleep pauses the host simulation, GPU timing', () => {
  const ctx = (device: GPUDevice, dt: number) =>
    ({ device, dt, cameraBuffer: {} as GPUBuffer }) as FrameContext;

  it('Throttle <= 0.01 for 1 s pauses the simulation; waking resumes at once', () => {
    const f = fakeDevice();
    const calls: boolean[] = [];
    const pass = new FreeParticlesPass({
      source: () => null,
      initialThrottle: 1,
      setSimulationPaused: (p) => calls.push(p),
    });
    pass.prepare(ctx(f.device, 0.5));
    expect(calls).toEqual([]);
    setParamAny(pass.params, 'throttle', 0.01);
    pass.prepare(ctx(f.device, 0.5));
    expect(calls).toEqual([]); // 0.5 s low
    expect(pass.stats().sleeping).toBe(false);
    pass.prepare(ctx(f.device, 0.5));
    expect(calls).toEqual([true]);
    expect(pass.stats().sleeping).toBe(true);
    pass.prepare(ctx(f.device, 1)); // stays asleep: no repeat call
    expect(calls).toEqual([true]);
    setParamAny(pass.params, 'throttle', 0.3);
    pass.prepare(ctx(f.device, 1 / 60));
    expect(calls).toEqual([true, false]);
  });

  it('a brief dip below 0.01 does not pause (the timer resets)', () => {
    const f = fakeDevice();
    const calls: boolean[] = [];
    const pass = new FreeParticlesPass({
      source: () => null,
      initialThrottle: 1,
      setSimulationPaused: (p) => calls.push(p),
    });
    setParamAny(pass.params, 'throttle', 0);
    pass.prepare(ctx(f.device, 0.9));
    setParamAny(pass.params, 'throttle', 0.5);
    pass.prepare(ctx(f.device, 0.1));
    setParamAny(pass.params, 'throttle', 0);
    pass.prepare(ctx(f.device, 0.9));
    expect(calls).toEqual([]);
  });

  it('destroy resumes a paused simulation', () => {
    const f = fakeDevice();
    const calls: boolean[] = [];
    const pass = new FreeParticlesPass({
      source: () => null,
      setSimulationPaused: (p) => calls.push(p),
    });
    pass.prepare(ctx(f.device, 2));
    expect(calls).toEqual([true]);
    pass.destroy();
    expect(calls).toEqual([true, false]);
  });

  it('times the draw (cpu fallback without timestamp-query) and reports it in stats()', () => {
    const f = fakeDevice();
    const g = createFreeParticlesGpu(f.device, { count: 1000, format: 'bgra8unorm' });
    const pass = new FreeParticlesPass({ source: () => g, initialThrottle: 1 });
    expect(pass.stats()).toMatchObject({ count: 1000, drawn: 1000, ms: null, timing: 'cpu' });
    const e = passEncoder();
    pass.encode(e.encoder, targets, { device: f.device, cameraBuffer: {} } as FrameContext);
    const st = pass.stats();
    expect(st.timing).toBe('cpu');
    expect(st.ms).not.toBeNull();
  });
});

describe('free-particles stage-3 world look (T309i)', () => {
  it('params: offset / scale / point size / opacity, MIDI-bindable, anchored 1.5 m in front', () => {
    const pass = new FreeParticlesPass({ source: () => null });
    for (const id of [
      'world.anchor',
      'world.x',
      'world.y',
      'world.z',
      'world.scale',
      'pointSize',
      'opacity',
    ])
      expect(pass.params.schema.params.find((d) => d.id === id)?.midi, id).toBe(true);
    expect(pass.look()).toEqual(FREE_WORLD_DEFAULTS);
    setParamAny(pass.params, 'world.z', -2);
    setParamAny(pass.params, 'pointSize', 5);
    expect(pass.look()).toMatchObject({ offset: [0, 0, -2], pointSize: 5 });
  });

  it('packs the World uniform as (offset, scale), (pointSize, opacity)', () => {
    const out = new Float32Array(8);
    writeFreeWorld(out, { offset: [1, 2, 3], scale: 0.5, pointSize: 4, opacity: 2 });
    expect([...out]).toEqual([1, 2, 3, 0.5, 4, 2, 0, 0]);
  });

  it('the camera shader transforms by offset + scale and expands quads', () => {
    const w = freeRenderWgsl('camera');
    expect(w).toContain('@binding(3) var<uniform> world: World');
    expect(w).toContain('world.offsetScale.w + world.offsetScale.xyz');
    expect(w).toContain('vi / 6u');
  });
});

describe('free-particles anchor (T309i)', () => {
  // Phone at (0, 1.4, 0.3) looking along -Z (identity rotation).
  const pose = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 1.4, 0.3, 1];
  it('latches 1.5 m in front of the first pose; offset adds; anchor off = absolute', () => {
    let p: number[] | null = null;
    const pass = new FreeParticlesPass({ source: () => null, pose: () => p });
    expect(pass.look().offset).toEqual([0, 0, 0]); // no pose yet
    p = pose;
    expect(pass.look().offset).toEqual([0, 1.4, -1.2]);
    p = [...pose.slice(0, 12), 5, 5, 5, 1]; // later poses do not move it
    setParamAny(pass.params, 'world.y', 0.5);
    expect(pass.look().offset).toEqual([0, 1.9, -1.2]);
    setParamAny(pass.params, 'world.anchor', false);
    expect(pass.look().offset).toEqual([0, 0.5, 0]);
  });
});

describe('free-particles anchor fallback and re-anchor (T319)', () => {
  const pose = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 1.4, 0.3, 1];
  const camPose = (x: number, z: number) => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, 1, z, 1];
  const ctx = (dt: number) => ({ dt }) as never;

  it('without a phone pose the anchor is 1.5 m in front of the fallback camera, not the origin', () => {
    const cam = camPose(2, 0);
    const pass = new FreeParticlesPass({ source: () => null, fallbackPose: () => cam });
    expect(pass.look().offset).toEqual([2, 1, -1.5]);
  });

  it('stays put while the camera moves, and a later phone pose does not move it', () => {
    let cam = camPose(2, 0);
    let phone: number[] | null = null;
    const pass = new FreeParticlesPass({
      source: () => null,
      pose: () => phone,
      fallbackPose: () => cam,
    });
    pass.look();
    cam = camPose(9, 9);
    phone = pose;
    expect(pass.look().offset).toEqual([2, 1, -1.5]);
  });

  it('the phone pose wins over the fallback camera', () => {
    const pass = new FreeParticlesPass({
      source: () => null,
      pose: () => pose,
      fallbackPose: () => camPose(2, 0),
    });
    expect(pass.look().offset).toEqual([0, 1.4, -1.2]);
  });

  it('a provisional anchor is re-placed in front of the camera when the lane wakes', () => {
    let cam = camPose(2, 0);
    const pass = new FreeParticlesPass({
      source: () => null,
      fallbackPose: () => cam,
      initialThrottle: 0,
    });
    expect(pass.look().offset).toEqual([2, 1, -1.5]);
    pass.prepare(ctx(2)); // throttle 0 for > 1 s: asleep
    cam = camPose(5, 0);
    setParamAny(pass.params, 'throttle', 1);
    pass.prepare(ctx(0.016)); // wakes
    expect(pass.look().offset).toEqual([5, 1, -1.5]);
  });

  it('reanchor() re-latches (phone pose if any, else the camera) on the next look', () => {
    let cam = camPose(2, 0);
    let phone: number[] | null = null;
    const pass = new FreeParticlesPass({
      source: () => null,
      pose: () => phone,
      fallbackPose: () => cam,
    });
    pass.look();
    cam = camPose(7, 0);
    pass.reanchor();
    expect(pass.look().offset).toEqual([7, 1, -1.5]);
    phone = pose;
    pass.reanchor();
    expect(pass.look().offset).toEqual([0, 1.4, -1.2]);
  });

  it('with neither a phone nor a fallback camera the offset stays 0 (as before)', () => {
    expect(new FreeParticlesPass({ source: () => null }).look().offset).toEqual([0, 0, 0]);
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
