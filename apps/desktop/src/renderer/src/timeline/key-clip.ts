/**
 * UX6 (decision 0035 amendment, 2026-12-15): the clip a key goes into. One rule for every path that
 * adds keys (Add key here, Curves double-click / Alt+click, `K` / + Key, the Inspector marker
 * `timeline.keyField`, Record): a key at a frame outside every clip of its track extends the
 * NEAREST clip of the track to cover the frame (the previous one's end to tick + 1 frame, or the
 * next one's start to the tick, keys kept at their absolute times as the 0029 start trim; the
 * extended side loses its ease, 0031 M2); a next clip with more than `MAX_LEFT_EXTENSION_KEYS`
 * keys is not shifted (the previous clip grows instead, else a new clip). With nothing to extend
 * a new clip is made around the frame, sized as `+ Clip` (`addClipInGap`: the whole gap up to
 * 2 s). No overlap (0035 §3): every plan stays inside the gap. Plain data + functions.
 *
 * LS2c (Q-LS3 a, 2026-12-21): a clip with speed ≠ 1 or loop never grows at its start (the shift
 * would move its cycles; a clip-in offset is not in v1): when it is the nearer clip, a new clip is
 * made in the gap instead. Its end grows as any clip's: content kept, the loop fills the new length.
 */
import { speedMilliOf, type DocOp, type TimelineAsset } from '@render-riff/timeline';
import {
  clipPath,
  findClipTrack,
  uniqueFileId,
  type ClipRef,
  type GestureClip,
} from './gesture-refs';
import { snapTargetFor } from './time-unit';
import { snapEditTick, type SnapTarget } from './view-model-time';

/** U7: a left extension shifts every key of the clip; above this many keys it is not done. */
export const MAX_LEFT_EXTENSION_KEYS = 2000;

/** Where the key goes (`clipId`: the clip holding the key once the plan is applied). */
export type KeyClipPlan =
  /** The tick is inside the clip. */
  | { readonly kind: 'clip'; readonly trackId: string; readonly clipId: string }
  /** The previous clip grows to the right up to tick + 1 frame (no key shift). */
  | {
      readonly kind: 'extend-end';
      readonly trackId: string;
      readonly clipId: string;
      readonly duration: number;
    }
  /** The next clip grows to the left, its keys shift by `shift`. */
  | {
      readonly kind: 'extend-start';
      readonly trackId: string;
      readonly clipId: string;
      readonly start: number;
      readonly duration: number;
      readonly shift: number;
    }
  /** A new clip at `index` without curves (the keys added next fill it). */
  | {
      readonly kind: 'new-clip';
      readonly trackId: string;
      readonly clipId: string;
      readonly index: number;
      readonly start: number;
      readonly duration: number;
    };

type PlanTrack = { readonly id: string; readonly clips: readonly GestureClip[] };

/** Speed ≠ 1 or loop: the clip-local time is not `t − start` (LS1). */
export const isRetimedClip = (c: { speed?: number; loop?: unknown }): boolean =>
  c.loop !== undefined || speedMilliOf(c) !== 1000;

/** The refusal text of a start edit (trim, split-less start drag) on a clip with speed / loop. */
export const RETIMED_START_MESSAGE =
  'the start of a clip with speed or a loop cannot be trimmed: trim its end, or set speed 1 and turn the loop off first';

const keyCount = (c: GestureClip): number =>
  (c.curves ?? []).reduce((n, x) => n + x.keys.length, 0);

/**
 * The span of a new clip in the gap `[gap0, gap1)` holding `tick` (as `+ Clip`, 0035 §2): the whole
 * gap when it is at most `maxLen`, else `maxLen` from the tick's frame (earlier near the gap end).
 */
export function gapClipSpan(
  gap0: number,
  gap1: number,
  tick: number,
  snap: SnapTarget,
  maxLen: number,
): { start: number; duration: number } {
  if (gap1 - gap0 <= maxLen) return { start: gap0, duration: gap1 - gap0 };
  const start = Math.max(gap0, Math.min(snapEditTick(tick, snap), gap1 - maxLen));
  return { start, duration: maxLen };
}

/** The clip plan for a key at absolute `tick` on a curve track (the rule in the header). */
export function planKeyClip(
  asset: TimelineAsset,
  track: PlanTrack,
  tick: number,
  tpf: number,
  maxLen: number = 2 * asset.tickResolution,
): KeyClipPlan {
  const clips = track.clips;
  let next = 0;
  while (next < clips.length && clips[next]!.start <= tick) next++;
  const prev = clips[next - 1];
  if (prev && tick < prev.start + prev.duration)
    return { kind: 'clip', trackId: track.id, clipId: prev.id };
  const nextClip = clips[next];
  const gap0 = prev ? prev.start + prev.duration : 0;
  const gap1 = nextClip ? nextClip.start : asset.duration;
  const retimedNext = !!nextClip && isRetimedClip(nextClip);
  const canShift = !!nextClip && !retimedNext && keyCount(nextClip) <= MAX_LEFT_EXTENSION_KEYS;
  // a retimed next clip that is nearer gets a new clip in the gap beside it (Q-LS3 a)
  const nextNearer = (canShift || retimedNext) && (!prev || gap1 - tick < tick - gap0);
  if (prev && !nextNearer) {
    const end = Math.min(tick + tpf, gap1);
    return { kind: 'extend-end', trackId: track.id, clipId: prev.id, duration: end - prev.start };
  }
  if (nextClip && canShift) {
    const shift = nextClip.start - tick;
    return {
      kind: 'extend-start',
      trackId: track.id,
      clipId: nextClip.id,
      start: tick,
      duration: nextClip.duration + shift,
      shift,
    };
  }
  const span = gapClipSpan(
    gap0,
    Math.min(gap1, asset.duration),
    tick,
    snapTargetFor(asset, tpf),
    maxLen,
  );
  return {
    kind: 'new-clip',
    trackId: track.id,
    clipId: uniqueFileId(asset, `${track.id}.clip`),
    index: next,
    ...span,
  };
}

