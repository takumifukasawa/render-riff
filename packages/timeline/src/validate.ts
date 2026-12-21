/**
 * Timeline validation (decision 0028 §1-3, §10, §13). Checks the whole shape of an untrusted
 * value and returns it unchanged when valid, else every problem found (up to `MAX_ERRORS`), each
 * with the JSON path it is about (`$.tracks[2].clips[0].curves[1].keys[3].tick`). Strict: unknown
 * keys and unknown kinds are errors (readable files written by people and AI, X2), so a typo never
 * silently does nothing. Pure, no DOM.
 */
import { isId, isJson, isPlainObject, MAX_SCENE_NAME_LEN } from '@render-riff/scene';
import { isTick, INT32_MAX, ticksPerFrame } from './ticks';
import {
  CUSTOM_EASING_PREFIX,
  MAX_CURVE_KEYS,
  MAX_MARKER_ARG_BYTES,
  MAX_TEMPO_BPM,
  MIN_TEMPO_BPM,
  MAX_BEATS_PER_BAR,
  DEFAULT_BEATS_PER_BAR,
  MAX_TIMELINE_TRACKS,
  NAMED_EASINGS,
  TIMELINE_FILE_FORMAT,
  TIMELINE_FILE_VERSION,
  TRACK_KINDS,
  type TimelineAsset,
} from './types';
import { utf8ByteLength } from './utf8';

export type TimelineError = { path: string; message: string };
export type TimelineValidation =
  { ok: true; timeline: TimelineAsset } | { ok: false; errors: TimelineError[] };

/** At most this many errors are reported (a broken 100 000-key curve stays readable). */
export const MAX_ERRORS = 100;

type Obj = Record<string, unknown>;
type Cx = { errors: TimelineError[]; ids: Set<string>; easings: ReadonlySet<string> };

const IDENT_RE = /^[A-Za-z_$][\w$]*$/;
/** The custom easing name rule; `easing-edit.ts` quotes it in refusals. */
export const EASING_NAME_RE = /^[A-Za-z0-9_-]{1,64}$/;
const DIGITS_RE = /^\d+$/;

const at = (path: string, key: string): string =>
  IDENT_RE.test(key) ? `${path}.${key}` : `${path}[${JSON.stringify(key)}]`;
const idx = (path: string, i: number): string => `${path}[${i}]`;

function fail(cx: Cx, path: string, message: string): void {
  if (cx.errors.length < MAX_ERRORS) cx.errors.push({ path, message });
}

function onlyKeys(cx: Cx, o: Obj, path: string, allowed: readonly string[]): void {
  for (const k of Object.keys(o))
    if (!allowed.includes(k)) fail(cx, at(path, k), `unknown key (allowed: ${allowed.join(', ')})`);
}

const oneOf = (v: unknown, list: readonly string[]): boolean =>
  typeof v === 'string' && list.includes(v);

const isFiniteNumber = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/** An integer tick in int32: true, or records why not. */
function checkTick(cx: Cx, v: unknown, path: string, name: string): v is number {
  if (isTick(v)) return true;
  if (typeof v === 'number' && Number.isInteger(v))
    fail(cx, path, `${name} ${v} is outside int32 (ticks are int32)`);
  else fail(cx, path, `${name} must be an integer tick`);
  return false;
}

function checkId(cx: Cx, o: Obj, path: string): void {
  const id = o['id'];
  if (!isId(id)) {
    fail(cx, at(path, 'id'), 'id must be a non-empty string of at most 128 characters');
    return;
  }
  if (cx.ids.has(id)) fail(cx, at(path, 'id'), `duplicate id "${id}" (ids are unique in a file)`);
  cx.ids.add(id);
}

function checkEntityName(cx: Cx, v: unknown, path: string, what: string): void {
  if (typeof v !== 'string' || v.length === 0 || v.length > MAX_SCENE_NAME_LEN)
    fail(cx, path, `${what} must be an entity name (a non-empty string)`);
}

// ---- easing -------------------------------------------------------------------------------------

