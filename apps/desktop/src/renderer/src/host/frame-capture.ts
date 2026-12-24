/**
 * D401 Frame Debugger, output side: capture ONE frame of the game view through the host's render
 * graph (render-graph `capture.ts`) and describe what the app's passes run.
 *
 * - The capture rides on a normal host frame (no second render, the loop keeps its rate): the graph
 *   records the passes of that frame and snapshots each pass's main target, plus the G-buffer
 *   channels and depth after each G-buffer writer (the panel's channel picker).
 * - Shader source: `GraphPass.source` (render-graph standard + host passes declare their WGSL
 *   file); app passes defined elsewhere are named here (`APP_PASS_WGSL`); the user GLSL functions a
 *   pass runs come from the engine service (`functionsOf`: it knows the lanes / SDF map files).
 * - The reply's snapshot buffers go in the transfer list (`captureTransferList`).
 *
 * Plain functions; the timeout covers a game view that does not render (stage 3 closed).
 */
import {
  cancelGraphCapture,
  requestGraphCapture,
  type GraphCapture,
  type GraphPass,
  type PassSource,
} from '@render-riff/render-graph';
import { POST_PASS_PREFIX } from '@render-riff/render-graph/standard';
import { POST_DIR, postFileName } from '@render-riff/features';
import { GBUFFER_NAMES, GBUFFER_NORMAL } from '@render-riff/gpu-pass';
import {
  FIELD_FUNCTION_ID,
  FREE_PARTICLES_FUNCTION_ID,
  POST_FULLPASS_FUNCTION_ID,
  POST_GRADE_FUNCTION_ID,
} from '../functions/function-table';
import { GRAPH_DEPTH } from './host-graph';
import type { FrameCaptureRequest } from './protocol';
import { graphRenderHost, type RenderHost } from './render-host';
import { isResting } from './view-rest';

/** The view the Frame Debugger captures (the output picture). */
export const FRAME_CAPTURE_VIEW = 'game';
/** A capture whose view did not render in this long fails (ms). */
export const FRAME_CAPTURE_TIMEOUT_MS = 5000;

const R = 'apps/desktop/src/renderer/src';

/**
 * WGSL of app passes that do not declare `GraphPass.source` themselves (defined in stage-3 /
 * engine / vfx modules). A pass in neither place shows "source: not described".
 */
export const APP_PASS_WGSL: Readonly<Record<string, readonly string[]>> = {
  'stage3-clear': ['packages/render-graph/src/standard/clear.ts'],
  'm2-cube': [`${R}/stage3/background/cube-pass.ts`],
  background: [`${R}/stage3/background/background-pass.ts`],
  'scene-meshes': [`${R}/stage3/scene/mesh-pass.ts`, 'packages/gpu-pass/src/gbuffer.ts'],
  'vfx-lanes': ['packages/vfx/src/vfx-layer.ts'],
  'vfx-lanes-lit': ['packages/vfx/src/vfx-layer.ts', 'packages/gpu-pass/src/gbuffer.ts'],
  'check-overlays': [`${R}/stage3/view/overlay-pass.ts`],
  'scene-helpers': [`${R}/stage3/view/helper-pass.ts`],
  'stage1-particles': [`${R}/engine/engine.ts`],
  'stage1-clear': ['packages/render-graph/src/standard/clear.ts'],
  field: ['packages/field/src/field-pass.ts'],
  'field-debug': ['packages/field/src/debug-pass.ts'],
};

/** The id of a pass named `post:<id>`, else null. */
const postIdOf = (name: string): string | null =>
  name.startsWith(POST_PASS_PREFIX) ? name.slice(POST_PASS_PREFIX.length) : null;

/**
 * The user GLSL functions (editor function ids) a pass runs: the post slots, the material
 * files the scene meshes use (M2b), the SDF maps the scene uses, the VFX lanes' custom module files (G2a-2), the
 * field, the stage-1 particles, the GLSL of a pass of `post/` (G5P7). `lanes` / `sdfMaps` / `materials` are
 * the current function ids of those families, `post` the one each pass id runs.
 */
