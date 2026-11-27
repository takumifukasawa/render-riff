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
 *                                     rect, and `scene` (linear) re-encoded on the CPU vs `encoded`
 *   graph.hdrProbe()                  T405 (A1 + capture round trip): a 256x144 graph built like
 *                                     the host's (declareHostGraph: linear rgba16float scene ->
 *                                     encode) with one test pass that writes a capture texture
 *                                     (real upload + rgba8unorm-srgb view) and an emissive 4.0
 *                                     into `scene`; reads back `scene` and `encoded`
 *   graph.stats()                     host stats (per-view executed frames: `viewFrames`)
 *   graph.diffViews(a, b)             at the next frame: both views' `encoded` (sRGB) targets read back,
 *                                     b resampled (nearest) to a's size, mean |a - b| (T421)
 *   graph.keyOnSurface(surface, key, n) dispatch n keydown events on the window of a surface's
 *                                     canvas (a monitor window: its own input binding), T421.
 *                                     Never `window.open(name)` to reach a monitor: reusing a
 *                                     named window focuses it.
 *
 * Plain functions over the host (no class).
 */
import { RenderGraph } from '@render-riff/render-graph';
import { clearPass } from '@render-riff/render-graph/standard';
import type { GraphJSON } from '@render-riff/render-graph';
import { linearToSrgb } from '@render-riff/gpu-pass';
import { captureTextureView, createCaptureTexture } from '../capture/capture-textures';
import {
  declareHostGraph,
  GRAPH_ENCODED,
  GRAPH_SCENE,
  HOST_QUEUES,
  PRESENT_MONITOR,
} from './host-graph';
import type { HostStats, RenderHost } from './render-host';
import { letterbox, type RenderResolutionPreset } from './render-resolution';
import type { SurfaceName } from './surfaces';
import { getOutputSurfaces } from './surfaces';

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
  /** `scene` (linear) clamped + sRGB-encoded on the CPU vs `encoded` (the GPU encode), 0..255. */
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

export interface GraphTestHook {
  json(): GraphJSON | null;
  setResolution(p: RenderResolutionPreset): void;
  version(view: string, name: string): number | null;
  probe(): Promise<ProbeResult>;
  compareCanvas(view: string, surface: SurfaceName): Promise<CanvasCompare>;
  hdrProbe(): Promise<HdrProbeResult>;
  stats(): HostStats;
  diffViews(a: string, b: string): Promise<ViewDiff>;
  keyOnSurface(surface: SurfaceName, key: string, times?: number): boolean;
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
  const g = new RenderGraph({ device });
  g.declare({ kind: 'texture', name: 'c8', format: 'rgba8unorm' })
    .declare({ kind: 'texture', name: 'c16', format: 'rgba16float' })
    .declare({ kind: 'texture', name: 'd', format: 'depth32float' });
  g.add(clearPass({ name: 'clear8', color: 'c8', clearColor: { r: 1, g: 0.6, b: 0.2, a: 1 } }));
  g.add(
    clearPass({
      name: 'clear16',
      color: 'c16',
      depth: 'd',
      clearColor: { r: 4, g: -1, b: 0.25, a: 1 },
    }),
  );
  const view = { name: 'probe', camera: null, resolution: { width: PROBE_W, height: PROBE_H } };
  try {
    g.runFrame([view], { time: 0, dt: 0, frameIndex: 0 });
    const [a, b, d, r] = await Promise.all([
      g.readback('probe', 'c8'),
      g.readback('probe', 'c16'),
      g.readback('probe', 'd'),
      g.readback('probe', 'c16', { x: 10, y: 20, width: 7, height: 5 }),
    ]);
    return {
      rgba8: summary(a.data, a.channels, a.width, a.height),
      rgba16f: summary(b.data, b.channels, b.width, b.height),
      depth: summary(d.data, d.channels, d.width, d.height),
      region: { width: r.width, height: r.height, values: r.data.length },
    };
  } finally {
    g.destroy();
  }
}

/**
 * After the next graph frame that executed `view` (a view with a rate divisor skips frames; a
 * WebGPU canvas only holds a readable image in the task of the frame that drew it).
 */
