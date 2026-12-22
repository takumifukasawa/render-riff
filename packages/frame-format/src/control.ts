import { canonicalJson } from './canonical-json';
import { decodeFramePayload, type DecodedFrame } from './frame';
import { MessageKind, encodeMessage, type RawMessage } from './message';
import {
  createFields,
  fieldsFail,
  type Fields,
  fieldsArray,
  fieldsBool,
  fieldsHas,
  fieldsNumber,
  fieldsOptionalNumber,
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

// --- F5 iPhone remote control (docs/plans/active/f5-iphone-control.md "どうつなぐか") ---
// `n` is always a normalized value 0..1 (the param's declared range maps to it).

/** Device -> Mac: the remote screen was opened / closed. Re-sent on every connection. */
export interface RemoteOpenMessage {
  kind: 'remoteOpen';
  open: boolean;
}

/** One param a control is bound to, as the device shows it. */
export interface RemoteParamInfo {
  id: string;
  label: string;
  /** float | int | bool | enum | trigger */
  type: string;
  min?: number;
  max?: number;
  /** Enum choices, in order. */
  options?: string[];
  /** Current normalized value. */
  n: number;
  /** The timeline holds this param (`TL` mark). */
  held: boolean;
}

export interface RemoteControl {
  /** fader | xy | toggle | button */
  type: string;
  /** Bound param ids: one, or `[x, y]` for `xy`. */
  params: string[];
  /** Why the control is disabled (unknown id, not bindable). Absent = enabled. */
  disabled?: string;
}

export interface RemotePage {
  name: string;
  controls: RemoteControl[];
}

/**
 * Mac -> device: the whole surface for revision `rev`. When one payload would pass 64 KiB the
 * sender splits it into `parts` messages (whole pages each, `part` 0-based); `params` lists the
 * params those pages use.
 */
export interface RemoteSurfaceMessage {
  kind: 'remoteSurface';
  rev: number;
  part: number;
  parts: number;
  pages: RemotePage[];
  params: RemoteParamInfo[];
  /** Preset names that can be recalled (`action` op `preset.recall`). */
  presets: string[];
}

export interface RemoteValue {
  id: string;
  n: number;
  held: boolean;
}

/** Mac -> device: changed values (10 Hz). `seq` = last `remoteInput.seq` the Mac processed (0 = none). */
export interface RemoteValuesMessage {
  kind: 'remoteValues';
  rev: number;
  seq: number;
  values: RemoteValue[];
}

export interface RemoteWrite {
  id: string;
  n: number;
}

/** `op`: timeline.play | timeline.pause | timeline.stop | timeline.rewind | preset.recall (`name`). */
export interface RemoteAction {
  op: string;
  name?: string;
}

/** Device -> Mac: one batch of input against surface `rev`. `t` = touch time, device-unix-ms. */
export interface RemoteInputMessage {
  kind: 'remoteInput';
  rev: number;
  seq: number;
  t: number;
  /** Latest value per id (coalescable). */
  writes: RemoteWrite[];
  /** Trigger param ids, in order; every press counts. */
  press: string[];
  action?: RemoteAction;
}

export type RemoteMessage =
  RemoteOpenMessage | RemoteSurfaceMessage | RemoteValuesMessage | RemoteInputMessage;

export type ControlMessage =
  | PingMessage
  | PongMessage
  | StartMessage
  | StopMessage
  | ConfigMessage
  | StatusMessage
  | ErrorMessage
  | RemoteMessage;

export type Message =
  | ControlMessage
  | { kind: 'frame'; frame: DecodedFrame }
  | { kind: 'unknown'; rawKind: number; payload: Uint8Array };

/** The JSON object carried by a control message (canonical JSON in the payload). */
function controlBody(m: ControlMessage): unknown {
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
    case 'remoteOpen':
    case 'remoteSurface':
    case 'remoteValues':
    case 'remoteInput': {
      // The body is the message minus `kind`; absent optionals must not reach canonicalJson.
      const body = stripUndefined(m) as Record<string, unknown>;
      delete body.kind;
      return body;
    }
  }
}

function stripUndefined(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(stripUndefined);
  if (typeof v !== 'object' || v === null) return v;
  const out: Record<string, unknown> = {};
  for (const [k, x] of Object.entries(v)) if (x !== undefined) out[k] = stripUndefined(x);
  return out;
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
    case 'remoteOpen':
      return { kind, open: fieldsBool(f, 'open') };
    case 'remoteSurface':
      return {
        kind,
        rev: fieldsUint(f, 'rev'),
        part: fieldsUint(f, 'part'),
        parts: fieldsUint(f, 'parts'),
        pages: objects(f, 'pages', (p) => ({
          name: fieldsString(p, 'name'),
          controls: objects(p, 'controls', (c) =>
            compact({
              type: fieldsString(c, 'type'),
              params: strings(c, 'params'),
              disabled: fieldsOptionalString(c, 'disabled'),
            }),
          ),
        })),
        params: objects(f, 'params', (p) =>
          compact({
            id: fieldsString(p, 'id'),
            label: fieldsString(p, 'label'),
            type: fieldsString(p, 'type'),
            min: fieldsOptionalNumber(p, 'min'),
            max: fieldsOptionalNumber(p, 'max'),
            options: fieldsHas(p, 'options') ? strings(p, 'options') : undefined,
            n: fieldsNumber(p, 'n'),
            held: fieldsBool(p, 'held'),
          }),
        ),
        presets: strings(f, 'presets'),
      };
    case 'remoteValues':
      return {
        kind,
        rev: fieldsUint(f, 'rev'),
        seq: fieldsUint(f, 'seq'),
        values: objects(f, 'values', (v) => ({
          id: fieldsString(v, 'id'),
          n: fieldsNumber(v, 'n'),
          held: fieldsBool(v, 'held'),
        })),
      };
    case 'remoteInput': {
      const a = fieldsHas(f, 'action') ? fieldsObject(f, 'action') : undefined;
      return compact({
        kind,
        rev: fieldsUint(f, 'rev'),
        seq: fieldsUint(f, 'seq'),
        t: fieldsNumber(f, 't'),
        writes: objects(f, 'writes', (w) => ({
          id: fieldsString(w, 'id'),
          n: fieldsNumber(w, 'n'),
        })),
        press: strings(f, 'press'),
        action: a && compact({ op: fieldsString(a, 'op'), name: fieldsOptionalString(a, 'name') }),
      });
    }
  }
}

/** Reads `key` as an array of objects, each through `read` (paths like `pages[2]`). */
function objects<T>(f: Fields, key: string, read: (item: Fields) => T): T[] {
  return fieldsArray(f, key).map((x, i) => read(createFields(x, `${f.path}.${key}[${i}]`, f.code)));
}

function strings(f: Fields, key: string): string[] {
  const xs = fieldsArray(f, key);
  for (const x of xs) if (typeof x !== 'string') fieldsFail(f, key, 'must be an array of strings');
  return xs as string[];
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
