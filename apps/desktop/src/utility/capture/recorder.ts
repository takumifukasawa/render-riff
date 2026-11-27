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
export type ClipRecorder = {
  readonly maxQueuedBytes: number;
  active: boolean;
  file: string | null;
  startedAt: number;
  stoppedAt: number;
  maxSeconds: number;
  error: string | null;
  dropped: number;
  queue: Queued[];
  queuedBytes: number;
  writer: ClipWriter | null;
  opened: Promise<OpenedClip | null>;
  draining: Promise<void> | null;
  timer: unknown;
  stopping: Promise<RecordingStatus> | null;
  frames: number;
  bytes: number;
  readonly deps: RecorderDeps;
};

export function createClipRecorder(deps: RecorderDeps): ClipRecorder {
  const self: ClipRecorder = {
    maxQueuedBytes: deps.maxQueuedBytes ?? 48 * 1024 * 1024,
    active: false,
    file: null,
    startedAt: 0,
    stoppedAt: 0,
    maxSeconds: RECORDING_DEFAULT_MAX_SECONDS,
    error: null,
    dropped: 0,
    queue: [],
    queuedBytes: 0,
    writer: null,
    opened: Promise.resolve(null),
    draining: null,
    timer: undefined,
    stopping: null,
    frames: 0,
    bytes: 0,
    deps,
  };
  return self;
}

export function isRecordingClipRecorder(self: ClipRecorder): boolean {
  return self.active;
}

export function statusClipRecorder(self: ClipRecorder): RecordingStatus {
  if (self.file === null) return { ...IDLE };
  const end = self.active ? self.deps.now() : self.stoppedAt;
  return {
    active: self.active,
    file: self.file,
    elapsedMs: Math.max(0, end - self.startedAt),
    frames: self.frames,
    bytes: self.bytes,
    droppedToDisk: self.dropped,
    maxSeconds: self.maxSeconds,
    error: self.error,
  };
}

export function startClipRecorder(
  self: ClipRecorder,
  maxSeconds = RECORDING_DEFAULT_MAX_SECONDS,
): RecordingStatus {
  if (self.active || self.stopping) throw new Error('already recording');
  if (!(maxSeconds > 0) || maxSeconds > RECORDING_MAX_SECONDS_LIMIT) {
    throw new Error(`maxSeconds must be in (0, ${RECORDING_MAX_SECONDS_LIMIT}]`);
  }
  const now = self.deps.now();
  self.active = true;
  self.file = self.deps.newFileName(now);
  self.startedAt = now;
  self.stoppedAt = now;
  self.maxSeconds = maxSeconds;
  self.error = null;
  self.dropped = 0;
  self.frames = 0;
  self.bytes = 0;
  self.queue = [];
  self.queuedBytes = 0;
  self.writer = null;
  const file = self.file;
  self.opened = self.deps.open(file).then(
    (clip) => {
      self.writer = createClipWriter(clip);
      return clip;
    },
    (e: unknown) => {
      failClipRecorder(self, e);
      return null;
    },
  );
  const setTimer = self.deps.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
  self.timer = setTimer(() => {
    void stopClipRecorder(self).then(() => self.deps.onChange?.());
  }, maxSeconds * 1000);
  return statusClipRecorder(self);
}

/** Called for every received frame. Never throws, never waits for the disk. */
export function pushClipRecorder(self: ClipRecorder, f: ForwardedFrame): void {
  if (!self.active || self.error) return;
  const size = f.payload.length + 8;
  if (self.queuedBytes + size > self.maxQueuedBytes) {
    self.dropped++;
    return;
  }
  // encodeMessage copies the payload: the socket chunk it views may be reused.
  const message = encodeMessage(MessageKind.frame, f.payload);
  self.queue.push({
    message,
    info: { frameId: f.frameId, arkit: f.arkit ?? 0, receivedAt: f.receivedAt },
  });
  self.queuedBytes += message.length;
  drainClipRecorder(self);
}

export async function stopClipRecorder(self: ClipRecorder): Promise<RecordingStatus> {
  if (self.stopping) return self.stopping;
  if (!self.active) return statusClipRecorder(self);
  self.active = false;
  self.stoppedAt = self.deps.now();
  (self.deps.clearTimer ?? ((h) => clearTimeout(h as NodeJS.Timeout)))(self.timer);
  self.stopping = finishClipRecorder(self).finally(() => {
    self.stopping = null;
  });
  return self.stopping;
}

function failClipRecorder(self: ClipRecorder, e: unknown): void {
  self.error = e instanceof Error ? e.message : String(e);
  self.queue = [];
  self.queuedBytes = 0;
  self.deps.onChange?.();
}

function drainClipRecorder(self: ClipRecorder): void {
  if (self.draining) return;
  self.draining = drainLoopClipRecorder(self).finally(() => {
    self.draining = null;
    // A frame may have been queued between the last check and now.
    if (self.queue.length > 0 && !self.error) drainClipRecorder(self);
  });
}

async function drainLoopClipRecorder(self: ClipRecorder): Promise<void> {
  const clip = await self.opened;
  if (!clip) return;
  while (self.queue.length > 0 && !self.error) {
    const item = self.queue.shift()!;
    try {
      await appendClipMessage(self.writer!, item.message, item.info);
      self.frames++;
      self.bytes = self.writer!.bytesWritten;
    } catch (e) {
      failClipRecorder(self, e);
    }
    self.queuedBytes -= item.message.length;
  }
}

async function finishClipRecorder(self: ClipRecorder): Promise<RecordingStatus> {
  drainClipRecorder(self);
  while (self.draining) await self.draining;
  const clip = await self.opened;
  if (clip) {
    try {
      if (!self.error) await finishClipWriter(self.writer!);
      self.bytes = self.writer!.bytesWritten;
    } catch (e) {
      self.error = e instanceof Error ? e.message : String(e);
    }
    await clip.close().catch(() => {});
  }
  return statusClipRecorder(self);
}
