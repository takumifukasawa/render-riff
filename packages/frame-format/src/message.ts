import { createFrameFormatError, isFrameFormatError, type FrameFormatError } from './errors';

/** Message kinds (header byte 4). Unknown kinds must be passed through / skipped by readers. */
export const MessageKind = {
  frame: 1,
  ping: 2,
  pong: 3,
  start: 4,
  stop: 5,
  config: 6,
  status: 7,
  error: 8,
  // F5 iPhone remote control (docs/plans/active/f5-iphone-control.md).
  remoteOpen: 9,
  remoteSurface: 10,
  remoteValues: 11,
  remoteInput: 12,
} as const;
export type MessageKindName = keyof typeof MessageKind;

/** `[u32 LE payloadLength][u8 kind][u8 flags=0][u16 reserved=0]`, then `payloadLength` bytes. */
export const MESSAGE_HEADER_BYTES = 8;
/** Default guard for one message payload (a 960x720 JPEG + 256x192 f32 depth is well under 1 MiB). */
export const DEFAULT_MAX_PAYLOAD_BYTES = 32 * 1024 * 1024;

/**
 * Guard for one non-frame message payload (every known kind but `frame`: ping ... error and the
 * remote kinds). A larger remote surface is split into parts by the sender. Frames keep the larger
 * default; unknown kinds are not capped here (readers skip them).
 */
export const DEFAULT_MAX_CONTROL_PAYLOAD_BYTES = 64 * 1024;

function isControlKind(kind: number): boolean {
  return kind >= MessageKind.ping && kind <= MessageKind.remoteInput;
}

/** F5-R1: a remote kind over the control cap is skipped by the reader, not a stream error. */
function isRemoteKind(kind: number): boolean {
  return kind >= MessageKind.remoteOpen && kind <= MessageKind.remoteInput;
}

export interface RawMessage {
  kind: number;
  /** May be a view into the chunk passed to `pushMessageReader` (zero copy) or a fresh copy. */
  payload: Uint8Array;
  /**
   * F5-R1: a remote message (kinds 9..12) over the control cap was skipped by the reader: its
   * declared payload length; `payload` is empty. The receiver drops it (the link stays).
   */
  oversize?: number;
}

export function encodeMessage(kind: number, payload: Uint8Array): Uint8Array {
  if (!Number.isInteger(kind) || kind < 0 || kind > 255) {
    throw createFrameFormatError('bad-header', `kind ${kind} is not a u8`);
  }
  if (payload.length > 0xffffffff)
    throw createFrameFormatError('message-too-large', 'payload > u32');
  const out = new Uint8Array(MESSAGE_HEADER_BYTES + payload.length);
  new DataView(out.buffer).setUint32(0, payload.length, true);
  out[4] = kind;
  out.set(payload, MESSAGE_HEADER_BYTES);
  return out;
}

/** Decodes exactly one complete message (e.g. a fixture file). */
export function decodeMessageBytes(
  bytes: Uint8Array,
  maxPayloadBytes = DEFAULT_MAX_PAYLOAD_BYTES,
): RawMessage {
  if (bytes.length < MESSAGE_HEADER_BYTES)
    throw createFrameFormatError('truncated', 'short header');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const len = view.getUint32(0, true);
  const limit = isControlKind(bytes[4]!)
    ? Math.min(maxPayloadBytes, DEFAULT_MAX_CONTROL_PAYLOAD_BYTES)
    : maxPayloadBytes;
  if (len > limit) {
    throw createFrameFormatError('message-too-large', `${len} > ${limit} bytes`);
  }
  if (bytes.length !== MESSAGE_HEADER_BYTES + len) {
    throw createFrameFormatError(
      'truncated',
      `expected ${MESSAGE_HEADER_BYTES + len} bytes, got ${bytes.length}`,
    );
  }
  return { kind: bytes[4]!, payload: bytes.subarray(MESSAGE_HEADER_BYTES) };
}

export interface MessageReaderOptions {
  /** Cap for frames and unknown kinds. */
  maxPayloadBytes?: number;
  /** Cap for control kinds (ping ... remoteInput). Default 64 KiB. */
  maxControlPayloadBytes?: number;
}

/**
 * Incremental reader state for a byte stream (TCP). Handles messages split across chunks and
 * several messages per chunk. A payload larger than `maxPayloadBytes` throws `message-too-large`
 * as soon as its header is seen; after any error the reader stays failed (close the connection).
 * A remote message over the control cap (but within `maxPayloadBytes`) is skipped without
 * buffering it and comes out as `{kind, payload: empty, oversize}` (F5-R1).
 */
export type MessageReader = {
  readonly max: number;
  readonly maxControl: number;
  buf: Uint8Array;
  start: number;
  end: number;
  failed: FrameFormatError | null;
  /** Bytes of a skipped over-cap remote payload still to discard. */
  skip: number;
};

