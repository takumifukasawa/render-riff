/**
 * Render-graph test hook (T404), part of `window.__renderRiffTest` (test-hooks build only):
 *
 *   graph.json()                      graph JSON of the last frame's views (render sizes, passes)
 *   graph.setResolution(preset)       as the HUD control (protocol `render.resolution`)
 *   graph.version(view, name)         allocation version of a view's resource (bumps on realloc)
 *   graph.probe()                     debug tap on a KNOWN input: a separate small graph on the
 *                                     host device clears rgba8unorm / rgba16float / depth32float
 *                                     targets to fixed values and reads them back (padded rows,
 *                                     half decode, a sub-region)
 *   graph.compareCanvas(view, surface) at the next frame: debug-tap readback of the view's
 *                                     `encoded` (sRGB) + the canvas pixels inside the letterbox
 *                                     rect, and `graded` (display-linear post output, T407)
 *                                     re-encoded on the CPU vs `encoded`
 *   graph.hdrProbe()                  T405 (A1 + capture round trip): a 256x144 graph built like
 *                                     the host's (declareHostGraph: linear rgba16float scene ->
 *                                     encode) with one test pass that writes a capture texture
 *                                     (real upload + rgba8unorm-srgb view) and an emissive 4.0
 *                                     into `scene`; reads back `scene` and `encoded` (post with
 *                                     bloom off + tonemap `none`: the T405 round trip)
 *   graph.setPost(values | null)      T407: set host post params by global id (`bloom.enabled`,
 *                                     `tonemap.mode`, ...); null = back to the defaults
 *   graph.timings()                   T407: the host graph's frame span + per-pass ms
 *   graph.postTiming(o)               T407: GPU cost of the post chain alone: a host graph at
 *                                     o.width x o.height, frames run one at a time (submit ->
 *                                     onSubmittedWorkDone wall ms), alternating blocks with the
 *                                     defaults (bloom + ACES) and with bloom off + tonemap none
 *   graph.vfxModuleProbe(spec)         G2a: a lane post kernel with / without a custom module (GPU)
 *   graph.vfxValueProbe(spec)          VX3a: a VFX lane with its value table opened / closed (own device)
 *   graph.vfxLaneSwapProbe(spec)       G1a: a VFX lane rebuilt (rebuildLaneVfxLayer) under a rAF loop
 *   graph.gbufferTiming(o)            T414: GPU ms of a full-screen G-buffer write + lighting
 *                                     read per candidate layout (gbuffer-probe.ts)
 *   graph.postProbe(spec)             T407 (A2, A3): a 256x144 host graph (declareHostGraph) with
 *                                     fixed post settings; a test pass writes a pattern (impulse
 *                                     block / patches / non-finite texels) into `scene`; reads
 *                                     back `tonemapped`, `graded`, `encoded` and the bloom mips
 *                                     (`passes`: G5 user post passes from WGSL)
 *   graph.addPostPass(spec)           G5: a user post pass from WGSL on the live host graph;
 *   graph.removePostPasses()          takes all of them out again
 *   graph.postHistoryProbe(spec, steps)  G5P1b: a pass that reads `prev`, frame by frame
 *   graph.stats()                     host stats (per-view executed frames: `viewFrames`)
 *   graph.diffViews(a, b)             at the next frame: both views' `encoded` (sRGB) targets read back,
 *                                     b resampled (nearest) to a's size, mean |a - b| (T421)
 *   graph.keyOnSurface(surface, key, n) dispatch n keydown events on the window of a surface's
 *                                     canvas (a monitor window: its own input binding), T421.
 *                                     Never `window.open(name)` to reach a monitor: reusing a
 *                                     named window focuses it.
 *
 *   graph.sample(view, name, region?) T409: at the next frame, debug-tap readback of a named
 *                                     resource of the live host graph (`scene`, `graded`,
 *                                     `tonemapped`, ...): mean RGBA of the region (default
 *                                     the whole target) and whether every texel is finite
 *   graph.read(view, name, region)    T415: the same readback, raw texels (shadow mask e2e)
 *
 * Plain functions over the host (no class).
 */
import {
  createRenderGraph,
  declareResource,
  addGraphPass,
  runGraphFrame,
  readbackGraphTexture,
  destroyGraph,
  graphHandle,
  getGraphPass,
  graphTimings,
} from '@render-riff/render-graph';
import {
  addPostPass,
  bloomLevelCount,
  clearPass,
  POST_NAMES,
  type BloomSettings,
  type TonemapSettings,
} from '@render-riff/render-graph/standard';
import type { ParamValue } from '@render-riff/params';
import type { GraphJSON, GraphPass, GraphTimings } from '@render-riff/render-graph';
import { linearToSrgb } from '@render-riff/gpu-pass';
import { captureTextureView, createCaptureTexture } from '../capture/capture-textures';
import {
  declareHostGraph,
  GRAPH_ENCODED,
  GRAPH_GRADED,
  GRAPH_SCENE,
  GRAPH_TONEMAPPED,
  HOST_QUEUES,
  STANDALONE_EXCLUDE,
} from './host-graph';
import { fixedPostSettings } from './post-params';
import {
  postHistoryProbe,
  probePostPass,
  type PostHistoryProbeResult,
  type PostHistoryStep,
  type PostPassProbeSpec,
} from './post-pass-probe';
import {
  createPostHistories,
  disposePostHistories,
  postHistoryBytes,
} from '@render-riff/render-graph/standard';
import { gbufferTiming, type GBufferTimingOptions, type GBufferTimingRow } from './gbuffer-probe';
import {
  vfxModuleProbe,
  type VfxModuleProbeResult,
  type VfxModuleProbeSpec,
} from './vfx-module-probe';
import {
  vfxLaneSwapProbe,
  vfxValueProbe,
  type VfxLaneSwapProbeResult,
  type VfxLaneSwapProbeSpec,
} from './vfx-lane-swap-probe';
import type { PanicMode } from './panic';
import type { HostStats, RenderHost } from './render-host';
import {
  addPostPassRenderHost,
  afterNextGraphFrameRenderHost,
  graphJSONRenderHost,
  graphRenderHost,
  loseDeviceForTestRenderHost,
  statsRenderHost,
  resetFailedPassesRenderHost,
  setRenderResolutionRenderHost,
  setDynamicResolutionRenderHost,
  setDynResGpuMsForTestRenderHost,
  deviceRenderHost,
  formatRenderHost,
} from './render-host';
import { dynResProbe, type DynResProbeResult, type DynResProbeSpec } from './dyn-res-probe';
import { letterbox, type RenderResolutionPreset } from './render-resolution';
import type { SurfaceName } from './surfaces';
import { getOutputSurfaces, canvasOutputSurfaces } from './surfaces';

