/**
 * Scene view in an editor tab (SC08, decision 0014 addendum Q16 "Chosen after spike SC07"): the
 * frame stream between the two windows. Pure logic over a MessagePort-like object, used by both
 * sides (no GPU, no DOM beyond the port), so the editor may import it.
 *
 * - The OUTPUT renders the scene view into its own canvas at the size the tab asked for and, right
 *   after the graph submit of a frame in which the scene view rendered, calls `offerFrameSender`:
 *   `createImageBitmap(canvas)` (a GPU-backed snapshot taken synchronously) and, once it resolves,
 *   posts it WITH a transfer list (`postSceneFrame`, the only place a frame is posted). At most
 *   `maxInFlight` (2) frames are unacknowledged; a frame offered beyond that is dropped (counted).
 * - The EDITOR draws each bitmap (`bitmaprenderer` canvas: ownership moves into the canvas) and
 *   acks its seq, which frees that frame's in-flight place (an ack for no frame in flight frees nothing).
 * - One dedicated port per link (main/index.ts makes a second MessageChannelMain next to the
 *   protocol one): `setPort*` closes the previous port and resets the in-flight count, so a stalled
 *   or reloaded editor never blocks the next link.
 *
 * SC07 measured the transfer at 0.2 ms of output main thread per frame; posting WITHOUT a transfer
 * list makes Chromium read the bitmap back synchronously (14.5 / 23.5 ms p50 / p95 per frame), so
 * frames are only ever posted through `postSceneFrame` (scene-tab-stream.test.ts checks the
 * transfer list). `postMs` in the stats is the guard across Electron upgrades.
 *
 * Plain data + functions (no class).
 */
import { readOverridePatch, type OverridePatch } from '@render-riff/scene';
import { readEffectiveValues, type EffectiveValues } from './effective-values';
import type { Size } from './render-resolution';

/** Unacknowledged frames allowed on the port (SC07: 2 kept every frame, 0 drops at 60 /s). */
export const SCENE_TAB_MAX_IN_FLIGHT = 2;
/** Largest side the tab may ask for (pixels); the output also applies the device limit. */
export const SCENE_TAB_MAX_SIDE = 4096;
/**
 * RV02: a snapshot (`createImageBitmap`) that has not settled after this long frees its in-flight
 * place (a device loss can leave it hanging forever; two such would wedge the stream until the
 * next link). Its bitmap, if it ever comes, is closed, never posted.
 */
export const SCENE_TAB_SNAPSHOT_TIMEOUT_MS = 1000;
/** How many timing samples the stats keep (ring). */
export const SCENE_TAB_SAMPLES = 600;

/**
 * The scene camera of one frame (SC04): column-major view (world -> camera) and projection
 * (camera -> clip, WebGPU: y up, depth 0..1) matrices, 16 numbers each, and the render size the
 * frame was drawn at (= the bitmap's size). The editor hit-tests its gizmo and picks entities
 * against exactly the frame it shows.
 */
export type SceneFrameCamera = {
  view: number[];
  proj: number[];
  width: number;
  height: number;
  /**
   * G401: the scene's virtual cameras as the Game view sees them this frame (runtime poses: an
   * Orbit / Follow camera, the iPhone Camera at the capture pose; projection at the game view's
   * aspect), for the Scene view's frustums and camera icons. Absent from an older sender.
   */
  cameras?: SceneFrameCameraView[];
  /**
   * RF02: the editor's scene batch (`sceneDoc.ops` seq) the output had applied when it rendered
   * this frame, so the editor can tell how far behind the picture is (absent: no editor snapshot
   * yet, or an older sender).
   */
  docSeq?: number;
  /**
   * RF02: how many of the editor's `scene.input` messages (camera drags, keys, wheel, Pilot looks)
   * the output had handled when it rendered this frame: a frame with the count of the last input
   * sent shows that input's camera (the Pilot commits a gesture on such a frame, not on a stale one).
   */
  inputSeq?: number;
  /**
   * SA04b (decision 0023): the scripts' override patch this frame was rendered with (Play only,
   * absent when empty), so the editor lays the gizmo / icons / picking out on the effective pose
   * the picture shows (`effective(scene, overrides)`). Rides on the frame it belongs to: no op
   * crosses the scene port.
   */
  overrides?: OverridePatch;
  /**
   * TBR2 (decision 0031 D16): the selected entities' timeline-held fields as this frame shows
   * them, stamped `{director: tick}` (Play and Edit Preview; absent when nothing is selected or
   * the timeline does not evaluate). The editor lays the gizmo out on them (`playDocOf`).
   */
  effective?: EffectiveValues;
};

