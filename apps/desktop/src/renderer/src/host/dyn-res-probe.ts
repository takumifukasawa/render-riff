/**
 * T419c: GPU check of dynamic resolution through the debug tap (test hooks only,
 * `graph.dynResProbe`). The host graph (declareHostGraph, standalone, `present` included into an
 * off-screen 256x144 "canvas") renders the same 128x72 scene-linear pattern twice:
 *
 *   - a 256x144 view at `activeScale` 0.5 (the pattern drawn into the 128x72 active rect), and
 *   - a native 128x72 view (scale 1).
 *
 * Both should give the same picture: `tonemapped` / `encoded` read back through the debug tap
 * (which crops to the active rect, T419b) and the presented canvas (present scales the active
 * rect, resp. the whole 128x72 target, into the same letterboxed 256x144 rect). The result holds
 * only the differences (max / mean), so little crosses CDP.
 *
 * T419R: `grade` (vignette + chromatic aberration, both centred on the frame) and `fxaa` (the
 * FXAA encode in place of `encode`) run the same comparison through those passes.
 *
 * T419R2: `full` adds a user full-pass (`scene` placement, WGSL compiled by the caller from GLSL)
 * and renders several frames, so a shader that samples the scene (`rrSceneLod`) and its previous
 * frame (`rrPrevLod`) is compared too: UV 0..1 must span the active rect in both.
 *
 * Plain functions.
 */
import {
  addGraphPass,
  createRenderGraph,
  destroyGraph,
  readbackGraphTexture,
  runGraphFrame,
  activeSizeOf,
  type Size,
} from '@render-riff/render-graph';
import { addPostPass, createPostUser, setActiveViewport } from '@render-riff/render-graph/standard';
import { DEFAULT_FULL_PASS_SETTINGS, type GradeSettings } from '@render-riff/features';
import {
  declareHostGraph,
  ENCODE_FXAA,
  GRAPH_ENCODED,
  GRAPH_GRADED,
  GRAPH_OUTPUT,
  GRAPH_SCENE,
  GRAPH_TONEMAPPED,
  HOST_QUEUES,
  STANDALONE_EXCLUDE,
} from './host-graph';
import { fixedPostSettings } from './post-params';
import { probePostPass, type PostPassProbeSpec } from './post-pass-probe';

export interface DynResProbeSpec {
  /** Bloom on (default false: the post chain without the mip chain is texel-exact). */
  bloom?: boolean;
  /** T419R: grade settings over the defaults (e.g. vignette + CA). */
  grade?: Partial<GradeSettings>;
  /** T419R: the FXAA encode instead of `encode`. */
  fxaa?: boolean;
  /** T419R2: a user full-pass (WGSL of the `fragmentFull` template) run for `frames` frames. */
  full?: { wgsl: string; frames?: number; scale?: number };
  /** G5: user post passes added to the chain. */
  passes?: PostPassProbeSpec[];
}

export interface DiffStat {
  /** Largest absolute difference (float targets: linear value; 8-bit: 0..255). */
  max: number;
  mean: number;
}

export interface DynResProbeResult {
  /** Debug-tap size of the scaled view (= the active rect). */
  active: Size;
  native: Size;
  /** Mean of the scaled view's `encoded` bytes (sanity: the picture is not empty). */
  encodedMean: number;
  /** Mean of the scaled view's `tonemapped` (linear; bloom adds to it). */
  tonemappedMean: number;
  tonemapped: DiffStat;
  /** T419R: the grade output (linear). */
  graded: DiffStat;
  encoded: DiffStat;
  /** The presented 256x144 canvas (0..255). */
  output: DiffStat;
}

const BIG: Size = { width: 256, height: 144 };
const SMALL: Size = { width: 128, height: 72 };

