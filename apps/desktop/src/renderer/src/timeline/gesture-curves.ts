/**
 * Timeline panel gestures in the Curves view (decision 0033 D3 / D4 / D7 / D8, U4): key drag in
 * time and value, tangent handle drag, box select, click selection and the shape-kept key insert.
 * Every function is pure: it reads the drag-start document and returns the ops that turn it into
 * the result (the gesture state machine in `gesture.ts` drives the drags).
 *
 * Gesture input is `{tick, value, mods}` (D8): `tick` absolute and unsnapped (`xToTick`), `value`
 * the value under the pointer (`yToValue`; the Dope sheet passes 0). A modifier change re-runs
 * the move with the last pointer.
 *
 * Key drag (D3 / D8): the time part is `keyMoveOps` (clip range clamp, crossing, an occupied frame
 * is invalid); the value part moves every selected number key by the anchor's value delta,
 * quantised to `valueQuantum` (half the field's display step: a smaller move applies nothing);
 * Mod snaps the anchor's value to the `valueGrid`; Shift keeps only the dominant axis (in pixels
 * from the pointerdown), also when pressed or released mid-drag. `user` / `break` numbers travel
 * with their key.
 *
 * Handle drag (D4): the pointer gives the slope from the key point, clamped to dx >= 1 px on the
 * handle's side and |screen slope| <= tan 89° so the stored number stays finite. `auto` becomes
 * `user` (both sides), `user` stays mirrored, `break` moves one side; Alt breaks first (the other
 * side keeps its current slope).
 */
import {
  curveSlopeAt,
  evalCurve,
  localTickAt,
  localWriteTickAt,
  speedMilliOf,
  findSegment,
  INTERP_CUBIC,
  type DocOp,
  type DocPath,
  type HandleSide,
  type TimelineAsset,
  type TimelineKey,
} from '@render-riff/timeline';
import { HANDLE_MAX_SCREEN_SLOPE } from './curve-hit';
import {
  curveIdOfKey,
  curveInstances,
  instanceCurve,
  isFirstCycleKey,
  keyTickOf,
  type CurveId,
} from './curve-view';
import { clipAt, keyInClipOps, keyMoveOps, type AddKeyResult } from './gesture-keys';
import {
  curvePath,
  findClip,
  findClipTrack,
  keyRefId,
  resolveKeyRef,
  sameKeyRef,
  type GestureClip,
  type KeyRef,
} from './gesture-refs';
import { ensureClipAt } from './key-clip';
import { snapTargetFor } from './time-unit';
import { snapEditTick } from './view-model-time';

// ---- input -------------------------------------------------------------------------------------

export type GestureMods = {
  /** Lock the dominant axis (Curves key drag); add to the selection (click). */
  readonly shift: boolean;
  /** Ctrl on Windows / Linux, Cmd on macOS: snap the value to the grid; toggle (click). */
  readonly mod: boolean;
  /** Break the tangent (handle drag); shape-kept insert (click on a curve). */
  readonly alt: boolean;
};
export const NO_MODS: GestureMods = Object.freeze({ shift: false, mod: false, alt: false });

export type GestureInput = {
  /** Pointer tick (absolute, unsnapped). */
  readonly tick: number;
  /** Value under the pointer (Dope: 0). */
  readonly value: number;
  readonly mods: GestureMods;
};

/** A Dope pointer tick as gesture input. */
export const tickInput = (tick: number): GestureInput => ({ tick, value: 0, mods: NO_MODS });

/** The Curves mapping a drag needs (CSS pixels per tick / per value unit, both > 0). */
export type CurvesDragScale = { readonly pxPerTick: number; readonly pxPerValue: number };

/** Drop float noise from a computed value (12 significant digits). */
const clean = (v: number): number => (v === 0 ? 0 : Number(v.toPrecision(12)));

// ---- key drag (D3 / D8) ------------------------------------------------------------------------

