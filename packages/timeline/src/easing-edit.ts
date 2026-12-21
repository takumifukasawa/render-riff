/**
 * Pure edit ops of the file's custom easings (draft `f2-w2-draft.md` slice EE, row EE1). Every
 * function returns doc ops for `editTimelineDoc` / `applyTimelineOps` (like `curve-edit.ts`) or a
 * refusal `{ok: false, reason, message}`; an ok result never makes a valid timeline invalid.
 *
 * Keys are addressed by index (`['easings', name, 'keys', i]`). Rules (0028 §3, `validate.ts`
 * `checkCustomEasing`): first key `(0, 0)`, last `(1, 1)` (only their interpolation / tangents
 * edit), `x` strictly increasing, `y` free (overshoot allowed, Q-EE4), an `ease` segment uses a
 * named easing only. Tangents are dy/dx and follow `tangentModeOps` with x in place of ticks.
 * Rename / delete rewrite every reference (`custom:<name>` on curve keys' `ease` and clip
 * `easeIn.ease` / `easeOut.ease`) in the same op list (Q-EE3: delete replaces them).
 */
import { RESERVED_IDS } from '@render-riff/scene';
import { bindKeys } from './curve';
import type { TangentAction } from './curve-edit';
import type { DocOp, DocPath } from './doc-ops';
import { bindCustomEasing } from './easing-custom';
import {
  CUSTOM_EASING_PREFIX,
  NAMED_EASINGS,
  type CustomEasing,
  type EasingKey,
  type EasingRef,
  type Interpolation,
  type NamedEasing,
  type TimelineAsset,
} from './types';
import { validateTimeline } from './validate';

/** UI cap of keys per custom easing (validation keeps `MAX_CURVE_KEYS`). */
export const MAX_EASING_KEYS = 64;
/** Inner key x moves snap to this step and stay at least this far from their neighbours. */
export const EASING_X_QUANTUM = 0.001;
/** What a deleted easing's references become when the caller names nothing (`edit-detail.ts`). */
export const DEFAULT_EASING_REPLACEMENT: NamedEasing = 'sineInOut';
/** The name rule of `validate.ts` (`EASING_NAME_RE`), quoted in refusals. */
const EASING_NAME_RE = /^[A-Za-z0-9_-]{1,64}$/;
const NAME_RULE = '1..64 characters of A-Z a-z 0-9 _ -';

export type EasingEditRefusal =
  | 'no-easing'
  | 'bad-name'
  | 'reserved-name'
  | 'name-exists'
  | 'bad-keys'
  | 'too-many-keys'
  | 'no-key'
  | 'end-key'
  | 'key-exists'
  | 'x-out-of-range'
  | 'no-room'
  | 'bad-value'
  | 'bad-interpolation'
  | 'bad-ease'
  | 'bad-replacement';

export type EasingEditRefused = { ok: false; reason: EasingEditRefusal; message: string };
export type EasingEditResult<T = object> = ({ ok: true; ops: DocOp[] } & T) | EasingEditRefused;

const refuse = (reason: EasingEditRefusal, message: string): EasingEditRefused => ({
  ok: false,
  reason,
  message,
});

const keysPath = (name: string): DocPath => ['easings', name, 'keys'];

function getEasing(asset: TimelineAsset, name: string): CustomEasing | null {
  const e = asset.easings;
  return e && Object.prototype.hasOwnProperty.call(e, name) ? (e[name] ?? null) : null;
}
const noEasing = (name: string): EasingEditRefused =>
  refuse('no-easing', `no custom easing "${name}" in easings`);

/** Why `name` cannot name a new easing in `asset`, or null. */
function checkNewName(asset: TimelineAsset, name: string): EasingEditRefused | null {
  if (RESERVED_IDS.has(name))
    return refuse(
      'reserved-name',
      `"${name}" is reserved (${[...RESERVED_IDS].join(', ')} cannot name an easing)`,
    );
  if (!EASING_NAME_RE.test(name))
    return refuse('bad-name', `easing name "${name}" must be ${NAME_RULE}`);
  if (getEasing(asset, name)) return refuse('name-exists', `an easing named "${name}" exists`);
  return null;
}

