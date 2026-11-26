import { FrameFormatError } from './errors';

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
} as const;
export type MessageKindName = keyof typeof MessageKind;

/** `[u32 LE payloadLength][u8 kind][u8 flags=0][u16 reserved=0]`, then `payloadLength` bytes. */
export const MESSAGE_HEADER_BYTES = 8;
/** Default guard for one message payload (a 960x720 JPEG + 256x192 f32 depth is well under 1 MiB). */
export const DEFAULT_MAX_PAYLOAD_BYTES = 32 * 1024 * 1024;

/**
 * Guard for one non-frame message payload (ping/pong/start/stop/config/status/error): these are
 * a few hundred bytes. Frames keep the larger default; unknown kinds are not capped here.
 */
export const DEFAULT_MAX_CONTROL_PAYLOAD_BYTES = 64 * 1024;

function isControlKind(kind: number): boolean {
  return kind >= MessageKind.ping && kind <= MessageKind.error;
}

export interface RawMessage {
  kind: number;
  /** May be a view into the chunk passed to `MessageReader.push` (zero copy) or a fresh copy. */
  payload: Uint8Array;
}

export function encodeMessage(kind: number, payload: Uint8Array): Uint8Array {
  if (!Number.isInteger(kind) || kind < 0 || kind > 255) {
    throw new FrameFormatError('bad-header', `kind ${kind} is not a u8`);
  }
  if (payload.length > 0xffffffff) throw new FrameFormatError('message-too-large', 'payload > u32');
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
  if (bytes.length < MESSAGE_HEADER_BYTES) throw new FrameFormatError('truncated', 'short header');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const len = view.getUint32(0, true);
  const limit = isControlKind(bytes[4]!)
    ? Math.min(maxPayloadBytes, DEFAULT_MAX_CONTROL_PAYLOAD_BYTES)
    : maxPayloadBytes;
  if (len > limit) {
    throw new FrameFormatError('message-too-large', `${len} > ${limit} bytes`);
  }
  if (bytes.length !== MESSAGE_HEADER_BYTES + len) {
    throw new FrameFormatError(
      'truncated',
      `expected ${MESSAGE_HEADER_BYTES + len} bytes, got ${bytes.length}`,
    );
  }
  return { kind: bytes[4]!, payload: bytes.subarray(MESSAGE_HEADER_BYTES) };
}

export interface MessageReaderOptions {
  /** Cap for frames and unknown kinds. */
  maxPayloadBytes?: number;
  /** Cap for control kinds (ping ... error). Default 64 KiB. */
  maxControlPayloadBytes?: number;
}

/**
 * Incremental reader for a byte stream (TCP). Handles messages split across chunks and several
 * messages per chunk. A payload larger than `maxPayloadBytes` throws `message-too-large` as soon
 * as its header is seen; after any error the reader stays failed (close the connection).
 */
export class MessageReader {
  private readonly max: number;
  private readonly maxControl: number;
  private buf = new Uint8Array(0);
  private start = 0;
  private end = 0;
  private failed: FrameFormatError | null = null;

  constructor(options: MessageReaderOptions = {}) {
    this.max = options.maxPayloadBytes ?? DEFAULT_MAX_PAYLOAD_BYTES;
    this.maxControl = Math.min(
      this.max,
      options.maxControlPayloadBytes ?? DEFAULT_MAX_CONTROL_PAYLOAD_BYTES,
    );
  }

  get bufferedBytes(): number {
    return this.end - this.start;
  }

  push(chunk: Uint8Array): RawMessage[] {
    if (this.failed) throw new FrameFormatError('reader-failed', this.failed.message);
    try {
      return this.pushInner(chunk);
    } catch (e) {
      if (e instanceof FrameFormatError) this.failed = e;
      throw e;
    }
  }

  private pushInner(chunk: Uint8Array): RawMessage[] {
    const out: RawMessage[] = [];
    let pos = 0;
    // Fast path: nothing buffered -> complete messages are returned as views of `chunk`.
    if (this.bufferedBytes === 0) {
      while (chunk.length - pos >= MESSAGE_HEADER_BYTES) {
        const len = this.payloadLength(chunk, pos);
        if (chunk.length - pos < MESSAGE_HEADER_BYTES + len) break;
        out.push({
          kind: chunk[pos + 4]!,
          payload: chunk.subarray(pos + MESSAGE_HEADER_BYTES, pos + MESSAGE_HEADER_BYTES + len),
        });
        pos += MESSAGE_HEADER_BYTES + len;
      }
      if (pos === chunk.length) return out;
    }
    this.append(chunk.subarray(pos));
    while (this.bufferedBytes >= MESSAGE_HEADER_BYTES) {
      const len = this.payloadLength(this.buf, this.start);
      if (this.bufferedBytes < MESSAGE_HEADER_BYTES + len) break;
      const p = this.start + MESSAGE_HEADER_BYTES;
      out.push({ kind: this.buf[this.start + 4]!, payload: this.buf.slice(p, p + len) });
      this.start = p + len;
    }
    if (this.start === this.end) this.start = this.end = 0;
    return out;
  }

  private payloadLength(bytes: Uint8Array, at: number): number {
    const len =
      (bytes[at]! | (bytes[at + 1]! << 8) | (bytes[at + 2]! << 16) | (bytes[at + 3]! << 24)) >>> 0;
    const limit = isControlKind(bytes[at + 4]!) ? this.maxControl : this.max;
    if (len > limit) {
      throw new FrameFormatError('message-too-large', `${len} > ${limit} bytes`);
    }
    return len;
  }

  private append(bytes: Uint8Array): void {
    if (bytes.length === 0) return;
    const live = this.end - this.start;
    if (this.end + bytes.length > this.buf.length) {
      if (live + bytes.length <= this.buf.length) {
        this.buf.copyWithin(0, this.start, this.end);
      } else {
        const next = new Uint8Array(Math.max(live + bytes.length, this.buf.length * 2, 4096));
        next.set(this.buf.subarray(this.start, this.end));
        this.buf = next;
      }
      this.start = 0;
      this.end = live;
    }
    this.buf.set(bytes, this.end);
    this.end += bytes.length;
  }
}
