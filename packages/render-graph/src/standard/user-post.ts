/**
 * User post passes (G5): any number of full-screen fragment passes at three fixed points of the
 * post chain (post.ts), ordered within a point by priority (ascending), ties by id in code-unit
 * order. The chain's own slot of a point (`fullPass.scene`, `fullPass.post`, `gradeUser`) runs
 * before them.
 *
 * `createUserPostPass` reads the point's texture, draws into the view's shared `post.scratch` and
 * copies the active rect back: one draw + one copy per pass and view. The pipeline belongs to the
 * caller (the pass's `destroy()` leaves it alone) and uses the user fragment contract
 * (fragment-contract.ts): entry `main`, `fragmentShared` layout, `rrSceneTex` = the point's
 * texture, params 0..14 the user's, param 15 `mix`. The shader itself applies `mix` and keeps the
 * input's alpha.
 *
 * Turn a pass off with `setGraphPassEnabled(g, name, false)`: an enabled pass without a pipeline
 * draws nothing but still allocates `post.scratch`.
 *
 * With `history` (post-history.ts) the pass reads its own last output as `rrPrevTex`: what it wrote,
 * `mix` applied. That adds one draw per view; without it `rrPrevTex` is the 1x1 zero texture.
 */
import { timelineClockOf } from '@render-riff/gpu-pass';
import { addGraphPass, getGraphPass, moveGraphPass, type RenderGraph } from '../graph';
import type { GraphPass } from '../pass';
import { activeSizeOf } from './active';
import {
  FRAGMENT_PARAMS,
  FRAME_FLOAT_COUNT,
  writeFrameUniform,
  type FrameInputs,
} from './fragment-contract';
import { FULL_PASS_POST, FULL_PASS_SCENE, POST_NAMES } from './post';
import {
  beginPostHistory,
  endPostHistory,
  releasePostHistoryView,
  type PostHistory,
  type PostHistoryFrame,
} from './post-history';
import { drawUserFragment } from './user-fragment';

const UNIFORM_COPY_DST = 0x0040 | 0x0008;

export type PostPoint = 'beforeBloom' | 'afterTonemap' | 'final';

/** Per point: the chain's pass that runs just before it and the texture its passes rewrite. */
export const POST_POINTS: Readonly<Record<PostPoint, { after: string; target: string }>> = {
  /** Scene-linear HDR; values above 1 reach bloom. Alpha is the person mask. */
  beforeBloom: { after: FULL_PASS_SCENE, target: 'scene' },
  /** Display-linear, before the built-in grade. */
  afterTonemap: { after: FULL_PASS_POST, target: POST_NAMES.tonemapped },
  /** Display-linear, just before FXAA / encode. */
  final: { after: 'gradeUser', target: POST_NAMES.graded },
};

export const POST_PASS_PREFIX = 'post:';
/** Params a user shader may use; the last one of the contract's 16 is `mix`. */
export const POST_USER_PARAMS = FRAGMENT_PARAMS - 1;

export type PostPlace = { point: PostPoint; priority: number };

/** A pass placed at a post point. `postPlace` is written by `addPostPass` / `movePostPass` only. */
export type PostPass<V = unknown> = GraphPass<V> & { postPlace?: PostPlace };

const placeOf = <V>(p: GraphPass<V>): PostPlace | undefined => (p as PostPass<V>).postPlace;

const idOf = (name: string) =>
  name.startsWith(POST_PASS_PREFIX) ? name.slice(POST_PASS_PREFIX.length) : name;

const codeUnits = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

type Placed = { name: string; priority: number };

/** Order within one point. */
export function comparePostPasses(a: Placed, b: Placed): number {
  return (
    a.priority - b.priority || codeUnits(idOf(a.name), idOf(b.name)) || codeUnits(a.name, b.name)
  );
}

/** Throws for a pass or place `addPostPass` / `movePostPass` would refuse (whatever the graph). */
export function checkPostPass<V>(pass: GraphPass<V>, place: PostPlace): void {
  if (pass.queue !== 'post')
    throw new Error(`post pass ${pass.name}: queue must be post (got ${pass.queue})`);
  if (!Object.hasOwn(POST_POINTS, place.point))
    throw new Error(`post pass ${pass.name}: unknown point ${String(place.point)}`);
  if (!Number.isFinite(place.priority))
    throw new Error(`post pass ${pass.name}: priority must be a finite number`);
}

/** The pass that `name` goes right after at `place`. */
function anchorOf<V>(g: RenderGraph<V>, name: string, place: PostPlace): { after: string } {
  const me = { name, priority: place.priority };
  let after = POST_POINTS[place.point].after;
  // the passes of a point are already in order along the list
  for (const p of g.list) {
    const o = placeOf(p);
    if (p.name === name || o?.point !== place.point) continue;
    if (comparePostPasses({ name: p.name, priority: o.priority }, me) < 0) after = p.name;
  }
  return { after };
}

/**
 * Add a pass of queue `post` at a point (on a graph that `declarePost` set up). It is marked
 * `user` (the panic bypass skips it) and `optional` (when it throws only it is skipped). Returns
 * a remover.
 */
