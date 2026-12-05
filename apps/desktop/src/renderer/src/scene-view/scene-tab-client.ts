/**
 * EDITOR side of the Scene view tab (SC08, decision 0014 addendum Q16): what the tab asks of the
 * output (`sceneTab.set {open, width, height}`: shown + its pixel size; a resize is debounced,
 * show / hide is sent at once, and the state is sent again on every new link) and the receiver
 * of the frames on the link's frame port (host/scene-tab-stream.ts), drawn into the tab's
 * `bitmaprenderer` canvas. One per editor page (`getSceneTabClient`); the panel attaches its
 * canvas and reports its size (null = hidden: another tab, panel closed, layout without it,
 * window hidden).
 *
 * Plain data + functions (no class).
 */
import type { EngineCommand } from '../host/protocol';
import type { Size } from '../host/render-resolution';
import {
  createFrameReceiver,
  setPortFrameReceiver,
  subscribeFrameReceiver,
  type FrameReceiver,
  type FrameReceiverStats,
  type PortLike,
  type SceneFrameCamera,
} from '../host/scene-tab-stream';

/** Resize -> new size to the output after this quiet time (ms). */
export const SCENE_TAB_RESIZE_DEBOUNCE_MS = 120;

export type SceneTabClient = {
  readonly send: (cmd: EngineCommand) => void;
  /** What the size / visibility is sent as (P404: the Game view tab reuses this client). */
  readonly command: 'sceneTab.set' | 'gameTab.set';
  readonly setTimer: (cb: () => void, ms: number) => unknown;
  readonly clearTimer: (h: unknown) => void;
  readonly debounceMs: number;
  /** The tab's current pixel size (null = hidden). */
  view: Size | null;
  /** What the output was last told (null = closed / nothing yet on this link). */
  sent: Size | null;
  timer: unknown;
  linked: boolean;
  /** SV02a: links so far (each new link a new number: what is sent per link is sent again). */
  links: number;
  /** The tab's canvas (bitmaprenderer) while mounted. */
  canvas: HTMLCanvasElement | null;
  context: ImageBitmapRenderingContext | null;
  readonly receiver: FrameReceiver;
  readonly listeners: Set<() => void>;
  /** SC04: the camera of the frame on screen (null: none yet on this link / an older output). */
  camera: SceneFrameCamera | null;
  /** SC04: called after every frame drawn (the gizmo overlay redraws with its camera). */
  readonly frameListeners: Set<() => void>;
};

export type SceneTabClientOptions = {
  send: (cmd: EngineCommand) => void;
  /** Default `sceneTab.set`; P404's Game view tab: `gameTab.set`. */
  command?: 'sceneTab.set' | 'gameTab.set';
  setTimeout?: (cb: () => void, ms: number) => unknown;
  clearTimeout?: (h: unknown) => void;
  debounceMs?: number;
};

export function createSceneTabClient(o: SceneTabClientOptions): SceneTabClient {
  const c: SceneTabClient = {
    send: o.send,
    command: o.command ?? 'sceneTab.set',
    setTimer: o.setTimeout ?? ((cb, ms) => setTimeout(cb, ms)),
    clearTimer: o.clearTimeout ?? ((h) => clearTimeout(h as ReturnType<typeof setTimeout>)),
    debounceMs: o.debounceMs ?? SCENE_TAB_RESIZE_DEBOUNCE_MS,
    view: null,
    sent: null,
    timer: null,
    linked: false,
    links: 0,
    canvas: null,
    context: null,
    receiver: createFrameReceiver({
      draw: (bitmap, cam) => {
        const canvas = c.canvas;
        if (!c.context || !canvas) return false;
        // the canvas' pixel size = the frame's (bitmaprenderer does not resize it; CSS scales it)
        if (canvas.width !== bitmap.width) canvas.width = bitmap.width;
        if (canvas.height !== bitmap.height) canvas.height = bitmap.height;
        c.context.transferFromImageBitmap(bitmap);
        c.camera = cam;
        for (const l of [...c.frameListeners]) l();
        return true;
      },
    }),
    listeners: new Set(),
    camera: null,
    frameListeners: new Set(),
  };
  subscribeFrameReceiver(c.receiver, () => notify(c));
  return c;
}

