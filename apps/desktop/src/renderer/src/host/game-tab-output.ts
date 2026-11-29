/**
 * OUTPUT side of the editor's Game view tab (P404, PIE: decision 0015 Q106-Q109): the tab asks
 * (`gameTab.set {open, width, height}`: visible + its pixel size) and, while it is open, the
 * game picture the output renders anyway (the stage-3 view's canvas, else stage 1's) is
 * snapshotted right after each graph frame's submit and posted as a transferred ImageBitmap on
 * this link's Game frame port (the SC08 transport, host/scene-tab-stream.ts). One world, one
 * render: the output window shows the same frames whether it is shown or hidden. Hidden tab =
 * nothing is snapshotted or sent.
 *
 * Plain data + functions (no class).
 */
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
};

export function createGameTabOutput(o: FrameSenderOptions = {}): GameTabOutput {
  return { open: false, size: { width: 1, height: 1 }, sender: createFrameSender(o) };
}

/** The editor's request (invalid sizes off the port are ignored). */
export function setGameTabOutput(t: GameTabOutput, open: boolean, w: unknown, h: unknown): void {
  const size = clampSceneTabSize(w, h);
  if (size) t.size = size;
  else if (open) return;
  t.open = open === true;
}

/** A new link's Game frame port (null = no editor): the tab is closed until the editor says. */
export function linkGameTabOutput(t: GameTabOutput, port: PortLike | null): void {
  setPortFrameSender(t.sender, port);
  t.open = false;
}

/** Right after a graph frame's submit: snapshot `canvas` (the game picture) when the tab is open. */
export function offerGameTabOutput(
  t: GameTabOutput,
  canvas: (CanvasImageSource & { width: number; height: number }) | null,
): 'sent' | 'dropped' | 'idle' {
  if (!t.open || !canvas || canvas.width < 1 || canvas.height < 1) return 'idle';
  return offerFrameSender(t.sender, canvas);
}

export type GameTabOutputStats = {
  open: boolean;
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