export interface ProbeResult {
  rgba8: { width: number; height: number; uniform: boolean; first: number[] };
  rgba16f: { width: number; height: number; uniform: boolean; first: number[] };
  depth: { width: number; height: number; uniform: boolean; first: number[] };
  region: { width: number; height: number; values: number };
}

export interface CanvasCompare {
  format: string;
  render: { width: number; height: number };
  canvas: { width: number; height: number };
  rect: { x: number; y: number; width: number; height: number };
  /** Compared only when the rect is 1:1 with the render target (`native`). */
  compared: boolean;
  /** Canvas vs `encoded`, 0..255 per channel. */
  maxDiff: number;
  diffPixels: number;
  /** `graded` (display-linear) sRGB-encoded on the CPU vs `encoded` (the GPU encode), 0..255. */
  encodeMaxDiff: number;
  /** Largest linear value in `scene` (> 1 = HDR content). */
  sceneMax: number;
  /** Mean of the canvas RGB inside the rect (0..255): "not black". */
  meanCanvas: number;
  /** Fraction of the rect's pixels with a channel above BRIGHT (thin lines are not black). */
  brightFraction: number;
}

export interface TargetSummary {
  width: number;
  height: number;
  /** Mean RGB (0..255). */
  mean: number;
  brightFraction: number;
}

export interface ViewDiff {
  a: TargetSummary;
  b: TargetSummary;
  /** Mean |a - b| over RGB (0..255), b sampled at a's pixel centres. */
  meanAbsDiff: number;
}

/** Failure-mode hooks (T410): lose the device, make a pass throw, read the host's failure stats. */
export interface FailureTestHook {
  /** `device.destroy()`: the host recovers on a new device without a restart. */
  loseDevice(): void;
  /** Host stats (recovery, panic, postFallback, failedPasses). */
  stats(): HostStats;
  /** Make graph pass `name` throw in its encode from now on (disabled by the graph until reset). */
  breakPass(name: string): void;
  /** Undo `breakPass` and give every disabled pass another try. */
  repairPasses(): void;
  /** `panic.set` without going through the protocol. */
  setPanic(mode: PanicMode): void;
  /** Post chain params by global id. */
  postValues(): Record<string, ParamValue>;
}

export interface GraphTestHook {
  failure: FailureTestHook;
  json(): GraphJSON | null;
  setResolution(p: RenderResolutionPreset): void;
  version(view: string, name: string): number | null;
  probe(): Promise<ProbeResult>;
  compareCanvas(view: string, surface: SurfaceName): Promise<CanvasCompare>;
  hdrProbe(): Promise<HdrProbeResult>;
  setPost(values: Record<string, ParamValue> | null): void;
  /** The host graph's timings (frame span + per-pass GPU / CPU ms). */
  timings(): GraphTimings | null;
  postProbe(spec: PostProbeSpec): Promise<PostProbeResult>;
  /** G5: add a user post pass from WGSL to the live host graph. */
  addPostPass(spec: PostPassProbeSpec): void;
  removePostPasses(): void;
  /** G5P1b: bytes of the histories of the passes `addPostPass` added with `prev`. */
  postHistoryBytes(): number;
  postHistoryProbe(
    spec: PostPassProbeSpec,
    steps: PostHistoryStep[],
  ): Promise<PostHistoryProbeResult>;
  /** T419c: 256x144 at activeScale 0.5 vs native 128x72 through the debug tap (dyn-res-probe.ts). */
  dynResProbe(spec?: DynResProbeSpec): Promise<DynResProbeResult>;
  /** T419c: `render.dynamicResolution` on / off (the function `param.set` calls). */
  setDynamicResolution(on: boolean): void;
  /** T419c: force the GPU ms the dynamic-resolution controller sees (null = real timings). */
  setDynResGpuMs(ms: number | null): void;
  postTiming(o: PostTimingOptions): Promise<PostTimingResult>;
  /** T414: G-buffer write + lighting read GPU ms per candidate layout (gbuffer-probe.ts). */
  gbufferTiming(o: GBufferTimingOptions): Promise<GBufferTimingRow[]>;
  /** G2a: a lane post kernel with a custom module vs without it on the GPU (vfx-module-probe.ts). */
  vfxModuleProbe(spec: VfxModuleProbeSpec): Promise<VfxModuleProbeResult>;
  /** VX3a: a lane driven by ops with its value table opened and closed (vfx-lane-swap-probe.ts). */
  vfxValueProbe: typeof vfxValueProbe;
  /** G1a: a lane rebuilt through rebuildLaneVfxLayer while frames run (vfx-lane-swap-probe.ts). */
  vfxLaneSwapProbe(spec: VfxLaneSwapProbeSpec): Promise<VfxLaneSwapProbeResult>;
  sample(
    view: string,
    name: string,
    region?: { x: number; y: number; width: number; height: number },
  ): Promise<SampleResult>;
  /**
   * T415: at the next frame, the raw texels of a region (row-major, `channels` per texel; floats
   * for float / depth formats, 0..1 for 8-bit). Keep regions small (the result crosses CDP).
   */
  read(
    view: string,
    name: string,
    region: { x: number; y: number; width: number; height: number },
  ): Promise<ReadResult>;
  stats(): HostStats;
  diffViews(a: string, b: string): Promise<ViewDiff>;
  keyOnSurface(surface: SurfaceName, key: string, times?: number): boolean;
}

