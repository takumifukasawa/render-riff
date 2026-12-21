/**
 * CaptureSession: owns the connection to one capture target.
 *
 * - Link selection: `resolve(target)` returns link specs in preference order; the first one whose
 *   connect() succeeds wins. `auto` resolves to USB only (decision 0006: no silent Wi-Fi fallback;
 *   Wi-Fi is used only for an explicit `wifi` / host:port target).
 * - Reconnect: when the link drops (or stalls past the liveness timeout) the session redials
 *   with exponential backoff until `disconnect()` or a new `connect()`.
 * - Duplicates: a frame whose id is not newer than the last forwarded one is dropped (overlap
 *   during a link switch, a device resending after reconnect). Restart detection: if frames carry
 *   `meta.sessionId`, a changed sessionId is a new phone session and resets the id sequence; the
 *   same sessionId never restarts (any id <= last is a duplicate). Without a sessionId (older
 *   phone app) the heuristic applies: an id more than `RESTART_GAP` below the last one means the
 *   phone app restarted its session: accepted.
 * - Clock: ping on connect and every `pingIntervalMs`; `estimateClockOffset` over the last pongs.
 *   The estimate is reset whenever a link is adopted (reconnect, link switch, new target).
 */
import {
  decodeMessage,
  encodeControlMessage,
  estimateClockOffset,
  type ClockEstimate,
  type ClockSample,
  type ErrorMessage,
  type FrameMeta,
  type RawMessage,
  type StatusMessage,
} from '@render-riff/frame-format';
import {
  emptyCaptureStats,
  type CaptureStats,
  type CaptureInputKind,
  type CaptureState,
  type CaptureStatus,
  type CaptureStreamSettings,
  type CaptureTarget,
} from '../../shared/capture';
import type { CaptureLink, LinkSpec } from './link';

/** Frame ids this far below the last one are a new device session, not duplicates. */
export const RESTART_GAP = 30;
const MAX_CLOCK_SAMPLES = 16;

export interface ForwardedFrame {
  frameId: number;
  /** `timestamps.arkit` (seconds), for recording. */
  arkit?: number;
  /** Which input produced the frame (default live). */
  source?: CaptureInputKind;
  /** The frame message payload (frame-format §2). May be a view into a socket chunk. */
  payload: Uint8Array;
  /** Mac clock, ms. */
  receivedAt: number;
  clockOffsetMs: number | null;
}

export interface SessionOptions {
  baseDelayMs?: number;
  maxDelayMs?: number;
  connectTimeoutMs?: number;
  pingIntervalMs?: number;
  /** No bytes for this long (pongs included) -> the link is considered dead. */
  livenessTimeoutMs?: number;
}

export interface SessionDeps {
  resolve(target: CaptureTarget): LinkSpec[];
  onFrame(f: ForwardedFrame): void;
  now?: () => number;
  options?: SessionOptions;
}

export function backoffDelay(attempt: number, baseMs: number, maxMs: number): number {
  return Math.min(baseMs * 2 ** attempt, maxMs);
}

/** Shown when `resolve` finds nothing to dial. */
export function noDeviceMessage(target: CaptureTarget): string {
  switch (target.kind) {
    case 'auto':
      return 'no USB device found: connect the iPhone by USB, or enable Wi-Fi on the phone and pick Wi-Fi';
    case 'wifi':
      return 'no Wi-Fi device found: enable "Wi-Fi (insecure)" in the phone app and check the network';
    default:
      return 'no capture device found';
  }
}

function errMessage(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

function withTimeout<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`${what} timed out`)), ms);
    p.then(
      (v) => {
        clearTimeout(t);
        resolve(v);
      },
      (e: unknown) => {
        clearTimeout(t);
        reject(e instanceof Error ? e : new Error(String(e)));
      },
    );
  });
}

/** Error strings come from the peer and are re-sent in every status push: keep them short. */
const MAX_ERROR_CHARS = 300;
function clip(s: string): string {
  return s.length > MAX_ERROR_CHARS ? `${s.slice(0, MAX_ERROR_CHARS)}…` : s;
}