/** The input: pixel (x, y) of the active rect = texel (x, y) of the 128x72 pattern. */
const INPUT_WGSL = /* wgsl */ `
@group(0) @binding(0) var pat: texture_2d<f32>;
@vertex fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
  let p = vec2f(f32((i << 1u) & 2u), f32(i & 2u));
  return vec4f(p * vec2f(2.0, -2.0) + vec2f(-1.0, 1.0), 0.0, 1.0);
}
@fragment fn fs(@builtin(position) pos: vec4f) -> @location(0) vec4f {
  let d = vec2i(textureDimensions(pat)) - vec2i(1);
  return vec4f(textureLoad(pat, min(vec2i(pos.xy), d), 0).rgb, 1.0);
}
`;

/** Smooth ramps + a bright 8x8 block (bloom source) + a few hard edges. Scene-linear. */
export function dynResPattern(w: number, h: number): Float32Array<ArrayBuffer> {
  const d = new Float32Array(w * h * 4);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      const block = Math.abs(x - w / 2) < 4 && Math.abs(y - h / 2) < 4;
      d[i] = block ? 6 : (x / w) * 0.8;
      d[i + 1] = block ? 6 : (y / h) * 0.6;
      d[i + 2] = block ? 6 : Math.floor(x / 16) % 2 === 0 ? 0.1 : 0.4;
      d[i + 3] = 1;
    }
  return d;
}

function meanOf(a: ArrayLike<number>): number {
  let sum = 0;
  for (let i = 0; i < a.length; i++) sum += Number(a[i]);
  return a.length ? sum / a.length : 0;
}

export function diffStat(a: ArrayLike<number>, b: ArrayLike<number>): DiffStat {
  if (a.length !== b.length) throw new Error(`diff: sizes differ (${a.length} vs ${b.length})`);
  let max = 0;
  let sum = 0;
  for (let i = 0; i < a.length; i++) {
    const e = Math.abs(Number(a[i]) - Number(b[i]));
    if (e > max) max = e;
    sum += e;
  }
  return { max, mean: a.length ? sum / a.length : 0 };
}

type Run = {
  size: Size;
  tonemapped: ArrayLike<number>;
  graded: ArrayLike<number>;
  encoded: ArrayLike<number>;
  output: Uint8Array;
};

