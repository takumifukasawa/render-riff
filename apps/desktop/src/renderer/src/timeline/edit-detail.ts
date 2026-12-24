/**
 * Timeline panel editing, the detail row (TB7b, decision 0029 §7 / D7): what the row shows for
 * the selection and the ops of its fields. One key: value, interpolation, ease. Several keys:
 * interpolation (and ease) for all. One clip: ease in / out (display frames and easing) and
 * extrapolation. The timeline duration field. Plain data + functions; values are checked by the
 * document's validation when applied (a refusal is shown by the panel).
 */
import {
  NAMED_EASINGS,
  effectiveTangentSides,
  resolvedTangents,
  tangentModeOps,
  type DocOp,
  type EasingRef,
  type Extrapolation,
  type Interpolation,
  type KeyValue,
  type NamedEasing,
  type EffectiveTangentSides,
  type TangentAction,
  type TangentMode,
  type TimelineAsset,
  type TimelineKey,
} from '@render-riff/timeline';
import {
  clipPath,
  curvePath,
  findClip,
  resolveKeyRef,
  type ClipRef,
  type KeyRef,
} from './gesture-refs';
import type { PanelSelection } from './edit-selection';
import { assetEasings } from './curve-view';
import { curveRowLabel } from './view-model-rows';
import { curveKeyRefs } from './tangent-commands';

export const INTERPOLATIONS: readonly Interpolation[] = ['constant', 'linear', 'cubic', 'ease'];
/** A drag whose transaction cannot open (another edit holds the document). */
export const BEGIN_REFUSED = 'Cannot edit now (another edit is open)';
/** The ease a key or clip gets when none is set. */
export const DEFAULT_EASE: NamedEasing = 'sineInOut';
export { NAMED_EASINGS };

/** The tangent of a number key, in value per second: the mode and the slope on each side. */
export type KeyTangent = { mode: TangentMode; in: number; out: number };

export type KeyDetail = {
  kind: 'key';
  ref: KeyRef;
  key: TimelineKey;
  /** Absolute tick of the key. */
  tick: number;
  /** A number value (the value field and every interpolation); else constant only. */
  numeric: boolean;
  /** Number keys only (null otherwise). `auto`: the resolved slopes (read-only in the row). */
  tangent: KeyTangent | null;
  /** RC5: which tangent sides shape the curve (the row shows only those). */
  sides: EffectiveTangentSides;
};
export type KeysDetail = {
  kind: 'keys';
  refs: KeyRef[];
  interpolation: Interpolation | null;
  ease: EasingRef | null;
  /** Every key holds a number. */
  numeric: boolean;
  /** The tangent mode of the number keys; null when mixed (or none is a number). */
  tangentMode: TangentMode | null;
  /** RC5: a side is listed when it is effective for any selected key. */
  sides: { in: boolean; out: boolean };
};
export type ClipDetail = {
  kind: 'clip';
  ref: ClipRef;
  trackKind: 'property' | 'param' | 'activation';
  start: number;
  duration: number;
  easeIn: number;
  easeOut: number;
  easeInCurve: EasingRef;
  easeOutCurve: EasingRef;
  pre: Extrapolation;
  post: Extrapolation;
  /** LS3: the clip's speed (1 when absent) and loop length in clip-local ticks (null: no loop). */
  speed: number;
  loop: number | null;
};
export type Detail = KeyDetail | KeysDetail | ClipDetail;

const defaultExtrapolation = (kind: string): Extrapolation =>
  kind === 'property' ? 'hold' : 'none';

function keyAt(asset: TimelineAsset, r: KeyRef): { key: TimelineKey; tick: number } | null {
  const at = resolveKeyRef(asset, r);
  if (!at) return null;
  return { key: at.clip.curves![at.curveIndex]!.keys[at.keyIndex]!, tick: at.clip.start + r.tick };
}

/** The tangent of a key now (auto: resolved from its neighbours); null for a non-number key. */
function keyTangent(asset: TimelineAsset, ref: KeyRef): KeyTangent | null {
  const at = resolveKeyRef(asset, ref);
  if (!at) return null;
  const keys = at.clip.curves![at.curveIndex]!.keys;
  const key = keys[at.keyIndex]!;
  if (typeof key.value !== 'number') return null;
  const mode = key.tangentMode ?? 'auto';
  if (mode === 'user') return { mode, in: key.tangent ?? 0, out: key.tangent ?? 0 };
  if (mode === 'break') return { mode, in: key.inTangent ?? 0, out: key.outTangent ?? 0 };
  const r = resolvedTangents(keys, asset.tickResolution, assetEasings(asset));
  return { mode, in: r.in[at.keyIndex] ?? 0, out: r.out[at.keyIndex] ?? 0 };
}

/** Which tangent sides of a key matter (RC5; every side is off for a missing key). */
function keySides(asset: TimelineAsset, ref: KeyRef): EffectiveTangentSides {
  const at = resolveKeyRef(asset, ref);
  if (!at) return { in: false, out: false };
  return effectiveTangentSides(at.clip.curves![at.curveIndex]!.keys, at.keyIndex);
}