function checkEaseRef(cx: Cx, v: unknown, path: string, allowCustom: boolean): void {
  if (typeof v !== 'string') {
    fail(cx, path, 'ease must be an easing name');
    return;
  }
  if (v.startsWith(CUSTOM_EASING_PREFIX)) {
    const name = v.slice(CUSTOM_EASING_PREFIX.length);
    if (!allowCustom) fail(cx, path, 'must be a named easing (no custom: inside a custom easing)');
    else if (!cx.easings.has(name)) fail(cx, path, `no custom easing "${name}" in easings`);
    return;
  }
  if (!oneOf(v, NAMED_EASINGS))
    fail(
      cx,
      path,
      `unknown easing "${v}" (linear, <sine|quad|cubic|quart|quint|expo|circ><In|Out|InOut>, custom:<name>)`,
    );
}

const TANGENT_FIELDS = ['tangent', 'inTangent', 'outTangent'] as const;
const INTERPOLATIONS = ['constant', 'linear', 'cubic', 'ease'] as const;
const TANGENT_MODES = ['auto', 'user', 'break'] as const;

/** Interpolation, ease and tangent fields of a curve key or an easing key. */
function checkKeyMode(
  cx: Cx,
  k: Obj,
  path: string,
  isNumber: boolean,
  allowCustomEase: boolean,
): void {
  const interp = k['interpolation'];
  if (!oneOf(interp, INTERPOLATIONS))
    fail(cx, at(path, 'interpolation'), 'interpolation must be constant, linear, cubic or ease');
  else if (!isNumber && interp !== 'constant')
    fail(cx, at(path, 'interpolation'), 'non-number values allow interpolation constant only');
  if (interp === 'ease') {
    if (!('ease' in k)) fail(cx, at(path, 'ease'), 'ease is required with interpolation ease');
    else checkEaseRef(cx, k['ease'], at(path, 'ease'), allowCustomEase);
  } else if ('ease' in k) {
    fail(cx, at(path, 'ease'), 'ease only with interpolation ease');
  }

  if (!isNumber) {
    for (const f of ['tangentMode', ...TANGENT_FIELDS])
      if (f in k) fail(cx, at(path, f), 'tangents only on number values');
    return;
  }
  if ('tangentMode' in k && !oneOf(k['tangentMode'], TANGENT_MODES)) {
    fail(cx, at(path, 'tangentMode'), 'tangentMode must be auto, user or break');
    return;
  }
  const mode = (k['tangentMode'] as string | undefined) ?? 'auto';
  for (const f of TANGENT_FIELDS) {
    if (!(f in k)) continue;
    const p = at(path, f);
    if (!isFiniteNumber(k[f])) fail(cx, p, `${f} must be a finite number`);
    else if (mode === 'auto')
      fail(cx, p, 'auto keys store no tangents (set tangentMode user or break)');
    else if (mode === 'user' && f !== 'tangent') fail(cx, p, `${f} only with tangentMode break`);
    else if (mode === 'break' && f === 'tangent') fail(cx, p, 'tangent only with tangentMode user');
  }
  if (mode === 'user' && !('tangent' in k))
    fail(cx, at(path, 'tangent'), 'tangentMode user needs tangent');
}

const EASING_KEY_KEYS = ['x', 'y', 'interpolation', 'ease', 'tangentMode', ...TANGENT_FIELDS];

function checkCustomEasing(cx: Cx, e: unknown, path: string): void {
  if (!isPlainObject(e)) {
    fail(cx, path, 'a custom easing must be an object {keys: [...]}');
    return;
  }
  onlyKeys(cx, e, path, ['keys']);
  const keys = e['keys'];
  const kp = at(path, 'keys');
  if (!Array.isArray(keys) || keys.length < 2 || keys.length > MAX_CURVE_KEYS) {
    fail(cx, kp, `keys must be an array of 2..${MAX_CURVE_KEYS} keys`);
    return;
  }
  let prevX = Number.NEGATIVE_INFINITY;
  keys.forEach((k, i) => {
    const p = idx(kp, i);
    if (!isPlainObject(k)) {
      fail(cx, p, 'a key must be an object');
      return;
    }
    onlyKeys(cx, k, p, EASING_KEY_KEYS);
    const { x, y } = k;
    if (!isFiniteNumber(x)) fail(cx, at(p, 'x'), 'x must be a finite number');
    else {
      if (x <= prevX) fail(cx, at(p, 'x'), `x must be strictly increasing (previous ${prevX})`);
      prevX = x;
    }
    if (!isFiniteNumber(y)) fail(cx, at(p, 'y'), 'y must be a finite number');
    checkKeyMode(cx, k, p, true, false);
    if (i === 0 && (x !== 0 || y !== 0)) fail(cx, p, 'the first key must be (0, 0)');
    if (i === keys.length - 1 && (x !== 1 || y !== 1)) fail(cx, p, 'the last key must be (1, 1)');
  });
}