export type CurveKeyMoveSpec = {
  kind: 'curve-key-move';
  /** The key under the pointer. */
  anchor: KeyRef;
  scale: CurvesDragScale;
  /** Half the anchor field's display step (0: no quantisation). */
  valueQuantum: number;
  /** The value grid step Mod snaps to (0: none). */
  valueGrid: number;
};

export type CurveKeyMoveResult =
  | { valid: true; ops: DocOp[]; selection: KeyRef[]; delta: number; valueDelta: number }
  | { valid: false; delta: number; valueDelta: number };

/** The anchor's value delta after Mod / quantum rules (Shift handled by the caller). */
function valueDeltaOf(spec: CurveKeyMoveSpec, v0: number, raw: number, mods: GestureMods): number {
  if (mods.mod && spec.valueGrid > 0) {
    const g = spec.valueGrid;
    return clean(Math.round((v0 + raw) / g) * g - v0);
  }
  if (spec.valueQuantum > 0) {
    const q = spec.valueQuantum;
    return clean(Math.round(raw / q) * q);
  }
  return raw;
}

const keysPathKey = (p: DocPath): string => p.join('\u0000');

/**
 * Move the selected keys: time by the anchor's snapped frame delta (as the Dope sheet), value by
 * the anchor's quantised value delta. `origin` is the pointerdown input.
 */
export function curveKeyMoveOps(
  start: TimelineAsset,
  tpf: number,
  selection: readonly KeyRef[],
  spec: CurveKeyMoveSpec,
  origin: GestureInput,
  input: GestureInput,
): CurveKeyMoveResult {
  let tickDelta = input.tick - origin.tick;
  let rawValue = input.value - origin.value;
  if (input.mods.shift) {
    const dx = Math.abs(tickDelta * spec.scale.pxPerTick);
    const dy = Math.abs(rawValue * spec.scale.pxPerValue);
    if (dx >= dy) rawValue = 0;
    else tickDelta = 0;
  }
  const anchor = resolveKeyRef(start, spec.anchor);
  const anchorKey = anchor?.clip.curves![anchor.curveIndex]!.keys[anchor.keyIndex];
  const v0 = typeof anchorKey?.value === 'number' ? anchorKey.value : null;
  const dv = v0 === null ? 0 : valueDeltaOf(spec, v0, rawValue, input.mods);

  const moved = keyMoveOps(start, tpf, selection, spec.anchor, tickDelta);
  if (!moved.valid) return { valid: false, delta: moved.delta, valueDelta: dv };
  if (dv === 0) return { ...moved, valueDelta: 0 };

  // New values of the moved number keys, by (keys path, original tick).
  const values = new Map<string, number>();
  const valueSets: DocOp[] = [];
  const seen = new Set<string>();
  // LS2b: each curve's keys moved by their own clip-local delta (round(delta·speed), clamped):
  // the smallest moved tick minus the smallest original tick of that curve's selected keys
  const curveOf = (r: KeyRef) => `${r.trackId}\u0000${r.clipId}\u0000${r.curve}`;
  const minTick = (refs: readonly KeyRef[]) => {
    const m = new Map<string, number>();
    for (const r of refs) m.set(curveOf(r), Math.min(m.get(curveOf(r)) ?? Infinity, r.tick));
    return m;
  };
  const before = minTick(selection);
  const after = minTick(moved.selection);
  const pathDelta = new Map<string, number>();
  for (const r of selection) {
    const id = keyRefId(r);
    if (seen.has(id)) continue;
    seen.add(id);
    const f = resolveKeyRef(start, r);
    if (!f) continue;
    const k = f.clip.curves![f.curveIndex]!.keys[f.keyIndex]!;
    if (typeof k.value !== 'number') continue;
    const keysPath: DocPath = [...curvePath(r, f.curveIndex), 'keys'];
    const c = curveOf(r);
    pathDelta.set(keysPathKey(keysPath), (after.get(c) ?? 0) - (before.get(c) ?? 0));
    const v = clean(k.value + dv);
    values.set(`${keysPathKey(keysPath)}\u0001${k.tick}`, v);
    valueSets.push({ op: 'set', path: [...keysPath, f.keyIndex, 'value'], value: v });
  }
  if (moved.delta === 0) return { ...moved, ops: valueSets, valueDelta: dv };

  // keyMoveOps either sets ticks in place (indices kept: the value sets apply as computed) or
  // removes and re-inserts a curve's moved keys (the inserted keys take their new values).
  const reinserted = new Set<string>();
  const ops: DocOp[] = moved.ops.map((op) => {
    if (op.op !== 'insert') return op;
    const pk = keysPathKey(op.path);
    reinserted.add(pk);
    const key = op.value as TimelineKey;
    const v = values.get(`${pk}\u0001${key.tick - (pathDelta.get(pk) ?? moved.delta)}`);
    return v === undefined ? op : { ...op, value: { ...key, value: v } };
  });
  for (const s of valueSets) if (!reinserted.has(keysPathKey(s.path.slice(0, -2)))) ops.push(s);
  return { ...moved, ops, valueDelta: dv };
}

