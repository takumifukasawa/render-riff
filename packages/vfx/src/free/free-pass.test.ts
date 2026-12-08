import { describe, expect, it, vi } from 'vitest';
import type { FrameContext, FrameTargets } from '@render-riff/gpu-pass';
import {
  FreeParticlesGpu,
  createFreeParticlesGpu,
  resetFreeParticlesGpu,
  encodeReseedReadFreeParticlesGpu,
  afterSubmitReseedFreeParticlesGpu,
} from './free-gpu';
import { seedFreeParticles } from './seed';
import {
  FREE_PARTICLES_LANE_ID,
  freeDrawCount,
  createFreeParticlesPass,
  encodeFreeParticlesPass,
  drawnFreeParticlesPass,
  prepareFreeParticlesPass,
  statsFreeParticlesPass,
  destroyFreeParticlesPass,
  lookFreeParticlesPass,
  reanchorFreeParticlesPass,
} from './free-pass';
import { freeRenderWgsl } from './render';
import { FREE_WORLD_DEFAULTS, writeFreeWorld } from './world';
import { getParam, setParamAny } from '@render-riff/params';

const mapped = { value: 0 };
function fakeDevice() {
  const created: { size: number; label?: string }[] = [];
  const encoders: Array<{ copyBufferToBuffer: ReturnType<typeof vi.fn> }> = [];
  const device = {
    features: new Set<string>(),
    queue: { writeBuffer: vi.fn(), submit: vi.fn() },
    createCommandEncoder: vi.fn(() => {
      const enc = { copyBufferToBuffer: vi.fn(), finish: vi.fn(() => ({ enc })) };
      encoders.push(enc);
      return enc;
    }),
    createBuffer: vi.fn((d: GPUBufferDescriptor) => {
      created.push({ size: d.size, ...(d.label ? { label: d.label } : {}) });
      return {
        size: d.size,
        label: d.label,
        destroy: vi.fn(),
        mapAsync: vi.fn(() => Promise.resolve()),
        getMappedRange: vi.fn(() => new Uint32Array([mapped.value]).buffer),
        unmap: vi.fn(),
      };
    }),
    createBindGroupLayout: vi.fn(() => ({})),
    createPipelineLayout: vi.fn(() => ({})),
    createBindGroup: vi.fn(() => ({})),
    createShaderModule: vi.fn((d: GPUShaderModuleDescriptor) => ({ code: d.code })),
    createRenderPipeline: vi.fn(() => ({ kind: 'render' })),
  };
  return { device: device as unknown as GPUDevice, raw: device, created, encoders };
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
    // particles, reseed flag + its readback, the GPU copy of the spawn (CS06), params
    expect(f.created.map((c) => c.size)).toEqual([32_000, 4, 4, 32_000, 112]);
    expect(f.raw.queue.writeBuffer).toHaveBeenCalledTimes(1);
    expect(g.count).toBe(1000);
  });

  it('CS06: the spawn is uploaded once into a GPU buffer and copied into the particles', () => {
    const f = fakeDevice();
    const g = createFreeParticlesGpu(f.device, { count: 100, format: 'bgra8unorm' });
    const w = f.raw.queue.writeBuffer.mock.calls;
    expect(w).toHaveLength(1);
    expect(w[0]![0]).toBe(g.spawn);
    expect(w[0]![2]).toEqual(seedFreeParticles(100));
    expect(f.encoders[0]!.copyBufferToBuffer).toHaveBeenCalledWith(
      g.spawn,
      0,
      g.particles,
      0,
      3200,
    );
    expect(f.raw.queue.submit).toHaveBeenCalledTimes(1);
  });

  it('R416 / CS06: reset copies the spawn on the GPU (no CPU upload)', () => {
    const f = fakeDevice();
    const g = createFreeParticlesGpu(f.device, { count: 100, format: 'bgra8unorm' });
    resetFreeParticlesGpu(g);
    expect(f.raw.queue.writeBuffer).toHaveBeenCalledTimes(1); // only the creation upload
    expect(f.encoders[1]!.copyBufferToBuffer).toHaveBeenCalledWith(
      g.spawn,
      0,
      g.particles,
      0,
      3200,
    );
    expect(f.raw.queue.submit).toHaveBeenCalledTimes(2);
  });

  it('R416: reads the re-seed flag back (one copy in flight), clears it, counts the hits', async () => {
    const f = fakeDevice();
    const g = createFreeParticlesGpu(f.device, { count: 10, format: 'bgra8unorm' });
    const enc = { copyBufferToBuffer: vi.fn(), clearBuffer: vi.fn() };
    const e = enc as unknown as GPUCommandEncoder;
    const hits: number[] = [];
    afterSubmitReseedFreeParticlesGpu(g, () => hits.push(1)); // nothing encoded: no map
    expect(encodeReseedReadFreeParticlesGpu(g, e)).toBe(true);
    expect(enc.copyBufferToBuffer).toHaveBeenCalledWith(g.reseeds, 0, g.reseedsRead, 0, 4);
    expect(enc.clearBuffer).toHaveBeenCalledWith(g.reseeds);
    mapped.value = 1;
    afterSubmitReseedFreeParticlesGpu(g, () => hits.push(1));
    expect(encodeReseedReadFreeParticlesGpu(g, e)).toBe(false); // still mapping
    await Promise.resolve();
    await Promise.resolve();
    expect(hits).toEqual([1]);
    expect(g.reseedHits).toBe(1);
    mapped.value = 0;
    expect(encodeReseedReadFreeParticlesGpu(g, e)).toBe(true);
    afterSubmitReseedFreeParticlesGpu(g, () => hits.push(1));
    await Promise.resolve();
    await Promise.resolve();
    expect(hits).toEqual([1]);
    expect(g.reseedHits).toBe(1);
  });
});

