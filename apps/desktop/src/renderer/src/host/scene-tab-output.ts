/**
 * OUTPUT side of the editor's Scene view tab (SC08, decision 0014 addendum Q16): what the editor
 * asked for (`sceneTab.set {open, width, height}`: the tab is visible and its pixel size), the
 * off-screen canvas the scene view renders into while it is open, and the frame sender on this
 * link's frame port (host/scene-tab-stream.ts). The engine service hands `surface()` to the
 * stage-3 runtime (scene view surfaces); closed = no surface = the scene view leaves the graph
 * (unless the scene monitor window is open), nothing is rendered or sent.
 *
 * The canvas is created in this page's document but never attached: it is not laid out, its size
 * is explicit (canvas-target.ts `size`), and `createImageBitmap` reads it right after the submit.
 *
 * Plain data + functions (no class).
 */
import type { SceneTabSurface } from '../stage3/view/scene-view';
import type { Size } from './render-resolution';
import {
  clampSceneTabSize,
  createFrameSender,
  offerFrameSender,
  setPortFrameSender,
  type FrameSender,
  type FrameSenderOptions,
  type PortLike,
  SCENE_TAB_SAMPLES,
} from './scene-tab-stream';

export type SceneTabOutput = {
  open: boolean;
  /** The tab's pixel size as last asked (validated). */
  size: Size;
  /** Rendered into while open (a new one per open). */
  surface: SceneTabSurface | null;
  readonly sender: FrameSender;
  readonly createCanvas: () => HTMLCanvasElement | null;
  /**
   * RF04: wall-clock stamps of the edit path on this side (last SCENE_TAB_SAMPLES each): every
   * `sceneDoc.ops` batch received (`noteOpSceneTabOutput`) and every frame offered right after its
   * submit, with the batch it shows. The e2e splits op -> picture into its stages with these.
   */
  readonly trace: SceneTabTrace;
};

/** RF04: see `SceneTabOutput.trace` (wall ms = performance.timeOrigin + now()). */
export type SceneTabTrace = {
  ops: { at: number; seq: number }[];
  frames: { at: number; docSeq: number | null }[];
};

const traceNow = () => performance.timeOrigin + performance.now();
const keep = <T>(ring: T[], v: T) => {
  ring.push(v);
  if (ring.length > SCENE_TAB_SAMPLES) ring.splice(0, ring.length - SCENE_TAB_SAMPLES);
};

/** RF04: a `sceneDoc.ops` batch `seq` arrived (stamped for the trace). */
export function noteOpSceneTabOutput(t: SceneTabOutput, seq: number): void {
  keep(t.trace.ops, { at: traceNow(), seq });
}

export type SceneTabOutputOptions = FrameSenderOptions & {
  /** Default: `document.createElement('canvas')` of this page (null without a document). */
  createCanvas?: () => HTMLCanvasElement | null;
};

export function createSceneTabOutput(o: SceneTabOutputOptions = {}): SceneTabOutput {
  return {
    open: false,
    size: { width: 1, height: 1 },
    surface: null,
    sender: createFrameSender(o),
    trace: { ops: [], frames: [] },
    createCanvas:
      o.createCanvas ??
      (() => (typeof document === 'undefined' ? null : document.createElement('canvas'))),
  };
}

/**
 * The editor's request. Returns true when the surface appeared / went away (the caller re-syncs
 * the scene view); a size change alone is read by the view every frame. Invalid sizes are ignored.
 */
export function setSceneTabOutput(
  t: SceneTabOutput,
  open: boolean,
  w: unknown,
  h: unknown,
): boolean {
  const size = clampSceneTabSize(w, h);
  if (size) t.size = size;
  else if (open) return false; // an invalid size off the port: ignored
  const want = open === true;
  if (want === t.open) return false;
  t.open = want;
  if (!want) {
    t.surface = null;
    return true;
  }
  const canvas = t.createCanvas();
  if (!canvas) {
    t.open = false;
    return false;
  }
  canvas.dataset['sceneTab'] = '1';
  const surface: SceneTabSurface = {
    canvas,
    size: () => t.size,
    onFrame: (cam) => {
      if (t.surface !== surface) return;
      keep(t.trace.frames, { at: traceNow(), docSeq: cam?.docSeq ?? null });
      offerFrameSender(t.sender, canvas, cam);
    },
  };
  t.surface = surface;
  return true;
}

/**
 * A new link (SC08: either window (re)loaded): its frame port, and the tab is closed until the
 * (new) editor says otherwise. Returns true when the surface went away.
 */
export function linkSceneTabOutput(t: SceneTabOutput, port: PortLike | null): boolean {
  setPortFrameSender(t.sender, port);
  return setSceneTabOutput(t, false, null, null);
}

export type SceneTabOutputStats = {
  open: boolean;
  /** The tab's pixel size as asked. */
  size: Size;
  /** The canvas (= render) size of the last frame, null while closed. */
  canvas: Size | null;
  inFlight: number;
  sent: number;
  dropped: number;
  acked: number;
  errors: number;
  createMs: number[];
  postMs: number[];
  /** RF04: the edit path's stamps (copies). */
  trace: SceneTabTrace;
};

export function statsSceneTabOutput(t: SceneTabOutput): SceneTabOutputStats {
  const c = t.surface?.canvas;
  const st = t.sender.stats;
  return {
    open: t.open,
    size: { ...t.size },
    canvas: c ? { width: c.width, height: c.height } : null,
    inFlight: t.sender.inFlight,
    sent: st.sent,
    dropped: st.dropped,
    acked: st.acked,
    errors: st.errors,
    createMs: st.createMs.slice(),
    postMs: st.postMs.slice(),
    trace: { ops: t.trace.ops.slice(), frames: t.trace.frames.slice() },
  };
}
