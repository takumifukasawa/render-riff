/**
 * Timeline panel gestures, shared part (decision 0029 §1, §7): selection identity and lookups in
 * the drag-start document. Plain data + functions, no React / DOM.
 *
 * Selection identity (0029 §7) is `(track id, clip id, curve, tick)`, never an array index, so it
 * survives undo / apply / takeover: a ref stays selected while a key with the same tick exists.
 * `tick` is relative to the clip start (as stored), so a clip move keeps its keys' refs.
 * `curve` is the same string as `RowKey.curve`: `<property>:<channel>` for transform curves,
 * `<component>/<property>:<channel>` for component curves, `:<channel>` for param curves
 * (`channel` empty when absent).
 */
import {
  ticksPerFrame,
  type ClipBase,
  type ClipLoop,
  type ParamCurve,
  type PropertyCurve,
  type TimelineAsset,
  type TimelineKey,
  type TimelineTrack,
} from '@render-riff/timeline';
import type { DocPath } from '@render-riff/timeline';
import type { RowKey } from './view-model-rows';
import { findMarker } from './marker-edit';

export type KeyRef = {
  readonly trackId: string;
  readonly clipId: string;
  readonly curve: string;
  /** Relative to the clip start. */
  readonly tick: number;
};
export type ClipRef = { readonly trackId: string; readonly clipId: string };

/** A curve without its keys: what `addKeyOps` creates when the clip has no such curve yet. */
export type CurveSpec = Omit<PropertyCurve, 'keys'> | Omit<ParamCurve, 'keys'>;

export type AnyCurve = PropertyCurve | ParamCurve;
/** A clip as seen by gestures (activation clips have no curves / ease). */
export type GestureClip = ClipBase & {
  curves?: AnyCurve[];
  /** LS1 speed / loop (curve clips only). */
  speed?: number;
  loop?: ClipLoop;
  easeIn?: { ticks: number; ease?: string };
  easeOut?: { ticks: number; ease?: string };
};
export type ClipTrack = Exclude<TimelineTrack, { kind: 'event' }>;

export const keyRefId = (r: KeyRef): string => `${r.trackId}/${r.clipId}/${r.curve}/${r.tick}`;
export const sameKeyRef = (a: KeyRef, b: KeyRef): boolean =>
  a.trackId === b.trackId && a.clipId === b.clipId && a.curve === b.curve && a.tick === b.tick;

/** The selection-identity string of a curve (or curve spec); equals `RowKey.curve`. */
export function curveIdOf(c: CurveSpec | AnyCurve): string {
  const ch = c.channel ?? '';
  if ('component' in c) return `${c.component}/${c.property}:${ch}`;
  if ('property' in c) return `${c.property}:${ch}`;
  return `:${ch}`;
}

/** Display frame length in ticks; undefined when the time model is invalid. */
export const assetTicksPerFrame = (a: TimelineAsset): number | undefined =>
  ticksPerFrame(a.tickResolution, a.displayRate);

export function findTrack(a: TimelineAsset, trackId: string): TimelineTrack | undefined {
  return a.tracks.find((t) => t.id === trackId);
}

export function findClipTrack(a: TimelineAsset, trackId: string): ClipTrack | undefined {
  const t = findTrack(a, trackId);
  return t && t.kind !== 'event' ? t : undefined;
}

/** The clip, its track and its index in the track (clips are in start order). */
export function findClip(
  a: TimelineAsset,
  ref: ClipRef,
): { track: ClipTrack; clip: GestureClip; index: number } | undefined {
  const track = findClipTrack(a, ref.trackId);
  if (!track) return undefined;
  const clips = track.clips as GestureClip[];
  const index = clips.findIndex((c) => c.id === ref.clipId);
  return index < 0 ? undefined : { track, clip: clips[index]!, index };
}

/** Index of the first curve of the clip with that identity, -1 when none. */
export function findCurveIndex(clip: GestureClip, curve: string): number {
  return clip.curves?.findIndex((c) => curveIdOf(c) === curve) ?? -1;
}

/** Index of the key at `tick` in a strictly increasing key list, -1 when none. */
export function findKeyIndex(keys: readonly TimelineKey[], tick: number): number {
  let a = 0;
  let b = keys.length;
  while (a < b) {
    const m = (a + b) >> 1;
    if (keys[m]!.tick < tick) a = m + 1;
    else b = m;
  }
  return a < keys.length && keys[a]!.tick === tick ? a : -1;
}

export const clipPath = (ref: ClipRef): DocPath => ['tracks', ref.trackId, 'clips', ref.clipId];
export const curvePath = (ref: ClipRef, curveIndex: number): DocPath => [
  ...clipPath(ref),
  'curves',
  curveIndex,
];

/** The ref of a key drawn by the view model (markers have none). */
export function keyRefFromRowKey(a: TimelineAsset, k: RowKey): KeyRef | null {
  if (k.kind !== 'key' || k.clipId === null) return null;
  const found = findClip(a, { trackId: k.trackId, clipId: k.clipId });
  if (!found) return null;
  return {
    trackId: k.trackId,
    clipId: k.clipId,
    curve: k.curve,
    tick: k.localTick ?? k.tick - found.clip.start,
  };
}

/** Resolve a key ref in a document: where its key is now, or undefined when it is gone. */
export function resolveKeyRef(
  a: TimelineAsset,
  r: KeyRef,
): { clip: GestureClip; curveIndex: number; keyIndex: number } | undefined {
  const found = findClip(a, r);
  if (!found) return undefined;
  const curveIndex = findCurveIndex(found.clip, r.curve);
  if (curveIndex < 0) return undefined;
  const keyIndex = findKeyIndex(found.clip.curves![curveIndex]!.keys, r.tick);
  return keyIndex < 0 ? undefined : { clip: found.clip, curveIndex, keyIndex };
}

/**
 * The refs that still name a key (after undo / apply / takeover, 0029 §7), duplicates dropped,
 * in the given order.
 */
export function resolveKeyRefs(a: TimelineAsset, refs: readonly KeyRef[]): KeyRef[] {
  const seen = new Set<string>();
  const out: KeyRef[] = [];
  for (const r of refs) {
    const id = keyRefId(r);
    if (seen.has(id)) continue;
    // CA7: a marker ref stays while its marker (by id) exists, at the marker's tick now
    const m = findMarker(a, r);
    if (m) {
      seen.add(id);
      out.push(m.marker.tick === r.tick ? r : { ...r, tick: m.marker.tick });
      continue;
    }
    if (!resolveKeyRef(a, r)) continue;
    seen.add(id);
    out.push(r);
  }
  return out;
}

/** An id no track, clip or marker of the file uses (ids are unique in a file): `<base>`, `<base>-2`, ... */
export function uniqueFileId(asset: TimelineAsset, base: string): string {
  const used = new Set<string>();
  for (const t of asset.tracks) {
    used.add(t.id);
    if (t.kind === 'event') for (const m of t.markers) used.add(m.id);
    else for (const c of t.clips) used.add(c.id);
  }
  if (!used.has(base)) return base;
  for (let i = 2; ; i++) if (!used.has(`${base}-${i}`)) return `${base}-${i}`;
}