/** The muted text that replaces the Tangent select when no side matters (RC5). */
export function noCurveText(detail: KeyDetail | KeysDetail): string {
  if (detail.kind === 'keys') return 'No curve here (not cubic, or end keys)';
  const { sides, key } = detail;
  if (sides.reasonIn === 'not-number') return 'No curve here (not a number)';
  const parts: string[] = [];
  if (sides.reasonOut === 'not-cubic') {
    parts.push(`${key.interpolation[0]!.toUpperCase()}${key.interpolation.slice(1)} after`);
  }
  if (sides.reasonIn === 'not-cubic') parts.push('previous key not Cubic');
  if (sides.reasonIn === 'first-key' && sides.reasonOut === 'last-key') parts.push('only key');
  else if (sides.reasonIn === 'first-key') parts.push('first key');
  else if (sides.reasonOut === 'last-key') parts.push('last key');
  return `No curve here (${parts.join(', ')})`;
}

/** What the detail row shows (null: nothing selected it can edit). */
export function selectionDetail(asset: TimelineAsset, sel: PanelSelection): Detail | null {
  if (sel.keys.length > 0) {
    const found = sel.keys
      .map((ref) => ({ ref, at: keyAt(asset, ref) }))
      .filter((x): x is { ref: KeyRef; at: { key: TimelineKey; tick: number } } => x.at !== null);
    if (found.length === 0) return null;
    if (found.length === 1) {
      const { ref, at } = found[0]!;
      return {
        kind: 'key',
        ref,
        key: at.key,
        tick: at.tick,
        numeric: typeof at.key.value === 'number',
        tangent: keyTangent(asset, ref),
        sides: keySides(asset, ref),
      };
    }
    const modes = new Set(
      found
        .filter((x) => typeof x.at.key.value === 'number')
        .map((x) => x.at.key.tangentMode ?? 'auto'),
    );
    const i0 = found[0]!.at.key.interpolation;
    const e0 = found[0]!.at.key.ease ?? null;
    return {
      kind: 'keys',
      refs: found.map((x) => x.ref),
      interpolation: found.every((x) => x.at.key.interpolation === i0) ? i0 : null,
      ease: found.every((x) => (x.at.key.ease ?? null) === e0) ? e0 : null,
      numeric: found.every((x) => typeof x.at.key.value === 'number'),
      tangentMode: modes.size === 1 ? [...modes][0]! : null,
      sides: {
        in: found.some((x) => keySides(asset, x.ref).in),
        out: found.some((x) => keySides(asset, x.ref).out),
      },
    };
  }
  if (sel.clips.length !== 1) return null;
  const ref = sel.clips[0]!;
  const f = findClip(asset, ref);
  if (!f) return null;
  const { clip, track } = f;
  return {
    kind: 'clip',
    ref,
    trackKind: track.kind,
    start: clip.start,
    duration: clip.duration,
    easeIn: clip.easeIn?.ticks ?? 0,
    easeOut: clip.easeOut?.ticks ?? 0,
    easeInCurve: (clip.easeIn?.ease ?? 'linear') as EasingRef,
    easeOutCurve: (clip.easeOut?.ease ?? 'linear') as EasingRef,
    pre: clip.preExtrapolation ?? defaultExtrapolation(track.kind),
    post: clip.postExtrapolation ?? defaultExtrapolation(track.kind),
    speed: clip.speed ?? 1,
    loop: clip.loop?.ticks ?? null,
  };
}

const keyPath = (asset: TimelineAsset, r: KeyRef) => {
  const at = resolveKeyRef(asset, r);
  return at ? [...curvePath(r, at.curveIndex), 'keys', at.keyIndex] : null;
};

/** Set the value of one key (the curve's value type is kept: a number for a number curve). */
export function keyValueOps(asset: TimelineAsset, r: KeyRef, value: KeyValue): DocOp[] {
  const p = keyPath(asset, r);
  return p ? [{ op: 'set', path: [...p, 'value'], value }] : [];
}

/**
 * Set the interpolation (and ease) of keys. A key holding a non-number allows `constant` only and
 * is skipped for the others. `ease` keeps / sets the key's ease (default `DEFAULT_EASE`); leaving
 * `ease` drops it (0028 §3: `ease` is present exactly when the interpolation is `ease`).
 */
export function interpolationOps(
  asset: TimelineAsset,
  refs: readonly KeyRef[],
  interpolation: Interpolation,
  ease?: EasingRef,
): DocOp[] {
  const ops: DocOp[] = [];
  for (const r of refs) {
    const at = keyAt(asset, r);
    const p = keyPath(asset, r);
    if (!at || !p) continue;
    const k = at.key;
    if (typeof k.value !== 'number' && interpolation !== 'constant') continue;
    if (k.interpolation !== interpolation)
      ops.push({ op: 'set', path: [...p, 'interpolation'], value: interpolation });
    if (interpolation === 'ease') {
      const next = ease ?? k.ease ?? DEFAULT_EASE;
      if (k.ease !== next) ops.push({ op: 'set', path: [...p, 'ease'], value: next });
    } else if (k.ease !== undefined) ops.push({ op: 'remove', path: [...p, 'ease'] });
  }
  return ops;
}