export function passUserFunctions(
  name: string,
  live: {
    lanes?: readonly string[];
    sdfMaps?: readonly string[];
    materials?: readonly string[];
    post?: ReadonlyMap<string, string>;
  } = {},
): string[] {
  const post = live.post?.get(postIdOf(name) ?? '');
  if (post !== undefined) return [post];
  if (name === 'gradeUser') return [POST_GRADE_FUNCTION_ID];
  if (name.startsWith('fullPass')) return [POST_FULLPASS_FUNCTION_ID];
  if (name === 'scene-meshes') return [...(live.materials ?? [])];
  if (name === 'sdf-objects') return [...(live.sdfMaps ?? [])];
  if (name === 'vfx-lanes' || name === 'vfx-lanes-lit') return [...(live.lanes ?? [])];
  if (name === 'field') return [FIELD_FUNCTION_ID];
  if (name === 'stage1-particles') return [FREE_PARTICLES_FUNCTION_ID];
  return [];
}

/** After a G-buffer writer: every G-buffer channel and the depth (the channel picker). */
export function gbufferExtraTargets(p: Pick<GraphPass, 'writes'>): string[] {
  return (p.writes ?? []).includes(GBUFFER_NORMAL) ? [...GBUFFER_NAMES, GRAPH_DEPTH] : [];
}

/** The shader source the host knows of a pass (merged with its own `GraphPass.source`). */
export function appPassSource(
  name: string,
  functionsOf?: (pass: string) => readonly string[],
): PassSource | undefined {
  const wgsl = APP_PASS_WGSL[name];
  const functions = functionsOf?.(name) ?? [];
  if (!wgsl && functions.length === 0) return undefined;
  // a `post:` pass with a user function is one of the project's `post/` folder (one that code
  // added with that name has none)
  const post = functions.length > 0 ? postIdOf(name) : null;
  return {
    ...(wgsl ? { wgsl } : {}),
    ...(functions.length ? { functions } : {}),
    ...(post !== null ? { files: [`${POST_DIR}/${postFileName(post)}`] } : {}),
  };
}

/** The view to capture: the game view when it renders, else the first view (stage 1). */
export function frameCaptureView(names: readonly string[]): string | null {
  return names.includes(FRAME_CAPTURE_VIEW) ? FRAME_CAPTURE_VIEW : (names[0] ?? null);
}

export type FrameCaptureOptions = {
  /** User function ids a pass runs (by pass name). */
  functionsOf?: (pass: string) => readonly string[];
  timeoutMs?: number;
  setTimer?: (cb: () => void, ms: number) => unknown;
  clearTimer?: (h: unknown) => void;
};

/** Capture the next frame of the game view (see top). */
export function captureFrameRenderHost(
  host: RenderHost,
  req: FrameCaptureRequest = {},
  o: FrameCaptureOptions = {},
): Promise<GraphCapture> {
  const g = graphRenderHost(host);
  if (!g) return Promise.reject(new Error('frame capture: the GPU device is not ready'));
  const view = frameCaptureView(host.views.filter((v) => !isResting(v)).map((v) => v.name));
  if (!view) return Promise.reject(new Error('frame capture: nothing is rendering'));
  const p = requestGraphCapture(g, {
    view,
    ...(req.only ? { only: { pass: req.only.pass, resource: req.only.resource } } : {}),
    extraTargets: gbufferExtraTargets,
    source: (pass) => appPassSource(pass.name, o.functionsOf),
  });
  const ms = o.timeoutMs ?? FRAME_CAPTURE_TIMEOUT_MS;
  const set = o.setTimer ?? ((cb, t) => setTimeout(cb, t));
  const clear = o.clearTimer ?? ((h) => clearTimeout(h as ReturnType<typeof setTimeout>));
  const timer = set(
    () => cancelGraphCapture(g, `frame capture: the ${view} view did not render within ${ms} ms`),
    ms,
  );
  return p.finally(() => clear(timer));
}

/** The buffers of a capture's reply (moved, not copied: transport `withTransfer`). */
export function captureTransferList(c: GraphCapture): ArrayBuffer[] {
  return c.snapshots.map((s) => s.data);
}
