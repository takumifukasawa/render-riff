/**
 * Event markers, the pure editing model (decision 0037 §5, task CA7). Plain data + functions, no
 * React / DOM: every function reads a document and returns the ops of ONE undo step (or a refusal).
 *
 * Selection: a marker is selected like a key (§5.7). Its ref is a `KeyRef` whose `curve` is
 * `MARKER_CURVE`, `clipId` the marker's id and `tick` its absolute tick, so the panel's key
 * selection, marquee, drag gesture and Delete carry markers without a second selection list. The
 * id identifies the marker (ids are unique in a file); the tick follows the marker.
 *
 * Rules:
 * - Markers stay in tick order; same-tick markers keep their list order, a marker added or pasted
 *   at a used tick goes after the ones there (§5.5 "same-tick markers stack in list order").
 * - A move keeps every selected marker's spacing; the anchor lands on `snap(tick)`; no marker goes
 *   below tick 0 (the delta is clamped). A marker may sit past `duration` (§5.5, kept, dimmed).
 * - `arg` is one line of JSON: empty = no arg; invalid JSON or more than 4 KB is refused with the
 *   reason (§5.6), the caller keeps the old value.
 * - Names (§5.2, D5): the events the components of the bound entity declare, unique, in component
 *   order then declaration order; any other non-empty name is allowed (drawn in the warning colour).
 */
import {
  MAX_MARKER_ARG_BYTES,
  utf8ByteLength,
  type DocOp,
  type EventTrack,
  type TimelineAsset,
  type TimelineMarker,
} from '@render-riff/timeline';
import type { Entity } from '@render-riff/scene';
import type { KeyRef } from './gesture-refs';

/** The `KeyRef.curve` of a marker ref (curve ids always hold a `:`, so this never collides). */
export const MARKER_CURVE = '@marker';

/** The name a marker gets when the track has none and the entity declares none. */
export const FALLBACK_MARKER_NAME = 'event';

export const markerRef = (trackId: string, m: { id: string; tick: number }): KeyRef => ({
  trackId,
  clipId: m.id,
  curve: MARKER_CURVE,
  tick: m.tick,
});

export const isMarkerRef = (r: KeyRef): boolean => r.curve === MARKER_CURVE;

export function eventTrackOf(asset: TimelineAsset, trackId: string): EventTrack | undefined {
  const t = asset.tracks.find((x) => x.id === trackId);
  return t && t.kind === 'event' ? t : undefined;
}

/** The marker a ref names (by id), its track and its index; undefined when it is gone. */
export function findMarker(
  asset: TimelineAsset,
  r: KeyRef,
): { track: EventTrack; marker: TimelineMarker; index: number } | undefined {
  if (!isMarkerRef(r)) return undefined;
  const track = eventTrackOf(asset, r.trackId);
  if (!track) return undefined;
  const index = track.markers.findIndex((m) => m.id === r.clipId);
  return index < 0 ? undefined : { track, marker: track.markers[index]!, index };
}

/** The ref of a marker as it is in `asset` now (its current tick), or null when it is gone. */
export function currentMarkerRef(asset: TimelineAsset, r: KeyRef): KeyRef | null {
  const f = findMarker(asset, r);
  return f ? markerRef(f.track.id, f.marker) : null;
}

const markersPath = (trackId: string) => ['tracks', trackId, 'markers'] as const;
const markerPath = (trackId: string, id: string) => [...markersPath(trackId), id] as const;

/** Every id of the file (tracks, clips, markers) for new-id picking. */
function usedIds(asset: TimelineAsset): Set<string> {
  const used = new Set<string>();
  for (const t of asset.tracks) {
    used.add(t.id);
    if (t.kind === 'event') for (const m of t.markers) used.add(m.id);
    else for (const c of t.clips) used.add(c.id);
  }
  return used;
}

function freshId(used: Set<string>, base: string): string {
  let id = base;
  for (let i = 2; used.has(id); i++) id = `${base}-${i}`;
  used.add(id);
  return id;
}

export type MarkerEditResult =
  | { ok: true; ops: DocOp[]; refs: KeyRef[] }
  | { ok: false; reason: MarkerRefusal; message: string };

export type MarkerRefusal =
  'no-track' | 'not-event-track' | 'no-marker' | 'bad-name' | 'bad-arg' | 'empty-clipboard';

const refuse = (reason: MarkerRefusal, message: string): MarkerEditResult => ({
  ok: false,
  reason,
  message,
});

function trackOrRefuse(
  asset: TimelineAsset,
  trackId: string,
): EventTrack | { ok: false; reason: MarkerRefusal; message: string } {
  const t = asset.tracks.find((x) => x.id === trackId);
  if (!t) return { ok: false, reason: 'no-track', message: `no track ${trackId}` };
  if (t.kind !== 'event')
    return { ok: false, reason: 'not-event-track', message: 'Markers go on an event track' };
  return t;
}