export interface SampleResult {
  width: number;
  height: number;
  /** Mean RGBA over the region. */
  mean: [number, number, number, number];
  /** Texel (0, 0) of the region. */
  first: [number, number, number, number];
  finite: boolean;
}

export interface ReadResult {
  width: number;
  height: number;
  channels: number;
  data: number[];
}

/** One probed texel: `scene` (linear RGBA, float) and `encoded` (sRGB RGBA, 0..255). */
export interface ProbeTexel {
  scene: number[];
  encoded: number[];
}

export interface HdrProbeResult {
  size: { width: number; height: number };
  sceneFormat: string;
  encodedFormat: string;
  /** The capture texels as uploaded (sRGB bytes, RGBA). */
  captureBytes: number[][];
  /** Per capture texel: what the scene / encoded targets hold where it was drawn. */
  capture: ProbeTexel[];
  /** Where the emissive (4.0, 4.0, 4.0) was written. */
  emissive: ProbeTexel;
}

/** A channel above this (0..255) counts as "bright" (the clear colour is about 5). */
const BRIGHT = 40;

const PROBE_W = 250; // 250 x 4 B = 1000 B rows: the readback must remove the 256 B padding
const PROBE_H = 144;

function summary(data: ArrayLike<number>, channels: number, width: number, height: number) {
  const first = Array.from({ length: channels }, (_, i) => data[i]!);
  let uniform = data.length === width * height * channels;
  for (let i = 0; uniform && i < data.length; i++)
    if (data[i] !== first[i % channels]) uniform = false;
  return { width, height, uniform, first };
}

async function probe(device: GPUDevice): Promise<ProbeResult> {
  const g = createRenderGraph({ device });
  declareResource(g, { kind: 'texture', name: 'c8', format: 'rgba8unorm' });
  declareResource(g, {
    kind: 'texture',
    name: 'c16',
    format: 'rgba16float',
  });
  declareResource(g, { kind: 'texture', name: 'd', format: 'depth32float' });
  addGraphPass(
    g,
    clearPass({ name: 'clear8', color: 'c8', clearColor: { r: 1, g: 0.6, b: 0.2, a: 1 } }),
  );
  addGraphPass(
    g,
    clearPass({
      name: 'clear16',
      color: 'c16',
      depth: 'd',
      clearColor: { r: 4, g: -1, b: 0.25, a: 1 },
    }),
  );
  const view = { name: 'probe', camera: null, resolution: { width: PROBE_W, height: PROBE_H } };
  try {
    runGraphFrame(g, [view], { time: 0, dt: 0, frameIndex: 0 });
    const [a, b, d, r] = await Promise.all([
      readbackGraphTexture(g, 'probe', 'c8'),
      readbackGraphTexture(g, 'probe', 'c16'),
      readbackGraphTexture(g, 'probe', 'd'),
      readbackGraphTexture(g, 'probe', 'c16', { x: 10, y: 20, width: 7, height: 5 }),
    ]);
    return {
      rgba8: summary(a.data, a.channels, a.width, a.height),
      rgba16f: summary(b.data, b.channels, b.width, b.height),
      depth: summary(d.data, d.channels, d.width, d.height),
      region: { width: r.width, height: r.height, values: r.data.length },
    };
  } finally {
    destroyGraph(g);
  }
}

/**
 * After the next graph frame that executed `view` (a view with a rate divisor skips frames; a
 * WebGPU canvas only holds a readable image in the task of the frame that drew it).
 */
function afterFrameOf(host: RenderHost, view: string, cb: () => void, tries = 16): void {
  afterNextGraphFrameRenderHost(host, () => {
    const ran = graphJSONRenderHost(host)?.views.some((v) => v.name === view) ?? false;
    if (ran || tries <= 0) cb();
    else afterFrameOf(host, view, cb, tries - 1);
  });
}

function compareCanvas(
  host: RenderHost,
  view: string,
  surface: SurfaceName,
): Promise<CanvasCompare> {
  return new Promise((resolve, reject) => {
    afterFrameOf(host, view, () => {
      const g = graphRenderHost(host);
      const canvas = canvasOutputSurfaces(getOutputSurfaces(), surface);
      const h = g ? graphHandle(g, view, GRAPH_ENCODED) : undefined;
      if (!g || !canvas || !h || h.kind !== 'texture') {
        reject(new Error(`no ${view}/${GRAPH_ENCODED} or no ${surface} canvas`));
        return;
      }
      const render = { width: h.width, height: h.height };
      const size = { width: canvas.width, height: canvas.height };
      const rect = letterbox(render, size);
      // same task as the submit: the copy reads this frame, the canvas still shows it
      const tap = Promise.all([
        readbackGraphTexture(g, view, GRAPH_ENCODED),
        readbackGraphTexture(g, view, GRAPH_SCENE),
        readbackGraphTexture(g, view, GRAPH_GRADED),
      ]);
      const c2 = new OffscreenCanvas(rect.width, rect.height);
      const ctx = c2.getContext('2d', { willReadFrequently: true })!;
      ctx.drawImage(canvas, rect.x, rect.y, rect.width, rect.height, 0, 0, rect.width, rect.height);
      const px = ctx.getImageData(0, 0, rect.width, rect.height).data;
      tap
        .then(([rb, scene, graded]) => {
          const compared = rect.width === rb.width && rect.height === rb.height;
          const bgra = rb.format.startsWith('bgra');
          let maxDiff = 0;
          let diffPixels = 0;
          let sum = 0;
          let bright = 0;
          for (let i = 0; i < rect.width * rect.height; i++) {
            const o = i * 4;
            sum += px[o]! + px[o + 1]! + px[o + 2]!;
            if (Math.max(px[o]!, px[o + 1]!, px[o + 2]!) > BRIGHT) bright++;
            if (!compared) continue;
            const r = rb.data[bgra ? o + 2 : o]!;
            const b = rb.data[bgra ? o : o + 2]!;
            const d = Math.max(
              Math.abs(px[o]! - r),
              Math.abs(px[o + 1]! - rb.data[o + 1]!),
              Math.abs(px[o + 2]! - b),
            );
            if (d > 0) diffPixels++;
            if (d > maxDiff) maxDiff = d;
          }
          // the GPU encode vs the CPU sRGB curve on the same frame's post output
          const enc = encodeDiff(graded.data, rb.data, bgra, rb.width * rb.height);
          const texels = scene.width * scene.height;
          let sceneMax = 0;
          for (let i = 0; i < texels; i++)
            for (let c = 0; c < 3; c++) sceneMax = Math.max(sceneMax, scene.data[i * 4 + c]!);
          resolve({
            encodeMaxDiff: enc.encodeMaxDiff,
            sceneMax,
            format: rb.format,
            render,
            canvas: size,
            rect,
            compared,
            maxDiff,
            diffPixels,
            meanCanvas: sum / (3 * rect.width * rect.height),
            brightFraction: bright / (rect.width * rect.height),
          });
        })
        .catch(reject);
    });
  });
}

