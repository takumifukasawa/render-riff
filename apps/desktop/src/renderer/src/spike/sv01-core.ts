// SPIKE SV01 (dev-only, VITE_SPIKE_ONEENGINE=1): one engine, several views. The synthetic GPU
// workload and frame loop shared by every layout of the spike: the editor's main thread (A), a
// dedicated worker (B) and today's separate output renderer (T). Not product code: nothing outside
// `spike/` imports it, and the entry is behind a build-time flag (renderer/src/main.tsx).
//
// One frame = (optional) a compute "simulation" over simN vec4 with simK trig iterations (stands
// in for VFX lanes), then one full-screen draw per view: the game view (output canvas) and the
// scene view (with a gizmo drawn by the same pass, the "engine draws the gizmo" case). One submit.

export type Sv01Cfg = {
  simN: number;
  simK: number;
  /** Draw the scene view each frame (second view on / off). */
  sceneView: boolean;
  /** Render every n-th rAF tick (2 = 60 Hz pacing on a 120 Hz display, like the TimeSkipper). */
  divisor: number;
  /** Encode this many ms after the rAF tick (0 = in the tick): lets late input make the frame. */
  lateMs?: number;
};

export type Sv01Stats = {
  /** rAF timestamps (absolute ms: timeOrigin + now) of frames that rendered the game view. */
  frames: number[];
  /** CPU ms spent encoding + submitting each frame. */
  cpu: number[];
  /** submit -> onSubmittedWorkDone ms (sampled: one in flight at a time). */
  gpu: number[];
  /** input (event time) -> submit of the first frame that drew it, ms. */
  latSubmit: number[];
  /** input -> GPU done of that frame, ms. */
  latDone: number[];
  /** Absolute time of the first rendered frame since start. */
  firstFrameAbs: number;
};

export type Sv01Loop = {
  input(x: number, y: number, tInAbs: number): void;
  stats(): Sv01Stats;
  reset(): void;
  setCfg(cfg: Partial<Sv01Cfg>): void;
  stop(): void;
};

export type Sv01Gpu = {
  device: GPUDevice;
  format: GPUTextureFormat;
  sim: { pipeline: GPUComputePipeline; bind: GPUBindGroup; groups: number; params: GPUBuffer };
  draw: GPURenderPipeline;
  layout: GPUBindGroupLayout;
};

export type Sv01View = {
  ctx: GPUCanvasContext;
  scene: boolean;
  uniform: GPUBuffer;
  bind: GPUBindGroup;
};

export const absNow = (): number => performance.timeOrigin + performance.now();

const SIM_WGSL = /* wgsl */ `
struct P { n: u32, k: u32, t: f32, pad: f32 }
@group(0) @binding(0) var<storage, read_write> data: array<vec4f>;
@group(0) @binding(1) var<uniform> p: P;
@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= p.n) { return; }
  var v = data[id.x];
  for (var i = 0u; i < p.k; i++) {
    v = vec4f(sin(v.y + p.t), cos(v.z * 1.01), sin(v.w * 0.99), cos(v.x + f32(i)));
  }
  data[id.x] = v;
}`;

const DRAW_WGSL = /* wgsl */ `
struct U { t: f32, objX: f32, objY: f32, scene: f32, aspect: f32, pad0: f32, pad1: f32, pad2: f32 }
@group(0) @binding(0) var<uniform> u: U;
struct O { @builtin(position) pos: vec4f, @location(0) uv: vec2f }
@vertex fn vs(@builtin(vertex_index) i: u32) -> O {
  let p = vec2f(f32((i << 1u) & 2u), f32(i & 2u));
  var o: O;
  o.pos = vec4f(p * 2.0 - 1.0, 0.0, 1.0);
  o.uv = vec2f(p.x, 1.0 - p.y);
  return o;
}
fn box(d: vec2f, half: vec2f) -> f32 { let q = abs(d) - half; return step(max(q.x, q.y), 0.0); }
@fragment fn fs(i: O) -> @location(0) vec4f {
  // the scene view looks from further away (another camera on the same state)
  let zoom = select(1.0, 1.6, u.scene > 0.5);
  let p = (i.uv * 2.0 - 1.0) * vec2f(u.aspect, 1.0) * zoom;
  var c = vec3f(0.0);
  // a little per-pixel work so the cost grows with the canvas size (DPR 2 rows)
  for (var k = 0; k < 8; k++) {
    let f = f32(k) + 1.0;
    c += 0.06 * vec3f(sin(p.x * f + u.t), sin(p.y * f * 1.3 + u.t * 0.7), sin((p.x + p.y) * f * 0.7));
  }
  c = abs(c);
  let obj = vec2f(u.objX, u.objY);
  c = mix(c, vec3f(1.0, 0.8, 0.2), box(p - obj, vec2f(0.12)));
  if (u.scene > 0.5) {
    // grid
    let g = abs(fract(p * 2.0) - 0.5);
    c = mix(c, vec3f(0.35), step(min(g.x, g.y), 0.01));
    // gizmo: X (red) and Y (green) arrows from the object, drawn in the same pass
    c = mix(c, vec3f(1.0, 0.1, 0.1), box(p - obj - vec2f(0.3, 0.0), vec2f(0.3, 0.008)));
    c = mix(c, vec3f(0.1, 1.0, 0.1), box(p - obj - vec2f(0.0, 0.3), vec2f(0.008, 0.3)));
    // selection outline
    let e = box(p - obj, vec2f(0.135)) - box(p - obj, vec2f(0.12));
    c = mix(c, vec3f(1.0, 0.5, 0.0), e);
  }
  return vec4f(c, 1.0);
}`;