export function createMessageReader(options: MessageReaderOptions = {}): MessageReader {
  const max = options.maxPayloadBytes ?? DEFAULT_MAX_PAYLOAD_BYTES;
  return {
    max,
    maxControl: Math.min(max, options.maxControlPayloadBytes ?? DEFAULT_MAX_CONTROL_PAYLOAD_BYTES),
    buf: new Uint8Array(0),
    start: 0,
    end: 0,
    failed: null,
    skip: 0,
  };
}

export function messageReaderBufferedBytes(r: MessageReader): number {
  return r.end - r.start;
}

export function pushMessageReader(r: MessageReader, chunk: Uint8Array): RawMessage[] {
  if (r.failed) throw createFrameFormatError('reader-failed', r.failed.message);
  try {
    return pushInner(r, chunk);
  } catch (e) {
    if (isFrameFormatError(e)) r.failed = e;
    throw e;
  }
}

function pushInner(r: MessageReader, chunk: Uint8Array): RawMessage[] {
  const out: RawMessage[] = [];
  let pos = 0;
  if (r.skip > 0) {
    pos = Math.min(r.skip, chunk.length);
    r.skip -= pos;
    if (r.skip > 0) return out;
  }
  // Fast path: nothing buffered -> complete messages are returned as views of `chunk`.
  if (messageReaderBufferedBytes(r) === 0) {
    while (chunk.length - pos >= MESSAGE_HEADER_BYTES) {
      const len = payloadLength(r, chunk, pos);
      if (isOversize(r, chunk, pos, len)) {
        out.push(skipped(chunk[pos + 4]!, len));
        const have = chunk.length - pos - MESSAGE_HEADER_BYTES;
        if (have < len) {
          r.skip = len - have;
          return out;
        }
        pos += MESSAGE_HEADER_BYTES + len;
        continue;
      }
      if (chunk.length - pos < MESSAGE_HEADER_BYTES + len) break;
      out.push({
        kind: chunk[pos + 4]!,
        payload: chunk.subarray(pos + MESSAGE_HEADER_BYTES, pos + MESSAGE_HEADER_BYTES + len),
      });
      pos += MESSAGE_HEADER_BYTES + len;
    }
    if (pos === chunk.length) return out;
  }
  appendBytes(r, chunk.subarray(pos));
  while (messageReaderBufferedBytes(r) >= MESSAGE_HEADER_BYTES) {
    const len = payloadLength(r, r.buf, r.start);
    if (isOversize(r, r.buf, r.start, len)) {
      out.push(skipped(r.buf[r.start + 4]!, len));
      const have = messageReaderBufferedBytes(r) - MESSAGE_HEADER_BYTES;
      if (have < len) {
        r.skip = len - have;
        r.start = r.end = 0;
        return out;
      }
      r.start += MESSAGE_HEADER_BYTES + len;
      continue;
    }
    if (messageReaderBufferedBytes(r) < MESSAGE_HEADER_BYTES + len) break;
    const p = r.start + MESSAGE_HEADER_BYTES;
    out.push({ kind: r.buf[r.start + 4]!, payload: r.buf.slice(p, p + len) });
    r.start = p + len;
  }
  if (r.start === r.end) r.start = r.end = 0;
  return out;
}

const isOversize = (r: MessageReader, bytes: Uint8Array, at: number, len: number): boolean =>
  len > r.maxControl && isRemoteKind(bytes[at + 4]!);

const skipped = (kind: number, len: number): RawMessage => ({
  kind,
  payload: new Uint8Array(0),
  oversize: len,
});

function payloadLength(r: MessageReader, bytes: Uint8Array, at: number): number {
  const len =
    (bytes[at]! | (bytes[at + 1]! << 8) | (bytes[at + 2]! << 16) | (bytes[at + 3]! << 24)) >>> 0;
  const kind = bytes[at + 4]!;
  const limit = isControlKind(kind) && !isRemoteKind(kind) ? r.maxControl : r.max;
  if (len > limit) {
    throw createFrameFormatError('message-too-large', `${len} > ${limit} bytes`);
  }
  return len;
}

function appendBytes(r: MessageReader, bytes: Uint8Array): void {
  if (bytes.length === 0) return;
  const live = r.end - r.start;
  if (r.end + bytes.length > r.buf.length) {
    if (live + bytes.length <= r.buf.length) {
      r.buf.copyWithin(0, r.start, r.end);
    } else {
      const next = new Uint8Array(Math.max(live + bytes.length, r.buf.length * 2, 4096));
      next.set(r.buf.subarray(r.start, r.end));
      r.buf = next;
    }
    r.start = 0;
    r.end = live;
  }
  r.buf.set(bytes, r.end);
  r.end += bytes.length;
}
