/**
 * G1a (test hooks only, `graph.vfxLaneSwapProbe`): a VFX lane rebuilt through the production path
 * (`rebuildLaneVfxLayer`: async pipelines, swap by revision at the frame boundary, old lane retired
 * after onSubmittedWorkDone) while a requestAnimationFrame loop keeps simulating + drawing the
 * layer (`simulateVfxLayer` / draw hooks / `afterSubmitVfxLayer`), like a host frame.
 *
 *   rev 1  warm-up: the same definition rebuilt before the steady frames (unmeasured);
 *   rev 2  a Drag module added to the update stack, with a live edit of `drag1.coefficient` on the
 *          running lane that must carry over; the pool is adopted (`kept`);
 *   rev 3  the same definition with a `post` kernel that does not compile (`patchShaders`): it
 *          must come back `failed` with line-numbered errors while rev 1 keeps running.
 *
 * `lit`: the lane is the Voxels effect (OutputMesh) on a deferred layer, drawn into a G-buffer and a
 * shadow map; synchronous pipeline creation for the lane is counted from the edit on (must be 0).
 * `trails` (G1b): the lane is the Trails effect (OutputStrip, heads + strips), seeded with
 * `particles` live heads that each own a strip (no spawning); the strip count and the live head
 * count are read just before the edit and right after the swap (the strip ring, event buffers and
 * the pool are taken over, so both stay the same).
 * Per frame: CPU ms of the frame callback (swap + encode + submit) and the rAF interval. The camera
 * is zero (the draw rasterizes nothing, as in G-S2): the numbers are the swap's, not the draw's.
 *
 * VX3a (`graph.vfxValueProbe`, at the end): a lane driven by a list of ops with its value table
 * (`setLaneProbeVfxLayer`) opened and closed, on a device of its own so that it can be lost.
 */
import {
  COUNTER,
  COUNTERS_BYTES,
  POINT_CLOUD,
  TRAILS,
  VOXELS,
  stripStateBytes,
  afterSubmitVfxLayer,
  createVfxLayer,
  disposeVfxLayer,
  drawOpaqueVfxLayer,
  drawShadowVfxLayer,
  drawTransparentVfxLayer,
  effectModules,
  paramsVfxLayer,
  rebuildLaneVfxLayer,
  rebuildStateVfxLayer,
  setThrottleVfxLayer,
  simulateVfxLayer,
  burstVfxLayer,
  laneProbeVfxLayer,
  removeLaneVfxLayer,
  setLaneProbeVfxLayer,
  type CustomModuleInput,
  type EffectDef,
  type LaneGpu,
  type LaneProbeResult,
  type VfxLayer,
  type LaneShaders,
  type VfxRebuildResult,
  VFX_PARTICLE_BYTES,
} from '@render-riff/vfx';
import {
  CAMERA_UNIFORM_BYTES,
  GBUFFER_FORMATS,
  type CaptureTextures,
  type FrameContext,
  type FrameTargets,
  type ShadowTargets,
} from '@render-riff/gpu-pass';
import { getParam, setParamAny } from '@render-riff/params';

export interface VfxLaneSwapProbeSpec {
  particles: number;
  /** Frames before the edit (steady state), and the frames run after it. */
  steadyFrames: number;
  afterFrames: number;
  /** Voxels (OutputMesh) on a deferred layer (G-buffer + shadow) instead of PointCloud quads. */
  lit: boolean;
  /** G1b: the Trails effect (OutputStrip) with `particles` live heads, one strip each. */
  trails?: boolean;
}

interface FrameRow {
  cpuMs: number;
  rafMs: number;
}

type Stat = { median: number; p95: number; max: number; n: number };

/** Allocated strips (stripCount - free) and the live particle count. */
export type TrailsCounts = { strips: number; alive: number };

