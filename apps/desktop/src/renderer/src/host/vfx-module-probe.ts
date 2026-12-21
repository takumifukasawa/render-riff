/**
 * **G-S1 spike** (decision 0043 "G-S1 result"; test hooks only, `graph.vfxModuleProbe`): runs the
 * spike effect's lane `post` kernel with a custom GLSL module spliced between its two built-in
 * Drag blocks (option (c), packages/vfx/src/spike/gs1-custom-module.ts) on the GPU, and measures:
 *
 *   - correctness: every particle's velocity = drag2(module(drag1(v0))) (CPU mirror, f32 error);
 *   - pipeline creation (createShaderModule + createComputePipelineAsync, wall ms, a runtime nonce
 *     per call defeats the shader cache) of the base kernel, the spliced kernel and a separate module kernel;
 *   - GPU ms (timestamp-query) of the base post dispatch, the spliced one, and base + a separate
 *     module dispatch over the same particles (option (a): one more particle read / write).
 *
 * The caller (Node: the e2e spec) compiles the GLSL with the shader-compiler wasm
 * (`compileVfxModuleSpike`), as the compile service does for every user shader. Plain functions.
 */
import {
  B,
  COUNTERS_BYTES,
  LANE_UNIFORM_BYTES,
  VFX_PARTICLE_BYTES,
  writeLaneUniform,
} from '@render-riff/vfx';
import { CAMERA_UNIFORM_BYTES } from '@render-riff/gpu-pass';
import {
  GS1_DRAG1,
  GS1_DRAG2,
  gs1CurlCpu,
  gs1SplicedPostKernel,
  resolveGs1SpikeEffect,
} from '@render-riff/vfx/src/spike/gs1-custom-module';

export interface VfxModuleProbeSpec {
  /** `compileVfxModuleSpike` output. */
  module: { wgsl: string; entry: string; params: string[] };
  /** Particles alive in the pool (all of them are checked and timed). */
  particles: number;
  /** Timed dispatches per variant. */
  frames: number;
}

export interface VfxModuleProbeResult {
  particles: number;
  /** Max |GPU - CPU| over every velocity component. */
  maxError: number;
  /** Max |v| change the module made (so a no-op module cannot pass). */
  moduleEffect: number;
  pipelineMs: { base: number; spliced: number; separate: number };
  /** Median and mean per variant (timestamps are quantized on some GPUs: read the means). */
  gpuMs: Record<'base' | 'spliced' | 'basePlusSeparate', { median: number; mean: number }> | null;
}

const STRENGTH = 3;
const TIME = 0.75;
const DT = 1 / 60;

/** Salt of the pipelines (module scope + random start: every call compiles cold). */
let nonce = Math.floor(Math.random() * 1e6);

const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]!;

/** Option (a): the module alone in its own kernel over the alive list. */
function separateKernel(m: VfxModuleProbeSpec['module'], strengthSlot: number): string {
  const args = m.params.map((_, i) => `, P(${strengthSlot + i}u)`).join('');
  return /* wgsl */ `
struct Particle { position: vec4f, velocity: vec4f, color: vec4f, attrib: vec4f };
struct Lane {
  time: f32, dt: f32, throttle: f32, capacity: u32,
  spawnRequest: u32, frame: u32, vertsPerParticle: u32, flags: u32,
  vp: array<vec4f, 16>,
};
@group(0) @binding(${B.lane}) var<uniform> lane: Lane;
@group(0) @binding(${B.particles}) var<storage, read_write> particles: array<Particle>;
@group(0) @binding(${B.counters}) var<storage, read_write> counters: array<atomic<u32>, 8>;
@group(0) @binding(${B.aliveCur}) var<storage, read_write> aliveCur: array<u32>;
fn P(k: u32) -> f32 { return lane.vp[k / 4u][k % 4u]; }
${m.wgsl}
@compute @workgroup_size(64) fn main(@builtin(global_invocation_id) gid: vec3u) {
  let i = gid.x;
  if (i >= atomicLoad(&counters[0])) { return; }
  let slot = aliveCur[i];
  var pt = particles[slot];
  ${m.entry}(&pt, lane.time, lane.dt${args});
  particles[slot] = pt;
}
`;
}