/** Max. time a closing link may take to flush `stop` before the socket is destroyed. */
const STOP_FLUSH_MS = 500;
export type CaptureSession = {
  /** Device status / error messages, in arrival order (never dropped). */
  onControl: ((m: StatusMessage | ErrorMessage) => void) | null;
  /** State, link or target changed. */
  onStateChange: (() => void) | null;
  readonly now: () => number;
  readonly baseDelayMs: number;
  readonly maxDelayMs: number;
  readonly connectTimeoutMs: number;
  readonly pingIntervalMs: number;
  readonly livenessTimeoutMs: number;
  target: CaptureTarget | null;
  /** Bumped by connect()/disconnect(); async work from an older generation is discarded. */
  gen: number;
  dialingGen: number;
  link: CaptureLink | null;
  state: CaptureState;
  attempt: number;
  everConnected: boolean;
  lastError: string | null;
  retryTimer: ReturnType<typeof setTimeout> | undefined;
  pingTimer: ReturnType<typeof setInterval> | undefined;
  liveTimer: ReturnType<typeof setInterval> | undefined;
  lastRx: number;
  samples: ClockSample[];
  clock: ClockEstimate | null;
  /** Mac-requested stream settings for this connection (re-sent after an auto-reconnect). */
  streamSettings: CaptureStreamSettings | null;
  lastFrameId: number | null;
  lastSessionId: string | undefined;
  frameTimes: number[];
  device: CaptureStatus['device'];
  readonly stats: CaptureStats;
  readonly deps: SessionDeps;
};

export function createCaptureSession(deps: SessionDeps): CaptureSession {
  const o = deps.options ?? {};
  const self: CaptureSession = {
    onControl: null,
    onStateChange: null,
    now: deps.now ?? (() => performance.timeOrigin + performance.now()),
    baseDelayMs: o.baseDelayMs ?? 250,
    maxDelayMs: o.maxDelayMs ?? 3000,
    connectTimeoutMs: o.connectTimeoutMs ?? 3000,
    pingIntervalMs: o.pingIntervalMs ?? 1000,
    livenessTimeoutMs: o.livenessTimeoutMs ?? 3000,
    target: null,
    gen: 0,
    dialingGen: -1,
    link: null,
    state: 'idle',
    attempt: 0,
    everConnected: false,
    lastError: null,
    retryTimer: undefined,
    pingTimer: undefined,
    liveTimer: undefined,
    lastRx: 0,
    samples: [],
    clock: null,
    streamSettings: null,
    lastFrameId: null,
    lastSessionId: undefined,
    frameTimes: [],
    device: null,
    stats: emptyCaptureStats(),
    deps,
  };
  return self;
}

export function connectCaptureSession(self: CaptureSession, target: CaptureTarget): void {
  self.streamSettings = null;
  teardownCaptureSession(self);
  self.target = target;
  self.gen++;
  self.attempt = 0;
  self.lastError = null;
  // A new target is a new frame-id sequence (a reconnect to the same one goes through dial()).
  self.lastFrameId = null;
  self.lastSessionId = undefined;
  setStateCaptureSession(self, 'connecting', true);
  void dialCaptureSession(self, self.gen);
}

/**
 * Ask the phone for these stream settings on the current connection (and on automatic
 * reconnects of it). Dropped by the next connect() / disconnect(): per connection.
 */
export function configureCaptureSession(
  self: CaptureSession,
  settings: CaptureStreamSettings,
): void {
  self.streamSettings = settings;
  if (self.link) sendConfigCaptureSession(self, self.link, settings);
}

function sendConfigCaptureSession(
  self: CaptureSession,
  link: CaptureLink,
  st: CaptureStreamSettings,
): void {
  link.send(
    encodeControlMessage({
      kind: 'config',
      config: {
        rgb: { ...st.rgb },
        fps: st.fps,
        depthEncoding: 'f32',
        personMask: true,
      },
    }),
  );
}

export function disconnectCaptureSession(self: CaptureSession): void {
  self.streamSettings = null;
  teardownCaptureSession(self);
  self.target = null;
  self.gen++;
  // decision 0042 §2: a link the user dropped is not a problem; the last failure goes with it
  self.lastError = null;
  setStateCaptureSession(self, 'idle', true);
}