async function runOnce(
  device: GPUDevice,
  format: GPUTextureFormat,
  pat: GPUTexture,
  resolution: Size,
  activeScale: number,
  spec: DynResProbeSpec,
): Promise<Run> {
  const g = createRenderGraph({ device, queues: HOST_QUEUES });
  const post = fixedPostSettings({ enabled: spec.bloom ?? false }, {}, spec.grade);
  const user = createPostUser({ device: () => device, acquire: () => Promise.resolve(device) });
  if (spec.full) {
    const full = { ...DEFAULT_FULL_PASS_SETTINGS, enabled: true, scale: spec.full.scale ?? 1 };
    post.fullPass = () => full;
    const applied = user.fullSlot.apply(spec.full.wgsl, 1);
    // the pipeline builds asynchronously; swap it in before the first frame
    while (user.fullSlot.revision() !== 1) {
      user.fullSlot.swap();
      await new Promise((r) => setTimeout(r, 5));
      const r = await Promise.race([applied, Promise.resolve(null)]);
      if (r && r.status !== 'applied')
        throw new Error(`full pass: ${r.status} ${JSON.stringify(r.messages)}`);
    }
  }
  declareHostGraph(g, format, post, user);
  for (const p of spec.passes ?? []) addPostPass(g, probePostPass(p));
  const module = device.createShaderModule({ label: 'dyn-res probe', code: INPUT_WGSL });
  let pipeline: GPURenderPipeline | null = null;
  let group: GPUBindGroup | null = null;
  addGraphPass(g, {
    name: 'dyn-res-probe',
    queue: 'transparent',
    writes: [GRAPH_SCENE],
    encode(encoder, ctx) {
      const scene = ctx.resources.texture(GRAPH_SCENE);
      pipeline ??= device.createRenderPipeline({
        label: 'dyn-res probe',
        layout: 'auto',
        vertex: { module, entryPoint: 'vs' },
        fragment: { module, entryPoint: 'fs', targets: [{ format: scene.format }] },
      });
      group ??= device.createBindGroup({
        layout: pipeline.getBindGroupLayout(0),
        entries: [{ binding: 0, resource: pat.createView() }],
      });
      const pass = encoder.beginRenderPass({
        label: 'dyn-res probe',
        colorAttachments: [{ view: scene.mip(0), loadOp: 'clear', storeOp: 'store' }],
      });
      setActiveViewport(pass, activeSizeOf(ctx.activeRect, ctx.renderSize, scene));
      pass.setPipeline(pipeline);
      pass.setBindGroup(0, group);
      pass.draw(3);
      pass.end();
    },
  });
  const out = device.createTexture({
    label: 'dyn-res probe canvas',
    size: [BIG.width, BIG.height],
    format,
    usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
  });
  const buf = device.createBuffer({
    label: 'dyn-res probe canvas read',
    size: BIG.width * BIG.height * 4,
    usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
  });
  const view = {
    name: 'dyn-res-probe',
    camera: null,
    resolution,
    activeScale,
    exclude: [
      ...STANDALONE_EXCLUDE.filter((p) => p !== 'present' && !(spec.fxaa && p === ENCODE_FXAA)),
      ...(spec.fxaa ? ['encode'] : []),
    ],
    external: { [GRAPH_OUTPUT]: out },
  };
  try {
    for (let i = 0; i < (spec.full?.frames ?? 1); i++)
      runGraphFrame(g, [view], { time: 0, dt: 0, frameIndex: i });
    const enc = device.createCommandEncoder({ label: 'dyn-res probe canvas read' });
    enc.copyTextureToBuffer({ texture: out }, { buffer: buf, bytesPerRow: BIG.width * 4 }, [
      BIG.width,
      BIG.height,
    ]);
    device.queue.submit([enc.finish()]);
    const [tm, gr, en] = await Promise.all([
      readbackGraphTexture(g, view.name, GRAPH_TONEMAPPED),
      readbackGraphTexture(g, view.name, GRAPH_GRADED),
      readbackGraphTexture(g, view.name, GRAPH_ENCODED),
      buf.mapAsync(GPUMapMode.READ),
    ]);
    const output = new Uint8Array(buf.getMappedRange().slice(0));
    buf.unmap();
    return {
      size: { width: en.width, height: en.height },
      tonemapped: tm.data,
      graded: gr.data,
      encoded: en.data,
      output,
    };
  } finally {
    destroyGraph(g);
    user.fullSlot.dispose();
    user.gradeSlot.dispose();
    out.destroy();
    buf.destroy();
  }
}

export async function dynResProbe(
  device: GPUDevice,
  format: GPUTextureFormat,
  spec: DynResProbeSpec = {},
): Promise<DynResProbeResult> {
  const pat = device.createTexture({
    label: 'dyn-res probe pattern',
    size: [SMALL.width, SMALL.height],
    format: 'rgba32float',
    usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
  });
  device.queue.writeTexture(
    { texture: pat },
    dynResPattern(SMALL.width, SMALL.height),
    { bytesPerRow: SMALL.width * 16 },
    [SMALL.width, SMALL.height],
  );
  try {
    const scaled = await runOnce(device, format, pat, BIG, 0.5, spec);
    const native = await runOnce(device, format, pat, SMALL, 1, spec);
    return {
      active: scaled.size,
      native: native.size,
      encodedMean: meanOf(scaled.encoded),
      tonemappedMean: meanOf(scaled.tonemapped),
      tonemapped: diffStat(scaled.tonemapped, native.tonemapped),
      graded: diffStat(scaled.graded, native.graded),
      encoded: diffStat(scaled.encoded, native.encoded),
      output: diffStat(scaled.output, native.output),
    };
  } finally {
    pat.destroy();
  }
}