/**
 * The target clip as it is once the plan is applied (keys shifted for `extend-start`; the extended
 * side's ease removed, 0031 M2). Null when the plan's clip is not on the track.
 */
export function plannedKeyClip<C extends GestureClip>(
  track: { readonly clips: readonly C[] } | undefined,
  plan: KeyClipPlan,
): C | null {
  if (plan.kind === 'new-clip')
    return {
      id: plan.clipId,
      start: plan.start,
      duration: plan.duration,
      curves: [],
    } as unknown as C;
  const clip = track?.clips.find((c) => c.id === plan.clipId);
  if (!clip) return null;
  if (plan.kind === 'clip') return clip;
  if (plan.kind === 'extend-end') {
    const out: C = { ...clip, duration: plan.duration };
    delete out.easeOut;
    return out;
  }
  const out: C = {
    ...clip,
    start: plan.start,
    duration: plan.duration,
    ...(clip.curves
      ? {
          curves: clip.curves.map((c) => ({
            ...c,
            keys: c.keys.map((k) => ({ ...k, tick: k.tick + plan.shift })),
          })),
        }
      : {}),
  };
  delete out.easeIn;
  return out;
}

/** The ease the plan removes (the extended side's, when the clip has one). */
export function removedKeyClipEase(
  track: PlanTrack | undefined,
  plan: KeyClipPlan,
): 'in' | 'out' | null {
  if (plan.kind !== 'extend-start' && plan.kind !== 'extend-end') return null;
  const c = track?.clips.find((x) => x.id === plan.clipId);
  if (plan.kind === 'extend-start') return c?.easeIn ? 'in' : null;
  return c?.easeOut ? 'out' : null;
}

/** The ops applying the plan to `track` (none for `clip`); keyed ops come after them. */
export function keyClipOps(track: PlanTrack | undefined, plan: KeyClipPlan): DocOp[] {
  const ref: ClipRef = { trackId: plan.trackId, clipId: plan.clipId };
  const ops: DocOp[] = [];
  if (plan.kind === 'clip') return ops;
  if (plan.kind === 'new-clip') {
    ops.push({
      op: 'insert',
      path: ['tracks', plan.trackId, 'clips'],
      index: plan.index,
      value: { id: plan.clipId, start: plan.start, duration: plan.duration, curves: [] },
    });
    return ops;
  }
  if (plan.kind === 'extend-end')
    ops.push({ op: 'set', path: [...clipPath(ref), 'duration'], value: plan.duration });
  else {
    ops.push(
      { op: 'set', path: [...clipPath(ref), 'start'], value: plan.start },
      { op: 'set', path: [...clipPath(ref), 'duration'], value: plan.duration },
    );
    const shifted = plannedKeyClip(track, plan);
    shifted?.curves?.forEach((c, i) =>
      ops.push({ op: 'set', path: [...clipPath(ref), 'curves', i, 'keys'], value: c.keys }),
    );
  }
  const ease = removedKeyClipEase(track, plan);
  if (ease === 'in') ops.push({ op: 'remove', path: [...clipPath(ref), 'easeIn'] });
  else if (ease === 'out') ops.push({ op: 'remove', path: [...clipPath(ref), 'easeOut'] });
  return ops;
}

export type EnsuredClip = {
  ok: true;
  /** The clip change (empty when a clip already holds the tick). */
  ops: DocOp[];
  clip: ClipRef;
  plan: KeyClipPlan;
  /** The document after `ops` (not validated: the ops keep it valid). */
  asset: TimelineAsset;
  made: 'clip' | 'extension' | null;
  easeRemoved: 'in' | 'out' | null;
};

/**
 * A clip of the curve track `trackId` holding absolute `tick` (already snapped to a frame): the
 * existing one, else the planned extension / new clip with its ops and the document after them.
 */
export function ensureClipAt(
  asset: TimelineAsset,
  tpf: number,
  trackId: string,
  tick: number,
): EnsuredClip | { ok: false; message: string } {
  const track = findClipTrack(asset, trackId);
  if (!track) return { ok: false, message: `no track ${trackId}` };
  if (track.kind === 'activation')
    return { ok: false, message: `a ${track.kind} track has no keys` };
  if (tick < 0 || tick >= asset.duration)
    return { ok: false, message: 'the frame is outside the timeline' };
  const t = track as unknown as { id: string; clips: GestureClip[] };
  const plan = planKeyClip(asset, t, tick, tpf);
  const clip = { trackId, clipId: plan.clipId };
  if (plan.kind === 'clip')
    return { ok: true, ops: [], clip, plan, asset, made: null, easeRemoved: null };
  const planned = plannedKeyClip(t, plan)!;
  const clips =
    plan.kind === 'new-clip'
      ? [...t.clips.slice(0, plan.index), planned, ...t.clips.slice(plan.index)]
      : t.clips.map((c) => (c.id === plan.clipId ? planned : c));
  const after = {
    ...asset,
    tracks: asset.tracks.map((x) => (x.id === trackId ? { ...x, clips } : x)),
  } as TimelineAsset;
  return {
    ok: true,
    ops: keyClipOps(t, plan),
    clip,
    plan,
    asset: after,
    made: plan.kind === 'new-clip' ? 'clip' : 'extension',
    easeRemoved: removedKeyClipEase(t, plan),
  };
}