// ---- curves -------------------------------------------------------------------------------------

type ValueType = 'number' | 'string' | 'boolean' | 'binding';

function valueType(cx: Cx, v: unknown, path: string): ValueType | undefined {
  if (typeof v === 'number') {
    if (Number.isFinite(v)) return 'number';
    fail(cx, path, 'value must be finite');
    return undefined;
  }
  if (typeof v === 'string') return 'string';
  if (typeof v === 'boolean') return 'boolean';
  if (isPlainObject(v) && Object.keys(v).length === 1 && 'binding' in v) {
    const b = v['binding'];
    if (typeof b === 'string' && b.length > 0 && b.length <= MAX_SCENE_NAME_LEN) return 'binding';
    fail(cx, path, 'binding must be a non-empty entity name');
    return undefined;
  }
  fail(cx, path, 'value must be a finite number, a string, a boolean or {binding: <name>}');
  return undefined;
}

const CURVE_KEY_KEYS = ['tick', 'value', 'interpolation', 'ease', 'tangentMode', ...TANGENT_FIELDS];

function checkCurveKeys(cx: Cx, keys: unknown, path: string): void {
  // 0 keys is valid (UX4, 0029 / 0033 amendment): an emptied channel stays as an empty row
  if (!Array.isArray(keys)) {
    fail(cx, path, 'keys must be an array');
    return;
  }
  if (keys.length > MAX_CURVE_KEYS) {
    fail(cx, path, `at most ${MAX_CURVE_KEYS} keys per curve (has ${keys.length})`);
    return;
  }
  let prevTick: number | undefined;
  let firstType: ValueType | undefined;
  keys.forEach((k, i) => {
    const p = idx(path, i);
    if (!isPlainObject(k)) {
      fail(cx, p, 'a key must be an object');
      return;
    }
    onlyKeys(cx, k, p, CURVE_KEY_KEYS);
    const tick = k['tick'];
    if (checkTick(cx, tick, at(p, 'tick'), 'tick')) {
      if (prevTick !== undefined && tick <= prevTick)
        fail(cx, at(p, 'tick'), `key ticks must be strictly increasing (previous ${prevTick})`);
      prevTick = tick;
    }
    const type = valueType(cx, k['value'], at(p, 'value'));
    if (type !== undefined) {
      if (firstType === undefined) firstType = type;
      else if (type !== firstType)
        fail(
          cx,
          at(p, 'value'),
          `value type ${type} differs from the curve's first key (${firstType})`,
        );
    }
    checkKeyMode(cx, k, p, (type ?? firstType) === 'number', true);
  });
}

const TRANSFORM_PROPERTIES = ['transform.t', 'transform.r', 'transform.s'] as const;

function checkChannel(cx: Cx, c: Obj, path: string, max?: number): void {
  if (!('channel' in c)) {
    if (max !== undefined) fail(cx, at(path, 'channel'), `channel is required (0..${max})`);
    return;
  }
  const v = c['channel'];
  if (typeof v !== 'number' || !Number.isInteger(v) || v < 0 || (max !== undefined && v > max))
    fail(
      cx,
      at(path, 'channel'),
      max !== undefined ? `channel must be 0..${max}` : 'channel must be an integer >= 0',
    );
}

function isComponentAddress(v: unknown): boolean {
  if (typeof v !== 'string') return false;
  const hash = v.lastIndexOf('#');
  const type = hash < 0 ? v : v.slice(0, hash);
  return isId(type) && !type.includes('#') && (hash < 0 || DIGITS_RE.test(v.slice(hash + 1)));
}