/** The first free name of `base`, `base-2`, `base-3`, ... */
export function nextEasingName(asset: TimelineAsset, base = 'ease'): string {
  if (!getEasing(asset, base)) return base;
  for (let i = 2; ; i++) if (!getEasing(asset, `${base}-${i}`)) return `${base}-${i}`;
}

// ---- create ------------------------------------------------------------------------------------

export type CreateEasingOptions = { name?: string; keys?: readonly EasingKey[] };

/**
 * A new easing (default: a smooth S of two `cubic` `auto` keys, Q-EE2) under `name` (default the
 * next free `ease`, `ease-2`, ...). Assigning it to a field is the caller's op (same undo step).
 */
export function createEasingOps(
  asset: TimelineAsset,
  opts: CreateEasingOptions = {},
): EasingEditResult<{ name: string }> {
  const name = opts.name ?? nextEasingName(asset);
  const bad = checkNewName(asset, name);
  if (bad) return bad;
  const keys: EasingKey[] = opts.keys
    ? opts.keys.map((k) => ({ ...k }))
    : [
        { x: 0, y: 0, interpolation: 'cubic' },
        { x: 1, y: 1, interpolation: 'cubic' },
      ];
  if (keys.length > MAX_EASING_KEYS)
    return refuse('too-many-keys', `an easing has at most ${MAX_EASING_KEYS} keys`);
  const easing: CustomEasing = { keys };
  // The keys alone, checked by the file's own rules (no tracks: nothing else can fail).
  const v = validateTimeline({ ...asset, tracks: [], easings: { [name]: easing } });
  if (!v.ok) return refuse('bad-keys', v.errors.map((e) => `${e.path}: ${e.message}`).join('; '));
  const ops: DocOp[] = asset.easings
    ? [{ op: 'set', path: ['easings', name], value: easing }]
    : [{ op: 'set', path: ['easings'], value: { [name]: easing } }];
  return { ok: true, ops, name };
}

// ---- keys --------------------------------------------------------------------------------------

/** The value and slope (dy/dx, by central difference) of an easing at x in (0, 1). */
function easingAt(easing: CustomEasing, x: number): { y: number; slope: number } {
  const f = bindCustomEasing(easing);
  const e = 1e-6;
  return { y: f(x), slope: (f(x + e) - f(x - e)) / (2 * e) };
}

/**
 * A key at `x` strictly inside (0, 1) on the current curve (`y` = the value there unless given),
 * `user` tangent = the slope there (0033 U4); it takes the interpolation (and ease) of the segment
 * it splits.
 */
export function addEasingKeyOps(
  asset: TimelineAsset,
  name: string,
  x: number,
  y?: number,
): EasingEditResult<{ index: number }> {
  const easing = getEasing(asset, name);
  if (!easing) return noEasing(name);
  if (!(x > 0 && x < 1)) return refuse('x-out-of-range', 'a new key needs 0 < x < 1');
  if (y !== undefined && !Number.isFinite(y)) return refuse('bad-value', 'y must be finite');
  const keys = easing.keys;
  if (keys.length >= MAX_EASING_KEYS)
    return refuse('too-many-keys', `an easing has at most ${MAX_EASING_KEYS} keys`);
  if (keys.some((k) => k.x === x)) return refuse('key-exists', `a key at x ${x} exists`);
  const index = keys.findIndex((k) => k.x > x);
  const left = keys[index - 1]!;
  const at = easingAt(easing, x);
  const key: EasingKey = {
    x,
    y: y ?? at.y,
    interpolation: left.interpolation,
    ...(left.interpolation === 'ease' && left.ease ? { ease: left.ease } : {}),
    tangentMode: 'user',
    tangent: at.slope,
  };
  return { ok: true, ops: [{ op: 'insert', path: keysPath(name), index, value: key }], index };
}

function findKey(
  asset: TimelineAsset,
  name: string,
  index: number,
): { keys: readonly EasingKey[]; key: EasingKey } | EasingEditRefused {
  const easing = getEasing(asset, name);
  if (!easing) return noEasing(name);
  const key = Number.isInteger(index) ? easing.keys[index] : undefined;
  if (!key) return refuse('no-key', `easing "${name}" has no key ${index}`);
  return { keys: easing.keys, key };
}

