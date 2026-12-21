/**
 * Timeline panel gestures on clips, ease handles, the timeline duration and tracks (decision
 * 0029 §1, §7, D5; clip rules 0028 §2-§3). Pure functions of the drag-start document: each
 * returns the ops for one pointer position, the caller passes them to `replaceDocTx`. The ops
 * never make the document invalid (`checkTimelineDoc`).
 *
 * Rules (0029 §7 "Invalid drag positions", plus the choices the task left open):
 * - Every dragged edge / start lands on a display frame, unless a bound stops it first.
 * - Clip move: stops at the neighbours' edges (no overlap, no jumping over), start >= 0; the
 *   keys move with the clip (their ticks are clip-relative).
 * - Clip resize: the start edge stops at the previous clip's end (and 0), the end edge at the next
 *   clip's start; the duration stays >= max(easeIn + easeOut, 1 frame). Trimming the START keeps
 *   the keys at their absolute time (UE section trim): their relative ticks shift by the start
 *   change, so keys may end up outside the clip (kept, not deleted).
 * - Ease handles: clamped to 0 .. duration - (the other side's ticks); an ease > 0 sets that
 *   side's extrapolation to `none` when it is not already (0028 §3). Activation clips have no ease.
 * - Duration: >= 1 frame. Clips past the end are kept.
 * `blocked` in a result says a bound stopped the pointer (the panel marks the item).
 */
import {
  INT32_MAX,
  type DocOp,
  type TimelineAsset,
  type TimelineTrack,
} from '@render-riff/timeline';
import { snapTargetFor } from './time-unit';
import { snapEditTick } from './view-model-time';
import { clipPath, findClip, type ClipRef, type GestureClip, type KeyRef } from './gesture-refs';
import { isRetimedClip, RETIMED_START_MESSAGE } from './key-clip';

export type EdgeResult = {
  ops: DocOp[];
  /** The new value of the dragged quantity (start, edge tick, ease ticks or duration). */
  value: number;
  blocked: boolean;
  /** Why the drag is blocked, when a bound is not the whole story (shown while invalid). */
  message?: string;
};

const clampB = (v: number, lo: number, hi: number): { v: number; blocked: boolean } =>
  v < lo ? { v: lo, blocked: true } : v > hi ? { v: hi, blocked: true } : { v, blocked: false };

function neighbours(
  clips: readonly GestureClip[],
  index: number,
): { prevEnd: number; nextStart: number } {
  const prev = clips[index - 1];
  const next = clips[index + 1];
  return {
    prevEnd: prev ? prev.start + prev.duration : 0,
    nextStart: next ? next.start : INT32_MAX,
  };
}

const easeTicks = (c: GestureClip): { a: number; b: number } => ({
  a: c.easeIn?.ticks ?? 0,
  b: c.easeOut?.ticks ?? 0,
});

/** Move a clip so its start lands on the frame nearest to start + `pointerDelta`. */
export function clipMoveOps(
  start: TimelineAsset,
  tpf: number,
  ref: ClipRef,
  pointerDelta: number,
): EdgeResult | null {
  const found = findClip(start, ref);
  if (!found) return null;
  const { clip, track, index } = found;
  const n = neighbours(track.clips as GestureClip[], index);
  const target = snapEditTick(clip.start + pointerDelta, snapTargetFor(start, tpf));
  const { v, blocked } = clampB(target, n.prevEnd, n.nextStart - clip.duration);
  const ops: DocOp[] =
    v === clip.start ? [] : [{ op: 'set', path: [...clipPath(ref), 'start'], value: v }];
  return { ops, value: v, blocked };
}

export type ResizeResult = EdgeResult & {
  /** Start trims only: the tick shift applied to the clip's keys (subtract from key refs). */
  shift: number;
};

/** Drag a clip edge to the frame nearest to the edge + `pointerDelta`. */
export function clipResizeOps(
  start: TimelineAsset,
  tpf: number,
  ref: ClipRef,
  side: 'start' | 'end',
  pointerDelta: number,
): ResizeResult | null {
  const found = findClip(start, ref);
  if (!found) return null;
  const { clip, track, index } = found;
  const n = neighbours(track.clips as GestureClip[], index);
  const { a, b } = easeTicks(clip);
  // Never below what the clip has now (a sub-frame clip from the API stays valid).
  const minDur = Math.max(a + b, Math.min(tpf, clip.duration), 1);
  const end = clip.start + clip.duration;
  const base = clipPath(ref);

  if (side === 'end') {
    const target = snapEditTick(end + pointerDelta, snapTargetFor(start, tpf));
    const { v, blocked } = clampB(target, clip.start + minDur, n.nextStart);
    const ops: DocOp[] =
      v === end ? [] : [{ op: 'set', path: [...base, 'duration'], value: v - clip.start }];
    return { ops, value: v, blocked, shift: 0 };
  }

  // LS3 (Q-LS3 a): the start of a clip with speed / loop stays; the drag says why (LSR)
  if (isRetimedClip(clip))
    return {
      ops: [],
      value: clip.start,
      blocked: true,
      shift: 0,
      message: RETIMED_START_MESSAGE,
    };
  const target = snapEditTick(clip.start + pointerDelta, snapTargetFor(start, tpf));
  const { v, blocked } = clampB(target, n.prevEnd, end - minDur);
  const shift = v - clip.start;
  if (shift === 0) return { ops: [], value: v, blocked, shift: 0 };
  const ops: DocOp[] = [
    { op: 'set', path: [...base, 'start'], value: v },
    { op: 'set', path: [...base, 'duration'], value: end - v },
  ];
  clip.curves?.forEach((c, i) =>
    ops.push({
      op: 'set',
      path: [...base, 'curves', i, 'keys'],
      value: c.keys.map((k) => ({ ...k, tick: k.tick - shift })),
    }),
  );
  return { ops, value: v, blocked, shift };
}