interface Rgb {
  width: number;
  height: number;
  /** RGB at pixel i (0..255). */
  at(i: number): [number, number, number];
}

async function readRgb(host: RenderHost, view: string): Promise<Rgb> {
  const g = graphRenderHost(host);
  if (!g) throw new Error('no graph');
  const rb = await readbackGraphTexture(g, view, GRAPH_ENCODED);
  const bgra = rb.format.startsWith('bgra');
  const k = rb.data instanceof Uint8Array ? 1 : 255; // float targets: 0..1 -> 0..255
  const c = rb.channels;
  return {
    width: rb.width,
    height: rb.height,
    at: (i) => {
      const o = i * c;
      const r = rb.data[bgra ? o + 2 : o]! * k;
      const b = rb.data[bgra ? o : o + 2]! * k;
      return [r, rb.data[o + 1]! * k, b];
    },
  };
}

function summarize(t: Rgb): TargetSummary {
  let sum = 0;
  let bright = 0;
  const n = t.width * t.height;
  for (let i = 0; i < n; i++) {
    const [r, g, b] = t.at(i);
    sum += r + g + b;
    if (Math.max(r, g, b) > BRIGHT) bright++;
  }
  return { width: t.width, height: t.height, mean: sum / (3 * n), brightFraction: bright / n };
}

function diffViews(host: RenderHost, a: string, b: string): Promise<ViewDiff> {
  return new Promise((resolve, reject) => {
    afterFrameOf(host, a, () => {
      Promise.all([readRgb(host, a), readRgb(host, b)])
        .then(([ta, tb]) => {
          let sum = 0;
          for (let y = 0; y < ta.height; y++) {
            const by = Math.min(tb.height - 1, Math.floor(((y + 0.5) * tb.height) / ta.height));
            for (let x = 0; x < ta.width; x++) {
              const bx = Math.min(tb.width - 1, Math.floor(((x + 0.5) * tb.width) / ta.width));
              const pa = ta.at(y * ta.width + x);
              const pb = tb.at(by * tb.width + bx);
              sum += Math.abs(pa[0] - pb[0]) + Math.abs(pa[1] - pb[1]) + Math.abs(pa[2] - pb[2]);
            }
          }
          resolve({
            a: summarize(ta),
            b: summarize(tb),
            meanAbsDiff: sum / (3 * ta.width * ta.height),
          });
        })
        .catch(reject);
    });
  });
}

function encodeDiff(
  linear: ArrayLike<number>,
  encoded: ArrayLike<number>,
  bgra: boolean,
  texels: number,
): { encodeMaxDiff: number } {
  let encodeMaxDiff = 0;
  for (let i = 0; i < texels; i++) {
    for (let c = 0; c < 3; c++) {
      const v = linear[i * 4 + c]!;
      const want = Math.round(linearToSrgb(Math.min(1, Math.max(0, v))) * 255);
      const got = encoded[i * 4 + (bgra ? 2 - c : c)]!;
      encodeMaxDiff = Math.max(encodeMaxDiff, Math.abs(want - got));
    }
  }
  return { encodeMaxDiff };
}

const HDR_W = 256; // A1: 256x144
const HDR_H = 144;
/** sRGB bytes of the probe capture texture (RGBA): mid tones, the linear segment, white. */
const PROBE_CAPTURE: number[][] = [
  [51, 128, 204, 255],
  [5, 10, 250, 255],
  [255, 255, 255, 255],
  [200, 100, 30, 255],
];
const EMISSIVE = 4.0;

/** Left half: the capture texels in 4 columns (32 px each); right half: emissive 4.0. */
const HDR_PROBE_WGSL = /* wgsl */ `
@group(0) @binding(0) var cap: texture_2d<f32>;
@group(0) @binding(1) var samp: sampler;
@vertex fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
  let p = vec2f(f32((i << 1u) & 2u), f32(i & 2u));
  return vec4f(p * vec2f(2.0, -2.0) + vec2f(-1.0, 1.0), 0.0, 1.0);
}
@fragment fn fs(@builtin(position) pos: vec4f) -> @location(0) vec4f {
  if (pos.x >= ${HDR_W / 2}.0) { return vec4f(vec3f(${EMISSIVE.toFixed(1)}), 1.0); }
  let col = floor(pos.x / 32.0);
  // texel centre, filtering sampler: the path the stage-3 passes take (decode before filtering)
  let uv = vec2f((col + 0.5) / ${PROBE_CAPTURE.length}.0, 0.5);
  return vec4f(textureSampleLevel(cap, samp, uv, 0.0).rgb, 1.0);
}
`;