/** Why a marker name is refused (null: fine). */
export function markerNameProblem(name: string): string | null {
  if (name.trim() === '') return 'Name the event';
  if (name !== name.trim()) return 'The event name has spaces at its ends';
  if (name === '__proto__' || name === 'constructor' || name === 'prototype')
    return `"${name}" cannot be an event name`;
  return null;
}

/**
 * Insert `items` (new markers) into the track: each goes after the markers already at its tick,
 * the items in the given order. Ops address the markers array by index, ascending.
 */
function insertOps(track: EventTrack, items: readonly TimelineMarker[]): DocOp[] {
  const all = [
    ...track.markers.map((m, i) => ({ m, isNew: false, order: i })),
    ...items.map((m, i) => ({ m, isNew: true, order: track.markers.length + i })),
  ];
  all.sort((a, b) => a.m.tick - b.m.tick || a.order - b.order);
  const ops: DocOp[] = [];
  all.forEach((e, at) => {
    if (e.isNew) ops.push({ op: 'insert', path: markersPath(track.id), index: at, value: e.m });
  });
  return ops;
}

/** A marker at `tick` (clamped to >= 0) named `event`, with `arg` when given. */
export function addMarkerOps(
  asset: TimelineAsset,
  trackId: string,
  tick: number,
  event: string,
  arg?: unknown,
): MarkerEditResult {
  const track = trackOrRefuse(asset, trackId);
  if ('ok' in track) return track;
  const bad = markerNameProblem(event);
  if (bad) return refuse('bad-name', bad);
  const id = freshId(usedIds(asset), 'marker');
  const m: TimelineMarker = { id, tick: Math.max(0, Math.round(tick)), event };
  if (arg !== undefined) m.arg = arg;
  return { ok: true, ops: insertOps(track, [m]), refs: [markerRef(trackId, m)] };
}

/** Remove the markers the refs name (gone ones are skipped). */
export function deleteMarkersOps(asset: TimelineAsset, refs: readonly KeyRef[]): DocOp[] {
  const ops: DocOp[] = [];
  const seen = new Set<string>();
  for (const r of refs) {
    const f = findMarker(asset, r);
    if (!f || seen.has(f.marker.id)) continue;
    seen.add(f.marker.id);
    ops.push({ op: 'remove', path: markerPath(f.track.id, f.marker.id) });
  }
  return ops;
}

/** Rename the marker and / or change its arg (`arg: undefined` in the patch removes it). */
export function setMarkerOps(
  asset: TimelineAsset,
  r: KeyRef,
  patch: { event?: string; arg?: unknown },
): MarkerEditResult {
  const f = findMarker(asset, r);
  if (!f) return refuse('no-marker', 'The marker is gone');
  const ops: DocOp[] = [];
  const path = markerPath(f.track.id, f.marker.id);
  if (patch.event !== undefined && patch.event !== f.marker.event) {
    const bad = markerNameProblem(patch.event);
    if (bad) return refuse('bad-name', bad);
    ops.push({ op: 'set', path: [...path, 'event'], value: patch.event });
  }
  if ('arg' in patch) {
    const before = f.marker.arg === undefined ? undefined : JSON.stringify(f.marker.arg);
    const after = patch.arg === undefined ? undefined : JSON.stringify(patch.arg);
    if (before !== after) {
      if (patch.arg === undefined) ops.push({ op: 'remove', path: [...path, 'arg'] });
      else ops.push({ op: 'set', path: [...path, 'arg'], value: patch.arg });
    }
  }
  return { ok: true, ops, refs: [markerRef(f.track.id, f.marker)] };
}

// ---- move ---------------------------------------------------------------------------------------

export type MarkerMoveResult = { ops: DocOp[]; selection: KeyRef[]; delta: number };

/**
 * Move the selected markers so the anchor lands on `snap(anchor tick + pointerDelta)`; the others
 * keep their spacing. The delta is clamped so no marker goes below 0. Re-sorted per track
 * (remove + insert) when a marker passes another, else plain tick sets.
 */
export function markerMoveOps(
  start: TimelineAsset,
  selection: readonly KeyRef[],
  anchor: KeyRef,
  pointerDelta: number,
  snap: (tick: number) => number,
): MarkerMoveResult | null {
  const a = findMarker(start, anchor);
  if (!a) return null;
  const moved = new Map<string, { track: EventTrack; ids: Set<string> }>();
  let minTick = Infinity;
  const add = (r: KeyRef) => {
    const f = findMarker(start, r);
    if (!f) return;
    let e = moved.get(f.track.id);
    if (!e) moved.set(f.track.id, (e = { track: f.track, ids: new Set() }));
    e.ids.add(f.marker.id);
    minTick = Math.min(minTick, f.marker.tick);
  };
  add(anchor);
  for (const r of selection) if (isMarkerRef(r)) add(r);
  let d = snap(a.marker.tick + pointerDelta) - a.marker.tick;
  d = Math.max(d, -minTick);
  return { ...markerShiftOps(moved, d), delta: d };
}