const isPropPath = (v: unknown): boolean =>
  typeof v === 'string' && v.split('.').every((s) => isId(s) && !s.includes('#'));

function checkPropertyCurve(cx: Cx, c: Obj, path: string): void {
  if ('component' in c) {
    onlyKeys(cx, c, path, ['component', 'property', 'channel', 'keys']);
    if (!isComponentAddress(c['component']))
      fail(cx, at(path, 'component'), 'component must be <type id>[#n]');
    if (!isPropPath(c['property']))
      fail(cx, at(path, 'property'), 'property must be <prop>[.<key>...]');
    checkChannel(cx, c, path);
  } else {
    onlyKeys(cx, c, path, ['property', 'channel', 'keys']);
    if (!oneOf(c['property'], TRANSFORM_PROPERTIES))
      fail(
        cx,
        at(path, 'property'),
        'property must be transform.t, transform.r or transform.s (or name a component)',
      );
    checkChannel(cx, c, path, 2);
  }
  checkCurveKeys(cx, c['keys'], at(path, 'keys'));
}

function checkParamCurve(cx: Cx, c: Obj, path: string): void {
  onlyKeys(cx, c, path, ['channel', 'keys']);
  checkChannel(cx, c, path);
  checkCurveKeys(cx, c['keys'], at(path, 'keys'));
}

// ---- clips --------------------------------------------------------------------------------------

const EXTRAPOLATIONS = ['hold', 'none'] as const;
const CLIP_BASE_KEYS = ['id', 'start', 'duration', 'preExtrapolation', 'postExtrapolation'];
const CURVE_CLIP_KEYS = [...CLIP_BASE_KEYS, 'easeIn', 'easeOut', 'speed', 'loop', 'curves'];

/** The ease's ticks when valid and > 0, else 0. */
function checkClipEase(cx: Cx, e: unknown, path: string): number {
  if (e === undefined) return 0;
  if (!isPlainObject(e)) {
    fail(cx, path, 'must be {ticks, ease?}');
    return 0;
  }
  onlyKeys(cx, e, path, ['ticks', 'ease']);
  if ('ease' in e) checkEaseRef(cx, e['ease'], at(path, 'ease'), true);
  const t = e['ticks'];
  if (!checkTick(cx, t, at(path, 'ticks'), 'ticks')) return 0;
  if (t < 0) {
    fail(cx, at(path, 'ticks'), 'ticks must be >= 0');
    return 0;
  }
  return t;
}

/** Clip speed (LS1): 0.01..100 with at most 3 decimals (`speed·1000` an integer). */
function checkClipSpeed(cx: Cx, v: unknown, path: string): void {
  if (v === undefined) return;
  const milli = isFiniteNumber(v) ? Math.round(v * 1000) : NaN;
  if (!(milli >= 10 && milli <= 100_000 && Math.abs((v as number) * 1000 - milli) < 1e-6))
    fail(cx, path, 'speed must be a number in 0.01..100 with at most 3 decimals');
}

/** Clip loop (LS1): `{ticks}` with ticks an int tick > 0 (cycle length in clip-local ticks). */
function checkClipLoop(cx: Cx, v: unknown, path: string): void {
  if (v === undefined) return;
  if (!isPlainObject(v)) {
    fail(cx, path, 'loop must be {ticks}');
    return;
  }
  onlyKeys(cx, v, path, ['ticks']);
  const t = v['ticks'];
  if (checkTick(cx, t, at(path, 'ticks'), 'ticks') && t <= 0)
    fail(cx, at(path, 'ticks'), 'ticks must be > 0');
}

type ClipKind = 'property' | 'param' | 'activation';

