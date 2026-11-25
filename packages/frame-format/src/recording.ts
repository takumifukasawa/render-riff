/**
 * Recording (.rrclip): a file of verbatim wire `frame` messages plus a footer index.
 * Layout is specified in README.md "Recording (.rrclip)". Pure: no file system; the writer
 * takes a `ClipSink`, the reader a `ByteSource` (a file handle in the app, bytes in tests).
 */
import { FrameFormatError } from './errors';
import { decodeFramePayload } from './frame';
import {
  DEFAULT_MAX_PAYLOAD_BYTES,
  MESSAGE_HEADER_BYTES,
  MessageKind,
  encodeMessage,
} from './message';

export const CLIP_MAGIC = [0x52, 0x52, 0x43, 0x4c] as const; // "RRCL"
export const CLIP_TRAILER_MAGIC = [0x52, 0x52, 0x43, 0x58] as const; // "RRCX"
export const CLIP_VERSION = 1;
export const CLIP_HEADER_BYTES = 16;
export const CLIP_INDEX_ENTRY_BYTES = 40;
export const CLIP_TRAILER_BYTES = 20;

export interface ClipEntry {
  /** Byte offset of the message header (the wire message starts here). */
  offset: number;
  /** Whole message size: 8-byte message header + payload. */
  size: number;
  frameId: number;
  /** `timestamps.arkit` of the frame, seconds (device uptime clock). */
  arkit: number;
  /** Mac clock (ms since epoch) when the frame was received while recording. */
  receivedAt: number;
}

export interface ClipSink {
  write(bytes: Uint8Array): Promise<void>;
}

export interface ByteSource {
  readonly size: number;
  read(offset: number, length: number): Promise<Uint8Array>;
}

export function bytesSource(bytes: Uint8Array): ByteSource {
  return {
    size: bytes.length,
    read: (offset, length) => {
      if (offset < 0 || offset + length > bytes.length) {
        return Promise.reject(new FrameFormatError('truncated', 'read past end'));
      }
      return Promise.resolve(bytes.slice(offset, offset + length));
    },
  };
}

export function encodeClipHeader(): Uint8Array {
  const out = new Uint8Array(CLIP_HEADER_BYTES);
  out.set(CLIP_MAGIC, 0);
  const v = new DataView(out.buffer);
  v.setUint16(4, CLIP_VERSION, true);
  v.setUint16(6, CLIP_HEADER_BYTES, true);
  return out;
}

/** Index entries + trailer, to append after the last message (which ends at `indexOffset`). */
export function encodeClipFooter(entries: readonly ClipEntry[], indexOffset: number): Uint8Array {
  const out = new Uint8Array(entries.length * CLIP_INDEX_ENTRY_BYTES + CLIP_TRAILER_BYTES);
  const v = new DataView(out.buffer);
  entries.forEach((e, i) => {
    const at = i * CLIP_INDEX_ENTRY_BYTES;
    v.setBigUint64(at, BigInt(e.offset), true);
    v.setUint32(at + 8, e.size, true);
    v.setUint32(at + 12, 0, true);
    v.setBigUint64(at + 16, BigInt(e.frameId), true);
    v.setFloat64(at + 24, e.arkit, true);
    v.setFloat64(at + 32, e.receivedAt, true);
  });
  const t = entries.length * CLIP_INDEX_ENTRY_BYTES;
  out.set(CLIP_TRAILER_MAGIC, t);
  v.setUint32(t + 4, entries.length, true);
  v.setBigUint64(t + 8, BigInt(indexOffset), true);
  v.setUint32(t + 16, CLIP_INDEX_ENTRY_BYTES, true);
  return out;
}

export interface ClipFrameInfo {
  frameId: number;
  arkit: number;
  receivedAt: number;
}

/** Sequential writer. Not safe for concurrent calls: await each one. */
export class ClipWriter {
  readonly entries: ClipEntry[] = [];
  private pos = 0;
  private started = false;

  constructor(private readonly sink: ClipSink) {}

  get bytesWritten(): number {
    return this.pos;
  }

  async start(): Promise<void> {
    if (this.started) return;
    this.started = true;
    const h = encodeClipHeader();
    await this.sink.write(h);
    this.pos += h.length;
  }

  /** Append one frame payload as a verbatim wire `frame` message. */
  async appendFrame(payload: Uint8Array, info: ClipFrameInfo): Promise<void> {
    await this.appendMessage(encodeMessage(MessageKind.frame, payload), info);
  }

  /** Append already-encoded wire message bytes (header + payload). */
  async appendMessage(message: Uint8Array, info: ClipFrameInfo): Promise<void> {
    await this.start();
    const offset = this.pos;
    await this.sink.write(message);
    this.pos += message.length;
    this.entries.push({ offset, size: message.length, ...info });
  }

  /** Write the index + trailer. The clip is complete afterwards. */
  async finish(): Promise<void> {
    await this.start();
    const footer = encodeClipFooter(this.entries, this.pos);
    await this.sink.write(footer);
    this.pos += footer.length;
  }
}

