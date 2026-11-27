/**
 * The host graph's fixed resources and passes (T404, T405, T407; decision 0011 #9, #11, #14,
 * #17, #18), as one function so the render host and the GPU probes (graph-test-hook.ts) build
 * the same thing.
 *
 * Resources (per view, at the view's render size):
 * - `scene`   rgba16float, scene-linear Rec.709: every pass up to `post` writes linear values
 *             (gpu-pass color.ts). HDR > 1 is kept (A1).
 * - `depth`   depth32float.
 * - post     (queue `post`, render-graph `declarePost`): `bloom` -> `tonemap` -> `grade`;
 *             textures `bloom` / `bloomCombine` (half size, mips), `tonemapped`, `graded`
 *             (rgba16float, display-linear [0, 1]). Settings from `post` (post-params.ts).
 * - `encoded` the canvas format, display-referred sRGB: `encode` (OETF only) of `graded`, then the `hud`
 *             queue (depth-less, after encode) draws into it.
 * - `output`  external: the view's canvas texture, written by `present` only.
 *
 * Queues: the render-graph defaults plus `present` last, so a `hud` pass added later still runs
 * before the letterboxed blit.
 */
import { DEFAULT_DEPTH_FORMAT, DEFAULT_QUEUES, type RenderGraph } from '@render-riff/render-graph';
import {
  createFallbackPass,
  declarePost,
  POST_NAMES,
  type PostSettingsSource,
} from '@render-riff/render-graph/standard';
import { SCENE_COLOR_FORMAT } from '@render-riff/gpu-pass';
import { createEncodePass } from './encode-pass';
import { createPresentPass } from './present-pass';

/** Graph resource names every view gets. */
export const GRAPH_SCENE = 'scene';
export const GRAPH_DEPTH = 'depth';
/** Display-referred (sRGB-encoded) render-size target of the canvas format. */
export const GRAPH_ENCODED = 'encoded';
/** Display-linear post output (after `grade`): what `encode` reads. */
export const GRAPH_GRADED = POST_NAMES.graded;
/** Display-linear tonemap output (before `grade`). */
export const GRAPH_TONEMAPPED = POST_NAMES.tonemapped;
/** The post chain's fallback blit (T410): pass-through of `scene` when a post pass failed / bypass. */
export const POST_FALLBACK_PASS = 'post-fallback';
/** External: the view's canvas texture (written by the `present` pass only). */
export const GRAPH_OUTPUT = 'output';

/** Format of `scene` (decision 0011 #11). */
export const GRAPH_SCENE_FORMAT: GPUTextureFormat = SCENE_COLOR_FORMAT;

/** The host graph's queue list: the defaults, then `present`. */
export const HOST_QUEUES: readonly string[] = [...DEFAULT_QUEUES, 'present'];

/**
 * Declares the host resources and adds post (bloom, tonemap, grade, then the fallback blit that
 * only draws while `fallbackActive()`) + `encode` + `present` (call on an empty graph).
 */
export function declareHostGraph(
  g: RenderGraph,
  canvasFormat: GPUTextureFormat,
  post: PostSettingsSource,
  fallbackActive: () => boolean = () => false,
): void {
  g.declare({ kind: 'texture', name: GRAPH_SCENE, format: GRAPH_SCENE_FORMAT })
    .declare({ kind: 'texture', name: GRAPH_DEPTH, format: DEFAULT_DEPTH_FORMAT })
    .declare({ kind: 'texture', name: GRAPH_ENCODED, format: canvasFormat })
    .declare({ kind: 'texture', name: GRAPH_OUTPUT, format: canvasFormat, external: true });
  declarePost(g, GRAPH_SCENE, post);
  g.add(
    createFallbackPass({
      name: POST_FALLBACK_PASS,
      source: GRAPH_SCENE,
      target: GRAPH_GRADED,
      active: fallbackActive,
    }),
  );
  g.add(createEncodePass({ source: GRAPH_GRADED, target: GRAPH_ENCODED }));
  g.add(createPresentPass({ source: GRAPH_ENCODED, target: GRAPH_OUTPUT, queue: 'present' }));
}