// ---- handle drag (D4) --------------------------------------------------------------------------

export type CurveHandleSpec = {
  kind: 'curve-handle';
  key: KeyRef;
  side: HandleSide;
  scale: CurvesDragScale;
};

export type HandleDragResult = { ops: DocOp[]; slope: number; clamped: boolean } | null;

/**
 * The ops setting the dragged handle's slope from the pointer (value per second, as stored).
 * Null when the key is gone or is not a number key.
 */
export function handleDragOps(
  start: TimelineAsset,
  spec: CurveHandleSpec,
  input: GestureInput,
): HandleDragResult {
  const f = resolveKeyRef(start, spec.key);
  if (!f) return null;
  const keys = f.clip.curves![f.curveIndex]!.keys;
  const k = keys[f.keyIndex]!;
  if (typeof k.value !== 'number') return null;
  const { pxPerTick, pxPerValue } = spec.scale;
  const dir = spec.side === 'out' ? 1 : -1;
  let clamped = false;
  // LS2b: the key at its timeline position; the pointer slope is per timeline second, stored per
  // clip-local second (/ speed)
  const inst = {
    clip: spec.key,
    clipStart: f.clip.start,
    clipDuration: f.clip.duration,
    curveIndex: f.curveIndex,
    curve: f.clip.curves![f.curveIndex]!,
    keys,
    time: f.clip,
  };
  const speed = speedMilliOf(f.clip) / 1000;
  let dx = (input.tick - keyTickOf(inst, k.tick)) * pxPerTick;
  if (dx * dir < 1) {
    dx = dir;
    clamped = true;
  }
  // Screen slope with y up (value up = positive).
  let m = ((input.value - k.value) * pxPerValue) / dx;
  if (Math.abs(m) > HANDLE_MAX_SCREEN_SLOPE) {
    m = Math.sign(m) * HANDLE_MAX_SCREEN_SLOPE;
    clamped = true;
  }
  const slope = clean((m * (pxPerTick / pxPerValue) * start.tickResolution) / speed);

  const base: DocPath = [...curvePath(spec.key, f.curveIndex), 'keys', f.keyIndex];
  const set = (field: string, value: unknown): DocOp => ({
    op: 'set',
    path: [...base, field],
    value,
  });
  const mode = k.tangentMode ?? 'auto';
  const field = spec.side === 'in' ? 'inTangent' : 'outTangent';
  const ops: DocOp[] = [];
  if (mode === 'break') {
    ops.push(set(field, slope));
  } else if (input.mods.alt) {
    // Break first: the other side keeps the slope it shows now.
    const bound = instanceCurve(start, inst);
    const other =
      spec.side === 'in' ? bound.outTangents[f.keyIndex]! : bound.inTangents[f.keyIndex]!;
    if ('tangent' in k) ops.push({ op: 'remove', path: [...base, 'tangent'] });
    ops.push(set('tangentMode', 'break'));
    ops.push(set('inTangent', spec.side === 'in' ? slope : clean(other)));
    ops.push(set('outTangent', spec.side === 'out' ? slope : clean(other)));
  } else {
    if (mode !== 'user') ops.push(set('tangentMode', 'user'));
    ops.push(set('tangent', slope));
  }
  return { ops, slope, clamped };
}