/** Discovery saw a device appear/disappear: redial now if waiting. */
export function devicesChangedCaptureSession(self: CaptureSession): void {
  if (!self.target) return;
  if (self.link) return;
  if (self.dialingGen !== self.gen) {
    clearTimeout(self.retryTimer);
    self.retryTimer = undefined;
    void dialCaptureSession(self, self.gen);
  }
}

export function disposeCaptureSession(self: CaptureSession): void {
  self.onControl = null;
  self.onStateChange = null;
  disconnectCaptureSession(self);
}

export function statusCaptureSession(self: CaptureSession): CaptureStatus {
  const t = self.now();
  while (self.frameTimes.length > 0 && t - self.frameTimes[0]! > 1000) self.frameTimes.shift();
  return {
    state: self.state,
    target: self.target,
    link: self.link?.kind ?? null,
    endpoint: self.link?.endpoint ?? null,
    lastError: self.lastError,
    device: self.device,
    stats: {
      ...self.stats,
      lastFrameId: self.lastFrameId,
      fps: self.frameTimes.length,
      clockOffsetMs: self.clock?.offset ?? null,
      rttMs: self.clock?.rtt ?? null,
    },
  };
}

// --- internals ---

function setStateCaptureSession(self: CaptureSession, s: CaptureState, force = false): void {
  if (s === self.state && !force) return;
  self.state = s;
  self.onStateChange?.();
}

async function dialCaptureSession(self: CaptureSession, gen: number): Promise<void> {
  if (self.dialingGen === gen || !self.target) return;
  self.dialingGen = gen;
  try {
    const specs = self.deps.resolve(self.target);
    if (specs.length === 0) self.lastError = noDeviceMessage(self.target);
    for (const spec of specs) {
      const link = spec.create();
      try {
        await withTimeout(link.connect(), self.connectTimeoutMs, `connect ${spec.endpoint}`);
      } catch (e) {
        link.close();
        if (gen !== self.gen) return;
        self.lastError = `${spec.endpoint}: ${errMessage(e)}`;
        continue;
      }
      if (gen !== self.gen) {
        link.close();
        return;
      }
      adoptCaptureSession(self, link);
      return;
    }
    if (gen !== self.gen) return;
    setStateCaptureSession(self, self.everConnected ? 'reconnecting' : 'connecting', true);
    scheduleRetryCaptureSession(self, gen);
  } finally {
    if (self.dialingGen === gen) self.dialingGen = -1;
  }
}

function scheduleRetryCaptureSession(self: CaptureSession, gen: number): void {
  clearTimeout(self.retryTimer);
  const delay = backoffDelay(self.attempt++, self.baseDelayMs, self.maxDelayMs);
  self.retryTimer = setTimeout(() => {
    self.retryTimer = undefined;
    if (gen === self.gen) void dialCaptureSession(self, gen);
  }, delay);
}

function adoptCaptureSession(self: CaptureSession, link: CaptureLink): void {
  const prev = self.link;
  self.link = link;
  if (prev) closeLinkCaptureSession(self, prev);
  if (self.everConnected) self.stats.reconnects++;
  self.everConnected = true;
  self.attempt = 0;
  self.lastError = null;
  // A new connection is a new estimate: the previous one belongs to another link / phone session
  // (S08: the first status after a reconnect carried the old clockOffsetMs). Latency reads as
  // unknown until the first pong, which `adopt` requests right away.
  self.samples = [];
  self.clock = null;
  self.lastRx = self.now();
  link.onMessage((m) => handleCaptureSession(self, link, m));
  link.onClose((err) => linkClosedCaptureSession(self, link, err));
  link.send(encodeControlMessage({ kind: 'start' }));
  if (self.streamSettings) sendConfigCaptureSession(self, link, self.streamSettings);
  pingCaptureSession(self);
  startTimersCaptureSession(self);
  setStateCaptureSession(self, 'connected', true);
}

function closeLinkCaptureSession(self: CaptureSession, link: CaptureLink): void {
  link.send(encodeControlMessage({ kind: 'stop' }));
  // destroy() would discard an unflushed `stop`, and the phone would keep capturing.
  if (link.closeAfterFlush) link.closeAfterFlush(STOP_FLUSH_MS);
  else link.close();
}

