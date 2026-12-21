/**
 * Key copy / paste / duplicate (F2 slice KC r2): pure functions on the timeline document, no
 * store, no React. The commands (KC2) keep the clipboard as plain data and apply the ops in one
 * `editTimelineDoc` step.
 *
 * Rules (plan f2-timeline.md, "Slice KC"):
 * - Copy takes the key refs minus marker refs, of ONE track only (`multi-track`); several clips of
 *   that track are fine. Order and spacing come from absolute ticks (`clip.start + ref.tick`).
 *   The clipboard keeps the track kind (+ param id), each curve's spec and its keys with ticks
 *   relative to the earliest key, tangents / ease as they are.
 * - Paste puts the earliest key at `tick` (snapped by the caller) in the clip under `tick` on the
 *   target track (`clipAt`), spacing kept. Each curve goes to the curve with the same spec (a
 *   missing one is created); a pasted key on an existing key's tick replaces it, other existing
 *   keys stay (merge). Writes are one `set` of the merged `keys` array per curve.
 * - Keys past the clip end grow the clip like K outside a clip (UX6): the end moves to the last
 *   key + 1 frame, capped at the next clip's start (or the timeline end); a key past that cap is
 *   refused (`overlap`). The extended side's ease out is removed (0031 M2).
 * - Duplicate copies the same way and pastes on the same track with the earliest copy one display
 *   frame (edit snap) after the latest selected key; the clipboard is not involved.
 * - LS2a, clips with speed / loop: copy spaces keys by their drawn (timeline) positions
 *   (`start + u / speed`, possibly fractional). Paste maps the playhead to `u` of the target clip
 *   (in a later loop cycle: the first cycle's `u`) and writes `u = round(r·speed)` half up per key
 *   (`localWriteTickAt`); keys landing on the same tick merge (the later wins). A key past
 *   `loop.ticks` is refused (`outside-loop`).
 * - v1: same timeline file only (no tick resolution conversion, no custom easing check).
 */
import {
  MAX_CURVE_KEYS,
  localWriteTickAt,
  timelineTicksOf,
  type DocOp,
  type RetimedClip,
  type KeyValue,
  type TimelineAsset,
  type TimelineKey,
} from '@render-riff/timeline';
import { clipAt } from './gesture-keys';
import {
  clipPath,
  curveIdOf,
  curvePath,
  findClipTrack,
  resolveKeyRef,
  type AnyCurve,
  type ClipRef,
  type CurveSpec,
  type GestureClip,
  type KeyRef,
} from './gesture-refs';
import { keyClipOps } from './key-clip';
import { isMarkerRef } from './marker-edit';
import { snapTargetFor } from './time-unit';
import { snapEditTickInward } from './view-model-time';

export type KeyClipboardCurve = {
  readonly spec: CurveSpec;
  /** Ticks relative to the earliest copied key (of every curve), in increasing order. */
  readonly keys: readonly TimelineKey[];
};

export type KeyClipboard = {
  readonly kind: 'property' | 'param';
  /** The param id of a param track (param curves carry only `channel`). */
  readonly param?: string;
  /** Ticks per second of the source file. */
  readonly tickResolution: number;
  /** Where the earliest key came from (the default paste track, KC2). */
  readonly source: ClipRef;
  readonly curves: readonly KeyClipboardCurve[];
};

export type KeyClipboardRefusalReason =
  | 'empty-clipboard'
  | 'multi-track'
  | 'no-clip'
  | 'kind-mismatch'
  | 'value-type'
  | 'not-keyable'
  | 'too-many-keys'
  | 'overlap'
  | 'outside-loop';

export type KeyClipboardRefusal = {
  ok: false;
  reason: KeyClipboardRefusalReason;
  message: string;
};

/** `refs`: the keys actually copied (deduped, resolved) in tick order. */
export type KeyCopyResult =
  { ok: true; clipboard: KeyClipboard; refs: KeyRef[] } | KeyClipboardRefusal;

export type KeyPasteResult =
  { ok: true; ops: DocOp[]; clip: ClipRef; keys: KeyRef[] } | KeyClipboardRefusal;

const refuse = (reason: KeyClipboardRefusalReason, message: string): KeyClipboardRefusal => ({
  ok: false,
  reason,
  message,
});

const copyJson = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

const valueKind = (v: KeyValue): string =>
  typeof v === 'object' ? 'binding' : typeof v === 'number' ? 'number' : typeof v;

const specOf = (c: AnyCurve): CurveSpec => {
  const spec: Partial<AnyCurve> = copyJson(c);
  delete spec.keys;
  return spec as CurveSpec;
};

type Copied = { clipboard: KeyClipboard; refs: KeyRef[]; latest: number; latestClipId: string };

