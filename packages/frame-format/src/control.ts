import { canonicalJson } from './canonical-json';
import { decodeFramePayload, type DecodedFrame } from './frame';
import { MessageKind, encodeMessage, type RawMessage } from './message';
import {
  createFields,
  fieldsBool,
  fieldsNumber,
  fieldsObject,
  fieldsOptionalString,
  fieldsString,
  fieldsUint,
  compact,
  parseJson,
} from './validate';

/** Mac -> device. t0: Mac clock, ms. */
export interface PingMessage {
  kind: 'ping';
  t0: number;
}
/** Device -> Mac. Echoes t0; t1 = device receive, t2 = device send (device-unix-ms). */
export interface PongMessage {
  kind: 'pong';
  t0: number;
  t1: number;
  t2: number;
}
export interface StartMessage {
  kind: 'start';
}
export interface StopMessage {
  kind: 'stop';
}

export type DepthEncoding = 'f32' | 'u16mm-zstd';

export interface StreamConfig {
  rgb: { width: number; height: number; /** JPEG quality 0..1 */ quality: number };
  fps: number;
  depthEncoding: string;
  personMask: boolean;
}
/** Mac -> device. */
export interface ConfigMessage {
  kind: 'config';
  config: StreamConfig;
}

export interface StreamStatus {
  /** idle | streaming | error */
  state: string;
  fps: number;
  framesSent: number;
  framesDropped: number;
  personMaskSupported: boolean;
  /** ProcessInfo.ThermalState name (nominal, fair, serious, critical). */
  thermalState?: string;
  /** usb | wifi */
  link?: string;
}
/** Device -> Mac. */
export interface StatusMessage {
  kind: 'status';
  status: StreamStatus;
}
export interface ErrorMessage {
  kind: 'error';
  code: string;
  message: string;
}

export type ControlMessage =
  | PingMessage
  | PongMessage
  | StartMessage
  | StopMessage
  | ConfigMessage
  | StatusMessage
  | ErrorMessage;

export type Message =
  | ControlMessage
  | { kind: 'frame'; frame: DecodedFrame }
  | { kind: 'unknown'; rawKind: number; payload: Uint8Array };

/** The JSON object carried by a control message (canonical JSON in the payload). */
function controlBody(m: ControlMessage): object {
  switch (m.kind) {
    case 'ping':
      return { t0: m.t0 };
    case 'pong':
      return { t0: m.t0, t1: m.t1, t2: m.t2 };
    case 'start':
    case 'stop':
      return {};
    case 'config':
      return m.config;
    case 'status':
      return m.status;
    case 'error':
      return { code: m.code, message: m.message };
  }
}

export function encodeControlPayload(m: ControlMessage): Uint8Array {
  return new TextEncoder().encode(canonicalJson(controlBody(m)));
}

export function encodeControlMessage(m: ControlMessage): Uint8Array {
  return encodeMessage(MessageKind[m.kind], encodeControlPayload(m));
}

function readControl(kind: ControlMessage['kind'], payload: Uint8Array): ControlMessage {
  const f = createFields(parseJson(payload, 'bad-control'), kind, 'bad-control');
  switch (kind) {
    case 'ping':
      return { kind, t0: fieldsNumber(f, 't0') };
    case 'pong':
      return {
        kind,
        t0: fieldsNumber(f, 't0'),
        t1: fieldsNumber(f, 't1'),
        t2: fieldsNumber(f, 't2'),
      };
    case 'start':
    case 'stop':
      return { kind };
    case 'config': {
      const rgb = fieldsObject(f, 'rgb');
      return {
        kind,
        config: {
          rgb: {
            width: fieldsUint(rgb, 'width'),
            height: fieldsUint(rgb, 'height'),
            quality: fieldsNumber(rgb, 'quality'),
          },
          fps: fieldsNumber(f, 'fps'),
          depthEncoding: fieldsString(f, 'depthEncoding'),
          personMask: fieldsBool(f, 'personMask'),
        },
      };
    }
    case 'status':
      return {
        kind,
        status: compact({
          state: fieldsString(f, 'state'),
          fps: fieldsNumber(f, 'fps'),
          framesSent: fieldsUint(f, 'framesSent'),
          framesDropped: fieldsUint(f, 'framesDropped'),
          personMaskSupported: fieldsBool(f, 'personMaskSupported'),
          thermalState: fieldsOptionalString(f, 'thermalState'),
          link: fieldsOptionalString(f, 'link'),
        }),
      };
    case 'error':
      return { kind, code: fieldsString(f, 'code'), message: fieldsString(f, 'message') };
  }
}

const KIND_NAMES = new Map<number, keyof typeof MessageKind>(
  (Object.entries(MessageKind) as [keyof typeof MessageKind, number][]).map(([k, v]) => [v, k]),
);

/** Typed view of a raw message. Unknown kinds come back as `{ kind: 'unknown' }`. */
export function decodeMessage(raw: RawMessage): Message {
  const name = KIND_NAMES.get(raw.kind);
  if (name === undefined) return { kind: 'unknown', rawKind: raw.kind, payload: raw.payload };
  if (name === 'frame') return { kind: 'frame', frame: decodeFramePayload(raw.payload) };
  return readControl(name, raw.payload);
}