describe('FreeParticlesPass (stage-3 draw of the host-owned lane)', () => {
  const ctxFor = (device: GPUDevice) =>
    ({ device, cameraBuffer: { id: 'cam' } as unknown as GPUBuffer }) as FrameContext;

  it('is a transparent-slot pass whose params are the lane `vfx.free-particles`', () => {
    const pass = createFreeParticlesPass({ source: () => null });
    expect(pass.slot).toBe('transparent');
    expect(pass.params.schema.id).toBe(`vfx.${FREE_PARTICLES_LANE_ID}`);
    expect(getParam(pass.params, 'throttle')).toBe(0);
  });

  it('draws nothing while off or without a host, the throttled count otherwise', () => {
    const f = fakeDevice();
    const g = createFreeParticlesGpu(f.device, { count: 1000, format: 'bgra8unorm' });
    let host: FreeParticlesGpu | null = null;
    const pass = createFreeParticlesPass({ source: () => host });
    const e = passEncoder();
    encodeFreeParticlesPass(pass, e.encoder, targets, ctxFor(f.device));
    host = g;
    encodeFreeParticlesPass(pass, e.encoder, targets, ctxFor(f.device)); // throttle 0
    expect(e.draws).toEqual([]);
    expect(e.encoder.beginRenderPass).not.toHaveBeenCalled();

    setParamAny(pass.params, 'throttle', 0.5);
    encodeFreeParticlesPass(pass, e.encoder, targets, ctxFor(f.device));
    expect(e.draws).toEqual([250 * 6]); // quads: 6 vertices per particle
    expect(drawnFreeParticlesPass(pass)).toBe(250);
    // The pipeline is created once per format pair and reused.
    encodeFreeParticlesPass(pass, e.encoder, targets, ctxFor(f.device));
    expect(f.raw.createRenderPipeline).toHaveBeenCalledTimes(1);
  });

  it('ignores a host on another device', () => {
    const f = fakeDevice();
    const other = fakeDevice();
    const g = createFreeParticlesGpu(f.device, { count: 10, format: 'bgra8unorm' });
    const pass = createFreeParticlesPass({ source: () => g, initialThrottle: 1 });
    const e = passEncoder();
    encodeFreeParticlesPass(pass, e.encoder, targets, ctxFor(other.device));
    expect(e.draws).toEqual([]);
  });
});