export interface VfxLaneSwapProbeResult {
  lit: boolean;
  trails: boolean;
  /** G1b (`trails`): just before the edit / right after the frame that swapped the lane in. */
  trailsBefore: TrailsCounts | null;
  trailsAfter: TrailsCounts | null;
  particles: number;
  /** Frames before the edit / from the edit to 10 frames after the swap. */
  steady: Record<keyof FrameRow, Stat>;
  swapWindow: Record<keyof FrameRow, Stat>;
  /** Main-thread ms of the `rebuildLaneVfxLayer` call until it awaits the GPU. */
  requestMs: number;
  /** The warm-up rebuild (first async build of the process): request -> swapped, ms. */
  coldMs: number;
  /** Edit -> the build resolved (staged). */
  stagedMs: number;
  /** Edit -> the frame that swapped the new lane in (ms, frames). */
  editToSwapMs: number;
  framesToSwap: number;
  /** The measured edit (rev 2) and the broken one (rev 3). */
  rev1: VfxRebuildResult | null;
  rev2: VfxRebuildResult | null;
  /** The live drag1.coefficient after the swap (param set / the new lane's uniform slot). */
  carried: { param: number; slot: number };
  /** Synchronous pipeline creations of the lane from the edit to the end of the loop. */
  syncPipelines: number;
  /** After the loop: the revision the lane runs, its alive count, its last rebuild error. */
  revisionAfter: number | null;
  aliveAfter: number;
  laneError: string[] | null;
}

const LANE = 'g1aprobe';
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
  rafMs: stat(rows.map((r) => r.rafMs)),
});

/** Edit the post kernel's first statement (every build compiles it cold; or breaks it). */
const patchPost =
  (line: string) =>
  (s: LaneShaders): LaneShaders => {
    const post = s.post.replace('let i = gid.x;', line);
    if (post === s.post) throw new Error('vfx-lane-swap-probe: no `let i = gid.x;` in post');
    return { ...s, post };
  };
const salt = () => patchPost(`let i = gid.x + min(lane.frame, ${nonce++}u) * 0u;`);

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

/** Host-like frames of `layer`: simulate, the draw hooks into own targets, submit, afterSubmit. */
function createLaneStage(device: GPUDevice, layer: VfxLayer, lit: boolean) {
  const tex = (format: GPUTextureFormat, w = W, h = H) =>
    device.createTexture({ size: [w, h], format, usage: GPUTextureUsage.RENDER_ATTACHMENT });
  const textures = [tex('rgba16float'), tex('depth32float')];
  const gbuffer = lit
    ? {
        albedo: tex(GBUFFER_FORMATS['gbuffer.albedo']),
        normal: tex(GBUFFER_FORMATS['gbuffer.normal']),
        velocity: tex(GBUFFER_FORMATS['gbuffer.velocity']),
      }
    : null;
  const shadowTex = lit ? tex('depth32float', 1024, 1024) : null;
  if (gbuffer) textures.push(gbuffer.albedo, gbuffer.normal, gbuffer.velocity);
  if (shadowTex) textures.push(shadowTex);
  const targets: FrameTargets = {
    color: textures[0]!.createView(),
    colorFormat: 'rgba16float',
    depth: textures[1]!.createView(),
    depthFormat: 'depth32float',
    width: W,
    height: H,
    ...(gbuffer
      ? {
          gbuffer: {
            albedo: gbuffer.albedo.createView(),
            normal: gbuffer.normal.createView(),
            velocity: gbuffer.velocity.createView(),
          },
        }
      : {}),
  };
  const shadow: ShadowTargets | null = shadowTex
    ? { depth: shadowTex.createView(), depthFormat: 'depth32float', width: 1024, height: 1024 }
    : null;
  const camera = device.createBuffer({
    size: CAMERA_UNIFORM_BYTES,
    usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
  });
  const capture = { hasRgb: false, hasDepth: false, frameId: null } as unknown as CaptureTextures;
  const ctx = { cameraBuffer: camera } as unknown as FrameContext;
  let time = 1;
  let frameIndex = 0;
  return {
    frame(steps: number): void {
      time += steps * DT;
      if (steps > 0) frameIndex++;
      const enc = device.createCommandEncoder();
      simulateVfxLayer(layer, enc, {
        device,
        cam: { hasCapture: false },
        cameraBuffer: camera,
        capture,
        time,
        fixedDt: DT,
        steps,
        frameIndex,
      });
      drawOpaqueVfxLayer(layer, enc, targets, ctx);
      if (shadow) drawShadowVfxLayer(layer, enc, shadow, ctx);
      drawTransparentVfxLayer(layer, enc, targets, ctx);
      device.queue.submit([enc.finish()]);
      afterSubmitVfxLayer(layer);
    },
    dispose(): void {
      for (const t of textures) t.destroy();
      camera.destroy();
    },
  };
}

