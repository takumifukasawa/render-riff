/**
 * Golden fixture cases (test support, not part of the public API).
 *
 * A case file (`fixtures/cases.jsonl` written by TS, `fixtures/swift-cases.jsonl` written by the
 * Swift tests) holds one canonical-JSON case per line. Each case names a `.bin` file holding one
 * complete message. Both languages must (1) decode the `.bin` to `expected` and (2) encode `input`
 * to exactly the `.bin` bytes.
 */
import { canonicalJson } from './canonical-json';
import { decodeMessage, encodeControlMessage, type ControlMessage } from './control';
import {
  ARKIT_CONVENTIONS,
  CLOCK_BASE,
  encodeFrameMessage,
  type FrameMeta,
  type FrameMetaInput,
  type SectionInfo,
} from './frame';
import { decodeMessageBytes, encodeMessage } from './message';

export interface SectionCaseInput {
  name: string;
  format: string;
  width: number;
  height: number;
  rowStride?: number;
  /** Source bytes (lowercase hex), including any row padding. */
  hex: string;
}

export interface FrameCase {
  file: string;
  kind: 'frame';
  input: { meta: FrameMetaInput; sections: SectionCaseInput[] };
  expected: { meta: FrameMeta; sections: (SectionInfo & { hex: string })[] };
}

export interface ControlCase {
  file: string;
  kind: ControlMessage['kind'];
  message: ControlMessage;
}

export interface UnknownKindCase {
  file: string;
  kind: 'unknown';
  rawKind: number;
  payloadHex: string;
}

export type FixtureCase = FrameCase | ControlCase | UnknownKindCase;

export const toHex = (b: Uint8Array) =>
  Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');