describe('free-particles lane parity (F303): sleep pauses the host simulation, GPU timing', () => {
  const ctx = (device: GPUDevice, dt: number) =>
    ({ device, dt, cameraBuffer: {} as GPUBuffer }) as FrameContext;

  it('Throttle <= 0.01 for 1 s pauses the simulation; waking resumes at once', () => {
    const f = fakeDevice();
    const calls: boolean[] = [];
    const pass = createFreeParticlesPass({
      source: () => null,
      initialThrottle: 1,
      setSimulationPaused: (p) => calls.push(p),
    });
    prepareFreeParticlesPass(pass, ctx(f.device, 0.5));
    expect(calls).toEqual([]);
    setParamAny(pass.params, 'throttle', 0.01);
    prepareFreeParticlesPass(pass, ctx(f.device, 0.5));
    expect(calls).toEqual([]); // 0.5 s low
    expect(statsFreeParticlesPass(pass).sleeping).toBe(false);
    prepareFreeParticlesPass(pass, ctx(f.device, 0.5));
    expect(calls).toEqual([true]);
    expect(statsFreeParticlesPass(pass).sleeping).toBe(true);
    prepareFreeParticlesPass(pass, ctx(f.device, 1)); // stays asleep: no repeat call
    expect(calls).toEqual([true]);
    setParamAny(pass.params, 'throttle', 0.3);
    prepareFreeParticlesPass(pass, ctx(f.device, 1 / 60));
    expect(calls).toEqual([true, false]);
  });

  it('a brief dip below 0.01 does not pause (the timer resets)', () => {
    const f = fakeDevice();
    const calls: boolean[] = [];
    const pass = createFreeParticlesPass({
      source: () => null,
      initialThrottle: 1,
      setSimulationPaused: (p) => calls.push(p),
    });
    setParamAny(pass.params, 'throttle', 0);
    prepareFreeParticlesPass(pass, ctx(f.device, 0.9));
    setParamAny(pass.params, 'throttle', 0.5);
    prepareFreeParticlesPass(pass, ctx(f.device, 0.1));
    setParamAny(pass.params, 'throttle', 0);
    prepareFreeParticlesPass(pass, ctx(f.device, 0.9));
    expect(calls).toEqual([]);
  });

  it('destroy resumes a paused simulation', () => {
    const f = fakeDevice();
    const calls: boolean[] = [];
    const pass = createFreeParticlesPass({
      source: () => null,
      setSimulationPaused: (p) => calls.push(p),
    });
    prepareFreeParticlesPass(pass, ctx(f.device, 2));
    expect(calls).toEqual([true]);
    destroyFreeParticlesPass(pass);
    expect(calls).toEqual([true, false]);
  });

  it('times the draw (cpu fallback without timestamp-query) and reports it in stats()', () => {
    const f = fakeDevice();
    const g = createFreeParticlesGpu(f.device, { count: 1000, format: 'bgra8unorm' });
    const pass = createFreeParticlesPass({ source: () => g, initialThrottle: 1 });
    expect(statsFreeParticlesPass(pass)).toMatchObject({
      count: 1000,
      drawn: 1000,
      ms: null,
      timing: 'cpu',
    });
    const e = passEncoder();
    encodeFreeParticlesPass(pass, e.encoder, targets, {
      device: f.device,
      cameraBuffer: {},
    } as FrameContext);
    const st = statsFreeParticlesPass(pass);
    expect(st.timing).toBe('cpu');
    expect(st.ms).not.toBeNull();
  });
});