/**
 * Move key `index` to (x, y). Inner keys: x snaps to the 0.001 quantum and is clamped strictly
 * between the neighbours; y is free. End keys stay at (0, 0) / (1, 1).
 */
export function moveEasingKeyOps(
  asset: TimelineAsset,
  name: string,
  index: number,
  x: number,
  y: number,
): EasingEditResult<{ x: number }> {
  const f = findKey(asset, name, index);
  if ('ok' in f) return f;
  const { keys, key } = f;
  if (!Number.isFinite(x) || !Number.isFinite(y))
    return refuse('bad-value', 'x and y must be finite');
  if (index === 0 || index === keys.length - 1) {
    if (x === key.x && y === key.y) return { ok: true, ops: [], x };
    return refuse('end-key', 'the end keys stay at (0, 0) and (1, 1)');
  }
  const lo = keys[index - 1]!.x + EASING_X_QUANTUM;
  const hi = keys[index + 1]!.x - EASING_X_QUANTUM;
  if (lo > hi) return refuse('no-room', 'no room for this key between its neighbours');
  const q = Math.round(x / EASING_X_QUANTUM) * EASING_X_QUANTUM;
  // Rounding keeps a decimal value (0.312, not 0.31200000000000006).
  const nx = Math.min(hi, Math.max(lo, Number(q.toFixed(3))));
  const base: DocPath = [...keysPath(name), index];
  const ops: DocOp[] = [];
  if (nx !== key.x) ops.push({ op: 'set', path: [...base, 'x'], value: nx });
  if (y !== key.y) ops.push({ op: 'set', path: [...base, 'y'], value: y });
  return { ok: true, ops, x: nx };
}

/** Delete an inner key (the end keys stay). */
export function deleteEasingKeyOps(
  asset: TimelineAsset,
  name: string,
  index: number,
): EasingEditResult {
  const f = findKey(asset, name, index);
  if ('ok' in f) return f;
  if (index === 0 || index === f.keys.length - 1)
    return refuse('end-key', 'the end keys (0, 0) and (1, 1) cannot be deleted');
  return { ok: true, ops: [{ op: 'remove', path: [...keysPath(name), index] }] };
}

const INTERPOLATIONS: readonly Interpolation[] = ['constant', 'linear', 'cubic', 'ease'];

/** The interpolation of the segment right of key `index`; `ease` takes a named easing only. */
export function setEasingKeyInterpolationOps(
  asset: TimelineAsset,
  name: string,
  index: number,
  interpolation: Interpolation,
  ease: NamedEasing = DEFAULT_EASING_REPLACEMENT,
): EasingEditResult {
  const f = findKey(asset, name, index);
  if ('ok' in f) return f;
  if (!INTERPOLATIONS.includes(interpolation))
    return refuse('bad-interpolation', 'interpolation must be constant, linear, cubic or ease');
  if (interpolation === 'ease' && !NAMED_EASINGS.includes(ease))
    return refuse('bad-ease', 'an ease segment inside a custom easing uses a named easing only');
  const { key } = f;
  const base: DocPath = [...keysPath(name), index];
  const ops: DocOp[] = [];
  if (key.interpolation !== interpolation)
    ops.push({ op: 'set', path: [...base, 'interpolation'], value: interpolation });
  if (interpolation === 'ease') {
    if (key.ease !== ease) ops.push({ op: 'set', path: [...base, 'ease'], value: ease });
  } else if ('ease' in key) {
    ops.push({ op: 'remove', path: [...base, 'ease'] });
  }
  return { ok: true, ops };
}

// ---- tangents ----------------------------------------------------------------------------------

/** The bound in / out slopes (dy/dx) of every key: what the evaluator uses. */
function resolvedEasingTangents(keys: readonly EasingKey[]): { in: number[]; out: number[] } {
  const c = bindKeys(
    keys,
    keys.map((k) => k.x),
    keys.map((k) => k.y),
    1,
  );
  return { in: Array.from(c.inTangents), out: Array.from(c.outTangents) };
}

