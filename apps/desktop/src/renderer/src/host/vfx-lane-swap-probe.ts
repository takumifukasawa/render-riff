/**
 * **G-S2 spike** (decision 0043 "G-S2 result"; test hooks only, `graph.vfxLaneSwapProbe`): a
 * whole VFX lane rebuilt off the frame path and swapped in at a frame boundary by revision, while
 * a requestAnimationFrame loop keeps simulating + drawing the running lane.
 *
 *   rev 1  the G-S1 custom module spliced between the two Drag blocks + a live param edit on the
 *          old lane (`drag1.coefficient`) that must be carried; built with `createLaneGpuAsync`
 *          (create*PipelineAsync), particle pool adopted (`keepParticlesGs2`), swapped by
 *          `frameLaneSwapGs2`;
 *   rev 2  a module whose WGSL does not compile: the build fails, the error is reported, the
 *          rev-1 lane keeps running;
 *   sync   (mode 'sync') the same rev 1 built with today's synchronous `createLaneGpu` and swapped in
 *          the same frame (fresh pool): the stall the async build avoids.
 *
 * Per frame: CPU ms of the frame callback (swap + encode + submit), submit -> onSubmittedWorkDone ms,
 * rAF interval. After the loop, one controlled step checks on the GPU that the swapped lane runs the
 * new kernel with the carried param and the adopted particles (velocity = drag2(curl(drag1'(v)))).
 * The caller (Node: the e2e spec) compiles the module GLSL with the shader-compiler wasm.
 */
import {
  COUNTER,
  COUNTERS_BYTES,
  VFX_PARTICLE_BYTES,
  afterSubmitLaneGpu,
  createLaneGpu,
  createLaneGpuAsync,
  disposeLaneGpu,
  drawTransparentLaneGpu,
  simulateLaneGpu,
  takeOverLaneGpu,
  resolveEffect,
  type LaneGpu,
  type LaneShaders,
} from '@render-riff/vfx';
import { CAMERA_UNIFORM_BYTES, type FrameTargets } from '@render-riff/gpu-pass';
import {
  GS1_DRAG2,
  GS1_SPIKE_EFFECT,
  gs1CurlCpu,
  firstFreeSlot,
  spliceCustomModule,
} from '@render-riff/vfx/src/spike/gs1-custom-module';
import {
  carryParamsGs2,
  createLaneSwapGs2,
  currentLaneSwapGs2,
  frameLaneSwapGs2,
  keepParticlesGs2,
  requestLaneSwapGs2,
  type LaneSwapOutcomeGs2,
} from '@render-riff/vfx/src/spike/gs2-lane-swap';

export interface VfxLaneSwapProbeSpec {
  /** `compileVfxModuleSpike` output of the G-S1 curl module. */
  module: { wgsl: string; entry: string; params: string[] };
  particles: number;
  /** Frames before the edit (steady state), and the frames run after it. */
  steadyFrames: number;
  afterFrames: number;
  mode: 'async' | 'sync';
}

interface FrameRow {
  cpuMs: number;
  gpuMs: number;
  rafMs: number;
}

type Stat = { median: number; p95: number; max: number; n: number };

export interface VfxLaneSwapProbeResult {
  mode: 'async' | 'sync';
  particles: number;
  /** Frames before the edit / from the edit to 10 frames after the swap. */
  steady: Record<keyof FrameRow, Stat>;
  swapWindow: Record<keyof FrameRow, Stat>;
  /** Main-thread ms of the request call (resolve + carry + codegen + buffers + module creation). */
  buildSyncMs: number;
  /** Edit (request) -> build resolved / -> first frame drawn with the new lane. */
  buildMs: number;
  editToSwapMs: number;
  framesToSwap: number;
  rev1: LaneSwapOutcomeGs2 | null;
  rev2: LaneSwapOutcomeGs2 | null;
  keptParticles: boolean;
  carried: string[];
  /** After the loop: the current lane is the rev-1 one, its alive count, the GPU check. */
  currentIsRev1: boolean;
  aliveAfter: number;
  maxError: number;
  moduleEffect: number;
  laneError: string | null;
}