function copyInternal(asset: TimelineAsset, refs: readonly KeyRef[]): Copied | KeyClipboardRefusal {
  type Found = { ref: KeyRef; abs: number; order: number; curve: AnyCurve; key: TimelineKey };
  const found: Found[] = [];
  const seen = new Set<string>();
  for (const r of refs) {
    if (isMarkerRef(r)) continue;
    const at = resolveKeyRef(asset, r);
    if (!at) continue;
    const curve = at.clip.curves![at.curveIndex]!;
    const abs = at.clip.start + timelineTicksOf(at.clip, r.tick);
    const id = `${r.trackId}\u0000${r.clipId}\u0000${r.curve}\u0000${r.tick}`;
    if (seen.has(id)) continue;
    seen.add(id);
    found.push({ ref: r, abs, order: at.curveIndex, curve, key: curve.keys[at.keyIndex]! });
  }
  if (found.length === 0) return refuse('empty-clipboard', 'Nothing to copy: select keys first');
  const trackId = found[0]!.ref.trackId;
  if (found.some((f) => f.ref.trackId !== trackId))
    return refuse('multi-track', 'Keys on several tracks: select keys on one track');
  const track = findClipTrack(asset, trackId)!;
  if (track.kind !== 'property' && track.kind !== 'param')
    return refuse('not-keyable', `a ${track.kind} track has no keys`);

  // ties: the clip's curve order, so the clipboard does not depend on the selection order
  found.sort((a, b) => a.abs - b.abs || a.order - b.order);
  const earliest = found[0]!;
  const t0 = earliest.abs;
  // one entry per curve id, in order of each curve's earliest key; keys of the same curve from
  // several clips meet on absolute ticks (a later clip's key wins a shared tick)
  const byCurve = new Map<string, { spec: CurveSpec; keys: Map<number, TimelineKey> }>();
  for (const f of found) {
    let entry = byCurve.get(f.ref.curve);
    if (!entry) {
      entry = { spec: specOf(f.curve), keys: new Map() };
      byCurve.set(f.ref.curve, entry);
    }
    entry.keys.set(f.abs - t0, { ...copyJson(f.key), tick: f.abs - t0 });
  }
  const curves = [...byCurve.values()].map((e) => ({
    spec: e.spec,
    keys: [...e.keys.values()].sort((a, b) => a.tick - b.tick),
  }));
  return {
    clipboard: {
      kind: track.kind,
      ...(track.kind === 'param' ? { param: track.param } : {}),
      tickResolution: asset.tickResolution,
      source: { trackId, clipId: earliest.ref.clipId },
      curves,
    },
    refs: found.map((f) => f.ref),
    latest: found.at(-1)!.abs,
    latestClipId: found.at(-1)!.ref.clipId,
  };
}

/** Copy the selected keys (marker refs ignored) to plain data (Mod+C). */
export function copyKeys(asset: TimelineAsset, refs: readonly KeyRef[]): KeyCopyResult {
  const r = copyInternal(asset, refs);
  return 'ok' in r ? r : { ok: true, clipboard: r.clipboard, refs: r.refs };
}

/** Merge `pasted` into `existing` (both in tick order): a pasted key replaces one on its tick. */
function mergeKeys(
  existing: readonly TimelineKey[],
  pasted: readonly TimelineKey[],
): TimelineKey[] {
  const byTick = new Map<number, TimelineKey>();
  for (const k of existing) byTick.set(k.tick, k);
  for (const k of pasted) byTick.set(k.tick, k);
  return [...byTick.values()].sort((a, b) => a.tick - b.tick);
}