async function hdrProbe(
  device: GPUDevice,
  canvasFormat: GPUTextureFormat,
): Promise<HdrProbeResult> {
  const n = PROBE_CAPTURE.length;
  const cap = createCaptureTexture(device, 'rgb', n, 1);
  // the real upload path: an image source copied with copyExternalImageToTexture
  const bmp = await createImageBitmap(
    new ImageData(new Uint8ClampedArray(PROBE_CAPTURE.flat()), n, 1),
    { colorSpaceConversion: 'none', premultiplyAlpha: 'none' },
  );
  device.queue.copyExternalImageToTexture({ source: bmp }, { texture: cap }, [n, 1]);
  bmp.close();
  const module = device.createShaderModule({ label: 'hdr probe', code: HDR_PROBE_WGSL });
  const g = createRenderGraph({ device, queues: HOST_QUEUES });
  // the T405 round trip: no bloom, tonemap `none` (= the old clamp)
  declareHostGraph(g, canvasFormat, fixedPostSettings({ enabled: false }, { mode: 'none' }));
  let pipeline: GPURenderPipeline | null = null;
  let group: GPUBindGroup | null = null;
  addGraphPass(g, {
    name: 'hdr-probe',
    queue: 'transparent',
    writes: [GRAPH_SCENE],
    encode(encoder, ctx) {
      const scene = ctx.resources.texture(GRAPH_SCENE);
      pipeline ??= device.createRenderPipeline({
        label: 'hdr probe',
        layout: 'auto',
        vertex: { module, entryPoint: 'vs' },
        fragment: { module, entryPoint: 'fs', targets: [{ format: scene.format }] },
      });
      group ??= device.createBindGroup({
        layout: pipeline.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: captureTextureView(cap, 'rgb') },
          {
            binding: 1,
            resource: device.createSampler({ magFilter: 'linear', minFilter: 'linear' }),
          },
        ],
      });
      const pass = encoder.beginRenderPass({
        label: 'hdr probe',
        colorAttachments: [{ view: scene.mip(0), loadOp: 'clear', storeOp: 'store' }],
      });
      pass.setPipeline(pipeline);
      pass.setBindGroup(0, group);
      pass.draw(3);
      pass.end();
    },
  });
  const view = {
    name: 'hdr-probe',
    camera: null,
    resolution: { width: HDR_W, height: HDR_H },
    exclude: STANDALONE_EXCLUDE, // no canvas: `encoded` is the last target
  };
  try {
    runGraphFrame(g, [view], { time: 0, dt: 0, frameIndex: 0 });
    const [scene, encoded] = await Promise.all([
      readbackGraphTexture(g, view.name, GRAPH_SCENE),
      readbackGraphTexture(g, view.name, GRAPH_ENCODED),
    ]);
    const bgra = encoded.format.startsWith('bgra');
    const at = (x: number, y: number): ProbeTexel => {
      const o = (y * HDR_W + x) * 4;
      const e = Array.from(encoded.data.subarray(o, o + 4));
      return {
        scene: Array.from(scene.data.subarray(o, o + 4)),
        encoded: bgra ? [e[2]!, e[1]!, e[0]!, e[3]!] : e,
      };
    };
    const y = HDR_H / 2;
    return {
      size: { width: scene.width, height: scene.height },
      sceneFormat: scene.format,
      encodedFormat: encoded.format,
      captureBytes: PROBE_CAPTURE,
      capture: PROBE_CAPTURE.map((_, i) => at(i * 32 + 16, y)),
      emissive: at((HDR_W * 3) / 4, y),
    };
  } finally {
    destroyGraph(g);
    cap.destroy();
  }
}

/** T407 post probe input. Values are scene-linear (grey unless `rgb`). */
export type PostPattern =
  /** `value` in a `size` x `size` block centred at (128, 72) (even-aligned), 0 elsewhere. */
  | { kind: 'impulse'; value: number; size: number }
  /** Vertical stripes: `values[i]` (grey) in column band i of equal width. */
  | { kind: 'patches'; values: number[] }
  /** 0.5 grey with NaN / +Inf / -Inf / +-1e6 texels scattered, and a 16x16 NaN block. */
  | { kind: 'nonfinite' };

export interface PostProbeSpec {
  pattern: PostPattern;
  bloom?: Partial<BloomSettings>;
  tonemap?: Partial<TonemapSettings>;
  /** G5: user post passes added to the chain. */
  passes?: PostPassProbeSpec[];
}

export interface PostProbeResult {
  size: { width: number; height: number };
  /** `tonemapped` (display-linear, before grade) RGBA floats, row-major. */
  tonemapped: number[];
  /** `encoded` (sRGB bytes) as RGBA (bgra canvases swapped back). */
  encoded: number[];
  /** Every value finite, per resource (`bloom/<mip>` for the levels run, `bloomCombine/0`). */
  finite: Record<string, boolean>;
  /** Largest RGB value per resource (finite ones). */
  max: Record<string, number>;
  levels: number;
}

const POST_W = 256;
const POST_H = 144;

const POST_PROBE_WGSL = /* wgsl */ `
@group(0) @binding(0) var pat: texture_2d<f32>;
@vertex fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
  let p = vec2f(f32((i << 1u) & 2u), f32(i & 2u));
  return vec4f(p * vec2f(2.0, -2.0) + vec2f(-1.0, 1.0), 0.0, 1.0);
}
@fragment fn fs(@builtin(position) pos: vec4f) -> @location(0) vec4f {
  return vec4f(textureLoad(pat, vec2i(pos.xy), 0).rgb, 1.0);
}
`;

function postPattern(p: PostPattern, w: number, h: number): Float32Array<ArrayBuffer> {
  const d = new Float32Array(w * h * 4);
  const set = (x: number, y: number, v: number) => {
    const o = (y * w + x) * 4;
    d[o] = v;
    d[o + 1] = v;
    d[o + 2] = v;
    d[o + 3] = 1;
  };
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) set(x, y, 0);
  if (p.kind === 'impulse') {
    const x0 = w / 2 - p.size / 2;
    const y0 = h / 2 - p.size / 2;
    for (let y = 0; y < p.size; y++) for (let x = 0; x < p.size; x++) set(x0 + x, y0 + y, p.value);
  } else if (p.kind === 'patches') {
    const band = w / p.values.length;
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++)
        set(x, y, p.values[Math.min(p.values.length - 1, Math.floor(x / band))]!);
  } else {
    const bad = [NaN, Infinity, -Infinity, 1e6, -1e6];
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) set(x, y, 0.5);
    let k = 0;
    for (let y = 3; y < h; y += 7)
      for (let x = (y * 5) % 11; x < w; x += 11) set(x, y, bad[k++ % bad.length]!);
    for (let y = 60; y < 76; y++) for (let x = 40; x < 56; x++) set(x, y, NaN);
    // one channel only non-finite as well
    d[(10 * w + 10) * 4 + 1] = NaN;
    d[(12 * w + 20) * 4 + 2] = Infinity;
  }
  return d;
}

