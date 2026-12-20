/**
 * Timeline files (decision 0028 §1, 0014 Q33): `timelines/<name>.timeline.json` in the sketch
 * folder. `parseTimelineFile` = size limit + JSON + `validateTimeline`; nothing is filled in or
 * reordered, so `serializeTimelineFile(parse(x))` is the same JSON as `x` for every valid file.
 *
 * Canonical text (`serializeTimelineFile`), so the same timeline is always the same bytes and a
 * one-key edit is a one-line diff:
 * - 2-space indent, newline-terminated;
 * - object keys in the fixed order of `KEY_ORDER` (the order of the types in `types.ts`); keys not
 *   listed (custom easing names, a marker `arg`'s own keys) sorted by code unit;
 * - one line each for a curve key, a custom easing key, a marker, `displayRate`, `audio`, `tempo` and a
 *   clip's `easeIn` / `easeOut` (`{"tick": 0, "value": 1, ...}`, `", "` / `": "` separators);
 * - an array of numbers on one line; an empty array `[]`, an empty object `{}`.
 * Pure: no fs.
 */
import { validateTimeline, type TimelineValidation } from './validate';
import { MAX_TIMELINE_FILE_BYTES, type TimelineAsset } from './types';
import { utf8ByteLength } from './utf8';

export { utf8ByteLength };

/** The timelines directory inside the sketch folder. */
export const TIMELINES_DIR = 'timelines';
export const TIMELINE_FILE_SUFFIX = '.timeline.json';
const TIMELINE_NAME_RE = /^[A-Za-z0-9_-]{1,64}$/;

/** Windows device names: `CON.timeline.json` etc. cannot be created there (any extension part). */
const WINDOWS_RESERVED_RE = /^(CON|PRN|AUX|NUL|COM[0-9]|LPT[0-9])$/i;

export function isTimelineName(name: unknown): name is string {
  return typeof name === 'string' && TIMELINE_NAME_RE.test(name) && !WINDOWS_RESERVED_RE.test(name);
}

/** `timelines/<name>.timeline.json` (relative to the sketch folder). Throws on an invalid name. */
export function timelineFileName(name: string): string {
  if (typeof name === 'string' && TIMELINE_NAME_RE.test(name) && WINDOWS_RESERVED_RE.test(name))
    throw new Error(`invalid timeline name: ${name} (a reserved Windows device name)`);
  if (!isTimelineName(name)) throw new Error(`invalid timeline name: ${String(name)}`);
  return `${TIMELINES_DIR}/${name}${TIMELINE_FILE_SUFFIX}`;
}

/**
 * Parse and validate a timeline file's text. `file` (e.g. `timelines/main.timeline.json`) is put
 * in front of every message; each error also carries its JSON path.
 */
export function parseTimelineFile(text: string, file?: string): TimelineValidation {
  const prefix = file === undefined ? '' : `${file}: `;
  const fail = (message: string): TimelineValidation => ({
    ok: false,
    errors: [{ path: '$', message: `${prefix}${message}` }],
  });
  if (text.length > MAX_TIMELINE_FILE_BYTES || utf8ByteLength(text) > MAX_TIMELINE_FILE_BYTES)
    return fail(`larger than ${MAX_TIMELINE_FILE_BYTES / (1024 * 1024)} MB`);
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (e) {
    return fail(`not JSON (${e instanceof Error ? e.message : String(e)})`);
  }
  const r = validateTimeline(raw);
  if (r.ok || prefix === '') return r;
  return { ok: false, errors: r.errors.map((e) => ({ ...e, message: `${prefix}${e.message}` })) };
}

// ---- canonical layout ---------------------------------------------------------------------------

const KEY_LINE = ['interpolation', 'ease', 'tangentMode', 'tangent', 'inTangent', 'outTangent'];

