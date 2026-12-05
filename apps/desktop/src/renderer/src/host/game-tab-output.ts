/**
 * OUTPUT side of the editor's Game view tab (P404, PIE: decision 0015 Q106-Q109): the tab asks
 * (`gameTab.set {open, width, height}`: visible + its pixel size) and, while it is open, the
 * game picture the output renders anyway (the stage-3 view's canvas, else stage 1's) is
 * snapshotted right after each graph frame's submit and posted as a transferred ImageBitmap on
 * this link's Game frame port (the SC08 transport, host/scene-tab-stream.ts). One world, one
 * render: the output window shows the same frames whether it is shown or hidden. Hidden tab =
 * nothing is snapshotted or sent.
 *
 * GV01 (decision 0020 + addendum 2026-12-05): the editor's Game view size menu sends
 * `gameTab.preview {render}`. `render` null (the default iPhone camera aspect entry) keeps the
 * snapshot above (no extra cost). Otherwise, while the tab is open, `surface` is an off-screen
 * canvas the stage-3 runtime renders the Main Camera into a second time at that size
 * (stage3/view/game-tab-view.ts), and its frames are what is sent; the output window keeps its own
 * size and frame. Hidden / closed / switched back to the default / a new link = no surface.
 *
 * Plain data + functions (no class).
 */
import type { GameTabRender, GameTabSurface } from '../stage3/view/game-tab-view';
import type { Size } from './render-resolution';
import {
  clampSceneTabSize,
  createFrameSender,
  offerFrameSender,
  setPortFrameSender,
  type FrameSender,
  type FrameSenderOptions,
  type PortLike,
} from './scene-tab-stream';

export type GameTabOutput = {
  open: boolean;
  /** The tab's pixel size as last asked (validated; informational: the picture keeps its own). */
  size: Size;
  readonly sender: FrameSender;
  /** GV01: the preview size the editor chose (null = the output's own frame, copied). */
  render: GameTabRender | null;
  /** GV01: the second render's surface while open with a preview size (else null). */
  surface: GameTabSurface | null;
  readonly createCanvas: () => HTMLCanvasElement | null;
};

export type GameTabOutputOptions = FrameSenderOptions & {
  /** Default: `document.createElement('canvas')` of this page (null without a document). */
  createCanvas?: () => HTMLCanvasElement | null;
};

export function createGameTabOutput(o: GameTabOutputOptions = {}): GameTabOutput {
  return {
    open: false,
    size: { width: 1, height: 1 },
    sender: createFrameSender(o),
    render: null,
    surface: null,
    createCanvas:
      o.createCanvas ??
      (() => (typeof document === 'undefined' ? null : document.createElement('canvas'))),
  };
}

const MAX_PREVIEW = 8192;

/** A `gameTab.preview` render off the port (null = the default entry; junk = null). */
export function parseGameTabRender(v: unknown): GameTabRender | null {
  if (!v || typeof v !== 'object') return null;
  const r = v as Record<string, unknown>;
  const ok = (x: unknown): x is number =>
    typeof x === 'number' && Number.isFinite(x) && x >= 1 && x <= MAX_PREVIEW;
  if (!ok(r['width']) || !ok(r['height'])) return null;
  return {
    width: Math.round(r['width']),
    height: Math.round(r['height']),
    exact: r['exact'] === true,
  };
}

/** Create / drop the surface to match open + render. True when it appeared or went away. */
function syncSurface(t: GameTabOutput): boolean {
  const want = t.open && t.render !== null;
  if (want === (t.surface !== null)) return false;
  if (!want) {
    t.surface = null;
    return true;
  }
  const canvas = t.createCanvas();
  if (!canvas) return false;
  canvas.dataset['gameTab'] = '1';
  const surface: GameTabSurface = {
    canvas,
    render: () => t.render ?? { width: 1, height: 1, exact: true },
    onFrame: () => {
      if (t.surface === surface) offerFrameSender(t.sender, canvas);
    },
  };
  t.surface = surface;
  return true;
}

/**
 * The editor's request (invalid sizes off the port are ignored). True when the preview surface
 * appeared / went away (the caller hands it to the stage-3 runtime).
 */
export function setGameTabOutput(t: GameTabOutput, open: boolean, w: unknown, h: unknown): boolean {
  const size = clampSceneTabSize(w, h);
  if (size) t.size = size;
  else if (open) return false;
  t.open = open === true;
  return syncSurface(t);
}

/** GV01: the editor's Game view size (null = the default entry). True when the surface changed. */
export function setPreviewGameTabOutput(t: GameTabOutput, render: unknown): boolean {
  t.render = parseGameTabRender(render);
  return syncSurface(t);
}

/**
 * A new link's Game frame port (null = no editor): the tab is closed until the editor says.
 * True when the preview surface went away.
 */
export function linkGameTabOutput(t: GameTabOutput, port: PortLike | null): boolean {
  setPortFrameSender(t.sender, port);
  t.open = false;
  return syncSurface(t);
}

/**
 * Right after a graph frame's submit: snapshot `canvas` (the game picture) when the tab is open
 * and shows the output's own frame (with a preview surface the second render sends its frames).
 */
export function offerGameTabOutput(
  t: GameTabOutput,
  canvas: (CanvasImageSource & { width: number; height: number }) | null,
): 'sent' | 'dropped' | 'idle' {
  if (!t.open || t.surface || !canvas || canvas.width < 1 || canvas.height < 1) return 'idle';
  return offerFrameSender(t.sender, canvas);
}

export type GameTabOutputStats = {
  open: boolean;
  /** GV01: the preview size asked (null = the output's frame) and whether a second render runs. */
  render: GameTabRender | null;
  preview: boolean;
  size: Size;
  inFlight: number;
  sent: number;
  dropped: number;
  acked: number;
  errors: number;
  /** RV03: offer -> bitmap resolved, postMessage duration (ms), last samples. */
  createMs: number[];
  postMs: number[];
};

export function statsGameTabOutput(t: GameTabOutput): GameTabOutputStats {
  const st = t.sender.stats;
  return {
    open: t.open,
    render: t.render ? { ...t.render } : null,
    preview: t.surface !== null,
    size: { ...t.size },
    inFlight: t.sender.inFlight,
    sent: st.sent,
    dropped: st.dropped,
    acked: st.acked,
    errors: st.errors,
    createMs: st.createMs.slice(),
    postMs: st.postMs.slice(),
  };
}