describe('free-particles stage-3 world look (T309i)', () => {
  it('params: offset / scale / point size / opacity, MIDI-bindable, anchored 1.5 m in front', () => {
    const pass = createFreeParticlesPass({ source: () => null });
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
    expect(lookFreeParticlesPass(pass)).toEqual(FREE_WORLD_DEFAULTS);
    setParamAny(pass.params, 'world.z', -2);
    setParamAny(pass.params, 'pointSize', 5);
    expect(lookFreeParticlesPass(pass)).toMatchObject({ offset: [0, 0, -2], pointSize: 5 });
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
    const pass = createFreeParticlesPass({ source: () => null, pose: () => p });
    expect(lookFreeParticlesPass(pass).offset).toEqual([0, 0, 0]); // no pose yet
    p = pose;
    expect(lookFreeParticlesPass(pass).offset).toEqual([0, 1.4, -1.2]);
    p = [...pose.slice(0, 12), 5, 5, 5, 1]; // later poses do not move it
    setParamAny(pass.params, 'world.y', 0.5);
    expect(lookFreeParticlesPass(pass).offset).toEqual([0, 1.9, -1.2]);
    setParamAny(pass.params, 'world.anchor', false);
    expect(lookFreeParticlesPass(pass).offset).toEqual([0, 0.5, 0]);
  });
});

describe('free-particles anchor fallback and re-anchor (T319)', () => {
  const pose = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 1.4, 0.3, 1];
  const camPose = (x: number, z: number) => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, 1, z, 1];
  const ctx = (dt: number) => ({ dt }) as never;

  it('without a phone pose the anchor is 1.5 m in front of the fallback camera, not the origin', () => {
    const cam = camPose(2, 0);
    const pass = createFreeParticlesPass({ source: () => null, fallbackPose: () => cam });
    expect(lookFreeParticlesPass(pass).offset).toEqual([2, 1, -1.5]);
  });

  it('stays put while the camera moves, and a later phone pose does not move it', () => {
    let cam = camPose(2, 0);
    let phone: number[] | null = null;
    const pass = createFreeParticlesPass({
      source: () => null,
      pose: () => phone,
      fallbackPose: () => cam,
    });
    lookFreeParticlesPass(pass);
    cam = camPose(9, 9);
    phone = pose;
    expect(lookFreeParticlesPass(pass).offset).toEqual([2, 1, -1.5]);
  });

  it('the phone pose wins over the fallback camera', () => {
    const pass = createFreeParticlesPass({
      source: () => null,
      pose: () => pose,
      fallbackPose: () => camPose(2, 0),
    });
    expect(lookFreeParticlesPass(pass).offset).toEqual([0, 1.4, -1.2]);
  });

  it('a provisional anchor is re-placed in front of the camera when the lane wakes', () => {
    let cam = camPose(2, 0);
    const pass = createFreeParticlesPass({
      source: () => null,
      fallbackPose: () => cam,
      initialThrottle: 0,
    });
    expect(lookFreeParticlesPass(pass).offset).toEqual([2, 1, -1.5]);
    prepareFreeParticlesPass(pass, ctx(2)); // throttle 0 for > 1 s: asleep
    cam = camPose(5, 0);
    setParamAny(pass.params, 'throttle', 1);
    prepareFreeParticlesPass(pass, ctx(0.016)); // wakes
    expect(lookFreeParticlesPass(pass).offset).toEqual([5, 1, -1.5]);
  });

  it('reanchor() re-latches (phone pose if any, else the camera) on the next look', () => {
    let cam = camPose(2, 0);
    let phone: number[] | null = null;
    const pass = createFreeParticlesPass({
      source: () => null,
      pose: () => phone,
      fallbackPose: () => cam,
    });
    lookFreeParticlesPass(pass);
    cam = camPose(7, 0);
    reanchorFreeParticlesPass(pass);
    expect(lookFreeParticlesPass(pass).offset).toEqual([7, 1, -1.5]);
    phone = pose;
    reanchorFreeParticlesPass(pass);
    expect(lookFreeParticlesPass(pass).offset).toEqual([0, 1.4, -1.2]);
  });

  it('with neither a phone nor a fallback camera the offset stays 0 (as before)', () => {
    expect(lookFreeParticlesPass(createFreeParticlesPass({ source: () => null })).offset).toEqual([
      0, 0, 0,
    ]);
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
