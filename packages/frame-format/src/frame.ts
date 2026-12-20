import { canonicalJson } from './canonical-json';
import { createFrameFormatError } from './errors';
import { MessageKind, encodeMessage } from './message';
import {
  createFields,
  fieldsArray,
  fieldsFail,
  fieldsHas,
  fieldsNumber,
  fieldsObject,
  fieldsOptionalString,
  fieldsString,
  fieldsUint,
  compact,
  parseJson,
} from './validate';

export const FORMAT_VERSION = 1;
/** "RRF1" */
export const FRAME_MAGIC = Uint8Array.from([0x52, 0x52, 0x46, 0x31]);
/** v1 fixed header: magic(4) version u16, headerLength u16, metaLength u32, reserved u32. */
export const FRAME_HEADER_BYTES = 16;
/** Guard for the JSON metadata block. */
export const MAX_META_BYTES = 1024 * 1024;
/** Sections (and the data area) start on this boundary relative to the payload start. */
export const SECTION_ALIGN = 8;

/** Section formats. `u16mm-zstd` is reserved (depth as uint16 mm, zstd-compressed). */
export type SectionFormat = 'jpeg' | 'f32' | 'u8' | 'u16mm-zstd';
/** Well-known section names; any other name is allowed and must be skipped by old readers. */
export type SectionName = 'rgb' | 'depth' | 'confidence' | 'personMask';

export interface SectionInfo {
  name: string;
  format: string;
  width: number;
  height: number;
  /** Bytes per row in the payload. f32: width*4, u8: width, u16mm-zstd: width*2 (decompressed), jpeg: 0. */
  rowStride: number;
  /** Byte offset from the start of the data area. */
  offset: number;
  length: number;
}

export interface FrameTimestamps {
  /** ARFrame.timestamp, seconds, device uptime clock (see clockBase.arkit). */
  arkit: number;
  /** Time the frame was encoded for sending, ms, device wall clock (see clockBase.sentAt). */
  sentAt: number;
  clockBase: { arkit: string; sentAt: string };
}

export const CLOCK_BASE = { arkit: 'device-uptime-s', sentAt: 'device-unix-ms' } as const;

export interface Intrinsics {
  fx: number;
  fy: number;
  cx: number;
  cy: number;
  /** Image size the intrinsics refer to (ARKit: capturedImage resolution). */
  referenceWidth: number;
  referenceHeight: number;
}

export interface Conventions {
  handedness: string;
  up: string;
  cameraForward: string;
  matrixOrder: string;
  depthUnit: string;
  imageOrigin: string;
}

/** ARKit-native conventions, sent unchanged (conversion happens on the Mac). */
export const ARKIT_CONVENTIONS: Conventions = {
  handedness: 'right',
  up: '+Y',
  cameraForward: '-Z',
  matrixOrder: 'column-major',
  depthUnit: 'meter',
  imageOrigin: 'top-left',
};

export type TrackingState = 'normal' | 'limited' | 'notAvailable';

/**
 * UIInterfaceOrientation semantics (not UIDeviceOrientation: landscapeLeft / landscapeRight are NOT
 * swapped). The camera image is always sent in sensor orientation, which is `landscapeRight`
 * (home-indicator side / Dynamic Island on the right, ARKit `displayTransform` = identity). The value is
 * the orientation the phone app UI was in when the frame was captured; the Mac rotates the image upright.
 */
export type InterfaceOrientation =
  'landscapeRight' | 'landscapeLeft' | 'portrait' | 'portraitUpsideDown';

export const INTERFACE_ORIENTATIONS: readonly InterfaceOrientation[] = [
  'landscapeRight',
  'landscapeLeft',
  'portrait',
  'portraitUpsideDown',
];

export function isInterfaceOrientation(v: unknown): v is InterfaceOrientation {
  return typeof v === 'string' && (INTERFACE_ORIENTATIONS as readonly string[]).includes(v);
}

export interface FrameMeta {
  formatVersion: number;
  /** Monotonic per session. A JSON number; must be a non-negative safe integer (< 2^53). */
  frameId: number;
  timestamps: FrameTimestamps;
  intrinsics: Intrinsics;
  /** 4x4, column-major (16 numbers), ARKit camera.transform. */
  cameraToWorld: number[];
  conventions: Conventions;
  trackingState: string;
  /** ARKit limited reason (initializing, excessiveMotion, insufficientFeatures, relocalizing). */
  trackingReason?: string;
  /**
   * Optional (added by the phone app from stage 2 / S05; no wire version change). Opaque string,
   * constant for one capture session of the phone app. A new value = the frame id sequence restarted.
   */
  sessionId?: string;
  /**
   * Optional (stage 3 / T301; no wire version change). Interface orientation of the phone app when
   * the frame was captured. Omitted when unknown (readers then assume `landscapeRight`, i.e. the
   * image as sent is upright). Decoders ignore values they do not know.
   */
  orientation?: InterfaceOrientation;
  /**
   * Optional (stage 3 / T301). ARKit `ARFrame.displayTransform(for: orientation, viewportSize:)` as
   * the 6 numbers [a, b, c, d, tx, ty] of a CGAffineTransform: normalized image coordinates (origin
   * top-left, y down, as sent) -> normalized viewport coordinates, x' = a*x + c*y + tx,
   * y' = b*x + d*y + ty. The phone app uses a viewport with the upright image's aspect ratio, so it
   * is a pure rotation / flip without crop.
   */
  displayTransform?: number[];
  sections: SectionInfo[];
}

