import { describe, expect, it } from 'vitest';
import {
  ARKIT_CONVENTIONS,
  CLOCK_BASE,
  FORMAT_VERSION,
  isFrameFormatError,
  MessageKind,
  decodeFramePayload,
  decodeMessage,
  decodeMessageBytes,
  encodeFrameMessage,
  encodeFramePayload,
  findSection,
  sectionAsFloat32,
  type FrameMetaInput,
  type SectionInput,
} from './index';
import { canonicalJson } from './canonical-json';

const meta: FrameMetaInput = {
  frameId: 7,
  timestamps: { arkit: 1234.5, sentAt: 1764000000000.25, clockBase: CLOCK_BASE },
  intrinsics: { fx: 10, fy: 11, cx: 4, cy: 3, referenceWidth: 8, referenceHeight: 6 },
  cameraToWorld: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0.5, 1.5, -2, 1],
  conventions: ARKIT_CONVENTIONS,
  trackingState: 'normal',
};

const depthValues = [0.5, 1, 1.5, 2, 0.25, 0.75, 1.25, 1.75, 3, 3.5, 4, 0];
const sections = (): SectionInput[] => [
  {
    name: 'rgb',
    format: 'jpeg',
    width: 8,
    height: 6,
    data: Uint8Array.from([0xff, 0xd8, 0xff, 0xd9]),
  },
  { name: 'depth', format: 'f32', width: 4, height: 3, data: Float32Array.from(depthValues) },
  {
    name: 'confidence',
    format: 'u8',
    width: 4,
    height: 3,
    data: Uint8Array.from([0, 1, 2, 2, 1, 0, 2, 2, 1, 1, 0, 2]),
  },
];

/** Builds a frame payload by hand (to test what the encoder refuses to write). */
function rawPayload(metaObj: unknown, data: Uint8Array, headerLength = 16): Uint8Array {
  const json = new TextEncoder().encode(JSON.stringify(metaObj));
  const dataStart = Math.ceil((headerLength + json.length) / 8) * 8;
  const out = new Uint8Array(dataStart + data.length);
  out.set([0x52, 0x52, 0x46, 0x31], 0);
  const v = new DataView(out.buffer);
  v.setUint16(4, 1, true);
  v.setUint16(6, headerLength, true);
  v.setUint32(8, json.length, true);
  out.fill(0xee, 16, headerLength);
  out.set(json, headerLength);
  out.set(data, dataStart);
  return out;
}

function splitPayload(payload: Uint8Array): { meta: Record<string, unknown>; data: Uint8Array } {
  const len = new DataView(payload.buffer, payload.byteOffset).getUint32(8, true);
  const dataStart = Math.ceil((16 + len) / 8) * 8;
  const meta = JSON.parse(new TextDecoder().decode(payload.subarray(16, 16 + len)));
  return { meta, data: payload.subarray(dataStart) };
}

