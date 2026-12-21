/**
 * Clip operations (decision 0035): split at a tick, add a clip in a gap, duplicate, copy / paste,
 * trim the start / end to a tick. Pure functions of a document: each returns the ops of ONE
 * `timeline.apply` (one undo step), or a refusal with a reason code and a short English message.
 * The ops never make the document invalid (`checkTimelineDoc`). Plain data + functions.
 *
 * Rules:
 * - No overlap inside a track (0035 §3): an operation that would overlap is refused (`overlap` /
 *   `no-room`), never clamped.
 * - Length lower bound (0029 §7): a clip stays >= max(easeIn + easeOut, 1 frame) (a sub-frame clip
 *   from the API keeps what it has).
 * - Trimming the start keeps the keys at their absolute times (their relative ticks shift; keys may
 *   end up outside the clip, kept), as the start-edge drag (`clipResizeOps`).
 * - Split (0035 §1) partitions the keys: before the cut -> left clip, at / after -> right clip
 *   (re-based to the right clip's start). A key at the cut is added on both sides when the curve
 *   has keys on the other side, so the evaluation does not change: its value is the curve's value
 *   there and, on cubic segments, a `user` tangent with the curve's slope (0033 U4); `auto` keys
 *   next to the cut whose tangent would change with the new neighbour are frozen to `user` with
 *   their current slope. Exact for constant / linear / cubic segments; an `ease` segment cut in
 *   two keeps its easing on both halves (the shape changes). A cut inside the clip's ease in / out
 *   is refused. The left clip keeps easeIn and pre extrapolation, the right one easeOut and post;
 *   on property tracks the left post and the right pre are `hold`; on param / activation tracks
 *   they stay unset (the track default `none`).
 * - New clips get an id unique in the file: `<track id>.clip`, `<track id>.clip-2`, ...
 * - Speed / loop (LS3, f2-w2 draft Q-LS3 a / Q-LS7 a): a clip with speed ≠ 1 or a loop is not split
 *   and its start is not trimmed (`retimed`); its end trims, duplicate and paste keep the fields. A
 *   speed change keeps the content (`duration·speed`), so the length follows (`overlap` refused);
 *   a loop change keeps the length (the loop fills the clip). Curve clips only (Q-LS6 a).
 */
import {
  bindCurve,
  bindEasings,
  createClipSample,
  curveKeyIndex,
  curveSlopeAt,
  evalCurve,
  INTERP_CUBIC,
  sampleClips,
  localTickAt,
  speedMilliOf,
  type BoundCurve,
  type BoundEasings,
  type DocOp,
  type TimelineAsset,
  type TimelineKey,
  type TrackKind,
} from '@render-riff/timeline';
import { uniqueFileId } from './edit-tracks';
import {
  clipPath,
  findClip,
  findTrack,
  type AnyCurve,
  type ClipRef,
  type ClipTrack,
  type GestureClip,
} from './gesture-refs';
import { snapTargetFor } from './time-unit';
import { snapEditTick } from './view-model-time';

export type ClipEditReason =
  /** No track with that id. */
  | 'no-track'
  /** No clip with that id on the track. */
  | 'no-clip'
  /** An event track holds markers, not clips. */
  | 'not-clip-track'
  /** Split: the tick is outside the clip. */
  | 'outside-clip'
  /** Split: the tick is on the clip's start or end. */
  | 'at-edge'
  /** Split: the tick is inside the clip's ease in / out. */
  | 'in-ease'
  /** The clip (or a part of it) would be under max(easeIn + easeOut, 1 frame). */
  | 'too-short'
  /** Add: the tick is inside a clip. */
  | 'in-clip'
  /** Add: the gap at the tick is shorter than 1 frame. */
  | 'gap-too-short'
  /** Duplicate: the gap after the clip is shorter than the clip. */
  | 'no-room'
  /** Paste / trim: the clip would overlap another clip. */
  | 'overlap'
  /** The tick is before 0 (or, to add a clip, at / after the timeline end). */
  | 'outside-timeline'
  /** Paste: the clipboard holds a clip of another track kind. */
  | 'kind-mismatch'
  /** Split / start trim of a clip with speed ≠ 1 or a loop (Q-LS3 a). */
  | 'retimed'
  /** Speed / loop on an activation clip (Q-LS6 a). */
  | 'not-curve-clip'
  /** Speed outside 0.01..100 or with more than 3 decimals. */
  | 'bad-speed'
  /** Loop length not a whole number of ticks > 0. */
  | 'bad-loop';