/** Write `n` alive particles (lifetime 1e6) into slots 0 .. n-1; Trails: head i owns strip i. */
function seedLane(device: GPUDevice, gpu: LaneGpu, n: number, stripCount: number | null): void {
  const F = VFX_PARTICLE_BYTES / 4; // G2a: 80 B (Particle.user)
  const init = new Float32Array(n * F);
  for (let i = 0; i < n; i++) {
    const o = i * F;
    init.set([Math.sin(i) * 2, Math.cos(i * 0.7), (i % 97) * 0.01, 0], o);
    init.set([0.3, -0.2 + (i % 13) * 0.05, 0.1, 1e6], o + 4);
    init.set([1, 1, 1, 1], o + 8);
    init.set([0.01, 0.5, stripCount !== null ? i : -1, 0], o + 12); // attrib.z = the head's strip
  }
  device.queue.writeBuffer(gpu.particles, 0, init);
  device.queue.writeBuffer(
    gpu.alive[gpu.cur]!,
    0,
    new Uint32Array(n).map((_, i) => i),
  );
  const c = new Uint32Array(COUNTERS_BYTES / 4);
  c[COUNTER.alive] = n;
  c[COUNTER.dead] = gpu.cap - n; // the dead stack's top entries are slots n .. cap-1
  device.queue.writeBuffer(gpu.counters, 0, c);
  if (stripCount !== null) {
    // every head owns strip i: free = 0, strip records { count 0, headAlive | allocated, last 0 }
    const st = new Uint32Array(stripStateBytes(stripCount) / 4);
    const recs = (16 + stripCount * 4) / 4;
    for (let i = 0; i < stripCount; i++) st[recs + i * 4 + 1] = 1 | 2;
    device.queue.writeBuffer(gpu.trails!.state, 0, st);
  }
}

