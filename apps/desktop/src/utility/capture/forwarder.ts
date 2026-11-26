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
import { BoundedQueue } from './queue';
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

export class FrameForwarder {
  private readonly maxInFlight: number;
  private readonly queue: BoundedQueue<Item>;
  private port: FramePortLike | null = null;
  /** One entry per posted frame (a multiset: loop playback re-emits the same frameId). */
  private inFlight: number[] = [];
  private forwarded = 0;

  constructor(opts: ForwarderOptions = {}) {
    this.maxInFlight = opts.maxInFlight ?? 2;
    this.queue = new BoundedQueue<Item>(opts.queueCapacity ?? 2, (i) => i.type === 'frame');
  }

  /** Use this port from now on (a renderer (re)load). The previous port is closed. */
  attach(port: FramePortLike): void {
    this.port?.close();
    this.port = port;
    this.inFlight = [];
    port.onMessage((m) => {
      if (this.port !== port) return;
      if (typeof m !== 'object' || m === null) return;
      const o = m as { type?: unknown; frameId?: unknown };
      if (o.type === 'ack' && typeof o.frameId === 'number') {
        const at = this.inFlight.indexOf(o.frameId);
        if (at >= 0) {
          this.inFlight.splice(at, 1);
          this.pump();
        }
      }
    });
    this.pump();
  }

  pushFrame(frame: ForwardedFrame): void {
    this.queue.push({ type: 'frame', frame });
    this.pump();
  }

  pushControl(message: StatusMessage | ErrorMessage): void {
    this.queue.push({ type: 'control', message });
    this.pump();
  }

  /** Forget queued frames (new target). Not counted as drops. Control messages are kept. */
  reset(): void {
    this.queue.clearDroppable();
  }

  stats(): { framesForwarded: number; framesDropped: number; queueDepth: number } {
    return {
      framesForwarded: this.forwarded,
      framesDropped: this.queue.dropped,
      queueDepth: this.queue.length,
    };
  }

  dispose(): void {
    this.port?.close();
    this.port = null;
    this.queue.clear();
  }

  private pump(): void {
    const port = this.port;
    if (!port) return;
    const keep: Item[] = [];
    for (let item = this.queue.shift(); item !== undefined; item = this.queue.shift()) {
      if (item.type === 'control') {
        port.postMessage({ type: 'control', message: item.message });
      } else if (this.inFlight.length < this.maxInFlight) {
        const f = item.frame;
        this.inFlight.push(f.frameId);
        this.forwarded++;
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
    for (const item of keep) this.queue.push(item);
  }
}
