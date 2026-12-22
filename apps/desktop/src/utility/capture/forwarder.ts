/**
 * Inbound queue between the link and the renderer's frame port.
 *
 * Frames are credit-gated: at most `maxInFlight` frames are posted and not yet acked by the
 * renderer. Frames that cannot be posted wait in a BoundedQueue that keeps the newest
 * `queueCapacity` frames (the oldest are dropped: when the renderer is behind, showing old
 * frames late is worse than skipping them). Control messages are never dropped and are posted
 * as soon as a port is attached.
 *
 * Remote control (F5, docs/plans/active/f5-iphone-control.md): the session hands over the open state
 * and device input that already passed its gates (USB link, plugin on). Input is never queued for
 * a missing port (dropped: a renderer that is not there cannot act on it, and stale touches must
 * not fire later). Inputs that arrive in one burst are merged before posting: a writes-only input
 * folds into the next one of the same `rev` (latest value per id); presses and actions are never
 * merged, so every press arrives, in order. The open state is remembered and re-posted when a new
 * port is attached (renderer reload). `remote-send` from the port goes to `onRemoteSend`.
 *
 * Each posted frame is copied once into an ArrayBuffer of exactly the payload size (the socket
 * chunk it came from may hold other messages). Electron's MessagePortMain only transfers ports,
 * so the buffer is serialised once across the process boundary; nothing else copies it.
 */
