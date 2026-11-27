/**
 * ClipRecorder: appends the frames the session receives to a `.rrclip` (format:
 * packages/frame-format/README.md "Recording (.rrclip)").
 *
 * It must never slow live forwarding down: `push()` is synchronous and cheap (one message copy),
 * all disk I/O happens in a single async drain loop, and the write queue is bounded in bytes.
 * When the disk cannot keep up the frame is not written and `droppedToDisk` counts it (live
 * forwarding is unaffected). Stops by itself after `maxSeconds`.
 */
import {
  type ClipWriter,
  createClipWriter,
  appendClipMessage,
  finishClipWriter,
  MessageKind,
  encodeMessage,
  type ClipFrameInfo,
  type ClipSink,
} from '@render-riff/frame-format';
import {
  RECORDING_DEFAULT_MAX_SECONDS,
  RECORDING_MAX_SECONDS_LIMIT,
  type RecordingStatus,
} from '../../shared/capture';
import type { ForwardedFrame } from './session';

export interface OpenedClip extends ClipSink {
  close(): Promise<void>;
}

export interface RecorderDeps {
  /** Create the file (fails if it exists) and return its sink. */
  open(file: string): Promise<OpenedClip>;
  /** Unique file name for a recording starting now, e.g. `2026-11-26T01-02-03-456Z.rrclip`. */
  newFileName(nowMs: number): string;
  now(): number;
  setTimer?(fn: () => void, ms: number): unknown;
  clearTimer?(h: unknown): void;
  /** Write queue bound in bytes (default 48 MiB). */
  maxQueuedBytes?: number;
  /** Status changed outside a request (auto stop, write error). */
  onChange?(): void;
}

interface Queued {
  message: Uint8Array;
  info: ClipFrameInfo;
}

const IDLE: RecordingStatus = {
  active: false,
  file: null,
  elapsedMs: 0,
  frames: 0,
  bytes: 0,
  droppedToDisk: 0,
  maxSeconds: RECORDING_DEFAULT_MAX_SECONDS,
  error: null,
};

export class ClipRecorder {
  private readonly maxQueuedBytes: number;
  private active = false;
  private file: string | null = null;
  private startedAt = 0;
  private stoppedAt = 0;
  private maxSeconds = RECORDING_DEFAULT_MAX_SECONDS;
  private error: string | null = null;
  private dropped = 0;
  private queue: Queued[] = [];
  private queuedBytes = 0;
  private writer: ClipWriter | null = null;
  private opened: Promise<OpenedClip | null> = Promise.resolve(null);
  private draining: Promise<void> | null = null;
  private timer: unknown;
  private stopping: Promise<RecordingStatus> | null = null;
  private frames = 0;
  private bytes = 0;

  constructor(private readonly deps: RecorderDeps) {
    this.maxQueuedBytes = deps.maxQueuedBytes ?? 48 * 1024 * 1024;
  }

  get isRecording(): boolean {
    return this.active;
  }

  status(): RecordingStatus {
    if (this.file === null) return { ...IDLE };
    const end = this.active ? this.deps.now() : this.stoppedAt;
    return {
      active: this.active,
      file: this.file,
      elapsedMs: Math.max(0, end - this.startedAt),
      frames: this.frames,
      bytes: this.bytes,
      droppedToDisk: this.dropped,
      maxSeconds: this.maxSeconds,
      error: this.error,
    };
  }

  start(maxSeconds = RECORDING_DEFAULT_MAX_SECONDS): RecordingStatus {
    if (this.active || this.stopping) throw new Error('already recording');
    if (!(maxSeconds > 0) || maxSeconds > RECORDING_MAX_SECONDS_LIMIT) {
      throw new Error(`maxSeconds must be in (0, ${RECORDING_MAX_SECONDS_LIMIT}]`);
    }
    const now = this.deps.now();
    this.active = true;
    this.file = this.deps.newFileName(now);
    this.startedAt = now;
    this.stoppedAt = now;
    this.maxSeconds = maxSeconds;
    this.error = null;
    this.dropped = 0;
    this.frames = 0;
    this.bytes = 0;
    this.queue = [];
    this.queuedBytes = 0;
    this.writer = null;
    const file = this.file;
    this.opened = this.deps.open(file).then(
      (clip) => {
        this.writer = createClipWriter(clip);
        return clip;
      },
      (e: unknown) => {
        this.fail(e);
        return null;
      },
    );
    const setTimer = this.deps.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
    this.timer = setTimer(() => {
      void this.stop().then(() => this.deps.onChange?.());
    }, maxSeconds * 1000);
    return this.status();
  }

  /** Called for every received frame. Never throws, never waits for the disk. */
  push(f: ForwardedFrame): void {
    if (!this.active || this.error) return;
    const size = f.payload.length + 8;
    if (this.queuedBytes + size > this.maxQueuedBytes) {
      this.dropped++;
      return;
    }
    // encodeMessage copies the payload: the socket chunk it views may be reused.
    const message = encodeMessage(MessageKind.frame, f.payload);
    this.queue.push({
      message,
      info: { frameId: f.frameId, arkit: f.arkit ?? 0, receivedAt: f.receivedAt },
    });
    this.queuedBytes += message.length;
    this.drain();
  }

  async stop(): Promise<RecordingStatus> {
    if (this.stopping) return this.stopping;
    if (!this.active) return this.status();
    this.active = false;
    this.stoppedAt = this.deps.now();
    (this.deps.clearTimer ?? ((h) => clearTimeout(h as NodeJS.Timeout)))(this.timer);
    this.stopping = this.finish().finally(() => {
      this.stopping = null;
    });
    return this.stopping;
  }

  private fail(e: unknown): void {
    this.error = e instanceof Error ? e.message : String(e);
    this.queue = [];
    this.queuedBytes = 0;
    this.deps.onChange?.();
  }

  private drain(): void {
    if (this.draining) return;
    this.draining = this.drainLoop().finally(() => {
      this.draining = null;
      // A frame may have been queued between the last check and now.
      if (this.queue.length > 0 && !this.error) this.drain();
    });
  }

  private async drainLoop(): Promise<void> {
    const clip = await this.opened;
    if (!clip) return;
    while (this.queue.length > 0 && !this.error) {
      const item = this.queue.shift()!;
      try {
        await appendClipMessage(this.writer!, item.message, item.info);
        this.frames++;
        this.bytes = this.writer!.bytesWritten;
      } catch (e) {
        this.fail(e);
      }
      this.queuedBytes -= item.message.length;
    }
  }

  private async finish(): Promise<RecordingStatus> {
    this.drain();
    while (this.draining) await this.draining;
    const clip = await this.opened;
    if (clip) {
      try {
        if (!this.error) await finishClipWriter(this.writer!);
        this.bytes = this.writer!.bytesWritten;
      } catch (e) {
        this.error = e instanceof Error ? e.message : String(e);
      }
      await clip.close().catch(() => {});
    }
    return this.status();
  }
}
