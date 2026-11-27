/**
 * Inbound queue between the link and the renderer's frame port.
 *
 * Frames are credit-gated: at most `maxInFlight` frames are posted and not yet acked by the
 * renderer. Frames that cannot be posted wait in a BoundedQueue that keeps the newest
 * `queueCapacity` frames (the oldest are dropped: when the renderer is behind, showing old
 * frames late is worse than skipping them). Control messages are never dropped and are posted
 * as soon as a port is attached.
 *
 * Each posted frame is copied once into an ArrayBuffer of exactly the payload size (the socket
 * chunk it came from may hold other messages). Electron's MessagePortMain only transfers ports,
 * so the buffer is serialised once across the process boundary; nothing else copies it.
 */
import type { ErrorMessage, StatusMessage } from '@render-riff/frame-format';
import type { CapturePortOutbound } from '../../shared/capture';
import {
  BoundedQueue,
  createBoundedQueue,
  pushBoundedQueue,
  clearDroppableBoundedQueue,
  lengthBoundedQueue,
  clearBoundedQueue,
  shiftBoundedQueue,
} from './queue';
import type { ForwardedFrame } from './session';

/**
 * Copy into a fresh ArrayBuffer of exactly the payload size. Not `payload.slice()`: socket chunks
 * are Node Buffers, and Buffer#slice is a view (its `.buffer` is the whole pooled allocation).
 */
export function ownedCopy(payload: Uint8Array): ArrayBuffer {
  const out = new Uint8Array(payload.byteLength);
  out.set(payload);
  return out.buffer;
}

export interface FramePortLike {
  postMessage(m: CapturePortOutbound): void;
  onMessage(cb: (m: unknown) => void): void;
  close(): void;
}

type Item =
  | { type: 'frame'; frame: ForwardedFrame }
  | { type: 'control'; message: StatusMessage | ErrorMessage };

export interface ForwarderOptions {
  maxInFlight?: number;
  queueCapacity?: number;
}
export type FrameForwarder = {
  readonly maxInFlight: number;
  readonly queue: BoundedQueue<Item>;
  port: FramePortLike | null;
  /** One entry per posted frame (a multiset: loop playback re-emits the same frameId). */
  inFlight: number[];
  forwarded: number;
};

export function createFrameForwarder(opts: ForwarderOptions = {}): FrameForwarder {
  const self: FrameForwarder = {
    maxInFlight: opts.maxInFlight ?? 2,
    queue: createBoundedQueue<Item>(opts.queueCapacity ?? 2, (i) => i.type === 'frame'),
    port: null,
    inFlight: [],
    forwarded: 0,
  };
  return self;
}

/** Use this port from now on (a renderer (re)load). The previous port is closed. */
export function attachFrameForwarder(self: FrameForwarder, port: FramePortLike): void {
  self.port?.close();
  self.port = port;
  self.inFlight = [];
  port.onMessage((m) => {
    if (self.port !== port) return;
    if (typeof m !== 'object' || m === null) return;
    const o = m as { type?: unknown; frameId?: unknown };
    if (o.type === 'ack' && typeof o.frameId === 'number') {
      const at = self.inFlight.indexOf(o.frameId);
      if (at >= 0) {
        self.inFlight.splice(at, 1);
        pumpFrameForwarder(self);
      }
    }
  });
  pumpFrameForwarder(self);
}

export function pushFrameFrameForwarder(self: FrameForwarder, frame: ForwardedFrame): void {
  pushBoundedQueue(self.queue, { type: 'frame', frame });
  pumpFrameForwarder(self);
}

export function pushControlFrameForwarder(
  self: FrameForwarder,
  message: StatusMessage | ErrorMessage,
): void {
  pushBoundedQueue(self.queue, { type: 'control', message });
  pumpFrameForwarder(self);
}

/** Forget queued frames (new target). Not counted as drops. Control messages are kept. */
export function resetFrameForwarder(self: FrameForwarder): void {
  clearDroppableBoundedQueue(self.queue);
}

export function statsFrameForwarder(self: FrameForwarder): {
  framesForwarded: number;
  framesDropped: number;
  queueDepth: number;
} {
  return {
    framesForwarded: self.forwarded,
    framesDropped: self.queue.dropped,
    queueDepth: lengthBoundedQueue(self.queue),
  };
}

export function disposeFrameForwarder(self: FrameForwarder): void {
  self.port?.close();
  self.port = null;
  clearBoundedQueue(self.queue);
}

function pumpFrameForwarder(self: FrameForwarder): void {
  const port = self.port;
  if (!port) return;
  const keep: Item[] = [];
  for (
    let item = shiftBoundedQueue(self.queue);
    item !== undefined;
    item = shiftBoundedQueue(self.queue)
  ) {
    if (item.type === 'control') {
      port.postMessage({ type: 'control', message: item.message });
    } else if (self.inFlight.length < self.maxInFlight) {
      const f = item.frame;
      self.inFlight.push(f.frameId);
      self.forwarded++;
      port.postMessage({
        type: 'frame',
        frameId: f.frameId,
        source: f.source ?? 'live',
        receivedAt: f.receivedAt,
        clockOffsetMs: f.clockOffsetMs,
        payload: ownedCopy(f.payload),
      });
    } else {
      keep.push(item);
    }
  }
  for (const item of keep) pushBoundedQueue(self.queue, item);
}