describe('frame encode/decode', () => {
  it('round-trips metadata and section bytes', () => {
    const f = decodeFramePayload(encodeFramePayload(meta, sections()));
    expect(f.meta.formatVersion).toBe(FORMAT_VERSION);
    expect(f.meta.frameId).toBe(7);
    expect(f.meta.cameraToWorld).toEqual(meta.cameraToWorld);
    expect(f.meta.conventions).toEqual(ARKIT_CONVENTIONS);
    expect(f.meta.sections.map((s) => s.name)).toEqual(['rgb', 'depth', 'confidence']);
    expect(Array.from(sectionAsFloat32(findSection(f, 'depth')!))).toEqual(depthValues);
    expect(Array.from(findSection(f, 'rgb')!.data)).toEqual([0xff, 0xd8, 0xff, 0xd9]);
    expect(findSection(f, 'personMask')).toBeUndefined();
  });

  it('section data are views into the payload (no copy), 8-byte aligned', () => {
    const payload = encodeFramePayload(meta, sections());
    const f = decodeFramePayload(payload);
    for (const s of f.sections) {
      expect(s.data.buffer).toBe(payload.buffer);
      expect(s.data.byteOffset % 8).toBe(0);
    }
  });

  it('writes metadata as canonical JSON (sorted keys, no whitespace)', () => {
    const payload = encodeFramePayload(meta, sections());
    const len = new DataView(payload.buffer).getUint32(8, true);
    const text = new TextDecoder().decode(payload.subarray(16, 16 + len));
    expect(text).toBe(canonicalJson(JSON.parse(text)));
    expect(text.startsWith('{"cameraToWorld":')).toBe(true);
  });

  it('packs strided depth rows tightly (rowStride == width * 4)', () => {
    // 4x3 depth with one padding float per row (source stride 20 bytes)
    const padded = new Float32Array(15);
    for (let y = 0; y < 3; y++)
      for (let x = 0; x < 4; x++) padded[y * 5 + x] = depthValues[y * 4 + x]!;
    for (let y = 0; y < 3; y++) padded[y * 5 + 4] = -999;
    const s = sections();
    s[1] = { ...s[1]!, data: padded, rowStride: 20 };
    const f = decodeFramePayload(encodeFramePayload(meta, s));
    const d = findSection(f, 'depth')!;
    expect(d.rowStride).toBe(16);
    expect(d.length).toBe(48);
    expect(Array.from(sectionAsFloat32(d))).toEqual(depthValues);
  });

  it('packs strided u8 rows (personMask) and keeps the optional section', () => {
    const mask = Uint8Array.from([1, 0, 1, 0, 9, 9, 0, 1, 0, 1, 9, 9, 1, 1, 0, 0, 9, 9]);
    const s = [
      ...sections(),
      { name: 'personMask', format: 'u8', width: 4, height: 3, data: mask, rowStride: 6 },
    ];
    const f = decodeFramePayload(encodeFramePayload(meta, s));
    expect(Array.from(findSection(f, 'personMask')!.data)).toEqual([
      1, 0, 1, 0, 0, 1, 0, 1, 1, 1, 0, 0,
    ]);
  });

  it('skips unknown sections and unknown metadata keys (forward compatible)', () => {
    const s = [
      ...sections(),
      {
        name: 'normals',
        format: 'x-future',
        width: 2,
        height: 2,
        data: Uint8Array.from([5, 6, 7]),
      },
    ];
    const payload = encodeFramePayload(meta, s);
    const f = decodeFramePayload(payload);
    expect(f.sections.map((x) => x.name)).toEqual(['rgb', 'depth', 'confidence', 'normals']);
    expect(Array.from(findSection(f, 'normals')!.data)).toEqual([5, 6, 7]);

    const parts = splitPayload(payload);
    const decoded = decodeFramePayload(
      rawPayload({ ...parts.meta, futureKey: { a: 1 } }, parts.data),
    );
    expect(decoded.meta).not.toHaveProperty('futureKey');
    expect(Array.from(findSection(decoded, 'normals')!.data)).toEqual([5, 6, 7]);
  });

  it('skips extra fixed-header bytes from a future minor revision (headerLength > 16)', () => {
    const parts = splitPayload(encodeFramePayload(meta, sections()));
    const f = decodeFramePayload(rawPayload(parts.meta, parts.data, 24));
    expect(Array.from(sectionAsFloat32(findSection(f, 'depth')!))).toEqual(depthValues);
  });

  it('rejects a frame without rgb or depth', () => {
    expect(() => encodeFramePayload(meta, sections().slice(1))).toThrow(
      expect.objectContaining({ name: 'FrameFormatError' }),
    );
  });

  it('rejects f32 sections whose data does not match width/height/stride', () => {
    const s = sections();
    s[1] = { ...s[1]!, data: new Float32Array(11) };
    expect(() => encodeFramePayload(meta, s)).toThrow(
      expect.objectContaining({ name: 'FrameFormatError' }),
    );
  });

  it('rejects bad magic, unsupported versions, and out-of-range sections', () => {
    const good = encodeFramePayload(meta, sections());
    const badMagic = good.slice();
    badMagic[0] = 0x58;
    expect(() => decodeFramePayload(badMagic)).toThrow(/magic/);
    const badVersion = good.slice();
    new DataView(badVersion.buffer).setUint16(4, 2, true);
    expect(() => decodeFramePayload(badVersion)).toThrow(/version/);
    expect(() => decodeFramePayload(good.subarray(0, good.length - 1))).toThrow(
      expect.objectContaining({ name: 'FrameFormatError' }),
    );
  });

  it('frame message goes through decodeMessage', () => {
    const msg = decodeMessage(decodeMessageBytes(encodeFrameMessage(meta, sections())));
    expect(msg.kind).toBe('frame');
    if (msg.kind === 'frame') expect(msg.frame.meta.frameId).toBe(7);
    expect(MessageKind.frame).toBe(1);
  });

  it('rejects frame ids that are not non-negative safe integers', () => {
    expect(() => encodeFramePayload({ ...meta, frameId: -1 }, sections())).toThrow();
    expect(() => encodeFramePayload({ ...meta, frameId: 2 ** 53 }, sections())).toThrow();
    expect(() => encodeFramePayload({ ...meta, frameId: 1.5 }, sections())).toThrow();
  });

  describe('section dimension bounds (decode)', () => {
    const one = (sec: SectionInput) =>
      encodeFramePayload(meta, [...sections().filter((s) => s.name !== sec.name), sec]);
    const code = (sec: SectionInput) => {
      try {
        decodeFramePayload(one(sec));
      } catch (e) {
        return isFrameFormatError(e) ? e.code : 'other';
      }
      return null;
    };

    it('rejects a raw section wider or taller than the cap', () => {
      expect(
        code({
          name: 'confidence',
          format: 'u8',
          width: 8193,
          height: 1,
          data: new Uint8Array(8193),
        }),
      ).toBe('bad-section');
      expect(
        code({
          name: 'confidence',
          format: 'u8',
          width: 1,
          height: 8193,
          data: new Uint8Array(8193),
        }),
      ).toBe('bad-section');
    });

    it('accepts a raw section exactly at the cap', () => {
      expect(
        code({
          name: 'confidence',
          format: 'u8',
          width: 8192,
          height: 1,
          data: new Uint8Array(8192),
        }),
      ).toBeNull();
    });

    it('rejects zero-by-huge raw sections (length 0 passes the length check)', () => {
      expect(
        code({ name: 'depth', format: 'f32', width: 0, height: 4000, data: new Float32Array(0) }),
      ).toBe('bad-section');
      expect(
        code({ name: 'depth', format: 'f32', width: 4000, height: 0, data: new Float32Array(0) }),
      ).toBe('bad-section');
    });

    it('rejects a tiny JPEG that declares a huge canvas, and a JPEG with zero dimensions', () => {
      const data = Uint8Array.from([0xff, 0xd8, 0xff, 0xd9]);
      expect(code({ name: 'rgb', format: 'jpeg', width: 65535, height: 65535, data })).toBe(
        'bad-section',
      );
      expect(code({ name: 'rgb', format: 'jpeg', width: 0, height: 480, data })).toBe(
        'bad-section',
      );
      expect(code({ name: 'rgb', format: 'jpeg', width: 960, height: 720, data })).toBeNull();
    });
  });
});

