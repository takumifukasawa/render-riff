/**
 * Timeline panel gestures on keys (decision 0029 §1, §7, D2, D5): key move, key add at the
 * playhead, delete selection. Every function is pure: it reads the drag-start document and
 * returns the ops that turn it into the result, so a drag calls `replaceDocTx` with each move's
 * ops. The ops never make the document invalid (`checkTimelineDoc`).
 *
 * Choices (the task left them open):
 * - Key move: the key under the pointer (the anchor) lands on a display frame; the whole
 *   selection moves by the same tick delta (sub-frame offsets between keys are kept).
 * - Keys never leave their clip: the delta is CLAMPED so every selected key stays in
 *   `[0, clip duration]` (a key already outside, e.g. after a start trim, may only move inward).
 * - LS2a, a clip with speed / loop: the anchor lands on a display frame of the timeline; each
 *   clip's keys move by `round(delta·speed)` clip-local ticks (half up), clamped to
 *   `[0, min(loop.ticks, duration·speed)]`.
 * - A key landing on an unselected key of its curve makes the position invalid: the move keeps
 *   the last valid position (the gesture state machine does that) and the keys jump over the
 *   occupied frame once a free one is reached. Keys crossing neighbours are re-sorted in one
 *   consistent result (remove + insert ops).
 * - Key add: a key already at the snapped playhead tick gets the new value (no second key).
 *   A new number key copies the interpolation (and ease) of its left neighbour, else the right
 *   one, else `cubic` (auto tangents); strings / booleans / bindings are `constant`.
 * - Delete: a curve that loses all its keys is removed (a curve needs one key); deleted clips
 *   take their keys with them.
 */
import type {
  DocOp,
  Interpolation,
  KeyValue,
  TimelineAsset,
  TimelineKey,
} from '@render-riff/timeline';
import {
  localWriteTickAt,
  speedMilliOf,
  timelineTicksOf,
  type RetimedClip,
} from '@render-riff/timeline';
import { ensureClipAt } from './key-clip';
import { snapTargetFor } from './time-unit';
import { deleteMarkersOps, isMarkerRef, markerMoveOps, markersFollowOps } from './marker-edit';
import { snapEditTick, snapEditTickInward } from './view-model-time';
import {
  clipPath,
  curveIdOf,
  curvePath,
  findClip,
  findCurveIndex,
  findKeyIndex,
  keyRefId,
  type AnyCurve,
  type ClipRef,
  type CurveSpec,
  type KeyRef,
} from './gesture-refs';

/** One computed position of a gesture. `invalid`: the pointer position cannot be applied. */
export type KeyMoveResult =
  | { valid: true; ops: DocOp[]; selection: KeyRef[]; delta: number }
  | { valid: false; delta: number };

type CurveGroup = {
  clip: ClipRef;
  clipStart: number;
  clipDuration: number;
  /** LS2a: the clip's speed / loop (`timelineTicksOf`). */
  time: RetimedClip;
  curveIndex: number;
  keys: readonly TimelineKey[];
  /** Selected key indices, ascending. */
  moved: number[];
  refs: KeyRef[];
};

function groupSelection(start: TimelineAsset, selection: readonly KeyRef[]): CurveGroup[] {
  const groups = new Map<string, CurveGroup>();
  const seen = new Set<string>();
  for (const r of selection) {
    const id = keyRefId(r);
    if (seen.has(id)) continue;
    seen.add(id);
    const found = findClip(start, r);
    if (!found) continue;
    const curveIndex = findCurveIndex(found.clip, r.curve);
    if (curveIndex < 0) continue;
    const keys = found.clip.curves![curveIndex]!.keys;
    const keyIndex = findKeyIndex(keys, r.tick);
    if (keyIndex < 0) continue;
    const gid = `${r.trackId}\u0000${r.clipId}\u0000${curveIndex}`;
    let g = groups.get(gid);
    if (!g) {
      g = {
        clip: { trackId: r.trackId, clipId: r.clipId },
        clipStart: found.clip.start,
        clipDuration: found.clip.duration,
        time: found.clip,
        curveIndex,
        keys,
        moved: [],
        refs: [],
      };
      groups.set(gid, g);
    }
    g.moved.push(keyIndex);
    g.refs.push(r);
  }
  for (const g of groups.values()) g.moved.sort((x, y) => x - y);
  return [...groups.values()];
}

/**
 * LS2a: the last clip-local tick a key may be dragged to: the clip duration in clip-local ticks
 * (`duration·speed`, floored), capped at `loop.ticks` (keys live in the first cycle).
 */