// ---- selection (D7) ----------------------------------------------------------------------------

/**
 * Click on a key: Shift adds, Mod toggles, a plain click on a selected key keeps the selection
 * (it may start a drag of all of them), else selects the key alone.
 */
export function clickKeySelection(
  current: readonly KeyRef[],
  key: KeyRef,
  mods: GestureMods,
): KeyRef[] {
  const has = current.some((r) => sameKeyRef(r, key));
  if (mods.mod) return has ? current.filter((r) => !sameKeyRef(r, key)) : [...current, key];
  if (mods.shift) return has ? [...current] : [...current, key];
  return has ? [...current] : [key];
}

/** A box in time x value (absolute ticks; the corners in any order). */
export type CurvesBox = {
  readonly tick0: number;
  readonly tick1: number;
  readonly value0: number;
  readonly value1: number;
};

/**
 * Box select (D7: an empty drag): the number keys of `curves` inside the box. Plain: the box's
 * keys; Shift: added; Mod: toggled.
 */
export function boxSelectKeys(
  asset: TimelineAsset,
  curves: readonly CurveId[],
  box: CurvesBox,
  current: readonly KeyRef[],
  mods: GestureMods,
): KeyRef[] {
  const t0 = Math.min(box.tick0, box.tick1);
  const t1 = Math.max(box.tick0, box.tick1);
  const v0 = Math.min(box.value0, box.value1);
  const v1 = Math.max(box.value0, box.value1);
  const inBox: KeyRef[] = [];
  for (const c of curves)
    for (const inst of curveInstances(asset, c))
      for (const k of inst.keys) {
        // LS2b: timeline positions, first-cycle keys only (marquee never takes ghosts)
        const t = keyTickOf(inst, k.tick);
        if (t < t0) continue;
        if (t > t1) break;
        if (!isFirstCycleKey(inst, k.tick)) continue;
        if (typeof k.value === 'number' && k.value >= v0 && k.value <= v1)
          inBox.push({ ...inst.clip, curve: c.curve, tick: k.tick });
      }
  if (!mods.shift && !mods.mod) return inBox;
  const ids = new Set(current.map(keyRefId));
  if (mods.mod) {
    const boxIds = new Set(inBox.map(keyRefId));
    return [
      ...current.filter((r) => !boxIds.has(keyRefId(r))),
      ...inBox.filter((r) => !ids.has(keyRefId(r))),
    ];
  }
  return [...current, ...inBox.filter((r) => !ids.has(keyRefId(r)))];
}

/** The curves holding selected keys (the "selected curves" of the hit priority). */
export const selectedCurveIds = (selection: readonly KeyRef[]): Set<string> =>
  new Set(selection.map(curveIdOfKey));

// ---- shape-kept insert (U4) --------------------------------------------------------------------

/**
 * Alt+click on a curve (and `K` on a cubic segment): a key at the display frame nearest `tick`
 * (absolute) on the curve, holding the curve's value there; inside a cubic segment it is `user`
 * with the curve's slope so the drawn shape stays (U4 a). A key already on that frame is left as
 * it is (`ops` empty). Refused when no clip of the curve holds the frame.
 */