/** The ops moving the given markers by `d` (no clamp), and their refs after it. */
function markerShiftOps(
  moved: ReadonlyMap<string, { track: EventTrack; ids: ReadonlySet<string> }>,
  d: number,
): { ops: DocOp[]; selection: KeyRef[] } {
  const ops: DocOp[] = [];
  const selection: KeyRef[] = [];
  for (const { track, ids } of moved.values()) {
    for (const m of track.markers)
      if (ids.has(m.id)) selection.push(markerRef(track.id, { id: m.id, tick: m.tick + d }));
    if (d === 0) continue;
    const final = track.markers.map((m, i) => ({
      m,
      i,
      tick: ids.has(m.id) ? m.tick + d : m.tick,
    }));
    // a moved marker goes after the unmoved ones at its new tick (as an added one)
    const rank = (e: { m: TimelineMarker }) => (ids.has(e.m.id) ? 1 : 0);
    final.sort((x, y) => x.tick - y.tick || rank(x) - rank(y) || x.i - y.i);
    const inPlace = final.every((e, j) => e.i === j);
    if (inPlace) {
      for (const m of track.markers)
        if (ids.has(m.id))
          ops.push({ op: 'set', path: [...markerPath(track.id, m.id), 'tick'], value: m.tick + d });
      continue;
    }
    for (const m of track.markers)
      if (ids.has(m.id)) ops.push({ op: 'remove', path: markerPath(track.id, m.id) });
    final.forEach((e, at) => {
      if (ids.has(e.m.id))
        ops.push({
          op: 'insert',
          path: markersPath(track.id),
          index: at,
          value: { ...e.m, tick: e.tick },
        });
    });
  }
  return { ops, selection };
}

/**
 * The marker part of a key move (gesture-keys): the selected markers follow the keys' delta `d`;
 * null when one would go below tick 0 (the position is invalid).
 */
export function markersFollowOps(
  start: TimelineAsset,
  selection: readonly KeyRef[],
  d: number,
): { ops: DocOp[]; selection: KeyRef[] } | null {
  const moved = new Map<string, { track: EventTrack; ids: Set<string> }>();
  for (const r of selection) {
    const f = findMarker(start, r);
    if (!f) continue;
    if (f.marker.tick + d < 0) return null;
    let e = moved.get(f.track.id);
    if (!e) moved.set(f.track.id, (e = { track: f.track, ids: new Set() }));
    e.ids.add(f.marker.id);
  }
  return markerShiftOps(moved, d);
}

// ---- copy / paste -------------------------------------------------------------------------------

/** Copied markers: offsets from the first one (spacing kept), names and args. */
export type MarkerClipboard = {
  markers: readonly { offset: number; event: string; arg?: unknown }[];
};

/** The selected markers as a clipboard (null: none selected). */
export function copyMarkers(asset: TimelineAsset, refs: readonly KeyRef[]): MarkerClipboard | null {
  const found = refs
    .map((r) => findMarker(asset, r)?.marker)
    .filter((m): m is TimelineMarker => m !== undefined);
  const unique = [...new Map(found.map((m) => [m.id, m])).values()].sort((a, b) => a.tick - b.tick);
  if (unique.length === 0) return null;
  const t0 = unique[0]!.tick;
  return {
    markers: unique.map((m) => ({
      offset: m.tick - t0,
      event: m.event,
      ...(m.arg !== undefined ? { arg: structuredCloneJson(m.arg) } : {}),
    })),
  };
}

const structuredCloneJson = (v: unknown): unknown => JSON.parse(JSON.stringify(v));

/** Paste the clipboard on `trackId` with its first marker at `tick` (clamped to >= 0). */
export function pasteMarkersOps(
  asset: TimelineAsset,
  trackId: string,
  board: MarkerClipboard | null,
  tick: number,
): MarkerEditResult {
  if (!board || board.markers.length === 0)
    return refuse('empty-clipboard', 'Nothing copied: copy markers first');
  const track = trackOrRefuse(asset, trackId);
  if ('ok' in track) return track;
  const used = usedIds(asset);
  const at = Math.max(0, Math.round(tick));
  const items: TimelineMarker[] = board.markers.map((b) => ({
    id: freshId(used, 'marker'),
    tick: at + b.offset,
    event: b.event,
    ...(b.arg !== undefined ? { arg: structuredCloneJson(b.arg) } : {}),
  }));
  return {
    ok: true,
    ops: insertOps(track, items),
    refs: items.map((m) => markerRef(trackId, m)),
  };
}