/** The tangent a `user` key takes from a `break` key: the cubic side, the mean when both. */
function breakToUser(keys: readonly EasingKey[], i: number): number {
  const k = keys[i]!;
  const tin = k.inTangent ?? 0;
  const tout = k.outTangent ?? 0;
  const hasIn = i > 0;
  const hasOut = i < keys.length - 1;
  const inCubic = hasIn && keys[i - 1]!.interpolation === 'cubic';
  const outCubic = hasOut && k.interpolation === 'cubic';
  if (inCubic && outCubic) return (tin + tout) / 2;
  if (inCubic) return tin;
  if (outCubic) return tout;
  if (hasIn && hasOut) return (tin + tout) / 2;
  return hasIn ? tin : tout;
}

/**
 * Switch the tangent mode of keys `indices` (the rules of `tangentModeOps`): `auto -> user` stores
 * the resolved slope (end keys 0), `user -> break` copies it, `break -> user` keeps the cubic side
 * (mean when both), `auto` removes the numbers, `flat` = `user` 0 (`break` keys get both sides 0).
 * Keys already in the target state produce no ops.
 */
export function easingTangentModeOps(
  asset: TimelineAsset,
  name: string,
  indices: readonly number[],
  action: TangentAction,
): EasingEditResult {
  const easing = getEasing(asset, name);
  if (!easing) return noEasing(name);
  const keys = easing.keys;
  for (const i of indices)
    if (!Number.isInteger(i) || !keys[i])
      return refuse('no-key', `easing "${name}" has no key ${i}`);
  let resolved: { in: number[]; out: number[] } | null = null;
  const autoSlope = (i: number): number => (resolved ??= resolvedEasingTangents(keys)).out[i]!;
  const ops: DocOp[] = [];
  for (const i of new Set(indices)) {
    const key = keys[i]!;
    const base: DocPath = [...keysPath(name), i];
    const mode = key.tangentMode ?? 'auto';
    const set = (field: string, value: unknown) =>
      ops.push({ op: 'set', path: [...base, field], value });
    const remove = (field: string) => {
      if (field in key) ops.push({ op: 'remove', path: [...base, field] });
    };
    if (action === 'auto') {
      for (const f of ['tangent', 'inTangent', 'outTangent', 'tangentMode']) remove(f);
    } else if (action === 'flat') {
      if (mode === 'break') {
        if (key.inTangent !== 0) set('inTangent', 0);
        if (key.outTangent !== 0) set('outTangent', 0);
      } else {
        if (mode !== 'user') set('tangentMode', 'user');
        if (key.tangent !== 0) set('tangent', 0);
      }
    } else if (action === 'user') {
      if (mode === 'user') continue;
      let value: number;
      if (mode === 'break') {
        value = breakToUser(keys, i);
        remove('inTangent');
        remove('outTangent');
      } else {
        value = autoSlope(i);
      }
      set('tangentMode', 'user');
      set('tangent', value);
    } else {
      if (mode === 'break') continue;
      const value = mode === 'user' ? (key.tangent ?? 0) : autoSlope(i);
      remove('tangent');
      set('tangentMode', 'break');
      set('inTangent', value);
      set('outTangent', value);
    }
  }
  return { ok: true, ops };
}

/**
 * Set a slope (dy/dx) from a handle drag (0033 D4): `both` makes the key `user`; one side makes it
 * `break`, the other side keeping its current slope (the resolved one for an `auto` key).
 */
export function setEasingTangentOps(
  asset: TimelineAsset,
  name: string,
  index: number,
  side: 'in' | 'out' | 'both',
  slope: number,
): EasingEditResult {
  const f = findKey(asset, name, index);
  if ('ok' in f) return f;
  if (!Number.isFinite(slope)) return refuse('bad-value', 'a tangent must be finite');
  const { keys, key } = f;
  const base: DocPath = [...keysPath(name), index];
  const mode = key.tangentMode ?? 'auto';
  const ops: DocOp[] = [];
  const set = (field: string, value: unknown) =>
    ops.push({ op: 'set', path: [...base, field], value });
  const remove = (field: string) => {
    if (field in key) ops.push({ op: 'remove', path: [...base, field] });
  };
  if (side === 'both') {
    remove('inTangent');
    remove('outTangent');
    if (mode !== 'user') set('tangentMode', 'user');
    if (key.tangent !== slope) set('tangent', slope);
    return { ok: true, ops };
  }
  if (mode === 'break') {
    set(side === 'in' ? 'inTangent' : 'outTangent', slope);
    return { ok: true, ops };
  }
  const other =
    mode === 'user'
      ? (key.tangent ?? 0)
      : resolvedEasingTangents(keys)[side === 'in' ? 'out' : 'in'][index]!;
  remove('tangent');
  set('tangentMode', 'break');
  set('inTangent', side === 'in' ? slope : other);
  set('outTangent', side === 'out' ? slope : other);
  return { ok: true, ops };
}