export type ClipEditRefusal = { ok: false; reason: ClipEditReason; message: string };
/** `clip`: the clip the operation made or changed (select it). */
export type ClipEditResult =
  | {
      ok: true;
      ops: DocOp[];
      clip: ClipRef;
      /** Split: the cut fell inside an `ease` segment, whose shape changes (0035 amendment). */
      reshapedEase?: true;
    }
  | ClipEditRefusal;

/** A copied clip: plain JSON, no references to the document it came from. */
/** `trackId`: the track it was copied from (the paste fallback target while that track exists). */
export type ClipClipboard = {
  kind: Exclude<TrackKind, 'event'>;
  trackId: string;
  clip: GestureClip;
};

const MESSAGES: Record<ClipEditReason, string> = {
  'no-track': 'no such track',
  'no-clip': 'no such clip',
  'not-clip-track': 'an event track has no clips',
  'outside-clip': 'the playhead is outside the clip',
  'at-edge': "the playhead is on the clip's edge",
  'in-ease': "the playhead is inside the clip's ease in / out",
  'too-short': 'the clip would be shorter than its ease in + out or 1 frame',
  'in-clip': 'the playhead is inside a clip',
  'gap-too-short': 'the gap is shorter than 1 frame',
  'no-room': 'not enough room after the clip',
  overlap: 'the clip would overlap another clip',
  'outside-timeline': 'the playhead is outside the timeline',
  'kind-mismatch': 'the copied clip is for another kind of track',
  retimed: 'the clip has speed or a loop: set speed 1 and turn the loop off first',
  'not-curve-clip': 'an activation clip has no speed or loop',
  'bad-speed': 'speed must be a number in 0.01..100 with at most 3 decimals',
  'bad-loop': 'the loop length must be a whole number of ticks > 0',
};

/** Speed ≠ 1 or a loop: the clip-local time is not `t − start` (as `isRetimedClip`, key-clip.ts). */
const retimed = (c: GestureClip): boolean => c.loop !== undefined || speedMilliOf(c) !== 1000;

const refuse = (reason: ClipEditReason, message = MESSAGES[reason]): ClipEditRefusal => ({
  ok: false,
  reason,
  message,
});

const clean = (v: number): number => (v === 0 ? 0 : Number(v.toPrecision(12)));
const copyJson = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;
const clipEnd = (c: GestureClip): number => c.start + c.duration;
const isCurveTrack = (t: ClipTrack): boolean => t.kind !== 'activation';
const clipsPath = (trackId: string): (string | number)[] => ['tracks', trackId, 'clips'];

/** The shortest length the clip may get (0029 §7; never below what a sub-frame clip has now). */
function minDuration(c: GestureClip, tpf: number): number {
  return Math.max((c.easeIn?.ticks ?? 0) + (c.easeOut?.ticks ?? 0), Math.min(tpf, c.duration), 1);
}

function lookup(
  asset: TimelineAsset,
  ref: ClipRef,
): { track: ClipTrack; clip: GestureClip; index: number } | ClipEditRefusal {
  const t = findTrack(asset, ref.trackId);
  if (!t) return refuse('no-track');
  if (t.kind === 'event') return refuse('not-clip-track');
  return findClip(asset, ref) ?? refuse('no-clip');
}