/** The clip's [start, end) when its range is valid. */
function checkClip(cx: Cx, c: Obj, path: string, kind: ClipKind): [number, number] | undefined {
  onlyKeys(cx, c, path, kind === 'activation' ? CLIP_BASE_KEYS : CURVE_CLIP_KEYS);
  checkId(cx, c, path);
  for (const f of ['preExtrapolation', 'postExtrapolation'])
    if (f in c && !oneOf(c[f], EXTRAPOLATIONS)) fail(cx, at(path, f), `${f} must be hold or none`);

  let range: [number, number] | undefined;
  const { start, duration } = c;
  const startOk = checkTick(cx, start, at(path, 'start'), 'start');
  if (startOk && start < 0) fail(cx, at(path, 'start'), 'start must be >= 0');
  const durOk = checkTick(cx, duration, at(path, 'duration'), 'duration');
  if (durOk && duration <= 0) fail(cx, at(path, 'duration'), 'duration must be > 0');
  if (startOk && durOk && start >= 0 && duration > 0) {
    if (start + duration > INT32_MAX)
      fail(cx, at(path, 'duration'), 'the clip end (start + duration) is outside int32');
    else range = [start, start + duration];
  }

  if (kind === 'activation') return range;
  const easeIn = checkClipEase(cx, c['easeIn'], at(path, 'easeIn'));
  const easeOut = checkClipEase(cx, c['easeOut'], at(path, 'easeOut'));
  checkClipSpeed(cx, c['speed'], at(path, 'speed'));
  checkClipLoop(cx, c['loop'], at(path, 'loop'));
  // The effective default is `none` on a param track, `hold` on a property track (0028 §7).
  const defaultExtrapolation = kind === 'param' ? 'none' : 'hold';
  if (easeIn > 0 && (c['preExtrapolation'] ?? defaultExtrapolation) !== 'none')
    fail(
      cx,
      at(path, 'preExtrapolation'),
      'must be none when the clip eases in (easeIn.ticks > 0)',
    );
  if (easeOut > 0 && (c['postExtrapolation'] ?? defaultExtrapolation) !== 'none')
    fail(
      cx,
      at(path, 'postExtrapolation'),
      'must be none when the clip eases out (easeOut.ticks > 0)',
    );
  if (durOk && easeIn + easeOut > duration)
    fail(
      cx,
      path,
      `easeIn.ticks + easeOut.ticks (${easeIn + easeOut}) exceeds the duration (${duration})`,
    );

  const curves = c['curves'];
  const cp = at(path, 'curves');
  if (!Array.isArray(curves)) {
    fail(cx, cp, 'curves must be an array');
    return range;
  }
  curves.forEach((cv, i) => {
    const p = idx(cp, i);
    if (!isPlainObject(cv)) fail(cx, p, 'a curve must be an object');
    else if (kind === 'property') checkPropertyCurve(cx, cv, p);
    else checkParamCurve(cx, cv, p);
  });
  return range;
}

function checkClips(cx: Cx, clips: unknown, path: string, kind: ClipKind): void {
  if (!Array.isArray(clips)) {
    fail(cx, path, 'clips must be an array');
    return;
  }
  let prev: [number, number] | undefined;
  clips.forEach((c, i) => {
    const p = idx(path, i);
    if (!isPlainObject(c)) {
      fail(cx, p, 'a clip must be an object');
      return;
    }
    const range = checkClip(cx, c, p, kind);
    if (!range) return;
    if (prev && range[0] < prev[0])
      fail(cx, p, `clips must be in start order (starts at ${range[0]}, previous at ${prev[0]})`);
    else if (prev && range[0] < prev[1])
      fail(
        cx,
        p,
        `overlaps the previous clip (starts at ${range[0]}, previous ends at ${prev[1]})`,
      );
    prev = range;
  });
}

// ---- markers ------------------------------------------------------------------------------------

function checkMarkers(cx: Cx, markers: unknown, path: string): void {
  if (!Array.isArray(markers)) {
    fail(cx, path, 'markers must be an array');
    return;
  }
  let prevTick: number | undefined;
  markers.forEach((m, i) => {
    const p = idx(path, i);
    if (!isPlainObject(m)) {
      fail(cx, p, 'a marker must be an object');
      return;
    }
    onlyKeys(cx, m, p, ['id', 'tick', 'event', 'arg']);
    checkId(cx, m, p);
    const tick = m['tick'];
    if (checkTick(cx, tick, at(p, 'tick'), 'tick')) {
      if (tick < 0) fail(cx, at(p, 'tick'), 'tick must be >= 0');
      else if (prevTick !== undefined && tick < prevTick)
        fail(cx, at(p, 'tick'), `markers must be in tick order (previous ${prevTick})`);
      else prevTick = tick;
    }
    if (!isId(m['event'])) fail(cx, at(p, 'event'), 'event must be a non-empty function name');
    if ('arg' in m) {
      const arg = m['arg'];
      if (!isJson(arg)) fail(cx, at(p, 'arg'), 'arg must be plain JSON');
      else {
        const bytes = utf8ByteLength(JSON.stringify(arg));
        if (bytes > MAX_MARKER_ARG_BYTES)
          fail(cx, at(p, 'arg'), `arg is ${bytes} bytes of JSON (at most ${MAX_MARKER_ARG_BYTES})`);
      }
    }
  });
}