export function shapeKeptKeyOps(
  asset: TimelineAsset,
  tpf: number,
  curve: CurveId,
  tick: number,
): AddKeyResult {
  const abs = snapEditTick(tick, snapTargetFor(asset, tpf));
  const here = shapeKeptInClip(asset, tpf, curve, abs);
  if (here.ok || here.reason !== 'no-clip') return here;
  // UX6 (0035 amendment): outside every clip of the curve the nearest clip of the track grows
  // (else a new clip) in the same ops; the key holds the value the curve shows at that edge
  const all = curveInstances(asset, curve);
  if (all.length === 0) return here;
  const ens = ensureClipAt(asset, tpf, curve.trackId, abs);
  if (!ens.ok) return here;
  const r = shapeKeptInClip(ens.asset, tpf, curve, abs);
  if (r.ok) return { ...r, ops: [...ens.ops, ...r.ops] };
  if (r.reason !== 'no-clip') return r;
  // the grown / new clip has no such curve: the nearest instance's edge value
  const dist = (i: (typeof all)[number]) =>
    Math.max(i.clipStart - abs, abs - (i.clipStart + i.clipDuration), 0);
  const near = all.reduce((m, i) => (dist(i) < dist(m) ? i : m));
  if (typeof near.keys[0]?.value !== 'number')
    return { ok: false, reason: 'value-type', message: 'the curve holds no numbers' };
  const rel = Math.min(Math.max(abs - near.clipStart, 0), near.clipDuration);
  const value = clean(evalCurve(instanceCurve(asset, near), localTickAt(near.time, rel)));
  const clip = findClip(ens.asset, ens.clip)!.clip;
  const u = localWriteTickAt(clip as GestureClip, abs - clip.start);
  const k = keyInClipOps(ens.clip, clip.curves ?? [], near.curve, u, value);
  return k.ok ? { ...k, ops: [...ens.ops, ...k.ops] } : k;
}

/** `shapeKeptKeyOps` at frame `abs` in a clip of the curve already holding it. */
function shapeKeptInClip(
  asset: TimelineAsset,
  tpf: number,
  curve: CurveId,
  abs: number,
): AddKeyResult {
  const clips = findClipTrack(asset, curve.trackId)?.clips ?? [];
  const clipId = clips[clipAt(clips, abs)]?.id;
  const inst = curveInstances(asset, curve).find((i) => i.clip.clipId === clipId);
  if (!inst) return { ok: false, reason: 'no-clip', message: 'no clip of the curve at that frame' };
  // LS2b: the clip-local tick a write stores, round(r·speed) half up (wrapped into the loop)
  const rel = localWriteTickAt(inst.time, abs - inst.clipStart);
  const key: KeyRef = { ...inst.clip, curve: curve.curve, tick: rel };
  if (inst.keys.some((k) => k.tick === rel)) return { ok: true, ops: [], key };
  const bound = instanceCurve(asset, inst);
  if (typeof inst.keys[0]?.value !== 'number')
    return { ok: false, reason: 'value-type', message: 'the curve holds no numbers' };
  const n = bound.count;
  let value: number;
  let cubic = false;
  if (rel < bound.xs[0]!) value = bound.values[0]!;
  else if (rel >= bound.xs[n - 1]!) value = bound.values[n - 1]!;
  else {
    const seg = findSegment(bound, rel);
    cubic = bound.modes[seg] === INTERP_CUBIC;
    value = evalCurve(bound, rel);
  }
  const r = keyInClipOps(inst.clip, [inst.curve], inst.curve, rel, clean(value));
  if (!r.ok) return r;
  // keyInClipOps addressed curve index 0 of the one-curve list: point it at the real index.
  const ops = r.ops.map((op): DocOp => {
    const path = [...op.path];
    path[5] = inst.curveIndex;
    if (op.op !== 'insert' || !cubic) return { ...op, path } as DocOp;
    const slope = clean(curveSlopeAt(bound, rel));
    return {
      ...op,
      path,
      value: { ...(op.value as TimelineKey), tangentMode: 'user', tangent: slope },
    };
  });
  return { ok: true, ops, key };
}