function lookupTrack(asset: TimelineAsset, trackId: string): ClipTrack | ClipEditRefusal {
  const t = findTrack(asset, trackId);
  if (!t) return refuse('no-track');
  return t.kind === 'event' ? refuse('not-clip-track') : t;
}

const newClipId = (asset: TimelineAsset, trackId: string): string =>
  uniqueFileId(asset, `${trackId}.clip`);

/** Index at which a clip starting at `start` is inserted (clips stay in start order). */
const insertIndex = (clips: readonly GestureClip[], start: number): number => {
  let i = 0;
  while (i < clips.length && clips[i]!.start < start) i++;
  return i;
};

/** True when [start, end) overlaps a clip of `clips` other than `except`. */
const overlaps = (
  clips: readonly GestureClip[],
  start: number,
  end: number,
  except?: GestureClip,
): boolean => clips.some((c) => c !== except && c.start < end && start < clipEnd(c));

function insertClipOps(track: ClipTrack, clip: GestureClip): DocOp[] {
  const index = insertIndex(track.clips as GestureClip[], clip.start);
  return [{ op: 'insert', path: clipsPath(track.id), index, value: clip }];
}

// ---- split -------------------------------------------------------------------------------------

const isNumberCurve = (c: AnyCurve): boolean => typeof c.keys[0]?.value === 'number';
const isAuto = (key: TimelineKey): boolean => (key.tangentMode ?? 'auto') === 'auto';
const userTangent = (slope: number): Partial<TimelineKey> => ({
  tangentMode: 'user',
  tangent: clean(slope),
});
/** A key with its tangent fields removed (the caller sets new ones). */
function withoutTangents(key: TimelineKey): TimelineKey {
  const rest = { ...key };
  delete rest.tangentMode;
  delete rest.tangent;
  delete rest.inTangent;
  delete rest.outTangent;
  return rest;
}
/** The interpolation fields of `key` (ease kept with `ease`). */
const modeOf = (key: TimelineKey): Pick<TimelineKey, 'interpolation' | 'ease'> =>
  key.interpolation === 'ease' && key.ease !== undefined
    ? { interpolation: 'ease', ease: key.ease }
    : { interpolation: key.interpolation };

/**
 * An inner `auto` key whose tangent depends on a neighbour that the split replaces: frozen to
 * `user` with its current slope when a cubic segment uses it.
 */
function frozen(keys: readonly TimelineKey[], b: BoundCurve, i: number): TimelineKey {
  const key = keys[i]!;
  const n = keys.length;
  if (!isAuto(key) || i === 0 || i === n - 1) return key;
  if (b.modes[i - 1] !== INTERP_CUBIC && b.modes[i] !== INTERP_CUBIC) return key;
  return { ...withoutTangents(key), ...userTangent(b.inTangents[i]!) };
}

/** Split one curve at clip-relative `cut`: the left keys and the right keys (re-based). */
function splitCurve(
  c: AnyCurve,
  cut: number,
  tickResolution: number,
  easings: BoundEasings,
): { left: TimelineKey[]; right: TimelineKey[] } {
  const keys = c.keys;
  const n = keys.length;
  if (n === 0) return { left: [], right: [] };
  const b = bindCurve(keys, tickResolution, easings);
  const number = isNumberCurve(c);
  let j = 0; // first key at / after the cut
  while (j < n && keys[j]!.tick < cut) j++;
  const atCut = j < n && keys[j]!.tick === cut;
  const value = number ? clean(evalCurve(b, cut)) : keys[curveKeyIndex(b, cut)]!.value;

  const left = keys
    .slice(0, j)
    .map((_, i) => (i === j - 1 && j < n ? frozen(keys, b, i) : keys[i]!));
  if (j < n) {
    // keys at / after the cut exist: the left clip ends on a key at the cut
    const src = atCut ? keys[j]! : (keys[j - 1] ?? keys[j]!);
    let key: TimelineKey = { tick: cut, value: atCut ? keys[j]!.value : value, ...modeOf(src) };
    if (number && j > 0 && b.modes[j - 1] === INTERP_CUBIC)
      key = { ...key, ...userTangent(atCut ? b.inTangents[j]! : curveSlopeAt(b, cut)) };
    left.push(key);
  }

  const right: TimelineKey[] = [];
  if (j > 0 && !atCut) {
    // keys before the cut exist: the right clip starts on a key at the cut
    let key: TimelineKey = { tick: 0, value, ...modeOf(keys[j - 1]!) };
    if (number && j < n && b.modes[j - 1] === INTERP_CUBIC)
      key = { ...key, ...userTangent(curveSlopeAt(b, cut)) };
    right.push(key);
  }
  for (let i = j; i < n; i++) {
    let key = keys[i]!;
    if (i === j && atCut && j > 0) {
      // the key at the cut becomes the right clip's first key: keep its out slope
      if (number && isAuto(key) && j < n - 1 && b.modes[j] === INTERP_CUBIC)
        key = { ...withoutTangents(key), ...userTangent(b.outTangents[j]!) };
    } else if (i === j && !atCut && j > 0) key = frozen(keys, b, i);
    right.push({ ...key, tick: key.tick - cut });
  }
  return { left, right };
}