// ---- tracks -------------------------------------------------------------------------------------

const TRACK_KEYS: Record<string, readonly string[]> = {
  property: ['id', 'kind', 'binding', 'clips'],
  param: ['id', 'kind', 'param', 'liveOverride', 'clips'],
  activation: ['id', 'kind', 'binding', 'clips'],
  event: ['id', 'kind', 'binding', 'markers'],
};

function checkTrack(cx: Cx, t: unknown, path: string): void {
  if (!isPlainObject(t)) {
    fail(cx, path, 'a track must be an object');
    return;
  }
  const kind = t['kind'];
  if (!oneOf(kind, TRACK_KINDS)) {
    fail(
      cx,
      at(path, 'kind'),
      `unknown track kind ${JSON.stringify(kind)} (${TRACK_KINDS.join(', ')})`,
    );
    checkId(cx, t, path);
    return;
  }
  onlyKeys(cx, t, path, TRACK_KEYS[kind as string]!);
  checkId(cx, t, path);
  if (kind === 'param') {
    if (!isId(t['param'])) fail(cx, at(path, 'param'), 'param must be a global param id');
    if ('liveOverride' in t && typeof t['liveOverride'] !== 'boolean')
      fail(cx, at(path, 'liveOverride'), 'liveOverride must be a boolean');
    checkClips(cx, t['clips'], at(path, 'clips'), 'param');
    return;
  }
  checkEntityName(cx, t['binding'], at(path, 'binding'), 'binding');
  if (kind === 'event') checkMarkers(cx, t['markers'], at(path, 'markers'));
  else checkClips(cx, t['clips'], at(path, 'clips'), kind as ClipKind);
}

// ---- the asset ----------------------------------------------------------------------------------

const TOP_KEYS = [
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
];

function isAudioPath(v: unknown): boolean {
  if (typeof v !== 'string' || !v.startsWith('audio/') || v.includes('\\')) return false;
  return v
    .split('/')
    .slice(1)
    .every((s) => s.length > 0 && s !== '.' && s !== '..');
}

/** `tempo` (0037 §1): `{bpm, beatsPerBar?, offset?}`. */
function checkTempo(cx: Cx, t: unknown): void {
  if (!isPlainObject(t)) {
    fail(cx, '$.tempo', 'tempo must be {bpm, beatsPerBar?, offset?}');
    return;
  }
  onlyKeys(cx, t, '$.tempo', ['bpm', 'beatsPerBar', 'offset']);
  const bpm = t['bpm'];
  if (!isFiniteNumber(bpm) || bpm < MIN_TEMPO_BPM || bpm > MAX_TEMPO_BPM)
    fail(cx, '$.tempo.bpm', `bpm must be a number in ${MIN_TEMPO_BPM}..${MAX_TEMPO_BPM}`);
  if ('beatsPerBar' in t) {
    const b = t['beatsPerBar'];
    if (!Number.isInteger(b) || (b as number) < 1 || (b as number) > MAX_BEATS_PER_BAR)
      fail(
        cx,
        '$.tempo.beatsPerBar',
        `beatsPerBar must be an integer in 1..${MAX_BEATS_PER_BAR} (default ${DEFAULT_BEATS_PER_BAR})`,
      );
  }
  if ('offset' in t) checkTick(cx, t['offset'], '$.tempo.offset', 'offset');
}