function afterFrameOf(host: RenderHost, view: string, cb: () => void, tries = 16): void {
  host.afterNextGraphFrame(() => {
    const ran = host.graphJSON()?.views.some((v) => v.name === view) ?? false;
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
      const g = host.graph;
      const canvas = getOutputSurfaces().get(surface);
      const h = g?.handle(view, GRAPH_ENCODED);
      if (!g || !canvas || !h || h.kind !== 'texture') {
        reject(new Error(`no ${view}/${GRAPH_ENCODED} or no ${surface} canvas`));
        return;
      }
      const render = { width: h.width, height: h.height };
      const size = { width: canvas.width, height: canvas.height };
      const rect = letterbox(render, size);
      // same task as the submit: the copy reads this frame, the canvas still shows it
      const tap = Promise.all([g.readback(view, GRAPH_ENCODED), g.readback(view, GRAPH_SCENE)]);
      const c2 = new OffscreenCanvas(rect.width, rect.height);
      const ctx = c2.getContext('2d', { willReadFrequently: true })!;
      ctx.drawImage(canvas, rect.x, rect.y, rect.width, rect.height, 0, 0, rect.width, rect.height);
      const px = ctx.getImageData(0, 0, rect.width, rect.height).data;
      tap
        .then(([rb, scene]) => {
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
          // the GPU encode vs the CPU sRGB curve on the same frame's linear scene
          const enc = encodeDiff(scene.data, rb.data, bgra, rb.width * rb.height);
          resolve({
            ...enc,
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
  const g = host.graph;
  if (!g) throw new Error('no graph');
  const rb = await g.readback(view, GRAPH_ENCODED);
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
  scene: ArrayLike<number>,
  encoded: ArrayLike<number>,
  bgra: boolean,
  texels: number,
): { encodeMaxDiff: number; sceneMax: number } {
  let encodeMaxDiff = 0;
  let sceneMax = 0;
  for (let i = 0; i < texels; i++) {
    for (let c = 0; c < 3; c++) {
      const v = scene[i * 4 + c]!;
      if (v > sceneMax) sceneMax = v;
      const want = Math.round(linearToSrgb(Math.min(1, Math.max(0, v))) * 255);
      const got = encoded[i * 4 + (bgra ? 2 - c : c)]!;
      encodeMaxDiff = Math.max(encodeMaxDiff, Math.abs(want - got));
    }
  }
  return { encodeMaxDiff, sceneMax };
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
  const g = new RenderGraph({ device, queues: HOST_QUEUES });
  declareHostGraph(g, canvasFormat);
  let pipeline: GPURenderPipeline | null = null;
  let group: GPUBindGroup | null = null;
  g.add({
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
    exclude: ['present', PRESENT_MONITOR], // no canvas: `encoded` is the last target
  };
  try {
    g.runFrame([view], { time: 0, dt: 0, frameIndex: 0 });
    const [scene, encoded] = await Promise.all([
      g.readback(view.name, GRAPH_SCENE),
      g.readback(view.name, GRAPH_ENCODED),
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
    g.destroy();
    cap.destroy();
  }
}

export function graphTestHook(host: RenderHost): GraphTestHook {
  return {
    json: () => host.graphJSON(),
    setResolution: (p) => host.setRenderResolution(p),
    version: (view, name) => host.graph?.handle(view, name)?.version ?? null,
    probe: () => {
      const device = host.device;
      if (!device) return Promise.reject(new Error('no device'));
      return probe(device);
    },
    compareCanvas: (view, surface) => compareCanvas(host, view, surface),
    hdrProbe: () => {
      const device = host.device;
      if (!device || !host.format) return Promise.reject(new Error('no device'));
      return hdrProbe(device, host.format);
    },
    stats: () => host.stats(),
    diffViews: (a, b) => diffViews(host, a, b),
    keyOnSurface: (surface, key, times = 1) => {
      const w = getOutputSurfaces().get(surface)?.ownerDocument.defaultView;
      if (!w) return false;
      for (let i = 0; i < times; i++) w.dispatchEvent(new KeyboardEvent('keydown', { key }));
      return true;
    },
  };
}