export interface ClipFrame {
  entry: ClipEntry;
  index: number;
  /** The frame message payload (frame-format section 2), a fresh copy. */
  payload: Uint8Array;
}

export class ClipReader {
  constructor(
    private readonly source: ByteSource,
    readonly entries: readonly ClipEntry[],
    /** true: no valid footer (a recording that was cut off); the index was rebuilt by scanning. */
    readonly recovered: boolean,
  ) {}

  get count(): number {
    return this.entries.length;
  }

  /** Seconds between the first and the last frame (arkit clock). */
  get durationSeconds(): number {
    const n = this.entries.length;
    return n < 2 ? 0 : this.entries[n - 1]!.arkit - this.entries[0]!.arkit;
  }

  async readFrame(index: number): Promise<ClipFrame> {
    const entry = this.entries[index];
    if (!entry) throw new RangeError(`frame index ${index} out of range 0..${this.entries.length}`);
    const bytes = await this.source.read(entry.offset, entry.size);
    return { entry, index, payload: bytes.subarray(MESSAGE_HEADER_BYTES) };
  }

  async *frames(from = 0): AsyncGenerator<ClipFrame> {
    for (let i = from; i < this.entries.length; i++) yield await this.readFrame(i);
  }
}

function checkHeader(h: Uint8Array): void {
  for (let i = 0; i < 4; i++) {
    if (h[i] !== CLIP_MAGIC[i]) throw new FrameFormatError('bad-magic', 'not an .rrclip file');
  }
  const v = new DataView(h.buffer, h.byteOffset, h.byteLength);
  if (v.getUint16(4, true) !== CLIP_VERSION) {
    throw new FrameFormatError('unsupported-version', `clip version ${v.getUint16(4, true)}`);
  }
}

async function readIndex(source: ByteSource): Promise<ClipEntry[] | null> {
  if (source.size < CLIP_HEADER_BYTES + CLIP_TRAILER_BYTES) return null;
  const t = await source.read(source.size - CLIP_TRAILER_BYTES, CLIP_TRAILER_BYTES);
  for (let i = 0; i < 4; i++) if (t[i] !== CLIP_TRAILER_MAGIC[i]) return null;
  const tv = new DataView(t.buffer, t.byteOffset, t.byteLength);
  const count = tv.getUint32(4, true);
  const indexOffset = Number(tv.getBigUint64(8, true));
  if (tv.getUint32(16, true) !== CLIP_INDEX_ENTRY_BYTES) return null;
  const indexBytes = count * CLIP_INDEX_ENTRY_BYTES;
  if (
    indexOffset < CLIP_HEADER_BYTES ||
    indexOffset + indexBytes + CLIP_TRAILER_BYTES !== source.size
  ) {
    return null;
  }
  const b = indexBytes > 0 ? await source.read(indexOffset, indexBytes) : new Uint8Array(0);
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const out: ClipEntry[] = [];
  for (let i = 0; i < count; i++) {
    const at = i * CLIP_INDEX_ENTRY_BYTES;
    const offset = Number(v.getBigUint64(at, true));
    const size = v.getUint32(at + 8, true);
    if (offset < CLIP_HEADER_BYTES || offset + size > indexOffset) return null;
    out.push({
      offset,
      size,
      frameId: Number(v.getBigUint64(at + 16, true)),
      arkit: v.getFloat64(at + 24, true),
      receivedAt: v.getFloat64(at + 32, true),
    });
  }
  return out;
}

/** Rebuild the index of a clip without a valid footer: walk the messages until the data ends. */
async function scanIndex(source: ByteSource): Promise<ClipEntry[]> {
  const out: ClipEntry[] = [];
  let pos = CLIP_HEADER_BYTES;
  while (pos + MESSAGE_HEADER_BYTES <= source.size) {
    const h = await source.read(pos, MESSAGE_HEADER_BYTES);
    const len = new DataView(h.buffer, h.byteOffset, h.byteLength).getUint32(0, true);
    const size = MESSAGE_HEADER_BYTES + len;
    if (len > DEFAULT_MAX_PAYLOAD_BYTES || pos + size > source.size) break;
    if (h[4] === MessageKind.frame) {
      const m = await source.read(pos, size);
      try {
        const meta = decodeFramePayload(m.subarray(MESSAGE_HEADER_BYTES)).meta;
        // Receive time is only in the index; a scan falls back to the device send time.
        out.push({
          offset: pos,
          size,
          frameId: meta.frameId,
          arkit: meta.timestamps.arkit,
          receivedAt: meta.timestamps.sentAt,
        });
      } catch {
        break;
      }
    }
    pos += size;
  }
  return out;
}

/** Open a clip: use the footer index if it is intact, else rebuild it by scanning. */
export async function openClip(source: ByteSource): Promise<ClipReader> {
  if (source.size < CLIP_HEADER_BYTES) throw new FrameFormatError('truncated', 'short clip header');
  checkHeader(await source.read(0, CLIP_HEADER_BYTES));
  const indexed = await readIndex(source).catch(() => null);
  if (indexed) return new ClipReader(source, indexed, false);
  return new ClipReader(source, await scanIndex(source), true);
}