export async function vfxLaneSwapProbe(
  device: GPUDevice,
  spec: VfxLaneSwapProbeSpec,
): Promise<VfxLaneSwapProbeResult> {
  const n = spec.particles;
  const trails = spec.trails === true;
  const base = trails ? TRAILS : spec.lit ? VOXELS : POINT_CLOUD;
  const drag1 = { id: 'drag1', module: 'Drag', params: { coefficient: 1.5 } };
  const drag2 = { id: 'drag2', module: 'Drag', params: { coefficient: 0.5 } };
  // Trails: room for twice the heads (spawning is off: rate 0, and no capture), strips = heads
  const stripCount = n;
  const defA: EffectDef = trails
    ? {
        ...base,
        id: LANE,
        capacity: 2 * n,
        emitter: [{ id: 'spawnRate', module: 'SpawnRate', params: { trigger: 'rate', rate: 0 } }],
        update: [drag1, ...base.update],
        render: base.render.map((r) => ({ ...r, params: { ...r.params, stripCount } })),
      }
    : { ...base, id: LANE, capacity: n, update: [drag1, ...base.update] };
  const defB: EffectDef = { ...defA, update: [drag1, drag2, ...base.update] };
  const layer = createVfxLayer({
    config: { version: 2, lanes: [{ effect: LANE, params: {} }] },
    effects: new Map([[LANE, defA]]),
    deferred: spec.lit,
    log: { info() {}, warn() {} },
  });
  setThrottleVfxLayer(layer, LANE, 1);

  const stage = createLaneStage(device, layer, spec.lit);
  const frame = stage.frame;
  frame(0); // attach (the lane's first LaneGpu is built synchronously, as in the app)
  const lane = () => layer.lanes[0]!.gpu!;

  seedLane(device, lane(), n, trails ? stripCount : null);
  const trailsCounts = async (): Promise<TrailsCounts> => {
    const l = lane();
    const [st, cn] = await Promise.all([
      readBuffer(device, l.trails!.state, 4),
      readBuffer(device, l.counters, COUNTERS_BYTES),
    ]);
    return {
      strips: stripCount - new Uint32Array(st)[0]!,
      alive: new Uint32Array(cn)[COUNTER.alive]!,
    };
  };
  let trailsBeforeP: Promise<TrailsCounts> | null = null;
  let trailsAfterP: Promise<TrailsCounts> | null = null;
  // Warm-up rebuild (rev 1, unmeasured; same definition): the first async pipeline build of a
  // process pays a one-time cost (G-S2 built its first lane async). Its cold time is reported.
  const warmAt = performance.now();
  const warm = await rebuildLaneVfxLayer(layer, LANE, defA, { patchShaders: salt() });
  if (warm.status !== 'staged') throw new Error(`warm-up rebuild: ${JSON.stringify(warm)}`);
  frame(0); // the frame boundary swaps it in
  const coldMs = performance.now() - warmAt;
  // A live edit on the running lane (as MIDI / the inspector does).
  setParamAny(paramsVfxLayer(layer, LANE), 'drag1.coefficient', DRAG1_LIVE);

  // Count synchronous pipeline creation of this lane (labels `vfx:<lane> ...`) from the edit on.
  let counting = false;
  let syncPipelines = 0;
  const d = device as unknown as Record<string, unknown>;
  const originals = {
    createRenderPipeline: device.createRenderPipeline,
    createComputePipeline: device.createComputePipeline,
  };
  for (const [k, f] of Object.entries(originals))
    d[k] = function (this: GPUDevice, desc: { label?: string }) {
      if (counting && desc.label?.startsWith(`vfx:${LANE}`)) syncPipelines++;
      return (f as (x: unknown) => unknown).call(this, desc);
    };

  const rows: FrameRow[] = [];
  let rev1: VfxRebuildResult | null = null;
  let rev2: VfxRebuildResult | null = null;
  let rev2P: Promise<unknown> | null = null;
  let requestMs = 0;
  let stagedMs = 0;
  let editAt = 0;
  let editFrame = -1;
  let swapFrame = -1;
  let editToSwapMs = 0;
  let lastRaf = 0;
  try {
    await new Promise<void>((done) => {
      let f = 0;
      const total = spec.steadyFrames + spec.afterFrames;
      const tick = (now: number) => {
        const t0 = performance.now();
        const rafMs = lastRaf ? now - lastRaf : 0;
        lastRaf = now;
        if (f === spec.steadyFrames) {
          editFrame = f;
          editAt = t0;
          counting = true;
          if (trails) trailsBeforeP = trailsCounts(); // after the last frame before the edit
          const p = rebuildLaneVfxLayer(layer, LANE, defB, { patchShaders: salt() });
          requestMs = performance.now() - editAt;
          void p.then((r) => {
            rev1 = r;
            stagedMs = performance.now() - editAt;
          });
        }
        frame(1);
        if (swapFrame < 0 && rebuildStateVfxLayer(layer, LANE).revision === 2) {
          swapFrame = f;
          editToSwapMs = performance.now() - editAt;
          if (trails) trailsAfterP = trailsCounts(); // after the swapped lane's first step
          rev2P = rebuildLaneVfxLayer(layer, LANE, defB, {
            patchShaders: patchPost('let i = gid.x + no_such_name;'),
          }).then((r) => (rev2 = r));
        }
        rows.push({ cpuMs: performance.now() - t0, rafMs });
        f++;
        if (f < total) requestAnimationFrame(tick);
        else void device.queue.onSubmittedWorkDone().then(() => done());
      };
      requestAnimationFrame(tick);
    });
    if (rev2P) await rev2P;
  } finally {
    Object.assign(d, originals);
  }

  const steadyRows = rows.slice(1, editFrame);
  const windowEnd = swapFrame >= 0 ? swapFrame + 10 : rows.length;
  const windowRows = rows.slice(editFrame, windowEnd);
  const cur = lane();
  const counters = new Uint32Array(await readBuffer(device, cur.counters, COUNTERS_BYTES));
  const effect = layer.lanes[0]!.ctl.effect;
  const slot = effectModules(effect).find((m) => m.id === 'drag1')!.slots['coefficient']!;
  const st = rebuildStateVfxLayer(layer, LANE);
  const result: VfxLaneSwapProbeResult = {
    lit: spec.lit,
    trails,
    trailsBefore: trailsBeforeP ? await trailsBeforeP : null,
    trailsAfter: trailsAfterP ? await trailsAfterP : null,
    particles: n,
    steady: stats(steadyRows),
    swapWindow: stats(windowRows),
    requestMs,
    coldMs,
    stagedMs,
    editToSwapMs,
    framesToSwap: swapFrame - editFrame,
    rev1,
    rev2,
    carried: {
      param: getParam(paramsVfxLayer(layer, LANE), 'drag1.coefficient') as number,
      slot: effect.paramValues[slot]!,
    },
    syncPipelines,
    revisionAfter: st.revision,
    aliveAfter: counters[COUNTER.alive]!,
    laneError: st.error?.errors ?? null,
  };
  disposeVfxLayer(layer);
  stage.dispose();
  return result;
}

