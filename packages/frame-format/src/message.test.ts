import { describe, expect, it } from 'vitest';
import {
  FrameFormatError,
  MESSAGE_HEADER_BYTES,
  MessageKind,
  MessageReader,
  decodeMessageBytes,
  encodeMessage,
} from './index';

const bytes = (...xs: number[]) => Uint8Array.from(xs);

describe('message framing', () => {
  it('writes an 8-byte little-endian header followed by the payload', () => {
    const m = encodeMessage(MessageKind.ping, bytes(0xaa, 0xbb, 0xcc));
    expect(Array.from(m)).toEqual([3, 0, 0, 0, MessageKind.ping, 0, 0, 0, 0xaa, 0xbb, 0xcc]);
    expect(MESSAGE_HEADER_BYTES).toBe(8);
    const raw = decodeMessageBytes(m);
    expect(raw.kind).toBe(MessageKind.ping);
    expect(Array.from(raw.payload)).toEqual([0xaa, 0xbb, 0xcc]);
  });

  it('decodeMessageBytes rejects truncated or trailing bytes', () => {
    const m = encodeMessage(MessageKind.stop, bytes(1, 2));
    expect(() => decodeMessageBytes(m.subarray(0, m.length - 1))).toThrow(FrameFormatError);
    const extra = new Uint8Array(m.length + 1);
    extra.set(m);
    expect(() => decodeMessageBytes(extra)).toThrow(FrameFormatError);
  });
});

describe('MessageReader', () => {
  const a = encodeMessage(MessageKind.ping, bytes(1, 2, 3));
  const b = encodeMessage(MessageKind.frame, new Uint8Array(0));
  const c = encodeMessage(200, bytes(9));
  const all = new Uint8Array(a.length + b.length + c.length);
  all.set(a, 0);
  all.set(b, a.length);
  all.set(c, a.length + b.length);
  const summary = (ms: { kind: number; payload: Uint8Array }[]) =>
    ms.map((m) => [m.kind, Array.from(m.payload)]);
  const expected = [
    [MessageKind.ping, [1, 2, 3]],
    [MessageKind.frame, []],
    [200, [9]],
  ];

  it('yields several messages coalesced into one chunk', () => {
    const r = new MessageReader();
    expect(summary(r.push(all))).toEqual(expected);
    expect(r.bufferedBytes).toBe(0);
  });

  it('reassembles messages split at every possible byte boundary', () => {
    for (let cut = 1; cut < all.length; cut++) {
      const r = new MessageReader();
      const out = [...r.push(all.subarray(0, cut)), ...r.push(all.subarray(cut))];
      expect(summary(out)).toEqual(expected);
    }
  });

  it('reassembles a byte-by-byte stream', () => {
    const r = new MessageReader();
    const out = [];
    for (let i = 0; i < all.length; i++) out.push(...r.push(all.subarray(i, i + 1)));
    expect(summary(out)).toEqual(expected);
  });

  it('payloads stay valid after more data is pushed', () => {
    const r = new MessageReader();
    const first = r.push(all.subarray(0, 5));
    expect(first).toEqual([]);
    const out = r.push(all.subarray(5));
    r.push(encodeMessage(MessageKind.ping, bytes(7, 7, 7)).subarray(0, 9));
    expect(summary(out)).toEqual(expected);
  });

  it('caps control messages at 64 KiB while frames keep the large cap', () => {
    const header = (kind: number, len: number) => {
      const h = new Uint8Array(MESSAGE_HEADER_BYTES);
      new DataView(h.buffer).setUint32(0, len, true);
      h[4] = kind;
      return h;
    };
    for (const kind of [MessageKind.ping, MessageKind.status, MessageKind.error]) {
      const r = new MessageReader();
      expect(() => r.push(header(kind, 64 * 1024 + 1))).toThrow(/message-too-large|exceeds|>/);
      expect(() => decodeMessageBytes(header(kind, 64 * 1024 + 1))).toThrow(FrameFormatError);
    }
    // a frame header of the same size is fine (just incomplete), as is the largest control size
    expect(new MessageReader().push(header(MessageKind.frame, 64 * 1024 + 1))).toEqual([]);
    expect(new MessageReader().push(header(MessageKind.status, 64 * 1024))).toEqual([]);
  });

  it('rejects an oversized message from its header, before buffering the payload', () => {
    const r = new MessageReader({ maxPayloadBytes: 16 });
    const big = encodeMessage(MessageKind.frame, new Uint8Array(17));
    let err: unknown;
    try {
      r.push(big.subarray(0, MESSAGE_HEADER_BYTES));
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(FrameFormatError);
    expect((err as FrameFormatError).code).toBe('message-too-large');
    // The stream is unusable after a framing error.
    expect(() => r.push(bytes(0))).toThrow(FrameFormatError);
  });

  it('accepts a message exactly at the size limit', () => {
    const r = new MessageReader({ maxPayloadBytes: 16 });
    const out = r.push(encodeMessage(MessageKind.frame, new Uint8Array(16)));
    expect(out).toHaveLength(1);
  });

  it('encodeMessage rejects kinds outside u8', () => {
    expect(() => encodeMessage(256, new Uint8Array(0))).toThrow();
  });
});
