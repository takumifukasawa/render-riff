import { describe, expect, it } from 'vitest';
import {
  isFrameFormatError,
  type FrameFormatError,
  MESSAGE_HEADER_BYTES,
  MessageKind,
  createMessageReader,
  pushMessageReader,
  messageReaderBufferedBytes,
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
    expect(() => decodeMessageBytes(m.subarray(0, m.length - 1))).toThrow(
      expect.objectContaining({ name: 'FrameFormatError' }),
    );
    const extra = new Uint8Array(m.length + 1);
    extra.set(m);
    expect(() => decodeMessageBytes(extra)).toThrow(
      expect.objectContaining({ name: 'FrameFormatError' }),
    );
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
    const r = createMessageReader();
    expect(summary(pushMessageReader(r, all))).toEqual(expected);
    expect(messageReaderBufferedBytes(r)).toBe(0);
  });

  it('reassembles messages split at every possible byte boundary', () => {
    for (let cut = 1; cut < all.length; cut++) {
      const r = createMessageReader();
      const out = [
        ...pushMessageReader(r, all.subarray(0, cut)),
        ...pushMessageReader(r, all.subarray(cut)),
      ];
      expect(summary(out)).toEqual(expected);
    }
  });

  it('reassembles a byte-by-byte stream', () => {
    const r = createMessageReader();
    const out = [];
    for (let i = 0; i < all.length; i++) out.push(...pushMessageReader(r, all.subarray(i, i + 1)));
    expect(summary(out)).toEqual(expected);
  });

  it('payloads stay valid after more data is pushed', () => {
    const r = createMessageReader();
    const first = pushMessageReader(r, all.subarray(0, 5));
    expect(first).toEqual([]);
    const out = pushMessageReader(r, all.subarray(5));
    pushMessageReader(r, encodeMessage(MessageKind.ping, bytes(7, 7, 7)).subarray(0, 9));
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
      const r = createMessageReader();
      expect(() => pushMessageReader(r, header(kind, 64 * 1024 + 1))).toThrow(
        /message-too-large|exceeds|>/,
      );
    }
    for (const kind of [
      MessageKind.ping,
      MessageKind.status,
      MessageKind.error,
      MessageKind.remoteOpen,
      MessageKind.remoteSurface,
      MessageKind.remoteValues,
      MessageKind.remoteInput,
    ])
      expect(() => decodeMessageBytes(header(kind, 64 * 1024 + 1))).toThrow(
        expect.objectContaining({ name: 'FrameFormatError' }),
      );
    // a frame header of the same size is fine (just incomplete), as is the largest control size
    expect(
      pushMessageReader(createMessageReader(), header(MessageKind.frame, 64 * 1024 + 1)),
    ).toEqual([]);
    expect(pushMessageReader(createMessageReader(), header(MessageKind.status, 64 * 1024))).toEqual(
      [],
    );
    // unknown kinds from a newer peer keep the large cap (they are skipped, not rejected)
    expect(pushMessageReader(createMessageReader(), header(200, 64 * 1024 + 1))).toEqual([]);
  });

  it('skips an over-cap remote message (F5-R1, conc-8): the stream stays usable', () => {
    const big = encodeMessage(MessageKind.remoteInput, new Uint8Array(64 * 1024 + 10).fill(7));
    const after = encodeMessage(MessageKind.ping, bytes(1, 2, 3));
    for (const step of [1, 7, 4096, big.length + after.length]) {
      const r = createMessageReader();
      const all = new Uint8Array(big.length + after.length);
      all.set(big);
      all.set(after, big.length);
      const out = [];
      for (let i = 0; i < all.length; i += step)
        out.push(...pushMessageReader(r, all.subarray(i, i + step)));
      expect(out.map((m) => [m.kind, m.payload.length, m.oversize ?? null])).toEqual([
        [MessageKind.remoteInput, 0, 64 * 1024 + 10],
        [MessageKind.ping, 3, null],
      ]);
      expect(messageReaderBufferedBytes(r)).toBe(0);
    }
    // still capped by the overall limit
    const r = createMessageReader({ maxPayloadBytes: 128 * 1024 });
    const h = new Uint8Array(MESSAGE_HEADER_BYTES);
    new DataView(h.buffer).setUint32(0, 128 * 1024 + 1, true);
    h[4] = MessageKind.remoteSurface;
    expect(() => pushMessageReader(r, h)).toThrow(/message-too-large|>/);
  });

  it('passes frames over and under the control cap whole, also right after a skipped remote message (FX-SW)', () => {
    const bigPayload = new Uint8Array(64 * 1024 + 100).map((_, i) => i & 0xff);
    const smallPayload = new Uint8Array(1000).map((_, i) => (i * 7) & 0xff);
    const parts = [
      encodeMessage(MessageKind.frame, bigPayload),
      encodeMessage(MessageKind.frame, smallPayload),
      encodeMessage(MessageKind.remoteValues, new Uint8Array(64 * 1024 + 1).fill(3)),
      encodeMessage(MessageKind.frame, bigPayload),
      encodeMessage(MessageKind.frame, smallPayload),
    ];
    const all = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
    parts.reduce((at, p) => (all.set(p, at), at + p.length), 0);
    for (const step of [1, 13, 4096, 70000, all.length]) {
      const r = createMessageReader();
      const out = [];
      for (let i = 0; i < all.length; i += step)
        out.push(...pushMessageReader(r, all.subarray(i, i + step)));
      expect(out.map((m) => [m.kind, m.payload.length, m.oversize ?? null])).toEqual([
        [MessageKind.frame, bigPayload.length, null],
        [MessageKind.frame, smallPayload.length, null],
        [MessageKind.remoteValues, 0, 64 * 1024 + 1],
        [MessageKind.frame, bigPayload.length, null],
        [MessageKind.frame, smallPayload.length, null],
      ]);
      expect(Array.from(out[0]!.payload)).toEqual(Array.from(bigPayload));
      expect(Array.from(out[3]!.payload)).toEqual(Array.from(bigPayload));
      expect(Array.from(out[4]!.payload)).toEqual(Array.from(smallPayload));
      expect(messageReaderBufferedBytes(r)).toBe(0);
    }
  });

  it('numbers the remote kinds 9..12', () => {
    expect([
      MessageKind.remoteOpen,
      MessageKind.remoteSurface,
      MessageKind.remoteValues,
      MessageKind.remoteInput,
    ]).toEqual([9, 10, 11, 12]);
  });

  it('rejects an oversized message from its header, before buffering the payload', () => {
    const r = createMessageReader({ maxPayloadBytes: 16 });
    const big = encodeMessage(MessageKind.frame, new Uint8Array(17));
    let err: unknown;
    try {
      pushMessageReader(r, big.subarray(0, MESSAGE_HEADER_BYTES));
    } catch (e) {
      err = e;
    }
    expect(isFrameFormatError(err)).toBe(true);
    expect((err as FrameFormatError).code).toBe('message-too-large');
    // The stream is unusable after a framing error.
    expect(() => pushMessageReader(r, bytes(0))).toThrow(
      expect.objectContaining({ name: 'FrameFormatError' }),
    );
  });

  it('accepts a message exactly at the size limit', () => {
    const r = createMessageReader({ maxPayloadBytes: 16 });
    const out = pushMessageReader(r, encodeMessage(MessageKind.frame, new Uint8Array(16)));
    expect(out).toHaveLength(1);
  });

  it('encodeMessage rejects kinds outside u8', () => {
    expect(() => encodeMessage(256, new Uint8Array(0))).toThrow();
  });
});