import type {
  ErrorMessage,
  RemoteInputMessage,
  RemoteSurfaceMessage,
  RemoteValuesMessage,
  StatusMessage,
} from '@render-riff/frame-format';
import type { CapturePortOutbound } from '../../shared/capture';
import {
  BoundedQueue,
  createBoundedQueue,
  pushBoundedQueue,
  clearDroppableBoundedQueue,
  lengthBoundedQueue,
  clearBoundedQueue,
  shiftBoundedQueue,
  dropFirstBoundedQueue,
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

/** Device status / error messages kept while no port is attached (the oldest go first). */
export const MAX_QUEUED_CONTROLS = 64;
/** Distinct ids one merged remote input may carry; past it the pending input is posted first. */
export const MAX_COALESCED_WRITES = 256;

export type RemoteSendMessage = RemoteSurfaceMessage | RemoteValuesMessage;

export interface ForwarderOptions {
  maxInFlight?: number;
  queueCapacity?: number;
  /** When a burst of remote input is posted. Default: a microtask (after the socket chunk). */
  defer?: (fn: () => void) => void;
}

export type RemoteForwardState = {
  /** Last open state from the session; re-posted to a newly attached port. */
  open: boolean;
  /** Input waiting for the end of the burst (merged with what follows). */
  pending: RemoteInputMessage | null;
  flushScheduled: boolean;
  inputsForwarded: number;
  /** Merged into a later input. */
  inputsCoalesced: number;
  /** No port, or the port was replaced before the flush. */
  inputsDropped: number;
};

export type FrameForwarder = {
  readonly maxInFlight: number;
  readonly queue: BoundedQueue<Item>;
  readonly defer: (fn: () => void) => void;
  port: FramePortLike | null;
  /** One entry per posted frame (a multiset: loop playback re-emits the same frameId). */
  inFlight: number[];
  forwarded: number;
  /** Status / error messages dropped by the MAX_QUEUED_CONTROLS cap. */
  controlsDropped: number;
  readonly remote: RemoteForwardState;
  /** The renderer asked to send this to the device (`remote-send`). */
  onRemoteSend: ((m: RemoteSendMessage) => void) | null;
};

export function createFrameForwarder(opts: ForwarderOptions = {}): FrameForwarder {
  const self: FrameForwarder = {
    maxInFlight: opts.maxInFlight ?? 2,
    queue: createBoundedQueue<Item>(opts.queueCapacity ?? 2, (i) => i.type === 'frame'),
    defer: opts.defer ?? queueMicrotask,
    port: null,
    inFlight: [],
    forwarded: 0,
    controlsDropped: 0,
    remote: {
      open: false,
      pending: null,
      flushScheduled: false,
      inputsForwarded: 0,
      inputsCoalesced: 0,
      inputsDropped: 0,
    },
    onRemoteSend: null,
  };
  return self;
}

function isRemoteSendMessage(m: unknown): m is RemoteSendMessage {
  if (typeof m !== 'object' || m === null) return false;
  const kind = (m as { kind?: unknown }).kind;
  return kind === 'remoteSurface' || kind === 'remoteValues';
}

/** Use this port from now on (a renderer (re)load). The previous port is closed. */
export function attachFrameForwarder(self: FrameForwarder, port: FramePortLike): void {
  self.port?.close();
  // Input read for the old renderer is not replayed into the new one (its surface rev is gone).
  if (self.remote.pending) {
    self.remote.pending = null;
    self.remote.inputsDropped++;
  }
  self.port = port;
  self.inFlight = [];
  port.onMessage((m) => {
    if (self.port !== port) return;
    if (typeof m !== 'object' || m === null) return;
    const o = m as { type?: unknown; frameId?: unknown; message?: unknown };
    if (o.type === 'ack' && typeof o.frameId === 'number') {
      const at = self.inFlight.indexOf(o.frameId);
      if (at >= 0) {
        self.inFlight.splice(at, 1);
        pumpFrameForwarder(self);
      }
    } else if (o.type === 'remote-send' && isRemoteSendMessage(o.message)) {
      self.onRemoteSend?.(o.message);
    }
  });
  pumpFrameForwarder(self);
  // F5-R1: always state it, so a renderer that still thinks a phone is open (this utility was
  // respawned, or the port was replaced) closes its remote; a closed renderer ignores `false`.
  port.postMessage({ type: 'remote', message: remoteOpen(self.remote.open) });
}

function remoteOpen(open: boolean) {
  return { kind: 'remoteOpen' as const, open };
}

/** The session's open state changed (or is re-stated). Pending input goes out first. */
export function pushRemoteOpenFrameForwarder(self: FrameForwarder, open: boolean): void {
  flushRemoteFrameForwarder(self);
  self.remote.open = open;
  self.port?.postMessage({ type: 'remote', message: remoteOpen(open) });
}

/** Device input that passed the session's gates. No port -> dropped. */
export function pushRemoteInputFrameForwarder(self: FrameForwarder, m: RemoteInputMessage): void {
  const r = self.remote;
  if (!self.port) {
    r.inputsDropped++;
    return;
  }
  const prev = r.pending;
  if (prev && canMergeRemoteInput(prev, m)) {
    r.pending = mergeRemoteInput(prev, m);
    r.inputsCoalesced++;
  } else {
    flushRemoteFrameForwarder(self);
    r.pending = m;
  }
  if (!r.flushScheduled) {
    r.flushScheduled = true;
    self.defer(() => {
      r.flushScheduled = false;
      flushRemoteFrameForwarder(self);
    });
  }
}

/** Post the pending input now (end of a burst; also before an open-state change). */
export function flushRemoteFrameForwarder(self: FrameForwarder): void {
  const m = self.remote.pending;
  if (!m) return;
  self.remote.pending = null;
  if (!self.port) {
    self.remote.inputsDropped++;
    return;
  }
  self.remote.inputsForwarded++;
  self.port.postMessage({ type: 'remote', message: m });
}

/** Only a writes-only input folds into the next one (the device's `coalesceKey` rule). */
function canMergeRemoteInput(prev: RemoteInputMessage, next: RemoteInputMessage): boolean {
  if (prev.rev !== next.rev) return false;
  if (prev.press.length > 0 || prev.action !== undefined) return false;
  const ids = new Set(prev.writes.map((w) => w.id));
  for (const w of next.writes) ids.add(w.id);
  return ids.size <= MAX_COALESCED_WRITES;
}

function mergeRemoteInput(prev: RemoteInputMessage, next: RemoteInputMessage): RemoteInputMessage {
  const latest = new Map<string, number>();
  for (const w of prev.writes) latest.set(w.id, w.n);
  for (const w of next.writes) latest.set(w.id, w.n);
  return { ...next, writes: [...latest].map(([id, n]) => ({ id, n })) };
}

export function pushFrameFrameForwarder(self: FrameForwarder, frame: ForwardedFrame): void {
  pushBoundedQueue(self.queue, { type: 'frame', frame });
  pumpFrameForwarder(self);
}

export function pushControlFrameForwarder(
  self: FrameForwarder,
  message: StatusMessage | ErrorMessage,
): void {
  if (!self.port) {
    // Without a port nothing drains the queue: keep only the newest MAX_QUEUED_CONTROLS.
    let n = 0;
    for (const i of self.queue.items) if (i.type === 'control') n++;
    for (; n >= MAX_QUEUED_CONTROLS; n--) {
      dropFirstBoundedQueue(self.queue, (i) => i.type === 'control');
      self.controlsDropped++;
    }
  }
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
  self.remote.pending = null;
  self.remote.open = false;
  self.onRemoteSend = null;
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