// ---- references, rename, delete -----------------------------------------------------------------

/** Paths of every `custom:<name>` reference: clip `easeIn` / `easeOut` ease, curve keys' `ease`. */
export function easingReferences(asset: TimelineAsset, name: string): DocPath[] {
  const ref = `${CUSTOM_EASING_PREFIX}${name}`;
  const out: DocPath[] = [];
  for (const track of asset.tracks) {
    if (track.kind !== 'property' && track.kind !== 'param') continue;
    for (const clip of track.clips) {
      const clipPath: DocPath = ['tracks', track.id, 'clips', clip.id];
      if (clip.easeIn?.ease === ref) out.push([...clipPath, 'easeIn', 'ease']);
      if (clip.easeOut?.ease === ref) out.push([...clipPath, 'easeOut', 'ease']);
      clip.curves.forEach((curve, ci) =>
        curve.keys.forEach((k, ki) => {
          if (k.ease === ref) out.push([...clipPath, 'curves', ci, 'keys', ki, 'ease']);
        }),
      );
    }
  }
  return out;
}

/** The `easings` record with `from` replaced by `to` (value `easing`) in place: order kept. */
function renamedEasings(
  easings: Readonly<Record<string, CustomEasing>>,
  from: string,
  to: string | null,
): Record<string, CustomEasing> {
  const out: Record<string, CustomEasing> = {};
  for (const n of Object.keys(easings)) {
    if (n !== from) out[n] = easings[n]!;
    else if (to !== null) out[to] = easings[n]!;
  }
  return out;
}

/** Rename an easing and rewrite every reference in the same ops (the easing order is kept). */
export function renameEasingOps(asset: TimelineAsset, from: string, to: string): EasingEditResult {
  if (!getEasing(asset, from)) return noEasing(from);
  if (from === to) return { ok: true, ops: [] };
  const bad = checkNewName(asset, to);
  if (bad) return bad;
  const value: EasingRef = `${CUSTOM_EASING_PREFIX}${to}`;
  const ops: DocOp[] = [
    { op: 'set', path: ['easings'], value: renamedEasings(asset.easings!, from, to) },
    ...easingReferences(asset, from).map((path): DocOp => ({ op: 'set', path, value })),
  ];
  return { ok: true, ops };
}

/**
 * Delete an easing; its references take `replaceWith` (a named easing or another existing
 * `custom:<name>`, default `sineInOut`) in the same ops (Q-EE3). The last easing removes
 * `easings`.
 */
export function deleteEasingOps(
  asset: TimelineAsset,
  name: string,
  replaceWith: EasingRef = DEFAULT_EASING_REPLACEMENT,
): EasingEditResult {
  if (!getEasing(asset, name)) return noEasing(name);
  if (replaceWith.startsWith(CUSTOM_EASING_PREFIX)) {
    const other = replaceWith.slice(CUSTOM_EASING_PREFIX.length);
    if (other === name || !getEasing(asset, other))
      return refuse('bad-replacement', `"${replaceWith}" is not another easing of this file`);
  } else if (!NAMED_EASINGS.includes(replaceWith as NamedEasing)) {
    return refuse('bad-replacement', `unknown easing "${replaceWith}"`);
  }
  const rest = Object.keys(asset.easings!).length > 1;
  const ops: DocOp[] = [
    ...easingReferences(asset, name).map((path): DocOp => ({
      op: 'set',
      path,
      value: replaceWith,
    })),
    rest ? { op: 'remove', path: ['easings', name] } : { op: 'remove', path: ['easings'] },
  ];
  return { ok: true, ops };
}