export function fromHex(hex: string): Uint8Array {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

const f32hex = (xs: number[]) => toHex(new Uint8Array(Float32Array.from(xs).buffer));

/** Encodes a case's input into one complete message. */
export function encodeCase(c: FixtureCase): Uint8Array {
  if (c.kind === 'frame') {
    return encodeFrameMessage(
      c.input.meta,
      c.input.sections.map((s) => ({ ...s, data: fromHex(s.hex) })),
    );
  }
  if (c.kind === 'unknown') return encodeMessage(c.rawKind, fromHex(c.payloadHex));
  return encodeControlMessage(c.message);
}

/** Decodes one complete message into the shape stored in a case (`expected` / `message`). */
export function decodeToCaseShape(bytes: Uint8Array): unknown {
  const m = decodeMessage(decodeMessageBytes(bytes));
  if (m.kind === 'frame') {
    return {
      meta: m.frame.meta,
      sections: m.frame.sections.map(({ data, ...info }) => ({ ...info, hex: toHex(data) })),
    };
  }
  if (m.kind === 'unknown') return { rawKind: m.rawKind, payloadHex: toHex(m.payload) };
  return m;
}

/** What `decodeToCaseShape` must return for the case. */
export function expectedShape(c: FixtureCase): unknown {
  if (c.kind === 'frame') return c.expected;
  if (c.kind === 'unknown') return { rawKind: c.rawKind, payloadHex: c.payloadHex };
  return c.message;
}

export const casesToJsonl = (cases: FixtureCase[]) =>
  cases.map((c) => canonicalJson(c)).join('\n') + '\n';

export const parseJsonl = (text: string): FixtureCase[] =>
  text
    .split('\n')
    .filter((l) => l.trim() !== '')
    .map((l) => JSON.parse(l) as FixtureCase);

// --- canonical inputs ----------------------------------------------------------------------

const c45 = 0.7071067811865476;
/** Fixed bytes standing in for a JPEG (the format does not parse JPEG). */
const fakeJpeg = 'ffd8ffe000104a464946000101000001000100000000ffd9';
const depth4x3 = [0.5, 1, 1.5, 2, 0.25, 0.75, 1.25, 1.75, 3, 3.5, 4, 0];

function padRowsF32(values: number[], width: number, padFloats: number, pad: number): number[] {
  const out: number[] = [];
  for (let i = 0; i < values.length; i += width) {
    out.push(...values.slice(i, i + width), ...Array<number>(padFloats).fill(pad));
  }
  return out;
}

function frameCase(file: string, meta: FrameMetaInput, sections: SectionCaseInput[]): FrameCase {
  const c: FrameCase = { file, kind: 'frame', input: { meta, sections }, expected: undefined! };
  c.expected = decodeToCaseShape(encodeCase(c)) as FrameCase['expected'];
  return c;
}

export function buildTsCases(): FixtureCase[] {
  const baseMeta: FrameMetaInput = {
    frameId: 1,
    timestamps: { arkit: 81234.567891, sentAt: 1764000000123.25, clockBase: CLOCK_BASE },
    intrinsics: {
      fx: 5.1234,
      fy: 5.1234,
      cx: 3.9,
      cy: 2.95,
      referenceWidth: 8,
      referenceHeight: 6,
    },
    cameraToWorld: [c45, 0, -c45, 0, 0, 1, 0, 0, c45, 0, c45, 0, 0.1, 1.45, -0.3, 1],
    conventions: ARKIT_CONVENTIONS,
    trackingState: 'normal',
  };
  const rgb: SectionCaseInput = { name: 'rgb', format: 'jpeg', width: 8, height: 6, hex: fakeJpeg };
  const depthPadded: SectionCaseInput = {
    name: 'depth',
    format: 'f32',
    width: 4,
    height: 3,
    rowStride: 20,
    hex: f32hex(padRowsF32(depth4x3, 4, 1, -1)),
  };
  const confidence: SectionCaseInput = {
    name: 'confidence',
    format: 'u8',
    width: 4,
    height: 3,
    hex: '000102020100020201010002',
  };
  const personMask: SectionCaseInput = {
    name: 'personMask',
    format: 'u8',
    width: 4,
    height: 3,
    hex: 'ff0000ff00ffff00000000ff',
  };
  const cases: FixtureCase[] = [
    frameCase('frame-basic.bin', baseMeta, [rgb, depthPadded, confidence, personMask]),
    frameCase(
      'frame-no-mask.bin',
      {
        ...baseMeta,
        frameId: Number.MAX_SAFE_INTEGER,
        timestamps: { arkit: 0.000001, sentAt: 1764000000000, clockBase: CLOCK_BASE },
        cameraToWorld: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 1e-7, 123456789.125, -2.5e-10, 1],
        trackingState: 'limited',
        trackingReason: 'initializing',
      },
      [rgb, { ...depthPadded, rowStride: undefined, hex: f32hex(depth4x3) }, confidence],
    ),
    frameCase('frame-unknown-section.bin', { ...baseMeta, frameId: 3 }, [
      rgb,
      depthPadded,
      { name: 'normals', format: 'x-future', width: 1, height: 1, rowStride: 3, hex: '0a0b0c' },
      confidence,
    ]),
    // Stage 3 / T301: optional orientation + displayTransform (portrait: image rotated 90 deg cw).
    frameCase(
      'frame-orientation.bin',
      {
        ...baseMeta,
        frameId: 4,
        orientation: 'portrait',
        displayTransform: [0, 1, -1, 0, 1, 0],
      },
      [rgb, depthPadded, confidence],
    ),
  ];
  const controls: ControlMessage[] = [
    { kind: 'ping', t0: 1764000000000.5 },
    { kind: 'pong', t0: 1764000000000.5, t1: 1764000000123.25, t2: 1764000000124 },
    { kind: 'start' },
    { kind: 'stop' },
    {
      kind: 'config',
      config: {
        rgb: { width: 960, height: 720, quality: 0.7 },
        fps: 30,
        depthEncoding: 'f32',
        personMask: true,
      },
    },
    {
      kind: 'status',
      status: {
        state: 'streaming',
        fps: 29.97,
        framesSent: 1200,
        framesDropped: 3,
        personMaskSupported: true,
        thermalState: 'fair',
        link: 'usb',
      },
    },
    { kind: 'error', code: 'arkit-unsupported', message: '深度なし "sceneDepth"\n\ttab\u0001' },
    // F5 remote kinds (9..12).
    { kind: 'remoteOpen', open: true },
    {
      kind: 'remoteSurface',
      rev: 7,
      part: 0,
      parts: 2,
      pages: [
        {
          name: 'Lanes ページ',
          controls: [
            { type: 'fader', params: ['vfx.pointcloud.throttle'] },
            { type: 'xy', params: ['grade.vignette.intensity', 'grade.vignette.smoothness'] },
            { type: 'toggle', params: ['field.mode'] },
            { type: 'button', params: ['particles.reset'] },
            { type: 'fader', params: ['nope.gone'], disabled: 'unknown param "nope.gone"' },
          ],
        },
      ],
      params: [
        {
          id: 'vfx.pointcloud.throttle',
          label: 'Throttle',
          type: 'float',
          min: 0,
          max: 2.5,
          n: 0.1,
          held: false,
        },
        {
          id: 'grade.vignette.intensity',
          label: 'Intensity',
          type: 'float',
          min: -1,
          max: 1,
          n: 0.5,
          held: true,
        },
        {
          id: 'grade.vignette.smoothness',
          label: 'Smooth',
          type: 'int',
          min: 0,
          max: 8,
          n: 1,
          held: false,
        },
        {
          id: 'field.mode',
          label: 'Mode',
          type: 'enum',
          options: ['off', 'flow', 'curl'],
          n: 0.5,
          held: false,
        },
        { id: 'particles.reset', label: 'Reset', type: 'trigger', n: 0, held: false },
      ],
      presets: ['Calm', 'Peak "drop"'],
    },
    {
      kind: 'remoteValues',
      rev: 7,
      seq: 1234,
      values: [
        { id: 'vfx.pointcloud.throttle', n: 0.3333333333333333, held: false },
        { id: 'grade.vignette.intensity', n: 1e-7, held: true },
      ],
    },
    {
      kind: 'remoteInput',
      rev: 7,
      seq: 1235,
      t: 1764000000456.125,
      writes: [{ id: 'vfx.pointcloud.throttle', n: 0.75 }],
      press: ['particles.reset', 'particles.reset'],
      action: { op: 'preset.recall', name: 'Calm' },
    },
  ];
  for (const m of controls) cases.push({ file: `control-${m.kind}.bin`, kind: m.kind, message: m });
  cases.push({
    file: 'message-unknown-kind.bin',
    kind: 'unknown',
    rawKind: 200,
    payloadHex: '0102',
  });
  return cases;
}
