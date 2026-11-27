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
 *                                     `scene` + the canvas pixels inside the letterbox rect
 *
 * Plain functions over the host (no class).
 */
import { RenderGraph } from '@render-riff/render-graph';
import { clearPass } from '@render-riff/render-graph/standard';
import type { GraphJSON } from '@render-riff/render-graph';
import { GRAPH_SCENE, type RenderHost } from './render-host';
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
  maxDiff: number;
  diffPixels: number;
  /** Mean of the canvas RGB inside the rect (0..255): "not black". */
  meanCanvas: number;
}

export interface GraphTestHook {
  json(): GraphJSON | null;
  setResolution(p: RenderResolutionPreset): void;
  version(view: string, name: string): number | null;
  probe(): Promise<ProbeResult>;
  compareCanvas(view: string, surface: SurfaceName): Promise<CanvasCompare>;
}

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

function compareCanvas(
  host: RenderHost,
  view: string,
  surface: SurfaceName,
): Promise<CanvasCompare> {
  return new Promise((resolve, reject) => {
    host.afterNextGraphFrame(() => {
      const g = host.graph;
      const canvas = getOutputSurfaces().get(surface);
      const h = g?.handle(view, GRAPH_SCENE);
      if (!g || !canvas || !h || h.kind !== 'texture') {
        reject(new Error(`no ${view}/${GRAPH_SCENE} or no ${surface} canvas`));
        return;
      }
      const render = { width: h.width, height: h.height };
      const size = { width: canvas.width, height: canvas.height };
      const rect = letterbox(render, size);
      // same task as the submit: the copy reads this frame, the canvas still shows it
      const tap = g.readback(view, GRAPH_SCENE);
      const c2 = new OffscreenCanvas(rect.width, rect.height);
      const ctx = c2.getContext('2d', { willReadFrequently: true })!;
      ctx.drawImage(canvas, rect.x, rect.y, rect.width, rect.height, 0, 0, rect.width, rect.height);
      const px = ctx.getImageData(0, 0, rect.width, rect.height).data;
      tap
        .then((rb) => {
          const compared = rect.width === rb.width && rect.height === rb.height;
          const bgra = rb.format.startsWith('bgra');
          let maxDiff = 0;
          let diffPixels = 0;
          let sum = 0;
          for (let i = 0; i < rect.width * rect.height; i++) {
            const o = i * 4;
            sum += px[o]! + px[o + 1]! + px[o + 2]!;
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
          resolve({
            format: rb.format,
            render,
            canvas: size,
            rect,
            compared,
            maxDiff,
            diffPixels,
            meanCanvas: sum / (3 * rect.width * rect.height),
          });
        })
        .catch(reject);
    });
  });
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
  };
}