const STRENGTH = 3;
const DRAG1_LIVE = 2.5; // the live (edited) value the rebuild must carry; the file says 1.5
const DT = 1 / 60;
const W = 1280;
const H = 720;

let nonce = Math.floor(Math.random() * 1e6);

const stat = (xs: number[]): Stat => {
  const s = [...xs].sort((a, b) => a - b);
  const at = (q: number) => s[Math.min(s.length - 1, Math.floor(q * s.length))] ?? 0;
  return { median: at(0.5), p95: at(0.95), max: s[s.length - 1] ?? 0, n: s.length };
};
const stats = (rows: FrameRow[]) => ({
  cpuMs: stat(rows.map((r) => r.cpuMs)),
  gpuMs: stat(rows.map((r) => r.gpuMs)),
  rafMs: stat(rows.map((r) => r.rafMs)),
});

/** Salt the post kernel so every build compiles cold (the browser caches identical WGSL). */
const salt = (s: LaneShaders): LaneShaders => {
  const post = s.post.replace(
    'let i = gid.x;',
    `let i = gid.x + min(lane.frame, ${nonce++}u) * 0u;`,
  );
  if (post === s.post) throw new Error('vfx-lane-swap-probe: no `let i = gid.x;` to salt');
  return { ...s, post };
};

async function readBuffer(device: GPUDevice, src: GPUBuffer, size: number): Promise<ArrayBuffer> {
  const read = device.createBuffer({
    size,
    usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
  });
  const enc = device.createCommandEncoder();
  enc.copyBufferToBuffer(src, 0, read, 0, size);
  device.queue.submit([enc.finish()]);
  await read.mapAsync(GPUMapMode.READ);
  const out = read.getMappedRange().slice(0);
  read.unmap();
  read.destroy();
  return out;
}

