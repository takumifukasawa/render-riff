/**
 * Timeline panel editing, the detail row (TB7b, decision 0029 §7 / D7): what the row shows for
 * the selection and the ops of its fields. One key: value, interpolation, ease. Several keys:
 * interpolation (and ease) for all. One clip: ease in / out (display frames and easing) and
 * extrapolation. The timeline duration field. Plain data + functions; values are checked by the
 * document's validation when applied (a refusal is shown by the panel).
 */
import {
  NAMED_EASINGS,
  type DocOp,
  type EasingRef,
  type Extrapolation,
  type Interpolation,
  type KeyValue,
  type NamedEasing,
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

export const INTERPOLATIONS: readonly Interpolation[] = ['constant', 'linear', 'cubic', 'ease'];
/** The ease a key or clip gets when none is set. */
export const DEFAULT_EASE: NamedEasing = 'sineInOut';
export { NAMED_EASINGS };

export type KeyDetail = {
  kind: 'key';
  ref: KeyRef;
  key: TimelineKey;
  /** Absolute tick of the key. */
  tick: number;
  /** A number value (the value field and every interpolation); else constant only. */
  numeric: boolean;
};
export type KeysDetail = {
  kind: 'keys';
  refs: KeyRef[];
  interpolation: Interpolation | null;
  ease: EasingRef | null;
  /** Every key holds a number. */
  numeric: boolean;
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
};
export type Detail = KeyDetail | KeysDetail | ClipDetail;

const defaultExtrapolation = (kind: string): Extrapolation =>
  kind === 'property' ? 'hold' : 'none';

function keyAt(asset: TimelineAsset, r: KeyRef): { key: TimelineKey; tick: number } | null {
  const at = resolveKeyRef(asset, r);
  if (!at) return null;
  return { key: at.clip.curves![at.curveIndex]!.keys[at.keyIndex]!, tick: at.clip.start + r.tick };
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
      };
    }
    const i0 = found[0]!.at.key.interpolation;
    const e0 = found[0]!.at.key.ease ?? null;
    return {
      kind: 'keys',
      refs: found.map((x) => x.ref),
      interpolation: found.every((x) => x.at.key.interpolation === i0) ? i0 : null,
      ease: found.every((x) => (x.at.key.ease ?? null) === e0) ? e0 : null,
      numeric: found.every((x) => typeof x.at.key.value === 'number'),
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
  ease?: NamedEasing,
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
  ease: NamedEasing,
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