export interface PostTimingOptions {
  width: number;
  height: number;
  /** Frames per setting (split into alternating blocks of 10). */
  frames: number;
}

export interface PostTimingResult {
  /** Median / mean submit -> GPU-done wall ms per frame. */
  on: { median: number; mean: number };
  off: { median: number; mean: number };
  /**
   * GPU ms between the end of the pattern pass and the end of a marker render pass after
   * `grade` (render-pass timestampWrites; null without `timestamp-query`).
   */
  gpuOn: { median: number; mean: number } | null;
  gpuOff: { median: number; mean: number } | null;
}

async function postTiming(
  device: GPUDevice,
  canvasFormat: GPUTextureFormat,
  o: PostTimingOptions,
): Promise<PostTimingResult> {
  const pat = device.createTexture({
    label: 'post timing pattern',
    size: [o.width, o.height],
    format: 'rgba32float',
    usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
  });
  device.queue.writeTexture(
    { texture: pat },
    postPattern({ kind: 'patches', values: [0.05, 0.5, 2, 10, 0.2, 40] }, o.width, o.height),
    { bytesPerRow: o.width * 16 },
    [o.width, o.height],
  );
  const bloom = { ...fixedPostSettings().bloom() };
  const tone = { ...fixedPostSettings().tonemap() };
  const g = createRenderGraph({ device, queues: HOST_QUEUES });
  declareHostGraph(g, canvasFormat, { bloom: () => bloom, tonemap: () => tone });
  const module = device.createShaderModule({ label: 'post timing', code: POST_PROBE_WGSL });
  let pipeline: GPURenderPipeline | null = null;
  let group: GPUBindGroup | null = null;
  addGraphPass(g, {
    name: 'post-timing',
    queue: 'transparent',
    writes: [GRAPH_SCENE],
    encode(encoder, ctx) {
      const scene = ctx.resources.texture(GRAPH_SCENE);
      pipeline ??= device.createRenderPipeline({
        label: 'post timing',
        layout: 'auto',
        vertex: { module, entryPoint: 'vs' },
        fragment: { module, entryPoint: 'fs', targets: [{ format: scene.format }] },
      });
      group ??= device.createBindGroup({
        layout: pipeline.getBindGroupLayout(0),
        entries: [{ binding: 0, resource: pat.createView() }],
      });
      const pass = encoder.beginRenderPass({
        label: 'post timing',
        colorAttachments: [{ view: scene.mip(0), loadOp: 'clear', storeOp: 'store' }],
        timestampWrites: qs ? { querySet: qs, endOfPassWriteIndex: 0 } : undefined,
      });
      pass.setPipeline(pipeline);
      pass.setBindGroup(0, group);
      pass.draw(3);
      pass.end();
    },
  });
  const ts = device.features.has('timestamp-query');
  const qs = ts ? device.createQuerySet({ type: 'timestamp', count: 2 }) : null;
  const qResolve = ts
    ? device.createBuffer({
        size: 16,
        usage: GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC,
      })
    : null;
  const qRead = ts
    ? device.createBuffer({ size: 16, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST })
    : null;
  declareResource(g, {
    kind: 'texture',
    name: 'post-timing-marker',
    size: { width: 1, height: 1 },
  });
  addGraphPass(
    g,
    {
      name: 'post-timing-marker',
      queue: 'post',
      writes: ['post-timing-marker'],
      encode(encoder, ctx) {
        encoder
          .beginRenderPass({
            label: 'post timing marker',
            colorAttachments: [
              {
                view: ctx.resources.texture('post-timing-marker').mip(0),
                loadOp: 'clear',
                storeOp: 'store',
              },
            ],
            timestampWrites: qs ? { querySet: qs, endOfPassWriteIndex: 1 } : undefined,
          })
          .end();
        if (qs) {
          encoder.resolveQuerySet(qs, 0, 2, qResolve!, 0);
          encoder.copyBufferToBuffer(qResolve!, 0, qRead!, 0, 16);
        }
      },
    },
    { after: 'grade' },
  );
  const gpu = { on: [] as number[], off: [] as number[] };
  const view = {
    name: 'post-timing',
    camera: null,
    resolution: { width: o.width, height: o.height },
    exclude: STANDALONE_EXCLUDE,
  };
  const times = { on: [] as number[], off: [] as number[] };
  const stat = (xs: number[]) => {
    const s = [...xs].sort((a, b) => a - b);
    return { median: s[Math.floor(s.length / 2)]!, mean: s.reduce((a, b) => a + b, 0) / s.length };
  };
  try {
    // warm-up: pipelines + allocation for both settings
    for (const on of [true, false, true]) {
      bloom.enabled = on;
      tone.mode = on ? 'aces' : 'none';
      runGraphFrame(g, [view], { time: 0, dt: 0, frameIndex: 0 });
      await device.queue.onSubmittedWorkDone();
    }
    let frame = 0;
    for (let block = 0; block < Math.ceil(o.frames / 10) * 2; block++) {
      const on = block % 2 === 0;
      bloom.enabled = on;
      tone.mode = on ? 'aces' : 'none';
      for (let i = 0; i < 10; i++) {
        const t0 = performance.now();
        runGraphFrame(g, [view], { time: 0, dt: 0, frameIndex: ++frame });
        await device.queue.onSubmittedWorkDone();
        (on ? times.on : times.off).push(performance.now() - t0);
        if (qRead) {
          await qRead.mapAsync(GPUMapMode.READ);
          const t = new BigInt64Array(qRead.getMappedRange().slice(0));
          qRead.unmap();
          const ms = Number(t[1]! - t[0]!) / 1e6;
          if (ms >= 0 && ms < 1000) (on ? gpu.on : gpu.off).push(ms);
        }
      }
    }
    return {
      on: stat(times.on),
      off: stat(times.off),
      gpuOn: gpu.on.length ? stat(gpu.on) : null,
      gpuOff: gpu.off.length ? stat(gpu.off) : null,
    };
  } finally {
    destroyGraph(g);
    pat.destroy();
    qs?.destroy();
    qResolve?.destroy();
    qRead?.destroy();
  }
}