/** One op of `vfxValueProbe`; every op but `run`, `kill` and `burst` waits for what it names. */
export type VfxValueOp =
  /** Particles written into slots 0 .. n-1 (`seedLane`; Trails: one strip each). */
  | { op: 'seed'; n: number }
  | { op: 'burst'; n: number }
  /** Age the particles of these slots past their lifetime: the next step kills them. */
  | { op: 'kill'; slots: number[] }
  | { op: 'param'; id: string; value: number }
  | { op: 'run'; frames: number }
  /** `setLaneProbeVfxLayer`, no wait. */
  | { op: 'probe'; on: boolean; stride?: number }
  /** Frames until the table shows a step after this op (or has nothing to show: unsupported). */
  | { op: 'read' }
  /** Frames until the lane runs without the probe buffer. */
  | { op: 'closed' }
  /** `rebuildLaneVfxLayer` of the effect; `probe` opens / closes the table while it builds. */
  | { op: 'edit'; effect: VfxValueEffect; probe?: boolean }
  /** Destroy the device and go on with a new one. */
  | { op: 'loseDevice' }
  | { op: 'remove' }
  /** `run` whose times are compared: `VfxValueState.times`. */
  | { op: 'measure'; frames: number };

export type VfxValueEffect = { def: EffectDef; modules: [string, CustomModuleInput][] };

/** State after an op. */
export type VfxValueState = {
  op: VfxValueOp['op'];
  table: LaneProbeResult | null;
  /** Probe buffer copies recorded so far on this device's lane (`LaneGpu.probeCopies`). */
  copies: number;
  /** Buffers of the lane alive on the device / the probe ones among them. */
  buffers: { lane: number; probe: number };
  revision: number | null;
  ms: number;
  frames: number;
  edit: VfxRebuildResult | null;
  /** Of the op's frames: cpu = the frame's encode + submit, raf = the interval. null = no frame. */
  times: Record<keyof FrameRow, Stat> | null;
};

export type VfxValueProbeResult = { states: VfxValueState[]; gpuErrors: string[] };

const VALUE_LANE = 'vx3a';
const MAX_WAIT_FRAMES = 1200;