export type FrameMetaInput = Omit<FrameMeta, 'formatVersion' | 'sections'>;

export interface SectionInput {
  name: string;
  format: string;
  width: number;
  height: number;
  /** Source pixels. For f32/u8, rows may be padded: give the source stride in bytes. */
  data: Uint8Array | Float32Array;
  /** Source bytes per row (f32/u8: defaults to tight; opaque formats: written as given, default 0). */
  rowStride?: number;
}

export interface DecodedSection extends SectionInfo {
  /** View into the payload (no copy). */
  data: Uint8Array;
}

export interface DecodedFrame {
  meta: FrameMeta;
  sections: DecodedSection[];
}

const REQUIRED_SECTIONS = ['rgb', 'depth'];

function bytesPerPixel(format: string): number | null {
  switch (format) {
    case 'f32':
      return 4;
    case 'u8':
      return 1;
    default:
      return null;
  }
}

/** Max. width / height a decoded section may declare (any format). */
export const MAX_SECTION_DIMENSION = 8192;

const align = (n: number) => Math.ceil(n / SECTION_ALIGN) * SECTION_ALIGN;

function asBytes(d: Uint8Array | Float32Array): Uint8Array {
  return d instanceof Uint8Array ? d : new Uint8Array(d.buffer, d.byteOffset, d.byteLength);
}

function packSection(s: SectionInput): { rowStride: number; bytes: Uint8Array } {
  const bad = (what: string): never => {
    throw createFrameFormatError('bad-section', `section ${s.name}: ${what}`);
  };
  if (!s.name) bad('empty name');
  if (!Number.isSafeInteger(s.width) || s.width < 0) bad('width must be a non-negative integer');
  if (!Number.isSafeInteger(s.height) || s.height < 0) bad('height must be a non-negative integer');
  const src = asBytes(s.data);
  const bpp = bytesPerPixel(s.format);
  if (bpp === null) {
    // Opaque (jpeg, compressed, unknown): copied as-is.
    const rowStride = s.format === 'u16mm-zstd' ? s.width * 2 : (s.rowStride ?? 0);
    return { rowStride, bytes: src };
  }
  const tight = s.width * bpp;
  const stride = s.rowStride ?? tight;
  if (stride < tight) bad(`rowStride ${stride} < width*${bpp}`);
  const need = s.height === 0 ? 0 : stride * (s.height - 1) + tight;
  if (src.length < need || src.length > stride * s.height) {
    bad(`data is ${src.length} bytes, expected ${stride}*${s.height} (stride*height)`);
  }
  if (stride === tight) return { rowStride: tight, bytes: src.subarray(0, tight * s.height) };
  const out = new Uint8Array(tight * s.height);
  for (let y = 0; y < s.height; y++)
    out.set(src.subarray(y * stride, y * stride + tight), y * tight);
  return { rowStride: tight, bytes: out };
}

function checkMetaInput(meta: FrameMetaInput): void {
  if (!Number.isSafeInteger(meta.frameId) || meta.frameId < 0) {
    throw createFrameFormatError(
      'bad-meta',
      `frameId ${meta.frameId} must be a non-negative safe integer`,
    );
  }
  if (meta.cameraToWorld.length !== 16) {
    throw createFrameFormatError('bad-meta', 'cameraToWorld must have 16 numbers');
  }
  if (meta.orientation !== undefined && !isInterfaceOrientation(meta.orientation)) {
    throw createFrameFormatError('bad-meta', `orientation ${String(meta.orientation)} is unknown`);
  }
  const dt = meta.displayTransform;
  if (dt !== undefined && (dt.length !== 6 || dt.some((x) => !Number.isFinite(x)))) {
    throw createFrameFormatError('bad-meta', 'displayTransform must be 6 finite numbers');
  }
}

function checkSectionNames(names: string[]): void {
  const seen = new Set<string>();
  for (const n of names) {
    if (seen.has(n)) throw createFrameFormatError('bad-section', `duplicate section ${n}`);
    seen.add(n);
  }
  for (const r of REQUIRED_SECTIONS) {
    if (!seen.has(r)) throw createFrameFormatError('bad-section', `missing required section ${r}`);
  }
}