export async function vfxLaneSwapProbe(
  device: GPUDevice,
  spec: VfxLaneSwapProbeSpec,
): Promise<VfxLaneSwapProbeResult> {
  const n = spec.particles;
  const defA = { ...GS1_SPIKE_EFFECT, capacity: n };
  const effA = resolveEffect(defA);
  const drag1Slot = effA.update.find((x) => x.id === 'drag1')!.slots.coefficient!;
  effA.paramValues[drag1Slot] = DRAG1_LIVE; // a live edit (as the param registry does)
  const colorTex = device.createTexture({
    size: [W, H],
    format: 'rgba16float',
    usage: GPUTextureUsage.RENDER_ATTACHMENT,
  });
  const depthTex = device.createTexture({
    size: [W, H],
    format: 'depth32float',
    usage: GPUTextureUsage.RENDER_ATTACHMENT,
  });
  const targets: FrameTargets = {
    color: colorTex.createView(),
    colorFormat: 'rgba16float',
    depth: depthTex.createView(),
    depthFormat: 'depth32float',
    width: W,
    height: H,
  };
  const camera = device.createBuffer({
    size: CAMERA_UNIFORM_BYTES,
    usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
  });
  const laneA = await createLaneGpuAsync(device, effA, { targets, patchShaders: salt });

  // Seed N alive particles (capacity N: dead stack empty), lifetime 1e6.
  const init = new Float32Array(n * 16);
  for (let i = 0; i < n; i++) {
    const o = i * 16;
    init.set([Math.sin(i) * 2, Math.cos(i * 0.7), (i % 97) * 0.01, 0], o);
    init.set([0.3, -0.2 + (i % 13) * 0.05, 0.1, 1e6], o + 4);
    init.set([1, 1, 1, 1], o + 8);
    init.set([0.01, 0.5, -1, 0], o + 12);
  }
  device.queue.writeBuffer(laneA.particles, 0, init);
  device.queue.writeBuffer(
    laneA.alive[laneA.cur === 0 ? 0 : 1],
    0,
    new Uint32Array(n).map((_, i) => i),
  );
  const c = new Uint32Array(COUNTERS_BYTES / 4);
  c[COUNTER.alive] = n;
  c[COUNTER.dead] = 0;
  device.queue.writeBuffer(laneA.counters, 0, c);

  // rev-1 / rev-2 effects and their kernels (G1's codegen emits the module call itself).
  const effB = resolveEffect(defA);
  const strengthSlot = firstFreeSlot(effB);
  effB.paramValues[strengthSlot] = STRENGTH;
  const splice = (m: VfxLaneSwapProbeSpec['module'], eff: typeof effB) => (s: LaneShaders) =>
    salt({
      ...s,
      post: spliceCustomModule(s.post, eff, 'drag1', {
        wgsl: m.wgsl,
        entry: m.entry,
        paramSlots: m.params.map((_, i) => strengthSlot + i),
      }),
    });
  const bad = {
    wgsl: 'fn vm_bad_module(particle: ptr<function, Particle>, time: f32, deltaTime: f32) {\n  (*particle).velocity.x += no_such_name;\n}\n',
    entry: 'vm_bad_module',
    params: [],
  };

  const swap = createLaneSwapGs2<LaneGpu>(laneA);
  const adopted = new Set<LaneGpu>();
  const retire = (l: LaneGpu) => {
    const keep = adopted.has(l);
    void device.queue.onSubmittedWorkDone().then(() => disposeLaneGpu(l, keep));
  };
  const rows: FrameRow[] = [];
  let lane1: LaneGpu | null = null;
  let rev1: LaneSwapOutcomeGs2 | null = null;
  let rev2: LaneSwapOutcomeGs2 | null = null;
  let rev2P: Promise<unknown> | null = null;
  let carried: string[] = [];
  let keptParticles = false;
  let buildSyncMs = 0;
  let buildMs = 0;
  let editAt = 0;
  let editFrame = -1;
  let swapFrame = -1;
  let editToSwapMs = 0;
  let lastRaf = 0;
  let time = 1;

  const edit = (frame: number) => {
    editFrame = frame;
    editAt = performance.now();
    if (spec.mode === 'sync') {
      const eff = resolveEffect(defA);
      eff.paramValues[strengthSlot] = STRENGTH;
      carried = carryParamsGs2(currentLaneSwapGs2(swap).effect, eff);
      lane1 = createLaneGpu(device, eff, undefined, undefined, splice(spec.module, eff));
      buildSyncMs = performance.now() - editAt;
      rev1 = { revision: 1, status: 'staged' };
      buildMs = buildSyncMs;
      return lane1;
    }
    void requestLaneSwapGs2(
      swap,
      1,
      async () => {
        const from = currentLaneSwapGs2(swap);
        const eff = resolveEffect(defA);
        eff.paramValues[strengthSlot] = STRENGTH;
        carried = carryParamsGs2(from.effect, eff);
        keptParticles = keepParticlesGs2(from.effect, eff).keep;
        const p = createLaneGpuAsync(device, eff, {
          targets,
          adopt: keptParticles ? from : null,
          patchShaders: splice(spec.module, eff),
        });
        buildSyncMs = performance.now() - editAt;
        const l = await p;
        if (keptParticles) adopted.add(from);
        lane1 = l;
        return l;
      },
      retire,
    ).then((r) => {
      rev1 = r;
      buildMs = performance.now() - editAt;
    });
    return null;
  };

  await new Promise<void>((done) => {
    let frame = 0;
    const total = spec.steadyFrames + spec.afterFrames;
    const tick = (now: number) => {
      const t0 = performance.now();
      const rafMs = lastRaf ? now - lastRaf : 0;
      lastRaf = now;
      let syncLane: LaneGpu | null = null;
      if (frame === spec.steadyFrames) syncLane = edit(frame);
      let lane: LaneGpu;
      if (syncLane) {
        retire(currentLaneSwapGs2(swap));
        lane = syncLane;
        swap.slot.live = { revision: 1, value: syncLane };
      } else {
        const { current, retired } = frameLaneSwapGs2(swap);
        if (retired) {
          if (adopted.has(retired)) takeOverLaneGpu(current, retired);
          retire(retired);
        }
        lane = current;
      }
      if (lane === lane1 && swapFrame < 0) {
        swapFrame = frame;
        editToSwapMs = performance.now() - editAt;
        // rev 2: a broken module; must fail and leave lane1 running.
        rev2P = requestLaneSwapGs2(
          swap,
          2,
          () => {
            const eff = resolveEffect(defA);
            carryParamsGs2(lane.effect, eff);
            return createLaneGpuAsync(device, eff, {
              targets,
              adopt: lane,
              patchShaders: splice(bad, eff),
            });
          },
          retire,
        ).then((r) => (rev2 = r));
      }
      time += DT;
      const enc = device.createCommandEncoder();
      simulateLaneGpu(lane, enc, {
        fixedDt: DT,
        throttle: 1,
        steps: [{ run: true, time, spawnRequest: 0 }],
        midi: null,
        camera,
        capture: null,
      });
      drawTransparentLaneGpu(lane, enc, targets, camera);
      device.queue.submit([enc.finish()]);
      afterSubmitLaneGpu(lane);
      const submitted = performance.now();
      const row: FrameRow = { cpuMs: submitted - t0, gpuMs: 0, rafMs };
      rows.push(row);
      void device.queue.onSubmittedWorkDone().then(() => {
        row.gpuMs = performance.now() - submitted;
      });
      frame++;
      if (frame < total) requestAnimationFrame(tick);
      else void device.queue.onSubmittedWorkDone().then(() => done());
    };
    requestAnimationFrame(tick);
  });

  if (rev2P) await rev2P;
  const steadyRows = rows.slice(1, editFrame);
  const windowEnd = swapFrame >= 0 ? swapFrame + 10 : rows.length;
  const windowRows = rows.slice(editFrame, windowEnd);

  // Controlled step on the current lane: velocity = drag2(curl(drag1'(v))), drag1' carried.
  const cur = currentLaneSwapGs2(swap);
  const before = new Float32Array(await readBuffer(device, cur.particles, n * VFX_PARTICLE_BYTES));
  const T = time + DT;
  {
    const enc = device.createCommandEncoder();
    simulateLaneGpu(cur, enc, {
      fixedDt: DT,
      throttle: 1,
      steps: [{ run: true, time: T, spawnRequest: 0 }],
      midi: null,
      camera,
      capture: null,
    });
    device.queue.submit([enc.finish()]);
    afterSubmitLaneGpu(cur);
  }
  const got = new Float32Array(await readBuffer(device, cur.particles, n * VFX_PARTICLE_BYTES));
  const counters = new Uint32Array(await readBuffer(device, cur.counters, COUNTERS_BYTES));
  const k1 = Math.exp(-DRAG1_LIVE * DT);
  const k2 = Math.exp(-GS1_DRAG2 * DT);
  let maxError = 0;
  let moduleEffect = 0;
  for (let i = 0; i < n; i++) {
    const o = i * 16;
    const p = [...before.subarray(o, o + 3)];
    const v1 = [...before.subarray(o + 4, o + 7)].map((x) => x * k1);
    const v2 = gs1CurlCpu(p, v1, T, DT, STRENGTH);
    for (let k = 0; k < 3; k++) {
      maxError = Math.max(maxError, Math.abs(got[o + 4 + k]! - v2[k]! * k2));
      moduleEffect = Math.max(moduleEffect, Math.abs(v2[k]! - v1[k]!));
    }
  }
  const result: VfxLaneSwapProbeResult = {
    mode: spec.mode,
    particles: n,
    steady: stats(steadyRows),
    swapWindow: stats(windowRows),
    buildSyncMs,
    buildMs,
    editToSwapMs,
    framesToSwap: swapFrame - editFrame,
    rev1,
    rev2,
    keptParticles,
    carried,
    currentIsRev1: cur === lane1,
    aliveAfter: counters[COUNTER.alive]!,
    maxError,
    moduleEffect,
    laneError: swap.error?.message ?? null,
  };
  disposeLaneGpu(cur);
  colorTex.destroy();
  depthTex.destroy();
  camera.destroy();
  return result;
}