function startTimersCaptureSession(self: CaptureSession): void {
  stopTimersCaptureSession(self);
  self.pingTimer = setInterval(() => pingCaptureSession(self), self.pingIntervalMs);
  self.liveTimer = setInterval(
    () => {
      const link = self.link;
      if (link && self.now() - self.lastRx > self.livenessTimeoutMs) {
        link.close(new Error(`link timeout: no data for ${self.livenessTimeoutMs} ms`));
      }
    },
    Math.max(10, Math.min(500, self.livenessTimeoutMs / 3)),
  );
}

function stopTimersCaptureSession(self: CaptureSession): void {
  clearInterval(self.pingTimer);
  clearInterval(self.liveTimer);
  self.pingTimer = undefined;
  self.liveTimer = undefined;
}

function teardownCaptureSession(self: CaptureSession): void {
  clearTimeout(self.retryTimer);
  self.retryTimer = undefined;
  stopTimersCaptureSession(self);
  const link = self.link;
  self.link = null;
  if (link) closeLinkCaptureSession(self, link);
}

function linkClosedCaptureSession(self: CaptureSession, link: CaptureLink, err?: Error): void {
  if (link !== self.link) return;
  self.link = null;
  stopTimersCaptureSession(self);
  self.lastError = clip(err ? `${link.endpoint}: ${err.message}` : `${link.endpoint}: link closed`);
  if (!self.target) return;
  setStateCaptureSession(self, 'reconnecting', true);
  scheduleRetryCaptureSession(self, self.gen);
}

function pingCaptureSession(self: CaptureSession): void {
  self.link?.send(encodeControlMessage({ kind: 'ping', t0: self.now() }));
}

function handleCaptureSession(self: CaptureSession, link: CaptureLink, raw: RawMessage): void {
  if (link !== self.link) return;
  const t = self.now();
  self.lastRx = t;
  let msg;
  try {
    msg = decodeMessage(raw);
  } catch (e) {
    link.close(new Error(`bad message: ${errMessage(e)}`));
    return;
  }
  switch (msg.kind) {
    case 'frame':
      onFrameMessageCaptureSession(self, msg.frame.meta, raw, t);
      return;
    case 'pong':
      self.samples.push({ t0: msg.t0, t1: msg.t1, t2: msg.t2, t3: t });
      if (self.samples.length > MAX_CLOCK_SAMPLES) self.samples.shift();
      self.clock = estimateClockOffset(self.samples) ?? self.clock;
      return;
    case 'status':
      self.device = {
        state: msg.status.state,
        fps: msg.status.fps,
        framesSent: msg.status.framesSent,
        framesDropped: msg.status.framesDropped,
      };
      self.onControl?.(msg);
      return;
    case 'error':
      self.lastError = clip(`device: ${msg.code}: ${msg.message}`);
      self.onControl?.(msg);
      return;
    default:
      // ping/start/stop/config are Mac -> device; unknown kinds are skipped (forward compat).
      return;
  }
}

function onFrameMessageCaptureSession(
  self: CaptureSession,
  meta: FrameMeta,
  raw: RawMessage,
  t: number,
): void {
  const id = meta.frameId;
  const sentAt = meta.timestamps.sentAt;
  const last = self.lastFrameId;
  const sid = meta.sessionId;
  if (sid !== undefined && sid !== self.lastSessionId) {
    // A new phone session (or the first one with a sessionId): the id sequence starts over.
    self.lastSessionId = sid;
  } else if (last !== null && id <= last) {
    const restarted = sid === undefined && last - id > RESTART_GAP;
    if (!restarted) {
      self.stats.duplicatesDropped++;
      return;
    }
  }
  self.lastFrameId = id;
  self.stats.framesReceived++;
  self.frameTimes.push(t);
  if (self.frameTimes.length > 240) self.frameTimes.shift();
  const offset = self.clock?.offset ?? null;
  self.stats.latencyMs = offset === null ? null : t - (sentAt - offset);
  self.deps.onFrame({
    frameId: id,
    arkit: meta.timestamps.arkit,
    payload: raw.payload,
    receivedAt: t,
    clockOffsetMs: offset,
  });
}