/** Frame payload (without the 8-byte message header). Sections are written in the given order. */
export function encodeFramePayload(meta: FrameMetaInput, sections: SectionInput[]): Uint8Array {
  checkMetaInput(meta);
  checkSectionNames(sections.map((s) => s.name));
  const packed = sections.map(packSection);
  const table: SectionInfo[] = [];
  let offset = 0;
  sections.forEach((s, i) => {
    offset = align(offset);
    const p = packed[i]!;
    table.push({
      name: s.name,
      format: s.format,
      width: s.width,
      height: s.height,
      rowStride: p.rowStride,
      offset,
      length: p.bytes.length,
    });
    offset += p.bytes.length;
  });
  const full: FrameMeta = { formatVersion: FORMAT_VERSION, ...meta, sections: table };
  const json = new TextEncoder().encode(canonicalJson(full));
  if (json.length > MAX_META_BYTES) throw createFrameFormatError('bad-meta', 'metadata too large');
  const dataStart = align(FRAME_HEADER_BYTES + json.length);
  const out = new Uint8Array(dataStart + offset);
  out.set(FRAME_MAGIC, 0);
  const v = new DataView(out.buffer);
  v.setUint16(4, FORMAT_VERSION, true);
  v.setUint16(6, FRAME_HEADER_BYTES, true);
  v.setUint32(8, json.length, true);
  out.set(json, FRAME_HEADER_BYTES);
  table.forEach((t, i) => out.set(packed[i]!.bytes, dataStart + t.offset));
  return out;
}

/** Complete `frame` message (header + payload), ready to write to the socket or a recording. */
export function encodeFrameMessage(meta: FrameMetaInput, sections: SectionInput[]): Uint8Array {
  return encodeMessage(MessageKind.frame, encodeFramePayload(meta, sections));
}

function readMeta(value: unknown): FrameMeta {
  const f = createFields(value, 'meta', 'bad-meta');
  const formatVersion = fieldsUint(f, 'formatVersion');
  if (formatVersion !== FORMAT_VERSION) {
    throw createFrameFormatError('unsupported-version', `meta.formatVersion ${formatVersion}`);
  }
  const ts = fieldsObject(f, 'timestamps');
  const cb = fieldsObject(ts, 'clockBase');
  const intr = fieldsObject(f, 'intrinsics');
  const conv = fieldsObject(f, 'conventions');
  const m = fieldsArray(f, 'cameraToWorld');
  if (m.length !== 16 || m.some((x) => typeof x !== 'number' || !Number.isFinite(x))) {
    fieldsFail(f, 'cameraToWorld', 'must be 16 finite numbers');
  }
  let displayTransform: number[] | undefined;
  if (fieldsHas(f, 'displayTransform')) {
    const d = fieldsArray(f, 'displayTransform');
    if (d.length !== 6 || d.some((x) => typeof x !== 'number' || !Number.isFinite(x))) {
      fieldsFail(f, 'displayTransform', 'must be 6 finite numbers');
    }
    displayTransform = d as number[];
  }
  const orientationRaw = fieldsHas(f, 'orientation') ? fieldsString(f, 'orientation') : undefined;
  const sections = fieldsArray(f, 'sections').map((s, i): SectionInfo => {
    const sf = createFields(s, `meta.sections[${i}]`, 'bad-section');
    return {
      name: fieldsString(sf, 'name'),
      format: fieldsString(sf, 'format'),
      width: fieldsUint(sf, 'width'),
      height: fieldsUint(sf, 'height'),
      rowStride: fieldsUint(sf, 'rowStride'),
      offset: fieldsUint(sf, 'offset'),
      length: fieldsUint(sf, 'length'),
    };
  });
  return compact({
    formatVersion,
    frameId: fieldsUint(f, 'frameId'),
    timestamps: {
      arkit: fieldsNumber(ts, 'arkit'),
      sentAt: fieldsNumber(ts, 'sentAt'),
      clockBase: { arkit: fieldsString(cb, 'arkit'), sentAt: fieldsString(cb, 'sentAt') },
    },
    intrinsics: {
      fx: fieldsNumber(intr, 'fx'),
      fy: fieldsNumber(intr, 'fy'),
      cx: fieldsNumber(intr, 'cx'),
      cy: fieldsNumber(intr, 'cy'),
      referenceWidth: fieldsUint(intr, 'referenceWidth'),
      referenceHeight: fieldsUint(intr, 'referenceHeight'),
    },
    cameraToWorld: m as number[],
    conventions: {
      handedness: fieldsString(conv, 'handedness'),
      up: fieldsString(conv, 'up'),
      cameraForward: fieldsString(conv, 'cameraForward'),
      matrixOrder: fieldsString(conv, 'matrixOrder'),
      depthUnit: fieldsString(conv, 'depthUnit'),
      imageOrigin: fieldsString(conv, 'imageOrigin'),
    },
    trackingState: fieldsString(f, 'trackingState'),
    trackingReason: fieldsOptionalString(f, 'trackingReason'),
    sessionId: fieldsOptionalString(f, 'sessionId'),
    // Unknown orientation names are ignored (forward compatible), like unknown keys.
    orientation: isInterfaceOrientation(orientationRaw) ? orientationRaw : undefined,
    displayTransform,
    sections,
  });
}