async function postProbe(
  device: GPUDevice,
  canvasFormat: GPUTextureFormat,
  spec: PostProbeSpec,
): Promise<PostProbeResult> {
  const pat = device.createTexture({
    label: 'post probe pattern',
    size: [POST_W, POST_H],
    format: 'rgba32float',
    usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
  });
  device.queue.writeTexture(
    { texture: pat },
    postPattern(spec.pattern, POST_W, POST_H),
    { bytesPerRow: POST_W * 16 },
    [POST_W, POST_H],
  );
  const settings = fixedPostSettings(spec.bloom, spec.tonemap);
  const g = createRenderGraph({ device, queues: HOST_QUEUES });
  declareHostGraph(g, canvasFormat, settings);
  for (const p of spec.passes ?? []) addPostPass(g, probePostPass(p));
  const module = device.createShaderModule({ label: 'post probe', code: POST_PROBE_WGSL });
  let pipeline: GPURenderPipeline | null = null;
  let group: GPUBindGroup | null = null;
  addGraphPass(g, {
    name: 'post-probe',
    queue: 'transparent',
    writes: [GRAPH_SCENE],
    encode(encoder, ctx) {
      const scene = ctx.resources.texture(GRAPH_SCENE);
      pipeline ??= device.createRenderPipeline({
        label: 'post probe',
        layout: 'auto',
        vertex: { module, entryPoint: 'vs' },
        fragment: { module, entryPoint: 'fs', targets: [{ format: scene.format }] },
      });
      group ??= device.createBindGroup({
        layout: pipeline.getBindGroupLayout(0),
        entries: [{ binding: 0, resource: pat.createView() }],
      });
      const pass = encoder.beginRenderPass({
        label: 'post probe',
        colorAttachments: [{ view: scene.mip(0), loadOp: 'clear', storeOp: 'store' }],
      });
      pass.setPipeline(pipeline);
      pass.setBindGroup(0, group);
      pass.draw(3);
      pass.end();
    },
  });
  const view = {
    name: 'post-probe',
    camera: null,
    resolution: { width: POST_W, height: POST_H },
    exclude: STANDALONE_EXCLUDE,
  };
  try {
    runGraphFrame(g, [view], { time: 0, dt: 0, frameIndex: 0 });
    const bloomH = graphHandle(g, view.name, POST_NAMES.bloom);
    const mips = bloomH && bloomH.kind === 'texture' ? bloomH.mipLevelCount : 1;
    const b = settings.bloom();
    const levels = b.enabled ? bloomLevelCount(b, mips) : 0;
    const taps: Array<[string, Promise<{ data: ArrayLike<number> }>]> = [
      ['scene', readbackGraphTexture(g, view.name, GRAPH_SCENE)],
      ['tonemapped', readbackGraphTexture(g, view.name, GRAPH_TONEMAPPED)],
      ['graded', readbackGraphTexture(g, view.name, GRAPH_GRADED)],
      ['encoded', readbackGraphTexture(g, view.name, GRAPH_ENCODED)],
    ];
    for (let i = 0; i < levels; i++)
      taps.push([`bloom/${i}`, readbackGraphTexture(g, view.name, POST_NAMES.bloom, { mip: i })]);
    if (levels > 0)
      taps.push(['bloomCombine/0', readbackGraphTexture(g, view.name, POST_NAMES.bloomCombine)]);
    const got = await Promise.all(taps.map(([, p]) => p));
    const finite: Record<string, boolean> = {};
    const max: Record<string, number> = {};
    taps.forEach(([name], i) => {
      if (name === 'scene') return; // the input holds the non-finite values on purpose
      const data = got[i]!.data;
      let ok = true;
      let m = -Infinity;
      for (let k = 0; k < data.length; k++) {
        const v = data[k]!;
        if (!Number.isFinite(v)) ok = false;
        else if (k % 4 !== 3 && v > m) m = v; // max over RGB (alpha is 1)
      }
      finite[name] = ok;
      max[name] = m;
    });
    const enc = await readbackGraphTexture(g, view.name, GRAPH_ENCODED);
    const bgra = enc.format.startsWith('bgra');
    const encoded = Array.from(enc.data);
    if (bgra)
      for (let k = 0; k < encoded.length; k += 4) {
        const r = encoded[k + 2]!;
        encoded[k + 2] = encoded[k]!;
        encoded[k] = r;
      }
    return {
      size: { width: POST_W, height: POST_H },
      tonemapped: Array.from(got[1]!.data),
      encoded,
      finite,
      max,
      levels,
    };
  } finally {
    destroyGraph(g);
    pat.destroy();
  }
}

function sample(
  host: RenderHost,
  view: string,
  name: string,
  region?: { x: number; y: number; width: number; height: number },
): Promise<SampleResult> {
  return new Promise((resolve, reject) => {
    afterNextGraphFrameRenderHost(host, () => {
      const g = graphRenderHost(host);
      if (!g) {
        reject(new Error('no graph'));
        return;
      }
      readbackGraphTexture(g, view, name, region)
        .then((rb) => {
          const n = rb.width * rb.height;
          const sum = [0, 0, 0, 0];
          let finite = true;
          const ch = Math.min(4, rb.data.length / n);
          for (let i = 0; i < n; i++)
            for (let c = 0; c < ch; c++) {
              const v = Number(rb.data[i * ch + c]);
              if (!Number.isFinite(v)) finite = false;
              sum[c]! += v;
            }
          const scale = rb.data instanceof Uint8Array ? 1 / 255 : 1;
          const mean = sum.map((x) => (x / n) * scale) as SampleResult['mean'];
          const first = [0, 1, 2, 3].map(
            (c) => Number(rb.data[c] ?? 0) * scale,
          ) as SampleResult['first'];
          resolve({ width: rb.width, height: rb.height, mean, first, finite });
        })
        .catch(reject);
    });
  });
}