function checkTimeModel(cx: Cx, raw: Obj): void {
  const res = raw['tickResolution'];
  const resOk = isTick(res) && res > 0;
  if (!resOk)
    fail(
      cx,
      '$.tickResolution',
      'tickResolution must be a positive integer (ticks per second, int32)',
    );
  const rate = raw['displayRate'];
  let rateOk = false;
  if (!isPlainObject(rate)) fail(cx, '$.displayRate', 'displayRate must be {num, den}');
  else {
    onlyKeys(cx, rate, '$.displayRate', ['num', 'den']);
    rateOk = true;
    for (const f of ['num', 'den']) {
      const v = rate[f];
      if (!isTick(v) || v <= 0) {
        fail(cx, `$.displayRate.${f}`, `${f} must be a positive integer`);
        rateOk = false;
      }
    }
  }
  if (resOk && rateOk) {
    const r = rate as { num: number; den: number };
    if (ticksPerFrame(res, r) === undefined)
      fail(
        cx,
        '$.displayRate',
        `ticksPerFrame = tickResolution × den / num = ${(res * r.den) / r.num} must be a positive int32 integer`,
      );
  }
  if (!oneOf(raw['evaluation'], ['subFrame', 'frameLocked']))
    fail(cx, '$.evaluation', 'evaluation must be subFrame or frameLocked');
  const d = raw['duration'];
  if (checkTick(cx, d, '$.duration', 'duration') && d <= 0)
    fail(cx, '$.duration', 'duration must be > 0');
}

/**
 * Validate an untrusted timeline value (parsed file, IPC payload). Returns the input itself when
 * valid; else the problems, each with its JSON path.
 */
export function validateTimeline(raw: unknown): TimelineValidation {
  return validateWith(raw, null);
}

// ---- incremental check (drag moves) -------------------------------------------------------------

/**
 * Documents that passed a check. Documents are immutable (doc-ops), so a document that passed
 * stays valid: `validateTimelineEdit` trusts the tracks of one.
 */
const validDocs = new WeakSet<object>();
/** The track objects of a valid document. */
const trackSets = new WeakMap<object, ReadonlySet<unknown>>();
/** The ids of a valid track in file order, with their paths relative to the track. */
const trackIds = new WeakMap<object, readonly (readonly [string, string])[]>();

function idsOf(track: Obj): readonly (readonly [string, string])[] {
  let ids = trackIds.get(track);
  if (ids) return ids;
  const list: [string, string][] = [['.id', track['id'] as string]];
  for (const f of ['clips', 'markers']) {
    const items = track[f];
    if (Array.isArray(items))
      items.forEach((c: Obj, i) => list.push([`.${f}[${i}].id`, c['id'] as string]));
  }
  ids = list;
  trackIds.set(track, ids);
  return ids;
}

/**
 * A track known valid (it is in a valid previous document with the same easings): its own rules
 * hold, so only the file-wide id uniqueness is re-checked, in the same order as `checkTrack`.
 */
function replayTrackIds(cx: Cx, t: Obj, path: string): void {
  for (const [rel, id] of idsOf(t)) {
    if (cx.ids.has(id)) fail(cx, path + rel, `duplicate id "${id}" (ids are unique in a file)`);
    cx.ids.add(id);
  }
}

/**
 * Validate `next`, an edit of `prev` (a drag move), with the same verdict and problems as
 * `validateTimeline(next)` but without re-walking the tracks `next` shares with `prev` (`===`):
 * those are re-checked only for file-wide id uniqueness. Everything document-wide (top-level
 * fields, time model, audio, easings, the track limit, ids across tracks / clips / markers) and
 * every changed or added track is checked fully. Falls back to the full check when `prev` is not
 * valid or the set of easing names changed (custom easing references of every track depend on the
 * names only, `checkEaseRef`). EE4: an edit of easing key data with the same names re-checks only
 * the easings that are new objects (the doc ops share every untouched subtree).
 */
export function validateTimelineEdit(prev: unknown, next: unknown): TimelineValidation {
  if (!isPlainObject(prev) || !isPlainObject(next)) return validateWith(next, null);
  const pe = prev['easings'];
  const ne = next['easings'];
  if (pe !== ne && !sameEasingNames(pe, ne)) return validateWith(next, null);
  if (!validDocs.has(prev) && !validateWith(prev, null).ok) return validateWith(next, null);
  let known = trackSets.get(prev);
  if (!known) {
    known = new Set(prev['tracks'] as unknown[]);
    trackSets.set(prev, known);
  }
  return validateWith(next, known, pe as Obj | undefined);
}