/** Split the clip at absolute `tick` (0035 §1). */
export function splitClip(
  asset: TimelineAsset,
  tpf: number,
  ref: ClipRef,
  tick: number,
): ClipEditResult {
  const found = lookup(asset, ref);
  if ('ok' in found) return found;
  const { track, clip, index } = found;
  if (retimed(clip))
    return refuse(
      'retimed',
      'a clip with speed or a loop cannot be split: set speed 1 and turn the loop off first',
    );
  const end = clipEnd(clip);
  if (tick < clip.start || tick > end) return refuse('outside-clip');
  if (tick === clip.start || tick === end) return refuse('at-edge');
  const cut = tick - clip.start;
  if (cut < (clip.easeIn?.ticks ?? 0) || clip.duration - cut < (clip.easeOut?.ticks ?? 0))
    return refuse('in-ease');
  const oneFrame = Math.min(tpf, clip.duration);
  if (cut < oneFrame || clip.duration - cut < oneFrame) return refuse('too-short');

  const { easeIn, easeOut, preExtrapolation, postExtrapolation, curves, ...base } = copyJson(clip);
  const id = newClipId(asset, track.id);
  const left: GestureClip = { ...base, duration: cut };
  const right: GestureClip = { ...base, id, start: tick, duration: clip.duration - cut };
  if (easeIn) left.easeIn = easeIn;
  if (easeOut) right.easeOut = easeOut;
  if (preExtrapolation) left.preExtrapolation = preExtrapolation;
  if (postExtrapolation) right.postExtrapolation = postExtrapolation;
  // Only property tracks default to `hold`; on param / activation tracks the cut side keeps the
  // track default (`none`), so a later trim does not make the value stick in the gap (0035 amendment).
  if (track.kind === 'property') {
    left.postExtrapolation = 'hold';
    right.preExtrapolation = 'hold';
  }
  if (curves) {
    const easings = bindEasings(asset.easings);
    const parts = curves.map((c) => ({ c, ...splitCurve(c, cut, asset.tickResolution, easings) }));
    left.curves = parts.map(({ c, left: keys }) => ({ ...c, keys }) as AnyCurve);
    right.curves = parts.map(({ c, right: keys }) => ({ ...c, keys }) as AnyCurve);
  }
  const reshapedEase = (clip.curves ?? []).some((c) =>
    c.keys.some(
      (key, i) =>
        key.interpolation === 'ease' && key.tick < cut && (c.keys[i + 1]?.tick ?? -1) > cut,
    ),
  );
  return {
    ok: true,
    ops: [
      { op: 'set', path: clipPath(ref), value: left },
      { op: 'insert', path: clipsPath(track.id), index: index + 1, value: right },
    ],
    clip: { trackId: track.id, clipId: id },
    ...(reshapedEase ? { reshapedEase: true as const } : {}),
  };
}