/** One camera of a frame (G401): column-major camera-to-world and projection, `live` = blended to. */
export type SceneFrameCameraView = {
  id: string;
  c2w: number[];
  proj: number[];
  live: boolean;
  /**
   * G402: the Main Camera entry: the view the Game view actually rendered this frame (the live
   * camera's blended pose + lens, near / far included), drawn as the Main Camera frustum.
   */
  main?: boolean;
};

/** Output -> editor on the frame port. `sentAt` = performance.timeOrigin + now() at the post. */
export type SceneFrameMsg = {
  type: 'frame';
  seq: number;
  width: number;
  height: number;
  sentAt: number;
  bitmap: ImageBitmap;
  /** SC04: the camera this frame was rendered with (absent from an older sender). */
  cam?: SceneFrameCamera;
};

/** Off the port (untrusted): a well-formed camera or null. */
export function readSceneFrameCamera(v: unknown): SceneFrameCamera | null {
  const c = v as Partial<SceneFrameCamera> | null;
  if (!c || typeof c !== 'object') return null;
  const mat = (m: unknown): m is number[] =>
    Array.isArray(m) &&
    m.length === 16 &&
    m.every((x) => typeof x === 'number' && Number.isFinite(x));
  if (!mat(c.view) || !mat(c.proj)) return null;
  if (typeof c.width !== 'number' || typeof c.height !== 'number') return null;
  if (!(c.width >= 1) || !(c.height >= 1)) return null;
  const out: SceneFrameCamera = {
    view: c.view.slice(),
    proj: c.proj.slice(),
    width: c.width,
    height: c.height,
  };
  if (typeof c.docSeq === 'number' && Number.isInteger(c.docSeq)) out.docSeq = c.docSeq;
  if (typeof c.inputSeq === 'number' && Number.isInteger(c.inputSeq)) out.inputSeq = c.inputSeq;
  if (c.overrides !== undefined) {
    const p = readOverridePatch(c.overrides);
    if (p) out.overrides = p;
  }
  if (c.effective !== undefined) {
    const e = readEffectiveValues(c.effective);
    if (e) out.effective = e;
  }
  if (Array.isArray(c.cameras)) {
    // a malformed entry is dropped, the frame stays usable
    out.cameras = [];
    for (const v of c.cameras as unknown[]) {
      const x = v as Partial<SceneFrameCameraView> | null;
      if (!x || typeof x.id !== 'string' || !mat(x.c2w) || !mat(x.proj)) continue;
      out.cameras.push({
        id: x.id,
        c2w: x.c2w.slice(),
        proj: x.proj.slice(),
        live: x.live === true,
        ...(x.main === true ? { main: true } : {}),
      });
    }
  }
  return out;
}
/** Editor -> output: frame `seq` was drawn (or could not be read: seq -1). */
export type SceneAckMsg = { type: 'ack'; seq: number };

export type PortLike = {
  postMessage(msg: unknown, transfer?: Transferable[]): void;
  addEventListener(type: 'message' | 'messageerror', l: (e: MessageEvent) => void): void;
  removeEventListener(type: 'message' | 'messageerror', l: (e: MessageEvent) => void): void;
  start?(): void;
  close(): void;
};

/** The one place a frame is posted: always with the bitmap in the transfer list (see top). */
export function postSceneFrame(port: Pick<PortLike, 'postMessage'>, msg: SceneFrameMsg): void {
  port.postMessage(msg, [msg.bitmap]);
}

/**
 * Pixel size of a tab of CSS size `cssW` x `cssH` on a `dpr` display, clamped to [1, max] per side;
 * null when the tab has no area (hidden: `display: none`, detached, collapsed).
 */