/** Both easings are objects with the same own keys (a valid `prev`'s names are all good names). */
function sameEasingNames(a: unknown, b: unknown): boolean {
  if (!isPlainObject(a) || !isPlainObject(b)) return false;
  const ka = Object.keys(a);
  if (ka.length !== Object.keys(b).length) return false;
  for (const k of ka) if (!Object.hasOwn(b, k)) return false;
  return true;
}

/**
 * `known`: tracks of a valid previous document with the same easing names (trusted except for
 * file-wide id uniqueness); `knownEasings`: that document's easings (an easing that is the same
 * object is valid and is not re-checked).
 */
function validateWith(
  raw: unknown,
  known: ReadonlySet<unknown> | null,
  knownEasings?: Obj,
): TimelineValidation {
  const cx: Cx = { errors: [], ids: new Set(), easings: new Set() };
  if (!isPlainObject(raw)) {
    fail(cx, '$', 'not a timeline (expected an object)');
    return { ok: false, errors: cx.errors };
  }
  if (raw['format'] !== TIMELINE_FILE_FORMAT) {
    fail(cx, '$.format', `not a timeline file (format must be ${TIMELINE_FILE_FORMAT})`);
    return { ok: false, errors: cx.errors };
  }
  const v = raw['version'];
  if (v !== TIMELINE_FILE_VERSION) {
    fail(
      cx,
      '$.version',
      typeof v === 'number' && v > TIMELINE_FILE_VERSION
        ? `newer file version ${v} (this build reads ${TIMELINE_FILE_VERSION})`
        : `unknown file version ${JSON.stringify(v)}`,
    );
    return { ok: false, errors: cx.errors };
  }
  onlyKeys(cx, raw, '$', TOP_KEYS);
  checkTimeModel(cx, raw);

  if ('audio' in raw) {
    const a = raw['audio'];
    if (!isPlainObject(a)) fail(cx, '$.audio', 'audio must be {file, offset?, volume?}');
    else {
      onlyKeys(cx, a, '$.audio', ['file', 'offset', 'volume']);
      if (!isAudioPath(a['file']))
        fail(cx, '$.audio.file', 'file must be a path under audio/ (e.g. audio/track.wav)');
      if ('offset' in a) checkTick(cx, a['offset'], '$.audio.offset', 'offset');
      if ('volume' in a) {
        const v = a['volume'];
        if (!isFiniteNumber(v) || v < 0 || v > 1)
          fail(cx, '$.audio.volume', 'volume must be a number in 0..1 (default 1)');
      }
    }
  }

  if ('tempo' in raw) checkTempo(cx, raw['tempo']);

  if ('easings' in raw) {
    const e = raw['easings'];
    if (!isPlainObject(e)) fail(cx, '$.easings', 'easings must be an object {<name>: {keys}}');
    else {
      const names = new Set<string>();
      for (const name of Object.keys(e)) {
        if (!EASING_NAME_RE.test(name) || !isId(name))
          fail(cx, at('$.easings', name), 'easing name must be 1-64 of A-Z a-z 0-9 _ -');
        else names.add(name);
      }
      cx.easings = names;
      for (const name of Object.keys(e))
        if (!(knownEasings && Object.hasOwn(knownEasings, name) && knownEasings[name] === e[name]))
          checkCustomEasing(cx, e[name], at('$.easings', name));
    }
  }

  const tracks = raw['tracks'];
  if (!Array.isArray(tracks)) fail(cx, '$.tracks', 'tracks must be an array');
  else if (tracks.length > MAX_TIMELINE_TRACKS)
    fail(cx, '$.tracks', `at most ${MAX_TIMELINE_TRACKS} tracks per file (has ${tracks.length})`);
  else
    tracks.forEach((t, i) => {
      if (known?.has(t)) replayTrackIds(cx, t as Obj, idx('$.tracks', i));
      else checkTrack(cx, t, idx('$.tracks', i));
    });

  if (cx.errors.length > 0) return { ok: false, errors: cx.errors };
  validDocs.add(raw);
  return { ok: true, timeline: raw as unknown as TimelineAsset };
}