export function localEndOf(clip: RetimedClip): number {
  const end = Math.floor((clip.duration * speedMilliOf(clip)) / 1000);
  return clip.loop ? Math.min(clip.loop.ticks, end) : end;
}

/** The ops moving the group's selected keys by `d` (keys re-sorted when they cross others). */
function groupMoveOps(g: CurveGroup, d: number): DocOp[] | null {
  const movedSet = new Set(g.moved);
  const fixedTicks = new Set<number>();
  g.keys.forEach((k, i) => {
    if (!movedSet.has(i)) fixedTicks.add(k.tick);
  });
  for (const i of g.moved) if (fixedTicks.has(g.keys[i]!.tick + d)) return null;

  // Final order: every key with its new tick, sorted.
  const final = g.keys.map((k, i) => ({ i, tick: movedSet.has(i) ? k.tick + d : k.tick }));
  final.sort((x, y) => x.tick - y.tick);
  const finalIndex = new Map<number, number>();
  final.forEach((e, j) => finalIndex.set(e.i, j));
  const base = curvePath(g.clip, g.curveIndex);
  if (g.moved.every((i) => finalIndex.get(i) === i))
    return g.moved.map((i) => ({
      op: 'set',
      path: [...base, 'keys', i, 'tick'],
      value: g.keys[i]!.tick + d,
    }));
  const ops: DocOp[] = [];
  for (let j = g.moved.length - 1; j >= 0; j--)
    ops.push({ op: 'remove', path: [...base, 'keys', g.moved[j]!] });
  const inserts = g.moved.map((i) => ({ i, at: finalIndex.get(i)! })).sort((x, y) => x.at - y.at);
  for (const { i, at } of inserts)
    ops.push({
      op: 'insert',
      path: [...base, 'keys'],
      index: at,
      value: { ...g.keys[i]!, tick: g.keys[i]!.tick + d },
    });
  return ops;
}

/**
 * Move the selected keys so the anchor key lands on the display frame nearest to its start
 * tick + `pointerDelta` (ticks). See the file comment for clamping and collisions.
 */
export function keyMoveOps(
  start: TimelineAsset,
  tpf: number,
  selection: readonly KeyRef[],
  anchor: KeyRef,
  pointerDelta: number,
): KeyMoveResult {
  // CA7 (0037 §5.7): a marker anchor moves the selected markers (snapped); selected keys stay
  if (isMarkerRef(anchor)) {
    const m = markerMoveOps(start, selection, anchor, pointerDelta, (t) =>
      snapEditTick(t, snapTargetFor(start, tpf)),
    );
    if (!m) return { valid: true, ops: [], selection: [], delta: 0 };
    const keys = selection.filter((r) => !isMarkerRef(r));
    return { valid: true, ops: m.ops, selection: [...m.selection, ...keys], delta: m.delta };
  }
  const groups = groupSelection(start, selection);
  const anchorClip = findClip(start, anchor);
  if (groups.length === 0 || !anchorClip) return { valid: true, ops: [], selection: [], delta: 0 };
  const markers = selection.filter(isMarkerRef);
  // LS2a: positions are timeline ticks (`start + u / speed`); keys move in clip-local ticks
  const anchorAbs = anchorClip.clip.start + timelineTicksOf(anchorClip.clip, anchor.tick);

  // Allowed delta: each key at u stays in [min(0, u), max(localEnd, u)] (localEnd: the clip
  // duration in clip-local ticks, capped at loop.ticks); as timeline ticks: / speed.
  let lo = -Infinity;
  let hi = Infinity;
  const local = groups.map((g) => {
    const sm = speedMilliOf(g.time);
    const end = localEndOf(g.time);
    let gLo = -Infinity;
    let gHi = Infinity;
    for (const i of g.moved) {
      const t = g.keys[i]!.tick;
      gLo = Math.max(gLo, Math.min(0, t) - t);
      gHi = Math.min(gHi, Math.max(end, t) - t);
    }
    lo = Math.max(lo, (gLo * 1000) / sm);
    hi = Math.min(hi, (gHi * 1000) / sm);
    return { sm, gLo, gHi };
  });
  // Keep the anchor on a frame inside the allowed range (none: do not move).
  const snap = snapTargetFor(start, tpf);
  let dLo = snapEditTickInward(anchorAbs + lo, snap, 1) - anchorAbs;
  let dHi = snapEditTickInward(anchorAbs + hi, snap, -1) - anchorAbs;
  // a key off the beat grid (at a clip edge, say) stays where it is rather than jumping inward
  if (snap.unit === 'beats') {
    dLo = Math.min(0, dLo);
    dHi = Math.max(0, dHi);
  }
  let d = snapEditTick(anchorAbs + pointerDelta, snap) - anchorAbs;
  d = dLo > dHi ? 0 : Math.min(dHi, Math.max(dLo, d));
  if (d === 0)
    return {
      valid: true,
      ops: [],
      selection: [...groups.flatMap((g) => g.refs), ...markers],
      delta: 0,
    };

  const ops: DocOp[] = [];
  const moved: KeyRef[] = [];
  for (let gi = 0; gi < groups.length; gi++) {
    const g = groups[gi]!;
    // LS2a: clip-local delta = round(d·speed) half up (= d without speed), kept in the clamp
    const { sm, gLo, gHi } = local[gi]!;
    const dg = Math.min(gHi, Math.max(gLo, Math.floor((d * sm) / 1000 + 0.5)));
    const o = groupMoveOps(g, dg);
    if (!o) return { valid: false, delta: d };
    ops.push(...o);
    for (const r of g.refs) moved.push({ ...r, tick: r.tick + dg });
  }
  // CA7: selected markers follow the keys' delta (invalid when one would go below 0)
  const follow = markers.length > 0 ? markersFollowOps(start, markers, Math.round(d)) : null;
  if (markers.length > 0 && !follow) return { valid: false, delta: d };
  if (follow) {
    ops.push(...follow.ops);
    moved.push(...follow.selection);
  }
  return { valid: true, ops, selection: moved, delta: d };
}