export function addPostPass<V = unknown>(
  g: RenderGraph<V>,
  o: PostPlace & { pass: GraphPass<V> },
): () => void {
  const { pass, point, priority } = o;
  const place = { point, priority };
  checkPostPass(pass, place);
  const remove = addGraphPass(g, pass, anchorOf(g, pass.name, place));
  Object.assign(pass, { postPlace: place, user: true, optional: true });
  return remove;
}

/** Change a post pass's point / priority: no `destroy()`, its enabled and failure state stay. */
export function movePostPass<V = unknown>(g: RenderGraph<V>, name: string, place: PostPlace): void {
  const pass = getGraphPass(g, name) as PostPass<V> | undefined;
  if (!pass?.postPlace) throw new Error(`no post pass ${name}`);
  checkPostPass(pass, place);
  moveGraphPass(g, name, anchorOf(g, name, place));
  pass.postPlace = { point: place.point, priority: place.priority };
}

export interface UserPostPassOptions {
  /** The pass is named `post:<id>`. */
  id: string;
  /** The caller's pipeline on `device`; null = nothing is drawn. */
  pipeline: (device: GPUDevice) => GPURenderPipeline | null;
  /** The user's params, up to `POST_USER_PARAMS`. */
  params?: () => ArrayLike<number>;
  /** 0 = the input, 1 (default) = the shader's result. */
  mix?: () => number;
  inputs?: FrameInputs;
  /** The pass reads `prev`: its history (`addPostHistory`), the caller's; `destroy()` leaves it. */
  history?: PostHistory;
}

/** The standard user post pass (add it with `addPostPass`, which gives it its point). */
export function createUserPostPass<V = unknown>(o: UserPostPassOptions): PostPass<V> {
  const s = {
    device: null as GPUDevice | null,
    frames: new Map<string, GPUBuffer>(),
    frameData: new Float32Array(FRAME_FLOAT_COUNT),
  };
  const reset = (device: GPUDevice | null) => {
    for (const b of s.frames.values()) b.destroy();
    s.frames.clear();
    s.device = device;
  };
  const name = `${POST_PASS_PREFIX}${o.id}`;
  const frameOf = (device: GPUDevice, view: string) => {
    let b = s.frames.get(view);
    if (!b) {
      b = device.createBuffer({
        label: `${name} frame ${view}`,
        size: FRAME_FLOAT_COUNT * 4,
        usage: UNIFORM_COPY_DST,
      });
      s.frames.set(view, b);
    }
    return b;
  };
  return {
    name,
    queue: 'post',
    source: { wgsl: ['packages/render-graph/src/standard/user-post.ts'] },
    user: true,
    optional: true,
    // getters: `movePostPass` may change the point
    get reads() {
      return this.postPlace ? [POST_POINTS[this.postPlace.point].target] : [];
    },
    // the target first: it is what the Frame Debugger shows for the pass
    get writes() {
      return this.postPlace ? [POST_POINTS[this.postPlace.point].target, POST_NAMES.scratch] : [];
    },
    encode(encoder, ctx) {
      const device = ctx.device;
      if (s.device !== device) reset(device);
      const pipeline = o.pipeline(device);
      if (!pipeline) return;
      if (!this.postPlace) throw new Error(`${name}: not placed (use addPostPass)`);
      const target = ctx.resources.texture(POST_POINTS[this.postPlace.point].target);
      const scratch = ctx.resources.texture(POST_NAMES.scratch);
      const active = activeSizeOf(ctx.activeRect, ctx.renderSize, target);
      const full = active.width === target.width && active.height === target.height;
      const params = new Array<number>(FRAGMENT_PARAMS).fill(0);
      const user = o.params?.() ?? [];
      for (let i = 0; i < POST_USER_PARAMS; i++) params[i] = user[i] ?? 0;
      params[POST_USER_PARAMS] = o.mix?.() ?? 1;
      const frame = frameOf(device, ctx.view.name);
      device.queue.writeBuffer(
        frame,
        0,
        writeFrameUniform(s.frameData, {
          ...active,
          time: ctx.frame.time,
          dt: ctx.frame.dt,
          timeline: timelineClockOf(ctx.frame),
          params,
          sceneActive: full ? null : active,
          ...(o.inputs ? { inputs: o.inputs } : {}),
        }) as Float32Array<ArrayBuffer>,
      );
      const input = target.mip(0);
      const output = scratch.mip(0);
      const past: PostHistoryFrame | null = o.history
        ? { encoder, ctx, name, active, size: target, input, scratch: output }
        : null;
      const prev = o.history && past ? beginPostHistory(o.history, past) : null;
      drawUserFragment({
        device,
        encoder,
        label: name,
        pipeline,
        frame,
        scene: input,
        prev,
        target: output,
        viewport: active,
      });
      encoder.copyTextureToTexture(
        { texture: scratch.texture },
        { texture: target.texture },
        { width: active.width, height: active.height },
      );
      if (o.history && past) endPostHistory(o.history, past);
    },
    releaseView(view) {
      s.frames.get(view)?.destroy();
      s.frames.delete(view);
      if (o.history) releasePostHistoryView(o.history, view);
    },
    destroy() {
      reset(null);
    },
  };
}