// ---- add in a gap ------------------------------------------------------------------------------

/** One key holding `value` (numbers `cubic`, others `constant`). */
const holdKey = (value: TimelineKey['value']): TimelineKey => ({
  tick: 0,
  value,
  interpolation: typeof value === 'number' ? 'cubic' : 'constant',
});

/** The curves of `src` sampled at its relative `r` (its local `u`), each as one key. */
function heldCurves(
  asset: TimelineAsset,
  src: GestureClip,
  r: number,
  easings: BoundEasings,
): AnyCurve[] {
  return (src.curves ?? [])
    .filter((c) => c.keys.length > 0)
    .map((c) => {
      const b = bindCurve(c.keys, asset.tickResolution, easings);
      const u = localTickAt(src, r);
      const v = isNumberCurve(c) ? clean(evalCurve(b, u)) : c.keys[curveKeyIndex(b, u)]!.value;
      return { ...copyJson(c), keys: [holdKey(v)] } as AnyCurve;
    });
}

/**
 * `+ Clip` (0035 §2, §5): a clip in the gap containing absolute `tick`, the whole gap when it is at
 * most `maxLen` (default 2 s), else `maxLen` long starting at `tick` (earlier near the gap end).
 * The gap ends at the next clip or the timeline end. On curve tracks the clip holds what the
 * track shows at its start (each curve of the shown clip as one key, extrapolation `hold`); when
 * nothing shows there it takes the nearest clip's edge values with extrapolation `none`.
 */
export function addClipInGap(
  asset: TimelineAsset,
  tpf: number,
  trackId: string,
  tick: number,
  maxLen: number = 2 * asset.tickResolution,
): ClipEditResult {
  const track = lookupTrack(asset, trackId);
  if ('ok' in track) return track;
  if (tick < 0 || tick >= asset.duration) return refuse('outside-timeline');
  const clips = track.clips as GestureClip[];
  if (clips.some((c) => c.start <= tick && tick < clipEnd(c))) return refuse('in-clip');
  const next = insertIndex(clips, tick + 1);
  const prevClip = clips[next - 1];
  const nextClip = clips[next];
  const gap0 = prevClip ? clipEnd(prevClip) : 0;
  const gap1 = Math.min(nextClip ? nextClip.start : asset.duration, asset.duration);
  if (gap1 - gap0 < Math.min(tpf, maxLen) || gap1 - gap0 < 1) return refuse('gap-too-short');
  let start = gap0;
  let duration = gap1 - gap0;
  if (duration > maxLen) {
    start = Math.max(gap0, Math.min(snapEditTick(tick, snapTargetFor(asset, tpf)), gap1 - maxLen));
    duration = maxLen;
  }
  const id = newClipId(asset, track.id);
  const clip: GestureClip = { id, start, duration };
  if (isCurveTrack(track)) {
    const easings = bindEasings(asset.easings);
    const s = createClipSample();
    const shown = sampleClips(clips, start, s, track.kind === 'property' ? 'hold' : 'none');
    if (shown) clip.curves = heldCurves(asset, clips[s.index]!, s.r, easings);
    else if (prevClip) clip.curves = heldCurves(asset, prevClip, prevClip.duration, easings);
    else clip.curves = nextClip ? heldCurves(asset, nextClip, 0, easings) : [];
    clip.preExtrapolation = shown ? 'hold' : 'none';
    clip.postExtrapolation = shown ? 'hold' : 'none';
  }
  return { ok: true, ops: insertClipOps(track, clip), clip: { trackId: track.id, clipId: id } };
}

// ---- duplicate / copy / paste ------------------------------------------------------------------

