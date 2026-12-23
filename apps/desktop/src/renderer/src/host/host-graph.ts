/**
 * The host graph's fixed resources and passes (T404, T405, T407; decision 0011 #9, #11, #14,
 * #17, #18), as one function so the render host and the GPU probes (graph-test-hook.ts) build
 * the same thing.
 *
 * Resources (per view, at the view's render size):
 * - `scene`   rgba16float, scene-linear Rec.709: every pass up to `post` writes linear values
 *             (gpu-pass color.ts). HDR > 1 is kept (A1).
 * - `depth`   depth32float.
 * - `gbuffer.albedo` / `gbuffer.normal` / `gbuffer.velocity` (T414, gpu-pass gbuffer.ts): the
 *             stage-3 views' G-buffer; `scene` doubles as its emissive target. Queue `lighting`
 *             (between `background` and `transparent`) adds the lit result into `scene`; queue
 *             `shadow` (T415, before `lighting`) draws the shadow provider's map (provider-owned
 *             texture, not a graph resource).
 * - `sdf.depth` (T416) depth32float copy of `depth` taken by the SDF pass (queue `sdf`) for its
 *             real-depth early-out; allocated only in views that run it.
 * - post     (queue `post`, render-graph `declarePost`): [`fullPass.scene`] -> `bloom` -> `tonemap`
 *             -> [`fullPass.post`] -> `grade` -> `gradeUser` (T409: built-in grade, then the user
 *             `grade()` slot); textures `bloom` / `bloomCombine` (half size, mips), `tonemapped`,
 *             `gradeBuiltin`, `graded` (rgba16float, display-linear). Settings from `post`
 *             (post-params.ts), the user pipelines from `user` (`RenderHost.user`). User post passes
 *             (`addPostPassRenderHost`) go between them at `POST_POINTS`, through `post.scratch`.
 * - `encoded` the canvas format, display-referred sRGB: `encode` (OETF only) of `graded`, then the `hud`
 *             queue (depth-less, after encode) draws into it.
 * - `output`  external: the view's canvas texture, written by `present` only.
 * - `monitor` external: the view's monitor-window canvas (T421), written by `present-monitor`
 *             only (views without one exclude it).
 *
 * Queues: the render-graph defaults plus `present` last, so a `hud` pass added later still runs
 * before the letterboxed blit.
 */
import {
  DEFAULT_DEPTH_FORMAT,
  DEFAULT_QUEUES,
  type RenderGraph,
  declareResource,
  addGraphPass,
} from '@render-riff/render-graph';
import {
  createFallbackPass,
  createFxaaPass,
  declarePost,
  POST_NAMES,
  POST_TARGET_USAGE,
  type PostSettingsSource,
  type PostUser,
} from '@render-riff/render-graph/standard';
import { GBUFFER_FORMATS, GBUFFER_NAMES, SCENE_COLOR_FORMAT } from '@render-riff/gpu-pass';
import {
  LIGHTING_QUEUE,
  SDF_DEPTH_COPY,
  SDF_QUEUE,
  SHADOW_QUEUE,
} from '@render-riff/render-graph/standard';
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

/**
 * External: a view's second canvas (a monitor window, T421), written by `present-monitor` only.
 * Views without one this frame skip that pass (`exclude`).
 */
export const GRAPH_MONITOR = 'monitor';
/** The pass that presents a view into its monitor canvas (letterboxed like `present`). */
export const PRESENT_MONITOR = 'present-monitor';
/** What both presents show: the final display-referred target. */
export const PRESENT_SOURCE = GRAPH_ENCODED;
/**
 * The encode of a view that skips the `post` queue (the scene view's post toggle, T421): the
 * linear `scene` clamped + sRGB-encoded straight into `encoded`. Every view runs exactly one of
 * `encode` (post on, reads `graded`) and this (post off); the render host picks per view.
 */
export const ENCODE_RAW = 'encode-raw';
/**
 * T420: FXAA fused with the sRGB encode (reads `graded`, writes `encoded`). It stands in for
 * `encode` while `aa.fxaa` is on (the host excludes exactly one of the two per view, like
 * ENCODE_RAW); off = never runs, no extra blit or texture.
 */