export async function createSv01Gpu(gpu: GPU, simN: number): Promise<Sv01Gpu> {
  const adapter = await gpu.requestAdapter();
  if (!adapter) throw new Error('no adapter');
  const device = await adapter.requestDevice();
  const format = gpu.getPreferredCanvasFormat();
  const data = device.createBuffer({ size: simN * 16, usage: GPUBufferUsage.STORAGE });
  const params = device.createBuffer({
    size: 16,
    usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
  });
  const cm = device.createShaderModule({ code: SIM_WGSL });
  const pipeline = device.createComputePipeline({
    layout: 'auto',
    compute: { module: cm, entryPoint: 'main' },
  });
  const bind = device.createBindGroup({
    layout: pipeline.getBindGroupLayout(0),
    entries: [
      { binding: 0, resource: { buffer: data } },
      { binding: 1, resource: { buffer: params } },
    ],
  });
  const dm = device.createShaderModule({ code: DRAW_WGSL });
  const layout = device.createBindGroupLayout({
    entries: [{ binding: 0, visibility: GPUShaderStage.FRAGMENT, buffer: {} }],
  });
  const draw = device.createRenderPipeline({
    layout: device.createPipelineLayout({ bindGroupLayouts: [layout] }),
    vertex: { module: dm, entryPoint: 'vs' },
    fragment: { module: dm, entryPoint: 'fs', targets: [{ format }] },
  });
  return {
    device,
    format,
    sim: { pipeline, bind, groups: Math.ceil(simN / 64), params },
    draw,
    layout,
  };
}

export function createSv01View(g: Sv01Gpu, ctx: GPUCanvasContext, scene: boolean): Sv01View {
  ctx.configure({ device: g.device, format: g.format, alphaMode: 'opaque' });
  const uniform = g.device.createBuffer({
    size: 32,
    usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
  });
  const bind = g.device.createBindGroup({
    layout: g.layout,
    entries: [{ binding: 0, resource: { buffer: uniform } }],
  });
  return { ctx, scene, uniform, bind };
}

type Raf = (cb: (t: number) => void) => number;

/**
 * Starts the frame loop. `raf` decides which clock drives it (the output window's rAF, the
 * editor's, the worker's). `game` / `scene` are the views; `afterScene` runs right after a frame
 * that drew the scene view (T: post its picture to the editor).
 */