/** Duplicate the clip right after itself; refused when the gap after it is shorter than it. */
export function duplicateClip(asset: TimelineAsset, ref: ClipRef): ClipEditResult {
  const found = lookup(asset, ref);
  if ('ok' in found) return found;
  const { track, clip, index } = found;
  const next = (track.clips as GestureClip[])[index + 1];
  const room = (next ? next.start : asset.duration) - clipEnd(clip);
  if (room < clip.duration) return refuse('no-room');
  const id = newClipId(asset, track.id);
  const copy: GestureClip = { ...copyJson(clip), id, start: clipEnd(clip) };
  return {
    ok: true,
    ops: [{ op: 'insert', path: clipsPath(track.id), index: index + 1, value: copy }],
    clip: { trackId: track.id, clipId: id },
  };
}

/** Copy a clip to plain data (Mod+C). */
export function copyClip(
  asset: TimelineAsset,
  ref: ClipRef,
): { ok: true; clipboard: ClipClipboard } | ClipEditRefusal {
  const found = lookup(asset, ref);
  if ('ok' in found) return found;
  return {
    ok: true,
    clipboard: { kind: found.track.kind, trackId: found.track.id, clip: copyJson(found.clip) },
  };
}

/** Paste a copied clip on the track starting at absolute `tick` (Mod+V); no overlap. */
export function pasteClip(
  asset: TimelineAsset,
  trackId: string,
  clipboard: ClipClipboard,
  tick: number,
): ClipEditResult {
  const track = lookupTrack(asset, trackId);
  if ('ok' in track) return track;
  if (clipboard.kind !== track.kind)
    return refuse(
      'kind-mismatch',
      `a ${clipboard.kind} clip cannot be pasted on a ${track.kind} track`,
    );
  if (tick < 0) return refuse('outside-timeline');
  const d = clipboard.clip.duration;
  if (overlaps(track.clips as GestureClip[], tick, tick + d)) return refuse('overlap');
  const id = newClipId(asset, track.id);
  const clip: GestureClip = { ...copyJson(clipboard.clip), id, start: tick };
  return { ok: true, ops: insertClipOps(track, clip), clip: { trackId: track.id, clipId: id } };
}

// ---- trim --------------------------------------------------------------------------------------

/**
 * Set the clip's start to absolute `tick` (Alt+[; shrink or extend), the end stays and the keys
 * keep their absolute times. Same tick: no ops.
 */
export function trimClipStart(
  asset: TimelineAsset,
  tpf: number,
  ref: ClipRef,
  tick: number,
): ClipEditResult {
  const found = lookup(asset, ref);
  if ('ok' in found) return found;
  const { track, clip } = found;
  const out = { trackId: track.id, clipId: clip.id };
  if (tick === clip.start) return { ok: true, ops: [], clip: out };
  if (retimed(clip))
    return refuse(
      'retimed',
      'the start of a clip with speed or a loop cannot be trimmed: trim its end, or set speed 1 and turn the loop off first',
    );
  if (tick < 0) return refuse('outside-timeline');
  const end = clipEnd(clip);
  if (end - tick < minDuration(clip, tpf)) return refuse('too-short');
  if (overlaps(track.clips as GestureClip[], tick, end, clip)) return refuse('overlap');
  const shift = tick - clip.start;
  const base = clipPath(ref);
  const ops: DocOp[] = [
    { op: 'set', path: [...base, 'start'], value: tick },
    { op: 'set', path: [...base, 'duration'], value: end - tick },
  ];
  clip.curves?.forEach((c, i) =>
    ops.push({
      op: 'set',
      path: [...base, 'curves', i, 'keys'],
      value: c.keys.map((k) => ({ ...k, tick: k.tick - shift })),
    }),
  );
  return { ok: true, ops, clip: out };
}