export type AddKeyInput = {
  trackId: string;
  curve: CurveSpec;
  /** Playhead tick (snapped to the nearest display frame). */
  playheadTick: number;
  /** The value shown at the playhead (0029 D2), supplied by the caller. */
  value: KeyValue;
};

export type AddKeyResult =
  | { ok: true; ops: DocOp[]; key: KeyRef }
  | { ok: false; reason: 'no-track' | 'no-clip' | 'value-type' | 'not-keyable'; message: string };

const valueKind = (v: KeyValue): string =>
  typeof v === 'object' ? 'binding' : typeof v === 'number' ? 'number' : typeof v;

/**
 * The clip of the track a key at `tick` goes to, one rule for K, Alt+click and Add key here: the
 * one containing it (half-open, as the evaluation: on a cut the right one), else one ending
 * exactly there; -1: none.
 */
export function clipAt(
  clips: readonly { start: number; duration: number }[],
  tick: number,
): number {
  const i = clips.findIndex((c) => c.start <= tick && tick < c.start + c.duration);
  return i >= 0 ? i : clips.findIndex((c) => c.start + c.duration === tick);
}

/** Add a key at the playhead (command `timeline.addKey`, 0029 §7 / D2). */
export function addKeyOps(start: TimelineAsset, tpf: number, input: AddKeyInput): AddKeyResult {
  const track = start.tracks.find((t) => t.id === input.trackId);
  if (!track) return { ok: false, reason: 'no-track', message: `no track ${input.trackId}` };
  if (track.kind !== 'property' && track.kind !== 'param')
    return { ok: false, reason: 'not-keyable', message: `a ${track.kind} track has no keys` };
  const tick = snapEditTick(input.playheadTick, snapTargetFor(start, tpf));
  const ci = clipAt(track.clips, tick);
  if (ci >= 0) {
    const clip = track.clips[ci]!;
    return keyInClipOps(
      { trackId: track.id, clipId: clip.id },
      clip.curves,
      input.curve,
      localWriteTickAt(clip, tick - clip.start),
      input.value,
    );
  }
  // UX6 (0035 amendment): outside every clip the nearest clip grows (else a new clip), same step
  const ens = ensureClipAt(start, tpf, track.id, tick);
  if (!ens.ok) return { ok: false, reason: 'no-clip', message: ens.message };
  const clip = findClip(ens.asset, ens.clip)!.clip;
  const rel = localWriteTickAt(clip as RetimedClip, tick - clip.start);
  const r = keyInClipOps(ens.clip, clip.curves ?? [], input.curve, rel, input.value);
  return r.ok ? { ...r, ops: [...ens.ops, ...r.ops] } : r;
}

/**
 * Key `value` at clip-relative `rel` on the curve `spec` of a clip whose curves are `curves`
 * (0029 D2, shared with Record 0031 D2): a key already there gets the value only; a new key takes
 * its left neighbour's interpolation (and ease), else the right one's; a missing curve is
 * inserted with this one key (`cubic`, `auto` tangents; non-numbers `constant`). The ops address
 * `curves` by index, so they apply to the clip as given (a caller that changes the clip first,
 * e.g. Record's left extension, passes the changed curves).
 */