/** Key order per layout role (other keys follow, sorted). */
const KEY_ORDER: Record<string, readonly string[]> = {
  file: [
    'format',
    'version',
    'tickResolution',
    'displayRate',
    'evaluation',
    'duration',
    'easings',
    'audio',
    'tempo',
    'tracks',
  ],
  rate: ['num', 'den'],
  audio: ['file', 'offset', 'volume'],
  tempo: ['bpm', 'beatsPerBar', 'offset'],
  easing: ['keys'],
  easingKey: ['x', 'y', ...KEY_LINE],
  track: ['id', 'kind', 'binding', 'param', 'liveOverride', 'clips', 'markers'],
  clip: [
    'id',
    'start',
    'duration',
    'easeIn',
    'easeOut',
    'preExtrapolation',
    'postExtrapolation',
    'curves',
  ],
  ease: ['ticks', 'ease'],
  curve: ['component', 'property', 'channel', 'keys'],
  key: ['tick', 'value', ...KEY_LINE],
  marker: ['id', 'tick', 'event', 'arg'],
};

/** The role of a child by parent role + key (`*` = every key; arrays pass the role to items). */
const CHILD_ROLE: Record<string, Record<string, string>> = {
  file: {
    displayRate: 'rate',
    audio: 'audio',
    tempo: 'tempo',
    easings: 'easings',
    tracks: 'track',
  },
  easings: { '*': 'easing' },
  easing: { keys: 'easingKey' },
  track: { clips: 'clip', markers: 'marker' },
  clip: { easeIn: 'ease', easeOut: 'ease', curves: 'curve' },
  curve: { keys: 'key' },
};

/** Roles written on one line. */
const ONE_LINE: ReadonlySet<string> = new Set([
  'rate',
  'audio',
  'tempo',
  'ease',
  'key',
  'easingKey',
  'marker',
]);

function orderedKeys(o: Record<string, unknown>, role: string | undefined): string[] {
  const order = (role !== undefined ? KEY_ORDER[role] : undefined) ?? [];
  const rank = (k: string): number => {
    const i = order.indexOf(k);
    return i < 0 ? order.length : i;
  };
  return Object.keys(o)
    .filter((k) => o[k] !== undefined)
    .sort((a, b) => rank(a) - rank(b) || (a < b ? -1 : a > b ? 1 : 0));
}

const childRole = (role: string | undefined, key: string): string | undefined =>
  role === undefined ? undefined : (CHILD_ROLE[role]?.[key] ?? CHILD_ROLE[role]?.['*']);

/** One-line JSON with `", "` / `": "` separators, keys in role order. */
function inlineJson(value: unknown, role: string | undefined): string {
  if (Array.isArray(value)) return `[${value.map((x) => inlineJson(x, role)).join(', ')}]`;
  if (typeof value !== 'object' || value === null) return JSON.stringify(value) ?? 'null';
  const o = value as Record<string, unknown>;
  const parts = orderedKeys(o, role).map(
    (k) => `${JSON.stringify(k)}: ${inlineJson(o[k], childRole(role, k))}`,
  );
  return `{${parts.join(', ')}}`;
}

function layoutJson(value: unknown, role: string | undefined, pad: string): string {
  if (Array.isArray(value)) {
    if (value.length === 0) return '[]';
    if (value.every((x) => typeof x === 'number')) return inlineJson(value, undefined);
    const inner = `${pad}  `;
    return `[\n${value.map((x) => `${inner}${layoutJson(x, role, inner)}`).join(',\n')}\n${pad}]`;
  }
  if (typeof value !== 'object' || value === null) return JSON.stringify(value) ?? 'null';
  if (role !== undefined && ONE_LINE.has(role)) return inlineJson(value, role);
  const o = value as Record<string, unknown>;
  const keys = orderedKeys(o, role);
  if (keys.length === 0) return '{}';
  const inner = `${pad}  `;
  const lines = keys.map(
    (k) => `${inner}${JSON.stringify(k)}: ${layoutJson(o[k], childRole(role, k), inner)}`,
  );
  return `{\n${lines.join(',\n')}\n${pad}}`;
}

/** The canonical file text of a (valid) timeline. */
export function serializeTimelineFile(timeline: TimelineAsset): string {
  return `${layoutJson(timeline, 'file', '')}\n`;
}