function notify(c: SceneTabClient): void {
  for (const l of [...c.listeners]) l();
}

function cancelTimer(c: SceneTabClient): void {
  if (c.timer === null) return;
  c.clearTimer(c.timer);
  c.timer = null;
}

function flush(c: SceneTabClient): void {
  cancelTimer(c);
  if (!c.linked) return;
  const v = c.view;
  if (!v) {
    if (c.sent === null) return;
    c.sent = null;
    c.send({ type: c.command, open: false, width: 1, height: 1 });
    return;
  }
  if (c.sent && c.sent.width === v.width && c.sent.height === v.height) return;
  c.sent = { ...v };
  c.send({ type: c.command, open: true, width: v.width, height: v.height });
}

/**
 * The tab's pixel size now (null = hidden). Showing or hiding is sent at once; a new size while
 * shown waits until the size has been still for `debounceMs`.
 */
export function setViewSceneTabClient(c: SceneTabClient, size: Size | null): void {
  const was = c.view;
  if (was && size && was.width === size.width && was.height === size.height) return;
  if (!was && !size) return;
  c.view = size ? { ...size } : null;
  if (!was || !size) {
    flush(c);
    // WS01: shown <-> hidden changes the status; frames only notify when their size changes, so a
    // tab shown again at the same size would otherwise keep showing "Waiting for output..."
    notify(c);
    return;
  }
  cancelTimer(c);
  c.timer = c.setTimer(() => {
    c.timer = null;
    flush(c);
  }, c.debounceMs);
}

/**
 * A link went up (with its frame port) or down (null). Up: the receiver takes the new port and
 * the output (which counts the tab as closed on a new link) is told the current state at once.
 */
export function linkSceneTabClient(c: SceneTabClient, port: PortLike | null): void {
  setPortFrameReceiver(c.receiver, port);
  c.camera = null;
  c.linked = port !== null;
  if (c.linked) c.links++;
  c.sent = null;
  if (c.linked) flush(c);
  else cancelTimer(c);
  notify(c);
}

/** The tab's canvas (or null when it unmounts): frames are drawn there with `bitmaprenderer`. */
export function attachCanvasSceneTabClient(c: SceneTabClient, canvas: HTMLCanvasElement | null) {
  if (c.canvas === canvas) return;
  c.canvas = canvas;
  c.context = canvas ? canvas.getContext('bitmaprenderer') : null;
}

/** SC04: `cb` after every frame drawn (`c.camera` = that frame's camera). */
export function subscribeFramesSceneTabClient(c: SceneTabClient, cb: () => void): () => void {
  c.frameListeners.add(cb);
  return () => void c.frameListeners.delete(cb);
}

export function subscribeSceneTabClient(c: SceneTabClient, cb: () => void): () => void {
  c.listeners.add(cb);
  return () => void c.listeners.delete(cb);
}

/** What the tab shows over / instead of the picture. */
export type SceneTabStatus = 'unlinked' | 'hidden' | 'waiting' | 'live';

export function statusSceneTabClient(c: SceneTabClient): SceneTabStatus {
  if (!c.linked) return 'unlinked';
  if (!c.view) return 'hidden';
  return c.receiver.stats.size ? 'live' : 'waiting';
}

export type SceneTabClientStats = FrameReceiverStats & {
  status: SceneTabStatus;
  /** The tab's pixel size (null = hidden) and what the output was last told. */
  view: Size | null;
  sent: Size | null;
};

export function statsSceneTabClient(c: SceneTabClient): SceneTabClientStats {
  const r = c.receiver.stats;
  return {
    ...r,
    size: r.size ? { ...r.size } : null,
    latencyMs: r.latencyMs.slice(),
    status: statusSceneTabClient(c),
    view: c.view ? { ...c.view } : null,
    sent: c.sent ? { ...c.sent } : null,
  };
}