export async function vfxModuleProbe(
  device: GPUDevice,
  spec: VfxModuleProbeSpec,
): Promise<VfxModuleProbeResult> {
  const n = spec.particles;
  const eff = resolveGs1SpikeEffect();
  const { post, base, strengthSlot } = gs1SplicedPostKernel(eff, spec.module);
  const sep = separateKernel(spec.module, strengthSlot);

  const C = GPUShaderStage.COMPUTE;
  const uni = (binding: number): GPUBindGroupLayoutEntry => ({
    binding,
    visibility: C,
    buffer: { type: 'uniform' },
  });
  const sto = (binding: number): GPUBindGroupLayoutEntry => ({
    binding,
    visibility: C,
    buffer: { type: 'storage' },
  });
  const bgl = device.createBindGroupLayout({
    label: 'gs1 probe',
    entries: [
      uni(B.cam),
      uni(B.lane),
      sto(B.particles),
      sto(B.counters),
      sto(B.dead),
      sto(B.aliveNext),
      sto(B.aliveCur),
    ],
  });
  const layout = device.createPipelineLayout({ bindGroupLayouts: [bgl] });
  const pipeline = async (code: string) => {
    const t = performance.now();
    // A runtime-visible nonce per call: comments and entry names are normalized away before the
    // browser's shader cache, a constant the kernel reads at run time is not.
    const salted = code.replace(
      'let i = gid.x;',
      `let i = gid.x + min(lane.frame, ${nonce++}u) * 0u;`,
    );
    if (salted === code) throw new Error('vfx-module-probe: no `let i = gid.x;` to salt');
    const module = device.createShaderModule({ code: salted });
    const p = await device.createComputePipelineAsync({
      layout,
      compute: { module, entryPoint: 'main' },
    });
    return { p, ms: performance.now() - t };
  };
  const times = { base: [] as number[], spliced: [] as number[], separate: [] as number[] };
  let pBase!: GPUComputePipeline, pSpliced!: GPUComputePipeline, pSep!: GPUComputePipeline;
  for (let r = 0; r < 5; r++) {
    const a = await pipeline(base);
    const b = await pipeline(post);
    const c = await pipeline(sep);
    [pBase, pSpliced, pSep] = [a.p, b.p, c.p];
    times.base.push(a.ms);
    times.spliced.push(b.ms);
    times.separate.push(c.ms);
  }

  const usage = GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC;
  const buf = (size: number, u = usage) => device.createBuffer({ size, usage: u });
  const cam = buf(CAMERA_UNIFORM_BYTES, GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST);
  const lane = buf(LANE_UNIFORM_BYTES, GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST);
  const particles = buf(n * VFX_PARTICLE_BYTES);
  const counters = buf(COUNTERS_BYTES);
  const dead = buf(n * 4);
  const aliveNext = buf(n * 4);
  const aliveCur = buf(n * 4);
  const all = [cam, lane, particles, counters, dead, aliveNext, aliveCur];

  const params = new Float32Array(eff.paramValues);
  params[strengthSlot] = STRENGTH;
  const laneData = new ArrayBuffer(LANE_UNIFORM_BYTES);
  writeLaneUniform(laneData, {
    time: TIME,
    dt: DT,
    throttle: 1,
    capacity: n,
    spawnRequest: 0,
    frame: 1,
    vertsPerParticle: 6,
    flags: 0,
    params,
  });
  device.queue.writeBuffer(lane, 0, laneData);
  const init = new Float32Array(n * 16);
  for (let i = 0; i < n; i++) {
    const o = i * 16;
    init.set([Math.sin(i) * 2, Math.cos(i * 0.7), (i % 97) * 0.01, 0], o); // position, age 0
    init.set([0.3, -0.2 + (i % 13) * 0.05, 0.1, 1e6], o + 4); // velocity, lifetime
    init.set([1, 1, 1, 1], o + 8);
    init.set([0.01, 0.5, -1, 0], o + 12);
  }
  device.queue.writeBuffer(particles, 0, init);
  const identity = new Uint32Array(n).map((_, i) => i);
  device.queue.writeBuffer(aliveCur, 0, identity);
  const resetCounters = () => {
    const c = new Uint32Array(COUNTERS_BYTES / 4);
    c[0] = n; // alive
    device.queue.writeBuffer(counters, 0, c);
  };
  const group = device.createBindGroup({
    layout: bgl,
    entries: [B.cam, B.lane, B.particles, B.counters, B.dead, B.aliveNext, B.aliveCur].map(
      (binding, i) => ({ binding, resource: { buffer: all[i]! } }),
    ),
  });
  const wg = Math.ceil(n / 64);

  // Correctness: one spliced dispatch.
  let maxError = 0;
  let moduleEffect = 0;
  resetCounters();
  {
    const enc = device.createCommandEncoder();
    const pass = enc.beginComputePass();
    pass.setPipeline(pSpliced);
    pass.setBindGroup(0, group);
    pass.dispatchWorkgroups(wg);
    pass.end();
    const read = buf(n * VFX_PARTICLE_BYTES, GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST);
    enc.copyBufferToBuffer(particles, 0, read, 0, n * VFX_PARTICLE_BYTES);
    device.queue.submit([enc.finish()]);
    await read.mapAsync(GPUMapMode.READ);
    const got = new Float32Array(read.getMappedRange().slice(0));
    read.unmap();
    read.destroy();
    const k1 = Math.exp(-GS1_DRAG1 * DT);
    const k2 = Math.exp(-GS1_DRAG2 * DT);
    for (let i = 0; i < n; i++) {
      const o = i * 16;
      const p = [...init.subarray(o, o + 3)];
      const v1 = [...init.subarray(o + 4, o + 7)].map((x) => x * k1);
      const v2 = gs1CurlCpu(p, v1, TIME, DT, STRENGTH);
      for (let c = 0; c < 3; c++) {
        maxError = Math.max(maxError, Math.abs(got[o + 4 + c]! - v2[c]! * k2));
        moduleEffect = Math.max(moduleEffect, Math.abs(v2[c]! - v1[c]!));
      }
    }
  }

  // Timing (variants alternate frame by frame).
  let gpuMs: VfxModuleProbeResult['gpuMs'] = null;
  if (device.features.has('timestamp-query')) {
    const qs = device.createQuerySet({ type: 'timestamp', count: 2 });
    const resolve = buf(16, GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC);
    const read = buf(16, GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST);
    const runs = {
      base: [] as number[],
      spliced: [] as number[],
      basePlusSeparate: [] as number[],
    };
    const variants: [keyof typeof runs, GPUComputePipeline[]][] = [
      ['base', [pBase]],
      ['spliced', [pSpliced]],
      ['basePlusSeparate', [pSep, pBase]],
    ];
    for (let f = 0; f < spec.frames; f++)
      for (const [name, ps] of variants) {
        resetCounters();
        const enc = device.createCommandEncoder();
        const pass = enc.beginComputePass({
          timestampWrites: { querySet: qs, beginningOfPassWriteIndex: 0, endOfPassWriteIndex: 1 },
        });
        pass.setBindGroup(0, group);
        for (const p of ps) {
          pass.setPipeline(p);
          pass.dispatchWorkgroups(wg);
        }
        pass.end();
        enc.resolveQuerySet(qs, 0, 2, resolve, 0);
        enc.copyBufferToBuffer(resolve, 0, read, 0, 16);
        device.queue.submit([enc.finish()]);
        await read.mapAsync(GPUMapMode.READ);
        const t = new BigUint64Array(read.getMappedRange());
        runs[name].push(Number(t[1]! - t[0]!) / 1e6);
        read.unmap();
      }
    const st = (xs: number[]) => ({
      median: median(xs),
      mean: xs.reduce((a, b) => a + b, 0) / xs.length,
    });
    gpuMs = {
      base: st(runs.base),
      spliced: st(runs.spliced),
      basePlusSeparate: st(runs.basePlusSeparate),
    };
    qs.destroy();
    resolve.destroy();
    read.destroy();
  }
  for (const b of all) b.destroy();
  return {
    particles: n,
    maxError,
    moduleEffect,
    pipelineMs: {
      base: median(times.base),
      spliced: median(times.spliced),
      separate: median(times.separate),
    },
    gpuMs,
  };
}
