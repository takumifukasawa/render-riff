/**
 * The host graph's fixed resources and passes (T404, T405; decision 0011 #9, #11, #14), as one
 * function so the render host and the GPU probes (graph-test-hook.ts) build the same thing.
 *
 * Resources (per view, at the view's render size):
 * - `scene`   rgba16float, scene-linear Rec.709: every pass up to `post` writes linear values
 *             (gpu-pass color.ts). HDR > 1 is kept (A1).
 * - `depth`   depth32float.
 * - `encoded` the canvas format, display-referred sRGB: written by `encode`, then the `hud`
 *             queue (depth-less, after encode) draws into it.
 * - `output`  external: the view's canvas texture, written by `present` only.
 * - `monitor` external: the view's monitor-window canvas (T421), written by `present-monitor`
 *             only (views without one exclude it).
 *
 * Queues: the render-graph defaults plus `present` last, so a `hud` pass added later still runs
 * before the letterboxed blit.
 */
import { DEFAULT_DEPTH_FORMAT, DEFAULT_QUEUES, type RenderGraph } from '@render-riff/render-graph';
import { SCENE_COLOR_FORMAT } from '@render-riff/gpu-pass';
import { createEncodePass } from './encode-pass';
import { createPresentPass } from './present-pass';

/** Graph resource names every view gets. */
export const GRAPH_SCENE = 'scene';
export const GRAPH_DEPTH = 'depth';
/** Display-referred (sRGB-encoded) render-size target of the canvas format. */
export const GRAPH_ENCODED = 'encoded';
/** External: the view's canvas texture (written by the `present` pass only). */
export const GRAPH_OUTPUT = 'output';

/**
 * External: a view's second canvas (a monitor window, T421), written by `present-monitor` only.
 * Views without one this frame skip that pass (`exclude`).
 */
export const GRAPH_MONITOR = 'monitor';
/** The pass that presents a view into its monitor canvas (letterboxed like `present`). */
export const PRESENT_MONITOR = 'present-monitor';
/** What both presents show: the final display-referred target. */
export const PRESENT_SOURCE = GRAPH_ENCODED;

/** Format of `scene` (decision 0011 #11). */
export const GRAPH_SCENE_FORMAT: GPUTextureFormat = SCENE_COLOR_FORMAT;

/** The host graph's queue list: the defaults, then `present`. */
export const HOST_QUEUES: readonly string[] = [...DEFAULT_QUEUES, 'present'];

/** Declares the host resources and adds `encode` + `present` (call on an empty graph). */
export function declareHostGraph(g: RenderGraph, canvasFormat: GPUTextureFormat): void {
  g.declare({ kind: 'texture', name: GRAPH_SCENE, format: GRAPH_SCENE_FORMAT })
    .declare({ kind: 'texture', name: GRAPH_DEPTH, format: DEFAULT_DEPTH_FORMAT })
    .declare({ kind: 'texture', name: GRAPH_ENCODED, format: canvasFormat })
    .declare({ kind: 'texture', name: GRAPH_OUTPUT, format: canvasFormat, external: true })
    .declare({ kind: 'texture', name: GRAPH_MONITOR, format: canvasFormat, external: true });
  g.add(createEncodePass({ source: GRAPH_SCENE, target: GRAPH_ENCODED }));
  g.add(createPresentPass({ source: PRESENT_SOURCE, target: GRAPH_OUTPUT, queue: 'present' }));
  g.add(
    createPresentPass({
      name: PRESENT_MONITOR,
      source: PRESENT_SOURCE,
      target: GRAPH_MONITOR,
      queue: 'present',
    }),
  );
}