export function sceneTabPixelSize(
  cssW: number,
  cssH: number,
  dpr: number,
  max: number = SCENE_TAB_MAX_SIDE,
): Size | null {
  if (!(cssW > 0) || !(cssH > 0)) return null;
  const d = Number.isFinite(dpr) && dpr > 0 ? dpr : 1;
  const clamp = (v: number) => Math.max(1, Math.min(max, Math.round(v * d)));
  return { width: clamp(cssW), height: clamp(cssH) };
}

/** Output side: a size off the port (untrusted) -> integer pixels in [1, max], or null. */
export function clampSceneTabSize(
  w: unknown,
  h: unknown,
  max: number = SCENE_TAB_MAX_SIDE,
): Size | null {
  if (typeof w !== 'number' || typeof h !== 'number') return null;
  if (!Number.isFinite(w) || !Number.isFinite(h) || w < 1 || h < 1) return null;
  return { width: Math.min(max, Math.round(w)), height: Math.min(max, Math.round(h)) };
}

const push = (ring: number[], v: number) => {
  ring.push(v);
  if (ring.length > SCENE_TAB_SAMPLES) ring.splice(0, ring.length - SCENE_TAB_SAMPLES);
};

// --- output: sender ---------------------------------------------------------------------------

export type FrameSenderStats = {
  /** Frames posted. */
  sent: number;
  /** Frames not sent because `maxInFlight` were unacknowledged. */
  dropped: number;
  acked: number;
  /** createImageBitmap / post failures. */
  errors: number;
  /** RV02: snapshots given up after SCENE_TAB_SNAPSHOT_TIMEOUT_MS (their place freed). */
  timeouts: number;
  /** Offer -> bitmap resolved (ms), last SCENE_TAB_SAMPLES. */
  createMs: number[];
  /** postMessage duration (ms): ~0 when the transfer is zero-copy (SC07). */
  postMs: number[];
};

export type FrameSender = {
  port: PortLike | null;
  /** Bumped by every `setPortFrameSender`: a bitmap resolved for an older port is closed. */
  gen: number;
  /** Frames counted against `maxInFlight`: snapshots being taken + posted, not yet acked. */
  inFlight: number;
  /**
   * R413 (review 4b A6): the seqs posted on this port and not yet acked, oldest first. An ack
   * frees a place only for one of these (a stray / duplicate ack frees nothing).
   */
  posted: number[];
  seq: number;
  readonly maxInFlight: number;
  readonly snapshot: (source: CanvasImageSource) => Promise<ImageBitmap>;
  readonly now: () => number;
  readonly snapshotTimeoutMs: number;
  readonly setTimer: (cb: () => void, ms: number) => unknown;
  readonly clearTimer: (t: unknown) => void;
  readonly onMessage: (e: MessageEvent) => void;
  stats: FrameSenderStats;
};

export type FrameSenderOptions = {
  /** Default `createImageBitmap(source)`. Must take its snapshot synchronously (Chromium does). */
  snapshot?: (source: CanvasImageSource) => Promise<ImageBitmap>;
  /** Wall-clock ms (default performance.timeOrigin + performance.now()). */
  now?: () => number;
  maxInFlight?: number;
  /** RV02: default SCENE_TAB_SNAPSHOT_TIMEOUT_MS. */
  snapshotTimeoutMs?: number;
  /** Timers (default setTimeout / clearTimeout; tests pass fakes). */
  setTimer?: (cb: () => void, ms: number) => unknown;
  clearTimer?: (t: unknown) => void;
};

const wallNow = () => performance.timeOrigin + performance.now();