/** Key refs after a start trim of `ref` by `shift` ticks (refs of other clips unchanged). */
export function shiftKeyRefs(refs: readonly KeyRef[], ref: ClipRef, shift: number): KeyRef[] {
  if (shift === 0) return [...refs];
  return refs.map((r) =>
    r.trackId === ref.trackId && r.clipId === ref.clipId ? { ...r, tick: r.tick - shift } : r,
  );
}

const defaultExtrapolation = (t: TimelineTrack): 'hold' | 'none' =>
  t.kind === 'property' ? 'hold' : 'none';

/** Drag an ease handle (`in` at start + easeIn, `out` at end - easeOut) by `pointerDelta`. */
export function easeHandleOps(
  start: TimelineAsset,
  tpf: number,
  ref: ClipRef,
  side: 'in' | 'out',
  pointerDelta: number,
): EdgeResult | null {
  const found = findClip(start, ref);
  if (!found || found.track.kind === 'activation') return null;
  const { clip, track } = found;
  const { a, b } = easeTicks(clip);
  const end = clip.start + clip.duration;
  const handle = side === 'in' ? clip.start + a : end - b;
  const pos = snapEditTick(handle + pointerDelta, snapTargetFor(start, tpf));
  const raw = side === 'in' ? pos - clip.start : end - pos;
  const { v, blocked } = clampB(raw, 0, clip.duration - (side === 'in' ? b : a));
  const cur = side === 'in' ? a : b;
  if (v === cur) return { ops: [], value: v, blocked };
  const field = side === 'in' ? 'easeIn' : 'easeOut';
  const extField = side === 'in' ? 'preExtrapolation' : 'postExtrapolation';
  const base = clipPath(ref);
  const old = clip[field];
  const ops: DocOp[] = [{ op: 'set', path: [...base, field], value: { ...old, ticks: v } }];
  if (v > 0 && (clip[extField] ?? defaultExtrapolation(track)) !== 'none')
    ops.push({ op: 'set', path: [...base, extField], value: 'none' });
  return { ops, value: v, blocked };
}

/** Drag the timeline end to the frame nearest to duration + `pointerDelta` (>= 1 frame). */
export function durationOps(start: TimelineAsset, tpf: number, pointerDelta: number): EdgeResult {
  const target = snapEditTick(start.duration + pointerDelta, snapTargetFor(start, tpf));
  const { v, blocked } = clampB(target, Math.min(tpf, start.duration), INT32_MAX);
  const ops: DocOp[] = v === start.duration ? [] : [{ op: 'set', path: ['duration'], value: v }];
  return { ops, value: v, blocked };
}

/** Add a track (`+ Track`, 0029 §7): appended, or inserted at `index`. Refused on a duplicate id. */
export function addTrackOps(
  start: TimelineAsset,
  track: TimelineTrack,
  index?: number,
): DocOp[] | null {
  if (start.tracks.some((t) => t.id === track.id)) return null;
  return [
    { op: 'insert', path: ['tracks'], ...(index === undefined ? {} : { index }), value: track },
  ];
}

/** Remove tracks by id (unknown ids are ignored). */
export function removeTracksOps(start: TimelineAsset, trackIds: readonly string[]): DocOp[] {
  const ids = new Set(trackIds);
  return start.tracks
    .filter((t) => ids.has(t.id))
    .map((t) => ({ op: 'remove', path: ['tracks', t.id] }));
}

/** A track id not used in the document: `<base>`, else `<base>-2`, `<base>-3`, ... */
export function uniqueTrackId(start: TimelineAsset, base: string): string {
  const used = new Set(start.tracks.map((t) => t.id));
  if (!used.has(base)) return base;
  for (let i = 2; ; i++) if (!used.has(`${base}-${i}`)) return `${base}-${i}`;
}