describe('orientation / displayTransform (optional, stage 3)', () => {
  const base = {
    frameId: 1,
    timestamps: { arkit: 1, sentAt: 2, clockBase: CLOCK_BASE },
    intrinsics: { fx: 1, fy: 1, cx: 1, cy: 1, referenceWidth: 2, referenceHeight: 2 },
    cameraToWorld: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
    conventions: ARKIT_CONVENTIONS,
    trackingState: 'normal',
  };
  const sections = [
    { name: 'rgb', format: 'jpeg', width: 2, height: 2, data: Uint8Array.of(1) },
    { name: 'depth', format: 'f32', width: 1, height: 1, data: Float32Array.of(1) },
  ];
  const meta = (extra: object) =>
    decodeFramePayload(encodeFramePayload({ ...base, ...extra }, sections)).meta;

  it('round-trips both fields and omits them when unknown', () => {
    const m = meta({ orientation: 'landscapeLeft', displayTransform: [-1, 0, 0, -1, 1, 1] });
    expect(m.orientation).toBe('landscapeLeft');
    expect(m.displayTransform).toEqual([-1, 0, 0, -1, 1, 1]);
    const none = meta({});
    expect('orientation' in none).toBe(false);
    expect('displayTransform' in none).toBe(false);
  });

  it('rejects bad values when encoding', () => {
    expect(() =>
      encodeFramePayload({ ...base, orientation: 'sideways' as never }, sections),
    ).toThrow(expect.objectContaining({ name: 'FrameFormatError' }));
    expect(() => encodeFramePayload({ ...base, displayTransform: [1, 0, 0, 1] }, sections)).toThrow(
      expect.objectContaining({ name: 'FrameFormatError' }),
    );
    expect(() =>
      encodeFramePayload({ ...base, displayTransform: [1, 0, 0, 1, NaN, 0] }, sections),
    ).toThrow(expect.objectContaining({ name: 'FrameFormatError' }));
  });

  it('decoder ignores an unknown orientation name but rejects a mistyped field', () => {
    const withJson = (patch: Record<string, unknown>) => {
      const p = encodeFramePayload(base, sections);
      const v = new DataView(p.buffer, p.byteOffset);
      const len = v.getUint32(8, true);
      const obj = JSON.parse(new TextDecoder().decode(p.subarray(16, 16 + len)));
      Object.assign(obj, patch);
      const json = new TextEncoder().encode(JSON.stringify(obj));
      const out = new Uint8Array(Math.ceil((16 + json.length) / 8) * 8 + 16);
      out.set(p.subarray(0, 16));
      new DataView(out.buffer).setUint32(8, json.length, true);
      out.set(json, 16);
      const dataStart = Math.ceil((16 + json.length) / 8) * 8;
      const oldStart = Math.ceil((16 + len) / 8) * 8;
      out.set(p.subarray(oldStart), dataStart);
      return out.subarray(0, dataStart + (p.length - oldStart));
    };
    expect('orientation' in decodeFramePayload(withJson({ orientation: 'faceUp' })).meta).toBe(
      false,
    );
    expect(() => decodeFramePayload(withJson({ orientation: 3 }))).toThrow(
      expect.objectContaining({ name: 'FrameFormatError' }),
    );
    expect(() => decodeFramePayload(withJson({ displayTransform: [1, 2] }))).toThrow(
      expect.objectContaining({ name: 'FrameFormatError' }),
    );
  });
});