export function keyInClipOps(
  ref: ClipRef,
  curves: readonly AnyCurve[],
  spec: CurveSpec,
  rel: number,
  value: KeyValue,
): AddKeyResult {
  const curveId = curveIdOf(spec);
  const key: KeyRef = { ...ref, curve: curveId, tick: rel };
  const isNumber = typeof value === 'number';
  const curveIndex = curves.findIndex((c) => curveIdOf(c) === curveId);

  if (curveIndex < 0) {
    const newKey: TimelineKey = {
      tick: rel,
      value,
      interpolation: isNumber ? 'cubic' : 'constant',
    };
    return {
      ok: true,
      ops: [
        { op: 'insert', path: [...clipPath(ref), 'curves'], value: { ...spec, keys: [newKey] } },
      ],
      key,
    };
  }
  const keys = curves[curveIndex]!.keys;
  if (keys.length > 0 && valueKind(keys[0]!.value) !== valueKind(value))
    return {
      ok: false,
      reason: 'value-type',
      message: `the curve holds ${valueKind(keys[0]!.value)} values, not ${valueKind(value)}`,
    };
  const base = curvePath(ref, curveIndex);
  const at = findKeyIndex(keys, rel);
  if (at >= 0)
    return { ok: true, ops: [{ op: 'set', path: [...base, 'keys', at, 'value'], value }], key };

  let index = 0;
  while (index < keys.length && keys[index]!.tick < rel) index++;
  const neighbour = keys[index - 1] ?? keys[index];
  const interpolation: Interpolation = !isNumber
    ? 'constant'
    : (neighbour?.interpolation ?? 'cubic');
  const newKey: TimelineKey = { tick: rel, value, interpolation };
  if (interpolation === 'ease' && neighbour?.ease !== undefined) newKey.ease = neighbour.ease;
  return { ok: true, ops: [{ op: 'insert', path: [...base, 'keys'], index, value: newKey }], key };
}

export type SelectionToDelete = { keys: readonly KeyRef[]; clips?: readonly ClipRef[] };

/** Delete the selected keys and clips (command `timeline.deleteSelection`). */
export function deleteSelectionOps(start: TimelineAsset, sel: SelectionToDelete): DocOp[] {
  const ops: DocOp[] = [];
  const deletedClips = new Set<string>();
  const clipOps: { ref: ClipRef; op: DocOp }[] = [];
  for (const c of sel.clips ?? []) {
    const id = `${c.trackId}\u0000${c.clipId}`;
    if (deletedClips.has(id) || !findClip(start, c)) continue;
    deletedClips.add(id);
    clipOps.push({ ref: c, op: { op: 'remove', path: clipPath(c) } });
  }
  // RA1 (0036 amendment 2026-12-15): a property track that loses its last clip goes with it; left
  // clipless it would read as a `+ Track` placeholder and keep its entity row for good
  const emptied = new Set(
    start.tracks
      .filter(
        (t) =>
          t.kind === 'property' &&
          t.clips.length > 0 &&
          t.clips.every((c) => deletedClips.has(`${t.id}\u0000${c.id}`)),
      )
      .map((t) => t.id),
  );
  for (const { ref, op } of clipOps) if (!emptied.has(ref.trackId)) ops.push(op);
  for (const id of emptied) ops.push({ op: 'remove', path: ['tracks', id] });
  // Per clip: curve index -> selected key indices.
  const perClip = new Map<string, { ref: ClipRef; curves: Map<number, Set<number>> }>();
  for (const r of sel.keys) {
    const cid = `${r.trackId}\u0000${r.clipId}`;
    if (deletedClips.has(cid)) continue;
    const found = findClip(start, r);
    if (!found) continue;
    const curveIndex = findCurveIndex(found.clip, r.curve);
    if (curveIndex < 0) continue;
    const keyIndex = findKeyIndex(found.clip.curves![curveIndex]!.keys, r.tick);
    if (keyIndex < 0) continue;
    let e = perClip.get(cid);
    if (!e) {
      e = { ref: { trackId: r.trackId, clipId: r.clipId }, curves: new Map() };
      perClip.set(cid, e);
    }
    let s = e.curves.get(curveIndex);
    if (!s) e.curves.set(curveIndex, (s = new Set()));
    s.add(keyIndex);
  }
  for (const { ref, curves } of perClip.values()) {
    for (const ci of [...curves.keys()].sort((a, b) => b - a)) {
      const idx = curves.get(ci)!;
      const base = curvePath(ref, ci);
      // the curve stays when its last key goes: an empty channel keeps its row (UX4)
      for (const ki of [...idx].sort((a, b) => b - a))
        ops.push({ op: 'remove', path: [...base, 'keys', ki] });
    }
  }
  // CA7: selected event markers
  ops.push(...deleteMarkersOps(start, sel.keys));
  return ops;
}
