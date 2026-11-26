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

export class CaptureSession {
  /** Device status / error messages, in arrival order (never dropped). */
  onControl: ((m: StatusMessage | ErrorMessage) => void) | null = null;
  /** State, link or target changed. */
  onStateChange: (() => void) | null = null;

  private readonly now: () => number;
  private readonly baseDelayMs: number;
  private readonly maxDelayMs: number;
  private readonly connectTimeoutMs: number;
  private readonly pingIntervalMs: number;
  private readonly livenessTimeoutMs: number;

  private target: CaptureTarget | null = null;
  /** Bumped by connect()/disconnect(); async work from an older generation is discarded. */
  private gen = 0;
  private dialingGen = -1;
  private link: CaptureLink | null = null;
  private state: CaptureState = 'idle';
  private attempt = 0;
  private everConnected = false;
  private lastError: string | null = null;
  private retryTimer: ReturnType<typeof setTimeout> | undefined;
  private pingTimer: ReturnType<typeof setInterval> | undefined;
  private liveTimer: ReturnType<typeof setInterval> | undefined;
  private lastRx = 0;
  private samples: ClockSample[] = [];
  private clock: ClockEstimate | null = null;
  /** Mac-requested stream settings for this connection (re-sent after an auto-reconnect). */
  private streamSettings: CaptureStreamSettings | null = null;
  private lastFrameId: number | null = null;
  private lastSessionId: string | undefined;
  private frameTimes: number[] = [];
  private device: CaptureStatus['device'] = null;
  private readonly stats = emptyCaptureStats();

  constructor(private readonly deps: SessionDeps) {
    const o = deps.options ?? {};
    this.now = deps.now ?? (() => performance.timeOrigin + performance.now());
    this.baseDelayMs = o.baseDelayMs ?? 250;
    this.maxDelayMs = o.maxDelayMs ?? 3000;
    this.connectTimeoutMs = o.connectTimeoutMs ?? 3000;
    this.pingIntervalMs = o.pingIntervalMs ?? 1000;
    this.livenessTimeoutMs = o.livenessTimeoutMs ?? 3000;
  }

  connect(target: CaptureTarget): void {
    this.streamSettings = null;
    this.teardown();
    this.target = target;
    this.gen++;
    this.attempt = 0;
    this.lastError = null;
    // A new target is a new frame-id sequence (a reconnect to the same one goes through dial()).
    this.lastFrameId = null;
    this.lastSessionId = undefined;
    this.setState('connecting', true);
    void this.dial(this.gen);
  }

  /**
   * Ask the phone for these stream settings on the current connection (and on automatic
   * reconnects of it). Dropped by the next connect() / disconnect(): per connection.
   */
  configure(settings: CaptureStreamSettings): void {
    this.streamSettings = settings;
    if (this.link) this.sendConfig(this.link, settings);
  }