export function createFrameSender(o: FrameSenderOptions = {}): FrameSender {
  const s: FrameSender = {
    port: null,
    gen: 0,
    inFlight: 0,
    posted: [],
    seq: 0,
    maxInFlight: o.maxInFlight ?? SCENE_TAB_MAX_IN_FLIGHT,
    snapshot: o.snapshot ?? ((src) => createImageBitmap(src)),
    now: o.now ?? wallNow,
    snapshotTimeoutMs: o.snapshotTimeoutMs ?? SCENE_TAB_SNAPSHOT_TIMEOUT_MS,
    setTimer: o.setTimer ?? ((cb, ms) => setTimeout(cb, ms)),
    clearTimer: o.clearTimer ?? ((t) => clearTimeout(t as ReturnType<typeof setTimeout>)),
    onMessage: (e) => {
      const m = e.data as Partial<SceneAckMsg> | null;
      if (m?.type !== 'ack' || typeof m.seq !== 'number') return;
      // -1 = a frame the editor could not read (it cannot know which): the oldest one in flight
      const i = m.seq === -1 ? (s.posted.length > 0 ? 0 : -1) : s.posted.indexOf(m.seq);
      if (i < 0) return;
      s.posted.splice(i, 1);
      s.inFlight = Math.max(0, s.inFlight - 1);
      s.stats.acked++;
    },
    stats: { sent: 0, dropped: 0, acked: 0, errors: 0, timeouts: 0, createMs: [], postMs: [] },
  };
  return s;
}

/** A new link's frame port (or null = none): closes the previous one, nothing is in flight. */
export function setPortFrameSender(s: FrameSender, port: PortLike | null): void {
  if (s.port === port) return;
  if (s.port) {
    s.port.removeEventListener('message', s.onMessage);
    s.port.close();
  }
  s.port = port;
  s.gen++;
  s.inFlight = 0;
  s.posted = [];
  if (port) {
    port.addEventListener('message', s.onMessage);
    port.start?.();
  }
}

/**
 * RV02: the GPU device was lost (or replaced): every snapshot in flight belongs to the old device
 * and may never settle, and frames posted from it are void. Nothing counts as in flight any more;
 * a late bitmap is closed (as after a new link). The port stays.
 */
export function resetFrameSender(s: FrameSender): void {
  s.gen++;
  s.inFlight = 0;
  s.posted = [];
}

/**
 * Call right after the submit of a frame in which the scene view rendered `source` (same task:
 * the canvas holds that frame). 'idle' = no port; 'dropped' = too many in flight.
 */
export function offerFrameSender(
  s: FrameSender,
  source: CanvasImageSource & { width: number; height: number },
  /** SC04: the camera the frame was rendered with (sent with it). */
  cam?: SceneFrameCamera | null,
): 'sent' | 'dropped' | 'idle' {
  if (!s.port) return 'idle';
  if (s.inFlight >= s.maxInFlight) {
    s.stats.dropped++;
    return 'dropped';
  }
  const gen = s.gen;
  const t0 = s.now();
  const width = source.width;
  const height = source.height;
  s.inFlight++;
  // RV02: the place is released once: by the ack path (posted), a failure or the timeout
  let released = false;
  let timer: unknown = null;
  const release = () => {
    if (timer !== null) s.clearTimer(timer);
    timer = null;
    if (released) return false;
    released = true;
    if (gen === s.gen) s.inFlight = Math.max(0, s.inFlight - 1);
    return true;
  };
  const fail = (e: unknown) => {
    if (!release()) return; // (timed out already: counted there)
    s.stats.errors++;
    console.warn('[scene-tab] frame not sent', e);
  };
  let p: Promise<ImageBitmap>;
  try {
    p = s.snapshot(source);
  } catch (e) {
    fail(e);
    return 'dropped';
  }
  timer = s.setTimer(() => {
    timer = null;
    if (!release()) return;
    s.stats.timeouts++;
    console.warn(`[scene-tab] snapshot did not settle in ${s.snapshotTimeoutMs} ms: given up`);
  }, s.snapshotTimeoutMs);
  p.then((bitmap) => {
    // the link changed (or the device was lost) while the snapshot resolved, or it timed out:
    // this frame belongs to nobody
    if (released || gen !== s.gen || !s.port) {
      if (timer !== null) s.clearTimer(timer);
      timer = null;
      released = true;
      bitmap.close();
      return;
    }
    if (timer !== null) s.clearTimer(timer);
    timer = null;
    const t1 = s.now();
    push(s.stats.createMs, t1 - t0);
    try {
      const msg: SceneFrameMsg = { type: 'frame', seq: ++s.seq, width, height, sentAt: t1, bitmap };
      if (cam) msg.cam = cam;
      s.posted.push(msg.seq);
      try {
        postSceneFrame(s.port, msg);
      } catch (e) {
        const i = s.posted.indexOf(msg.seq);
        if (i >= 0) s.posted.splice(i, 1);
        throw e;
      }
    } catch (e) {
      bitmap.close();
      fail(e);
      return;
    }
    push(s.stats.postMs, s.now() - t1);
    s.stats.sent++;
  }, fail);
  return 'sent';
}