function checkSectionShape(s: SectionInfo): void {
  const bad = (what: string): never => {
    throw createFrameFormatError('bad-section', `section ${s.name} (${s.format}): ${what}`);
  };
  const bpp = bytesPerPixel(s.format);
  // Dimensions are attacker-controlled on the Wi-Fi path (and in a tampered clip) and reach
  // texture / bitmap allocation in the renderer: bound them here.
  if (s.width > MAX_SECTION_DIMENSION || s.height > MAX_SECTION_DIMENSION) {
    bad(`${s.width}x${s.height} exceeds ${MAX_SECTION_DIMENSION} per side`);
  }
  if (bpp !== null) {
    const empty = s.width === 0 && s.height === 0 && s.length === 0;
    if (!empty && (s.width === 0 || s.height === 0)) bad(`zero dimension ${s.width}x${s.height}`);
    if (s.width * s.height * bpp > s.length) bad('length is smaller than width*height*bytes');
    if (s.rowStride !== s.width * bpp) bad(`rowStride ${s.rowStride} != width*${bpp}`);
    if (s.length !== s.rowStride * s.height) bad(`length ${s.length} != rowStride*height`);
  } else if (s.format === 'jpeg') {
    if (s.rowStride !== 0) bad('jpeg rowStride must be 0');
    if (s.length > 0 && (s.width === 0 || s.height === 0)) {
      bad(`zero dimension ${s.width}x${s.height} with ${s.length} bytes`);
    }
  }
}

/**
 * Decodes a frame payload. Section `data` are views into `payload`. Unknown sections are kept
 * (callers skip what they do not know); unknown metadata keys are ignored.
 */
export function decodeFramePayload(payload: Uint8Array): DecodedFrame {
  if (payload.length < FRAME_HEADER_BYTES)
    throw createFrameFormatError('truncated', 'short frame header');
  for (let i = 0; i < 4; i++) {
    if (payload[i] !== FRAME_MAGIC[i]) throw createFrameFormatError('bad-magic', 'bad frame magic');
  }
  const v = new DataView(payload.buffer, payload.byteOffset, payload.byteLength);
  const version = v.getUint16(4, true);
  if (version !== FORMAT_VERSION) {
    throw createFrameFormatError('unsupported-version', `frame version ${version}`);
  }
  const headerLength = v.getUint16(6, true);
  const metaLength = v.getUint32(8, true);
  if (headerLength < FRAME_HEADER_BYTES)
    throw createFrameFormatError('bad-header', 'headerLength < 16');
  if (metaLength > MAX_META_BYTES) throw createFrameFormatError('bad-meta', 'metadata too large');
  if (headerLength + metaLength > payload.length)
    throw createFrameFormatError('truncated', 'metadata');
  const meta = readMeta(
    parseJson(payload.subarray(headerLength, headerLength + metaLength), 'bad-meta'),
  );
  checkSectionNames(meta.sections.map((s) => s.name));
  const dataStart = align(headerLength + metaLength);
  const dataLength = Math.max(0, payload.length - dataStart);
  const sections = meta.sections.map((s): DecodedSection => {
    checkSectionShape(s);
    if (s.offset + s.length > dataLength) {
      throw createFrameFormatError('truncated', `section ${s.name} extends past the payload`);
    }
    const at = dataStart + s.offset;
    return { ...s, data: payload.subarray(at, at + s.length) };
  });
  return { meta, sections };
}

export function findSection(frame: DecodedFrame, name: string): DecodedSection | undefined {
  return frame.sections.find((s) => s.name === name);
}

/** Float32 view of an f32 section; zero copy when 4-byte aligned in its buffer, else a copy. */
export function sectionAsFloat32(section: DecodedSection): Float32Array {
  if (section.format !== 'f32') {
    throw createFrameFormatError(
      'bad-section',
      `section ${section.name} is ${section.format}, not f32`,
    );
  }
  const d = section.data;
  if (d.byteOffset % 4 === 0) return new Float32Array(d.buffer, d.byteOffset, d.length / 4);
  return new Float32Array(d.slice().buffer);
}