  private sendConfig(link: CaptureLink, st: CaptureStreamSettings): void {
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

  disconnect(): void {
    this.streamSettings = null;
    this.teardown();
    this.target = null;
    this.gen++;
    this.setState('idle', true);
  }

  /** Discovery saw a device appear/disappear: redial now if waiting. */
  devicesChanged(): void {
    if (!this.target) return;
    if (this.link) return;
    if (this.dialingGen !== this.gen) {
      clearTimeout(this.retryTimer);
      this.retryTimer = undefined;
      void this.dial(this.gen);
    }
  }

  dispose(): void {
    this.onControl = null;
    this.onStateChange = null;
    this.disconnect();
  }

  status(): CaptureStatus {
    const t = this.now();
    while (this.frameTimes.length > 0 && t - this.frameTimes[0]! > 1000) this.frameTimes.shift();
    return {
      state: this.state,
      target: this.target,
      link: this.link?.kind ?? null,
      endpoint: this.link?.endpoint ?? null,
      lastError: this.lastError,
      device: this.device,
      stats: {
        ...this.stats,
        lastFrameId: this.lastFrameId,
        fps: this.frameTimes.length,
        clockOffsetMs: this.clock?.offset ?? null,
        rttMs: this.clock?.rtt ?? null,
      },
    };
  }

  // --- internals ---

  private setState(s: CaptureState, force = false): void {
    if (s === this.state && !force) return;
    this.state = s;
    this.onStateChange?.();
  }

  private async dial(gen: number): Promise<void> {
    if (this.dialingGen === gen || !this.target) return;
    this.dialingGen = gen;
    try {
      const specs = this.deps.resolve(this.target);
      if (specs.length === 0) this.lastError = noDeviceMessage(this.target);
      for (const spec of specs) {
        const link = spec.create();
        try {
          await withTimeout(link.connect(), this.connectTimeoutMs, `connect ${spec.endpoint}`);
        } catch (e) {
          link.close();
          if (gen !== this.gen) return;
          this.lastError = `${spec.endpoint}: ${errMessage(e)}`;
          continue;
        }
        if (gen !== this.gen) {
          link.close();
          return;
        }
        this.adopt(link);
        return;
      }
      if (gen !== this.gen) return;
      this.setState(this.everConnected ? 'reconnecting' : 'connecting', true);
      this.scheduleRetry(gen);
    } finally {
      if (this.dialingGen === gen) this.dialingGen = -1;
    }
  }

  private scheduleRetry(gen: number): void {
    clearTimeout(this.retryTimer);
    const delay = backoffDelay(this.attempt++, this.baseDelayMs, this.maxDelayMs);
    this.retryTimer = setTimeout(() => {
      this.retryTimer = undefined;
      if (gen === this.gen) void this.dial(gen);
    }, delay);
  }

  private adopt(link: CaptureLink): void {
    const prev = this.link;
    this.link = link;
    if (prev) this.closeLink(prev);
    if (this.everConnected) this.stats.reconnects++;
    this.everConnected = true;
    this.attempt = 0;
    this.lastError = null;
    // A new connection is a new estimate: the previous one belongs to another link / phone session
    // (S08: the first status after a reconnect carried the old clockOffsetMs). Latency reads as
    // unknown until the first pong, which `adopt` requests right away.
    this.samples = [];
    this.clock = null;
    this.lastRx = this.now();
    link.onMessage((m) => this.handle(link, m));
    link.onClose((err) => this.linkClosed(link, err));
    link.send(encodeControlMessage({ kind: 'start' }));
    if (this.streamSettings) this.sendConfig(link, this.streamSettings);
    this.ping();
    this.startTimers();
    this.setState('connected', true);
  }

  private closeLink(link: CaptureLink): void {
    link.send(encodeControlMessage({ kind: 'stop' }));
    // destroy() would discard an unflushed `stop`, and the phone would keep capturing.
    if (link.closeAfterFlush) link.closeAfterFlush(STOP_FLUSH_MS);
    else link.close();
  }

  private startTimers(): void {
    this.stopTimers();
    this.pingTimer = setInterval(() => this.ping(), this.pingIntervalMs);
    this.liveTimer = setInterval(
      () => {
        const link = this.link;
        if (link && this.now() - this.lastRx > this.livenessTimeoutMs) {
          link.close(new Error(`link timeout: no data for ${this.livenessTimeoutMs} ms`));
        }
      },
      Math.max(10, Math.min(500, this.livenessTimeoutMs / 3)),
    );
  }

  private stopTimers(): void {
    clearInterval(this.pingTimer);
    clearInterval(this.liveTimer);
    this.pingTimer = undefined;
    this.liveTimer = undefined;
  }

  private teardown(): void {
    clearTimeout(this.retryTimer);
    this.retryTimer = undefined;
    this.stopTimers();
    const link = this.link;
    this.link = null;
    if (link) this.closeLink(link);
  }

  private linkClosed(link: CaptureLink, err?: Error): void {
    if (link !== this.link) return;
    this.link = null;
    this.stopTimers();
    this.lastError = clip(
      err ? `${link.endpoint}: ${err.message}` : `${link.endpoint}: link closed`,
    );
    if (!this.target) return;
    this.setState('reconnecting', true);
    this.scheduleRetry(this.gen);
  }

  private ping(): void {
    this.link?.send(encodeControlMessage({ kind: 'ping', t0: this.now() }));
  }

  private handle(link: CaptureLink, raw: RawMessage): void {
    if (link !== this.link) return;
    const t = this.now();
    this.lastRx = t;
    let msg;
    try {
      msg = decodeMessage(raw);
    } catch (e) {
      link.close(new Error(`bad message: ${errMessage(e)}`));
      return;
    }
    switch (msg.kind) {
      case 'frame':
        this.onFrameMessage(msg.frame.meta, raw, t);
        return;
      case 'pong':
        this.samples.push({ t0: msg.t0, t1: msg.t1, t2: msg.t2, t3: t });
        if (this.samples.length > MAX_CLOCK_SAMPLES) this.samples.shift();
        this.clock = estimateClockOffset(this.samples) ?? this.clock;
        return;
      case 'status':
        this.device = {
          state: msg.status.state,
          fps: msg.status.fps,
          framesSent: msg.status.framesSent,
          framesDropped: msg.status.framesDropped,
        };
        this.onControl?.(msg);
        return;
      case 'error':
        this.lastError = clip(`device: ${msg.code}: ${msg.message}`);
        this.onControl?.(msg);
        return;
      default:
        // ping/start/stop/config are Mac -> device; unknown kinds are skipped (forward compat).
        return;
    }
  }

  private onFrameMessage(meta: FrameMeta, raw: RawMessage, t: number): void {
    const id = meta.frameId;
    const sentAt = meta.timestamps.sentAt;
    const last = this.lastFrameId;
    const sid = meta.sessionId;
    if (sid !== undefined && sid !== this.lastSessionId) {
      // A new phone session (or the first one with a sessionId): the id sequence starts over.
      this.lastSessionId = sid;
    } else if (last !== null && id <= last) {
      const restarted = sid === undefined && last - id > RESTART_GAP;
      if (!restarted) {
        this.stats.duplicatesDropped++;
        return;
      }
    }
    this.lastFrameId = id;
    this.stats.framesReceived++;
    this.frameTimes.push(t);
    if (this.frameTimes.length > 240) this.frameTimes.shift();
    const offset = this.clock?.offset ?? null;
    this.stats.latencyMs = offset === null ? null : t - (sentAt - offset);
    this.deps.onFrame({
      frameId: id,
      arkit: meta.timestamps.arkit,
      payload: raw.payload,
      receivedAt: t,
      clockOffsetMs: offset,
    });
  }
}