export async function vfxValueProbe(spec: {
  effect: VfxValueEffect;
  ops: VfxValueOp[];
}): Promise<VfxValueProbeResult> {
  const gpuErrors: string[] = [];
  const openDevice = async () => {
    const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
    if (!adapter) throw new Error('vfx-value-probe: no adapter');
    const device = await adapter.requestDevice({
      requiredFeatures: adapter.features.has('timestamp-query') ? ['timestamp-query'] : [],
    });
    device.addEventListener('uncapturederror', (e) => gpuErrors.push(e.error.message));
    const live = new Set<GPUBuffer>();
    const create = device.createBuffer.bind(device);
    device.createBuffer = (d) => {
      const b = create(d);
      if (!d.label?.startsWith(`vfx:${spec.effect.def.id} `)) return b;
      live.add(b);
      const destroy = b.destroy.bind(b);
      b.destroy = () => {
        live.delete(b);
        return destroy();
      };
      return b;
    };
    return { device, live, stage: createLaneStage(device, layer, false) };
  };
  const layer = createVfxLayer({
    instances: [
      { id: VALUE_LANE, def: spec.effect.def, modules: new Map(spec.effect.modules), throttle: 1 },
    ],
    log: { info() {}, warn() {} },
  });
  let gpu = await openDevice();
  const lane = () => layer.lanes[0];
  const table = () => (lane() ? laneProbeVfxLayer(layer, VALUE_LANE) : null);
  let rows: FrameRow[] = [];
  let lastRaf = 0;
  let total = 0;
  const frame = () =>
    new Promise<void>((done) =>
      requestAnimationFrame((now) => {
        const t0 = performance.now();
        gpu.stage.frame(1);
        rows.push({ cpuMs: performance.now() - t0, rafMs: lastRaf ? now - lastRaf : 0 });
        lastRaf = now;
        total++;
        done();
      }),
    );
  const until = async (what: string, ok: () => boolean) => {
    for (let i = 0; !ok(); i++) {
      if (i >= MAX_WAIT_FRAMES) throw new Error(`vfx-value-probe: ${what}: timed out`);
      await frame();
    }
  };
  const states: VfxValueState[] = [];
  const run = async (o: VfxValueOp): Promise<VfxRebuildResult | null> => {
    const g = lane()?.gpu;
    switch (o.op) {
      case 'seed':
        seedLane(gpu.device, g!, o.n, g!.trails ? o.n : null);
        return null;
      case 'burst':
        burstVfxLayer(layer, VALUE_LANE, o.n);
        return null;
      case 'kill':
        for (const slot of o.slots)
          gpu.device.queue.writeBuffer(
            g!.particles,
            slot * VFX_PARTICLE_BYTES + 12, // position.w = age
            new Float32Array([1e9]),
          );
        return null;
      case 'param':
        setParamAny(paramsVfxLayer(layer, VALUE_LANE), o.id, o.value);
        return null;
      case 'run':
      case 'measure':
        for (let i = 0; i < o.frames; i++) await frame();
        return null;
      case 'probe':
        setLaneProbeVfxLayer(
          layer,
          VALUE_LANE,
          o.on,
          o.stride !== undefined ? { stride: o.stride } : {},
        );
        return null;
      case 'read': {
        const from = g!.frame;
        await until('read', () => {
          const t = table()!;
          return t.status === 'ok'
            ? t.frame >= from
            : t.status === 'unsupported' || t.status === 'failed';
        });
        return null;
      }
      case 'closed':
        await until('closed', () => lane()!.gpu!.probe === null);
        return null;
      case 'edit': {
        const p = rebuildLaneVfxLayer(layer, VALUE_LANE, o.effect.def, {
          modules: new Map(o.effect.modules),
        });
        if (o.probe !== undefined) setLaneProbeVfxLayer(layer, VALUE_LANE, o.probe);
        let r = null as VfxRebuildResult | null;
        void p.then((x) => (r = x));
        await until('edit', () => r !== null);
        await until('swap', () => {
          const live = rebuildStateVfxLayer(layer, VALUE_LANE).revision ?? 0;
          return r!.status !== 'staged' || live >= r!.revision;
        });
        return r;
      }
      case 'loseDevice':
        gpu.device.destroy();
        await gpu.device.lost;
        gpu = await openDevice();
        await frame();
        return null;
      case 'remove':
        removeLaneVfxLayer(layer, VALUE_LANE);
        await frame();
        await gpu.device.queue.onSubmittedWorkDone();
        await frame();
        return null;
    }
  };
  await frame(); // attach
  for (const o of spec.ops) {
    const t0 = performance.now();
    const f0 = total;
    rows = [];
    const edit = await run(o);
    states.push({
      op: o.op,
      table: table(),
      copies: lane()?.gpu?.probeCopies ?? 0,
      buffers: {
        lane: gpu.live.size,
        probe: [...gpu.live].filter((b) => b.label.endsWith(' probe')).length,
      },
      revision: lane() ? rebuildStateVfxLayer(layer, VALUE_LANE).revision : null,
      ms: performance.now() - t0,
      frames: total - f0,
      edit,
      times: rows.length > 0 ? stats(rows) : null,
    });
  }
  disposeVfxLayer(layer);
  gpu.stage.dispose();
  await gpu.device.queue.onSubmittedWorkDone();
  gpu.device.destroy();
  return { states, gpuErrors };
}