// ---- arg ----------------------------------------------------------------------------------------

export type ArgParse = { ok: true; arg: unknown } | { ok: false; message: string };

/** One line of JSON as a marker arg: empty = none (`arg` undefined). */
export function parseMarkerArg(text: string): ArgParse {
  const s = text.trim();
  if (s === '') return { ok: true, arg: undefined };
  let arg: unknown;
  try {
    arg = JSON.parse(s);
  } catch (e) {
    return { ok: false, message: `Not JSON: ${(e as Error).message}` };
  }
  const bytes = utf8ByteLength(JSON.stringify(arg));
  if (bytes > MAX_MARKER_ARG_BYTES)
    return {
      ok: false,
      message: `The arg is ${bytes} bytes of JSON (at most ${MAX_MARKER_ARG_BYTES})`,
    };
  return { ok: true, arg };
}

/** The arg as the one-line field shows it ('' = none). */
export const formatMarkerArg = (arg: unknown): string =>
  arg === undefined ? '' : JSON.stringify(arg);

// ---- names --------------------------------------------------------------------------------------

/** One name the combobox offers: the event and the components on the entity that declare it. */
export type MarkerNameChoice = { name: string; components: string[] };

/** What the name model needs from `scripts.state`: component type id -> its declared events. */
export type ComponentEvents = ReadonlyMap<string, readonly string[]>;

export function componentEventsOf(
  schemas: readonly { id: string; events?: readonly string[] }[] | null | undefined,
): ComponentEvents | null {
  if (!schemas) return null;
  return new Map(schemas.map((s) => [s.id, s.events ?? []]));
}

/**
 * The names the components of `entity` declare, unique, in component order then declaration order,
 * each with the components declaring it (a further component of a type: ` 2`, ` 3`).
 */
export function markerNameChoices(
  entity: Entity | null,
  events: ComponentEvents | null,
  label: (type: string) => string = (t) => t,
): MarkerNameChoice[] {
  if (!entity || !events) return [];
  const out = new Map<string, MarkerNameChoice>();
  const seen = new Map<string, number>();
  for (const c of entity.components) {
    const n = (seen.get(c.type) ?? 0) + 1;
    seen.set(c.type, n);
    const names = events.get(c.type);
    if (!names) continue;
    const comp = `${label(c.type)}${n === 1 ? '' : ` ${n}`}`;
    for (const name of names) {
      let e = out.get(name);
      if (!e) out.set(name, (e = { name, components: [] }));
      if (!e.components.includes(comp)) e.components.push(comp);
    }
  }
  return [...out.values()];
}

/**
 * The name a new marker takes (§5.3): `recent` (the name last used on the track this session),
 * else the track's last marker's, else the first declared one, else `FALLBACK_MARKER_NAME`.
 */
export function nextMarkerName(
  track: EventTrack | undefined,
  choices: readonly MarkerNameChoice[],
  recent?: string | null,
): string {
  if (recent) return recent;
  const last = track?.markers[track.markers.length - 1];
  if (last) return last.event;
  return choices[0]?.name ?? FALLBACK_MARKER_NAME;
}

/** The tooltip of a name no component on the entity handles (D5). */
export const unknownNameTip = (entity: string, name: string): string =>
  `No component on ${entity} handles ${name}`;

// ---- tooltip ------------------------------------------------------------------------------------

/** First characters of the arg the tooltip shows (0037 §5.5). */
export const TIP_ARG_CHARS = 80;
export const AT_END_TIP = 'at the end: fires with hold / stop, not with loop';
export const AFTER_END_TIP = 'after the end: never fires';

/**
 * A marker's tooltip lines (0037 §5.5): name, arg (first 80 chars), frame (and bar.beat with a
 * tempo), the wrap rule at `duration`, "never fires" after it, and the unknown-name warning.
 */
export function markerTip(
  m: TimelineMarker,
  o: {
    duration: number;
    ticksPerFrame: number;
    barBeat?: string | null;
    entity: string | null;
    known: ReadonlySet<string> | null;
  },
): string[] {
  const lines = [m.event];
  if (m.arg !== undefined) {
    const a = JSON.stringify(m.arg);
    lines.push(a.length > TIP_ARG_CHARS ? `${a.slice(0, TIP_ARG_CHARS)}…` : a);
  }
  const f = m.tick / o.ticksPerFrame;
  const frame = Number.isInteger(f) ? String(f) : f.toFixed(2);
  lines.push(o.barBeat ? `frame ${frame} · ${o.barBeat}` : `frame ${frame}`);
  if (m.tick === o.duration) lines.push(AT_END_TIP);
  else if (m.tick > o.duration) lines.push(AFTER_END_TIP);
  if (o.known && o.entity !== null && !o.known.has(m.event))
    lines.push(unknownNameTip(o.entity, m.event));
  return lines;
}