export const ENCODE_FXAA = 'encode-fxaa';
/** Passes a standalone graph built with declareHostGraph (probes, no canvas) leaves out. */
export const STANDALONE_EXCLUDE: readonly string[] = [
  'present',
  PRESENT_MONITOR,
  ENCODE_RAW,
  ENCODE_FXAA,
];

/** Format of `scene` (decision 0011 #11). */
export const GRAPH_SCENE_FORMAT: GPUTextureFormat = SCENE_COLOR_FORMAT;

/**
 * The host graph's queue list: the defaults with `sdf` (T416: the SDF objects' raymarch into the
 * G-buffer, after `background` so the capture depth is in `depth` for the early-out), `shadow` (T415: the shadow provider's map draw,
 * after the opaque passes' prepare synced the casters) and `lighting` (T414: the full-screen
 * deferred lighting, after the opaque + background G-buffer writers, before the forward
 * transparent passes), then `present`.
 */
export const HOST_QUEUES: readonly string[] = [
  ...DEFAULT_QUEUES.flatMap((q) =>
    q === 'background' ? [q, SDF_QUEUE, SHADOW_QUEUE, LIGHTING_QUEUE] : [q],
  ),
  'present',
];

/**
 * Declares the host resources and adds post (bloom, tonemap, grade, then the fallback blit that
 * only draws while `fallbackActive()`) + `encode` + `present` (call on an empty graph).
 */
export function declareHostGraph(
  g: RenderGraph,
  canvasFormat: GPUTextureFormat,
  post: PostSettingsSource,
  user?: PostUser,
  fallbackActive: () => boolean = () => false,
): void {
  declareResource(g, {
    kind: 'texture',
    name: GRAPH_SCENE,
    format: GRAPH_SCENE_FORMAT,
    usage: POST_TARGET_USAGE,
  });
  declareResource(g, { kind: 'texture', name: GRAPH_DEPTH, format: DEFAULT_DEPTH_FORMAT });
  // T414 G-buffer (gpu-pass gbuffer.ts; allocated only in views whose passes use it)
  for (const name of GBUFFER_NAMES)
    declareResource(g, { kind: 'texture', name, format: GBUFFER_FORMATS[name] });
  // T416: the depth before the SDF pass (its early-out reads it; a copy target, not rendered to)
  declareResource(g, {
    kind: 'texture',
    name: SDF_DEPTH_COPY,
    format: DEFAULT_DEPTH_FORMAT,
    usage: ['sampled', 'copy-dst'],
  });
  declareResource(g, { kind: 'texture', name: GRAPH_ENCODED, format: canvasFormat });
  declareResource(g, { kind: 'texture', name: GRAPH_OUTPUT, format: canvasFormat, external: true });
  declareResource(g, {
    kind: 'texture',
    name: GRAPH_MONITOR,
    format: canvasFormat,
    external: true,
  });
  declarePost(g, GRAPH_SCENE, post, undefined, user);
  addGraphPass(
    g,
    createFallbackPass({
      name: POST_FALLBACK_PASS,
      source: GRAPH_SCENE,
      target: GRAPH_GRADED,
      active: fallbackActive,
    }),
  );
  addGraphPass(g, createEncodePass({ source: GRAPH_GRADED, target: GRAPH_ENCODED }));
  addGraphPass(
    g,
    createFxaaPass({ name: ENCODE_FXAA, source: GRAPH_GRADED, target: GRAPH_ENCODED }),
  );
  addGraphPass(
    g,
    createEncodePass({ name: ENCODE_RAW, source: GRAPH_SCENE, target: GRAPH_ENCODED }),
  );
  addGraphPass(
    g,
    createPresentPass({ source: PRESENT_SOURCE, target: GRAPH_OUTPUT, queue: 'present' }),
  );
  addGraphPass(
    g,
    createPresentPass({
      name: PRESENT_MONITOR,
      source: PRESENT_SOURCE,
      target: GRAPH_MONITOR,
      queue: 'present',
    }),
  );
}