// --- editor: receiver -------------------------------------------------------------------------

export type FrameReceiverStats = {
  received: number;
  /** `messageerror`s (a frame that could not be deserialised; acked so the sender goes on). */
  errors: number;
  /** Size of the last frame drawn (null before the first frame of this port). */
  size: Size | null;
  /** post -> receive (ms, both wall clocks of this machine), last SCENE_TAB_SAMPLES. */
  latencyMs: number[];
};

export type FrameReceiver = {
  port: PortLike | null;
  readonly draw: (bitmap: ImageBitmap, cam: SceneFrameCamera | null) => boolean;
  readonly now: () => number;
  readonly onMessage: (e: MessageEvent) => void;
  readonly onError: () => void;
  readonly listeners: Set<() => void>;
  stats: FrameReceiverStats;
};

export type FrameReceiverOptions = {
  /**
   * Show the bitmap; true = it took ownership (bitmaprenderer), false = close it here. `cam` = the
   * frame's camera (SC04; null when the message had none or a malformed one).
   */
  draw: (bitmap: ImageBitmap, cam: SceneFrameCamera | null) => boolean;
  now?: () => number;
};

export function createFrameReceiver(o: FrameReceiverOptions): FrameReceiver {
  const notify = () => {
    for (const l of [...r.listeners]) l();
  };
  const ack = (seq: number) => {
    const m: SceneAckMsg = { type: 'ack', seq };
    r.port?.postMessage(m);
  };
  const r: FrameReceiver = {
    port: null,
    draw: o.draw,
    now: o.now ?? wallNow,
    listeners: new Set(),
    onMessage: (e) => {
      const m = e.data as Partial<SceneFrameMsg> | null;
      if (m?.type !== 'frame' || !m.bitmap) return;
      const bitmap = m.bitmap;
      // read before drawing: a bitmap transferred into a canvas is detached (0 x 0)
      const width = typeof m.width === 'number' ? m.width : bitmap.width;
      const height = typeof m.height === 'number' ? m.height : bitmap.height;
      r.stats.received++;
      if (typeof m.sentAt === 'number') push(r.stats.latencyMs, r.now() - m.sentAt);
      let kept = false;
      try {
        kept = r.draw(bitmap, readSceneFrameCamera(m.cam));
      } finally {
        if (!kept) bitmap.close();
        ack(typeof m.seq === 'number' ? m.seq : -1);
      }
      const prev = r.stats.size;
      if (!prev || prev.width !== width || prev.height !== height) {
        r.stats.size = { width, height };
        notify();
      }
    },
    onError: () => {
      r.stats.errors++;
      ack(-1);
    },
    stats: { received: 0, errors: 0, size: null, latencyMs: [] },
  };
  return r;
}

/** A new link's frame port (or null): closes the previous one; "no frame yet" until one arrives. */
export function setPortFrameReceiver(r: FrameReceiver, port: PortLike | null): void {
  if (r.port === port) return;
  if (r.port) {
    r.port.removeEventListener('message', r.onMessage);
    r.port.removeEventListener('messageerror', r.onError);
    r.port.close();
  }
  r.port = port;
  r.stats.size = null;
  if (port) {
    port.addEventListener('message', r.onMessage);
    port.addEventListener('messageerror', r.onError);
    port.start?.();
  }
  for (const l of [...r.listeners]) l();
}

export function subscribeFrameReceiver(r: FrameReceiver, cb: () => void): () => void {
  r.listeners.add(cb);
  return () => void r.listeners.delete(cb);
}