/**
 * Set a clip's ease in / out length in display frames (clamped to what the other side leaves).
 * An eased side needs the extrapolation of that side to be `none`: it is set with it.
 */
export function clipEaseFramesOps(
  asset: TimelineAsset,
  ref: ClipRef,
  side: 'in' | 'out',
  frames: number,
  tpf: number,
): DocOp[] {
  const f = findClip(asset, ref);
  if (!f || f.track.kind === 'activation') return [];
  const { clip, track } = f;
  const other = (side === 'in' ? clip.easeOut?.ticks : clip.easeIn?.ticks) ?? 0;
  const ticks = Math.max(0, Math.min(Math.round(frames) * tpf, clip.duration - other));
  const field = side === 'in' ? 'easeIn' : 'easeOut';
  const old = clip[field];
  if ((old?.ticks ?? 0) === ticks) return [];
  const base = clipPath(ref);
  const ops: DocOp[] =
    ticks === 0 && old?.ease === undefined
      ? [{ op: 'remove', path: [...base, field] }]
      : [{ op: 'set', path: [...base, field], value: { ...old, ticks } }];
  const ext = side === 'in' ? 'preExtrapolation' : 'postExtrapolation';
  if (ticks > 0 && (clip[ext] ?? defaultExtrapolation(track.kind)) !== 'none')
    ops.push({ op: 'set', path: [...base, ext], value: 'none' });
  return ops;
}

/** Set a clip's ease in / out curve (the length stays). */
export function clipEaseCurveOps(
  asset: TimelineAsset,
  ref: ClipRef,
  side: 'in' | 'out',
  ease: EasingRef,
): DocOp[] {
  const f = findClip(asset, ref);
  if (!f || f.track.kind === 'activation') return [];
  const field = side === 'in' ? 'easeIn' : 'easeOut';
  const old = f.clip[field];
  if ((old?.ease ?? 'linear') === ease) return [];
  return [
    {
      op: 'set',
      path: [...clipPath(ref), field],
      value: { ticks: old?.ticks ?? 0, ease },
    },
  ];
}

/** Set a clip's pre / post extrapolation (`hold` on an eased side is refused by the validation). */
export function clipExtrapolationOps(
  asset: TimelineAsset,
  ref: ClipRef,
  side: 'pre' | 'post',
  value: Extrapolation,
): DocOp[] {
  const f = findClip(asset, ref);
  if (!f) return [];
  const field = side === 'pre' ? 'preExtrapolation' : 'postExtrapolation';
  if ((f.clip[field] ?? defaultExtrapolation(f.track.kind)) === value) return [];
  return [{ op: 'set', path: [...clipPath(ref), field], value }];
}

/** Set the timeline duration in display frames (at least 1). */
export function durationFramesOps(asset: TimelineAsset, frames: number, tpf: number): DocOp[] {
  const ticks = Math.max(1, Math.round(frames)) * tpf;
  return ticks === asset.duration ? [] : [{ op: 'set', path: ['duration'], value: ticks }];
}

/**
 * The tangent mode switch of the detail row's select (and the key menu): `tangentModeOps` of the
 * selection's keys (the shape is kept, non-number keys are skipped).
 */
export function tangentModeDetailOps(
  asset: TimelineAsset,
  refs: readonly KeyRef[],
  action: TangentAction,
): DocOp[] {
  return tangentModeOps(asset, curveKeyRefs(asset, refs).refs, action).ops;
}

/**
 * Set a slope field (value per second): User has one (`both`), Break has `in` / `out`. A field
 * that does not exist in the key's mode (Auto, or the other mode's) gives no ops.
 */
export function tangentFieldOps(
  asset: TimelineAsset,
  r: KeyRef,
  side: 'both' | 'in' | 'out',
  perSecond: number,
): DocOp[] {
  const at = keyAt(asset, r);
  const p = keyPath(asset, r);
  if (!at || !p || !Number.isFinite(perSecond)) return [];
  const k = at.key;
  const mode = k.tangentMode ?? 'auto';
  const field =
    mode === 'user' && side === 'both'
      ? 'tangent'
      : mode === 'break' && side !== 'both'
        ? side === 'in'
          ? 'inTangent'
          : 'outTangent'
        : null;
  if (!field || (k[field] ?? 0) === perSecond) return [];
  return [{ op: 'set', path: [...p, field], value: perSecond }];
}

/** The name of the curve a key is on, as the rows show it (`Position x`); the curve id when it does not resolve. */
export function keyCurveName(
  asset: TimelineAsset,
  ref: KeyRef,
  colours?: ReadonlySet<string> | null,
): string {
  const found = resolveKeyRef(asset, ref);
  const track = asset.tracks.find((t) => t.id === ref.trackId);
  const curve = found?.clip.curves?.[found.curveIndex];
  if (!track || !curve || (track.kind !== 'property' && track.kind !== 'param')) return ref.curve;
  return curveRowLabel(track, curve, colours);
}