function read(
  host: RenderHost,
  view: string,
  name: string,
  region: { x: number; y: number; width: number; height: number },
): Promise<ReadResult> {
  return new Promise((resolve, reject) => {
    afterNextGraphFrameRenderHost(host, () => {
      const g = graphRenderHost(host);
      if (!g) {
        reject(new Error('no graph'));
        return;
      }
      readbackGraphTexture(g, view, name, region)
        .then((rb) => {
          const n = rb.width * rb.height;
          const channels = Math.max(1, Math.round(rb.data.length / n));
          const scale = rb.data instanceof Uint8Array ? 1 / 255 : 1;
          const data = Array.from(rb.data, (v) => Number(v) * scale);
          resolve({ width: rb.width, height: rb.height, channels, data });
        })
        .catch(reject);
    });
  });
}

export function graphTestHook(host: RenderHost): GraphTestHook {
  const broken = new Map<string, GraphPass['encode']>();
  const postPasses: Array<() => void> = [];
  const histories = createPostHistories();
  return {
    sample: (view, name, region) => sample(host, view, name, region),
    read: (view, name, region) => read(host, view, name, region),
    failure: {
      loseDevice: () => loseDeviceForTestRenderHost(host),
      stats: () => statsRenderHost(host),
      breakPass: (name) => {
        const graph = graphRenderHost(host);
        const p = graph ? getGraphPass(graph, name) : undefined;
        if (!p) throw new Error(`no pass ${name}`);
        if (!broken.has(name)) broken.set(name, p.encode);
        (p as { encode?: GraphPass['encode'] }).encode = () => {
          throw new Error(`injected failure in ${name}`);
        };
      },
      repairPasses: () => {
        for (const [name, encode] of broken) {
          const graph = graphRenderHost(host);
          const p = graph ? getGraphPass(graph, name) : undefined;
          if (p) (p as { encode?: GraphPass['encode'] }).encode = encode;
        }
        broken.clear();
        resetFailedPassesRenderHost(host);
      },
      setPanic: (mode) => host.panic.setMode(mode),
      postValues: () => host.post.values(),
    },
    addPostPass: (spec) =>
      void postPasses.push(addPostPassRenderHost(host, probePostPass(spec, histories))),
    removePostPasses: () => {
      for (const remove of postPasses.splice(0)) remove();
      disposePostHistories(histories);
    },
    postHistoryBytes: () => postHistoryBytes(histories),
    postHistoryProbe: (spec, steps) => {
      const device = deviceRenderHost(host);
      const format = formatRenderHost(host);
      if (!device || !format) return Promise.reject(new Error('no device'));
      return postHistoryProbe(device, format, spec, steps);
    },
    json: () => graphJSONRenderHost(host),
    setResolution: (p) => setRenderResolutionRenderHost(host, p),
    version: (view, name) => {
      const graph = graphRenderHost(host);
      return (graph ? graphHandle(graph, view, name) : undefined)?.version ?? null;
    },
    probe: () => {
      const device = deviceRenderHost(host);
      if (!device) return Promise.reject(new Error('no device'));
      return probe(device);
    },
    compareCanvas: (view, surface) => compareCanvas(host, view, surface),
    hdrProbe: () => {
      const device = deviceRenderHost(host);
      const format = formatRenderHost(host);
      if (!device || !format) return Promise.reject(new Error('no device'));
      return hdrProbe(device, format);
    },
    setPost: (values) => {
      if (values === null) host.post.reset();
      else
        for (const [id, v] of Object.entries(values))
          if (!host.post.set(id, v)) throw new Error(`no post param ${id}`);
    },
    timings: () => {
      const graph = graphRenderHost(host);
      return graph ? graphTimings(graph) : null;
    },
    postTiming: (o) => {
      const device = deviceRenderHost(host);
      const format = formatRenderHost(host);
      if (!device || !format) return Promise.reject(new Error('no device'));
      return postTiming(device, format, o);
    },
    gbufferTiming: (o) => {
      const device = deviceRenderHost(host);
      if (!device) return Promise.reject(new Error('no device'));
      return gbufferTiming(device, o);
    },
    vfxModuleProbe: (spec) => {
      const device = deviceRenderHost(host);
      if (!device) return Promise.reject(new Error('no device'));
      return vfxModuleProbe(device, spec);
    },
    vfxValueProbe,
    vfxLaneSwapProbe: (spec) => {
      const device = deviceRenderHost(host);
      if (!device) return Promise.reject(new Error('no device'));
      return vfxLaneSwapProbe(device, spec);
    },
    postProbe: (spec) => {
      const device = deviceRenderHost(host);
      const format = formatRenderHost(host);
      if (!device || !format) return Promise.reject(new Error('no device'));
      return postProbe(device, format, spec);
    },
    dynResProbe: (spec) => {
      const device = deviceRenderHost(host);
      const format = formatRenderHost(host);
      if (!device || !format) return Promise.reject(new Error('no device'));
      return dynResProbe(device, format, spec);
    },
    setDynamicResolution: (on) => setDynamicResolutionRenderHost(host, on),
    setDynResGpuMs: (ms) => setDynResGpuMsForTestRenderHost(host, ms),
    stats: () => statsRenderHost(host),
    diffViews: (a, b) => diffViews(host, a, b),
    keyOnSurface: (surface, key, times = 1) => {
      const w = canvasOutputSurfaces(getOutputSurfaces(), surface)?.ownerDocument.defaultView;
      if (!w) return false;
      for (let i = 0; i < times; i++) w.dispatchEvent(new KeyboardEvent('keydown', { key }));
      return true;
    },
  };
}