/** Set the clip's end to absolute `tick` (Alt+]; shrink or extend). Same tick: no ops. */
export function trimClipEnd(
  asset: TimelineAsset,
  tpf: number,
  ref: ClipRef,
  tick: number,
): ClipEditResult {
  const found = lookup(asset, ref);
  if ('ok' in found) return found;
  const { track, clip } = found;
  const out = { trackId: track.id, clipId: clip.id };
  if (tick === clipEnd(clip)) return { ok: true, ops: [], clip: out };
  if (tick - clip.start < minDuration(clip, tpf)) return refuse('too-short');
  if (overlaps(track.clips as GestureClip[], clip.start, tick, clip)) return refuse('overlap');
  return {
    ok: true,
    ops: [{ op: 'set', path: [...clipPath(ref), 'duration'], value: tick - clip.start }],
    clip: out,
  };
}

// ---- speed / loop (LS3) ------------------------------------------------------------------------

function curveClip(asset: TimelineAsset, ref: ClipRef) {
  const found = lookup(asset, ref);
  if ('ok' in found) return found;
  return found.track.kind === 'activation' ? refuse('not-curve-clip') : found;
}

/**
 * Set the clip's speed (Q-LS7 a): the content stays, the length becomes `duration·old / new`
 * (rounded to a tick); refused when it would overlap the next clip or get too short. Speed 1
 * removes the field. Keys and the loop keep their clip-local ticks.
 */
export function setClipSpeed(
  asset: TimelineAsset,
  tpf: number,
  ref: ClipRef,
  speed: number,
): ClipEditResult {
  const found = curveClip(asset, ref);
  if ('ok' in found) return found;
  const { track, clip } = found;
  const out = { trackId: track.id, clipId: clip.id };
  const milli = Math.round(speed * 1000);
  if (
    !Number.isFinite(speed) ||
    speed < 0.01 ||
    speed > 100 ||
    Math.abs(speed * 1000 - milli) > 1e-6
  )
    return refuse('bad-speed');
  const old = speedMilliOf(clip);
  if (milli === old) return { ok: true, ops: [], clip: out };
  const duration = Math.round((clip.duration * old) / milli);
  if (duration < minDuration(clip, tpf))
    return refuse(
      'too-short',
      `at speed ${milli / 1000} the clip would be too short (its length follows the content)`,
    );
  if (overlaps(track.clips as GestureClip[], clip.start, clip.start + duration, clip))
    return refuse(
      'overlap',
      `at speed ${milli / 1000} the clip would overlap the next clip (its length follows the content): make room after it first`,
    );
  const base = clipPath(ref);
  const ops: DocOp[] = [
    milli === 1000
      ? { op: 'remove', path: [...base, 'speed'] }
      : { op: 'set', path: [...base, 'speed'], value: milli / 1000 },
    { op: 'set', path: [...base, 'duration'], value: duration },
  ];
  return { ok: true, ops, clip: out };
}

/** The loop length a new loop gets (Q-LS5 a): the last key tick, at least one frame. */
export function loopDefaultTicks(clip: GestureClip, tpf: number): number {
  let last = 0;
  for (const c of clip.curves ?? []) last = Math.max(last, c.keys[c.keys.length - 1]?.tick ?? 0);
  return Math.max(last, tpf, 1);
}

/**
 * Set the clip's loop length in clip-local ticks (`null` turns the loop off; absent: the default,
 * `loopDefaultTicks`). The clip length stays: the loop fills it (Q-LS1 a).
 */
export function setClipLoop(
  asset: TimelineAsset,
  tpf: number,
  ref: ClipRef,
  ticks?: number | null,
): ClipEditResult {
  const found = curveClip(asset, ref);
  if ('ok' in found) return found;
  const { track, clip } = found;
  const out = { trackId: track.id, clipId: clip.id };
  const path = [...clipPath(ref), 'loop'];
  if (ticks === null)
    return { ok: true, ops: clip.loop ? [{ op: 'remove', path }] : [], clip: out };
  const t = ticks ?? loopDefaultTicks(clip, tpf);
  if (!Number.isInteger(t) || t <= 0) return refuse('bad-loop');
  if (clip.loop?.ticks === t) return { ok: true, ops: [], clip: out };
  return { ok: true, ops: [{ op: 'set', path, value: { ticks: t } }], clip: out };
}