function placeKeys(
  asset: TimelineAsset,
  board: KeyClipboard | null,
  trackId: string,
  tick: number,
  tpf: number,
  fallbackClipId?: string,
): KeyPasteResult {
  if (!board || board.curves.every((c) => c.keys.length === 0))
    return refuse('empty-clipboard', 'Nothing copied: copy keys first');
  const track = findClipTrack(asset, trackId);
  if (!track) return refuse('no-clip', `no track ${trackId}`);
  if (track.kind !== 'property' && track.kind !== 'param')
    return refuse('not-keyable', `a ${track.kind} track has no keys`);
  if (board.kind !== track.kind)
    return refuse('kind-mismatch', `${board.kind} keys cannot be pasted on a ${track.kind} track`);
  if (track.kind === 'param' && board.param !== track.param)
    return refuse(
      'kind-mismatch',
      `keys of the param ${board.param ?? '?'} cannot be pasted on the param ${track.param}`,
    );

  const clips = track.clips as GestureClip[];
  let ci = clipAt(clips, tick);
  if (ci < 0 && fallbackClipId !== undefined) ci = clips.findIndex((c) => c.id === fallbackClipId);
  if (ci < 0)
    return refuse(
      'no-clip',
      'No clip at the playhead: move the playhead into a clip on the track, then paste',
    );
  const clip = clips[ci]!;
  const ref: ClipRef = { trackId: track.id, clipId: clip.id };
  const rel0 = tick - clip.start;
  // LS2a: clip-local write ticks. Without the loop wrap, then shifted back by the whole cycles
  // the playhead's own `u` drops (`localWriteTickAt` wraps; the difference is n·loop.ticks).
  const unwrapped: RetimedClip = {
    duration: clip.duration,
    ...(clip.speed !== undefined ? { speed: clip.speed } : {}),
  };
  const cycleBase = clip.loop
    ? localWriteTickAt(unwrapped, rel0) - localWriteTickAt(clip, rel0)
    : 0;
  const uOf = (offset: number): number => localWriteTickAt(unwrapped, rel0 + offset) - cycleBase;
  if (clip.loop) {
    const L = clip.loop.ticks;
    const past = board.curves.some((c) => c.keys.some((k) => uOf(k.tick) > L));
    if (past)
      return refuse(
        'outside-loop',
        `The keys would reach past the loop length (${L} ticks): paste earlier in the cycle`,
      );
  }

  // K (ensureClipAt) refuses a tick at or past the timeline end: paste / duplicate do the same
  const lastAbs0 =
    clip.start + rel0 + Math.max(...board.curves.map((c) => c.keys.at(-1)?.tick ?? 0));
  if (lastAbs0 >= asset.duration)
    return refuse('overlap', 'The keys would reach the timeline end: paste earlier');

  // UX6: the end grows to the last key + 1 frame, capped at the next clip (or timeline end)
  const ops: DocOp[] = [];
  const lastU = Math.max(...board.curves.map((c) => uOf(c.keys.at(-1)?.tick ?? 0)));
  const lastRel = Math.ceil(timelineTicksOf(clip, lastU));
  if (lastRel > clip.duration) {
    const next = clips[ci + 1];
    const cap = next ? next.start : Math.max(asset.duration, clip.start + clip.duration);
    const lastAbs = clip.start + lastRel;
    if (lastAbs > cap)
      return refuse(
        'overlap',
        next
          ? `The keys would reach past the next clip (${next.id}): paste earlier or move that clip`
          : 'The keys would reach past the timeline end: paste earlier',
      );
    const duration = Math.min(lastAbs + tpf, cap) - clip.start;
    ops.push(
      ...keyClipOps(track as unknown as Parameters<typeof keyClipOps>[0], {
        kind: 'extend-end',
        trackId: track.id,
        clipId: clip.id,
        duration,
      }),
    );
  }

  const curves = clip.curves ?? [];
  const inserted: AnyCurve[] = [];
  const keys: KeyRef[] = [];
  for (const c of board.curves) {
    if (c.keys.length === 0) continue;
    const id = curveIdOf(c.spec);
    const pasted = c.keys.map((k) => ({ ...copyJson(k), tick: uOf(k.tick) }));
    const index = curves.findIndex((x) => curveIdOf(x) === id);
    const existing = index >= 0 ? curves[index]!.keys : [];
    const kind = valueKind(pasted[0]!.value);
    if (existing.length > 0 && valueKind(existing[0]!.value) !== kind)
      return refuse(
        'value-type',
        `the curve ${id} holds ${valueKind(existing[0]!.value)} values, not ${kind}`,
      );
    const merged = mergeKeys(existing, pasted);
    if (merged.length > MAX_CURVE_KEYS)
      return refuse(
        'too-many-keys',
        `the curve ${id} would have ${merged.length} keys (at most ${MAX_CURVE_KEYS})`,
      );
    if (index >= 0)
      ops.push({ op: 'set', path: [...curvePath(ref, index), 'keys'], value: merged });
    else inserted.push({ ...copyJson(c.spec), keys: merged } as AnyCurve);
    for (const k of pasted) keys.push({ ...ref, curve: id, tick: k.tick });
  }
  for (const value of inserted)
    ops.push({ op: 'insert', path: [...clipPath(ref), 'curves'], value });
  return { ok: true, ops, clip: ref, keys };
}

/**
 * Paste the clipboard on track `trackId` with its earliest key at absolute `tick` (already snapped
 * by the caller), into the clip under `tick` (Mod+V).
 */
export function pasteKeysOps(
  asset: TimelineAsset,
  clipboard: KeyClipboard | null,
  trackId: string,
  tick: number,
  tpf: number,
): KeyPasteResult {
  return placeKeys(asset, clipboard, trackId, tick, tpf);
}

/**
 * Duplicate the selected keys (Mod+D): the earliest copy lands one display frame (edit snap)
 * after the latest selected key, on the same track; past every clip it goes to the latest key's
 * clip, which grows.
 */
export function duplicateKeysOps(
  asset: TimelineAsset,
  refs: readonly KeyRef[],
  tpf: number,
): KeyPasteResult {
  const copied = copyInternal(asset, refs);
  if ('ok' in copied) return copied;
  const tick = snapEditTickInward(copied.latest + tpf, snapTargetFor(asset, tpf), 1);
  return placeKeys(
    asset,
    copied.clipboard,
    copied.clipboard.source.trackId,
    tick,
    tpf,
    copied.latestClipId,
  );
}