export function startSv01Loop(o: {
  gpu: Sv01Gpu;
  game: Sv01View | null;
  scene: Sv01View | null;
  raf: Raf;
  cancel: (id: number) => void;
  cfg: Sv01Cfg;
  /** rAF timestamps are relative to this origin (another window's timeOrigin for a child's rAF). */
  rafOrigin: number;
  afterScene?: (info: { inputAbs: number; submitAbs: number }) => void;
}): Sv01Loop {
  const { gpu } = o;
  const cfg = { ...o.cfg };
  const st: Sv01Stats = {
    frames: [],
    cpu: [],
    gpu: [],
    latSubmit: [],
    latDone: [],
    firstFrameAbs: 0,
  };
  let obj: [number, number] = [0, 0];
  let pendingInput = 0; // abs time of the oldest input not drawn yet (0 = none)
  let tick = 0;
  let gpuBusy = false;
  let id = 0;
  let stopped = false;
  const u = new Float32Array(8);
  const simP = new Uint32Array(4);
  const simF = new Float32Array(simP.buffer);

  const writeView = (v: Sv01View, t: number) => {
    const tex = v.ctx.getCurrentTexture();
    u[0] = t;
    u[1] = obj[0];
    u[2] = obj[1];
    u[3] = v.scene ? 1 : 0;
    u[4] = tex.width / Math.max(1, tex.height);
    gpu.device.queue.writeBuffer(v.uniform, 0, u);
    return tex;
  };

  const frame = (rafT: number) => {
    if (stopped) return;
    id = o.raf(frame);
    tick++;
    if (tick % cfg.divisor !== 0) return;
    if (cfg.lateMs) setTimeout(() => encodeFrame(rafT), cfg.lateMs);
    else encodeFrame(rafT);
  };
  const encodeFrame = (rafT: number) => {
    if (stopped) return;
    const c0 = performance.now();
    const t = c0 / 1000;
    const enc = gpu.device.createCommandEncoder();
    if (cfg.simN > 0 && cfg.simK > 0) {
      simP[0] = cfg.simN;
      simP[1] = cfg.simK;
      simF[2] = t;
      gpu.device.queue.writeBuffer(gpu.sim.params, 0, simP);
      const cp = enc.beginComputePass();
      cp.setPipeline(gpu.sim.pipeline);
      cp.setBindGroup(0, gpu.sim.bind);
      cp.dispatchWorkgroups(gpu.sim.groups);
      cp.end();
    }
    const views = [o.game, cfg.sceneView ? o.scene : null].filter((v): v is Sv01View => !!v);
    for (const v of views) {
      const tex = writeView(v, t);
      const pass = enc.beginRenderPass({
        colorAttachments: [
          { view: tex.createView(), loadOp: 'clear', storeOp: 'store', clearValue: [0, 0, 0, 1] },
        ],
      });
      pass.setPipeline(gpu.draw);
      pass.setBindGroup(0, v.bind);
      pass.draw(3);
      pass.end();
    }
    gpu.device.queue.submit([enc.finish()]);
    const submitAbs = absNow();
    st.cpu.push(performance.now() - c0);
    if (o.game) st.frames.push(o.rafOrigin + rafT);
    if (!st.firstFrameAbs) st.firstFrameAbs = submitAbs;
    const drewScene = !!o.scene && cfg.sceneView;
    const inputAbs = drewScene ? pendingInput : 0;
    if (drewScene) pendingInput = 0;
    if (inputAbs) st.latSubmit.push(submitAbs - inputAbs);
    if (!gpuBusy || inputAbs) {
      gpuBusy = true;
      void gpu.device.queue.onSubmittedWorkDone().then(() => {
        const done = absNow();
        st.gpu.push(done - submitAbs);
        if (inputAbs) st.latDone.push(done - inputAbs);
        gpuBusy = false;
      });
    }
    if (drewScene && o.afterScene) o.afterScene({ inputAbs, submitAbs });
  };
  id = o.raf(frame);

  return {
    input(x, y, tInAbs) {
      obj = [x, y];
      if (!pendingInput) pendingInput = tInAbs;
    },
    stats: () => ({
      frames: st.frames.slice(),
      cpu: st.cpu.slice(),
      gpu: st.gpu.slice(),
      latSubmit: st.latSubmit.slice(),
      latDone: st.latDone.slice(),
      firstFrameAbs: st.firstFrameAbs,
    }),
    reset() {
      st.frames.length = 0;
      st.cpu.length = 0;
      st.gpu.length = 0;
      st.latSubmit.length = 0;
      st.latDone.length = 0;
    },
    setCfg(c) {
      Object.assign(cfg, c);
    },
    stop() {
      stopped = true;
      o.cancel(id);
    },
  };
}

export type Summary = {
  n: number;
  p50: number;
  p95: number;
  max: number;
};

export function summarize(xs: number[]): Summary {
  if (xs.length === 0) return { n: 0, p50: 0, p95: 0, max: 0 };
  const s = [...xs].sort((a, b) => a - b);
  const at = (q: number) => s[Math.min(s.length - 1, Math.floor(q * s.length))]!;
  return { n: s.length, p50: at(0.5), p95: at(0.95), max: s[s.length - 1]! };
}

/** Frame intervals vs a 120 Hz vsync, counted like scripts/vsync.mjs (over = > 2.5 vsync). */
export function intervalsOf(frames: number[], vsync = 1000 / 120) {
  const iv: number[] = [];
  for (let i = 1; i < frames.length; i++) {
    const d = frames[i]! - frames[i - 1]!;
    if (d > 0.5) iv.push(d);
  }
  return {
    ...summarize(iv),
    fps: frames.length > 1 ? (1000 * (frames.length - 1)) / (frames.at(-1)! - frames[0]!) : 0,
    twoVsync: iv.filter((x) => x > 1.5 * vsync && x <= 2.5 * vsync).length,
    over2: iv.filter((x) => x > 2.5 * vsync).length,
  };
}
