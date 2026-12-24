/**
 * TL18 (decision 0028 §5 params, §3 clip ease): the timeline's PARAM WRITE PORT. Params, bottom
 * to top: declared default; Post Process Volume push; live writes (MIDI slot changes, palette /
 * `param.set`, Game view mouse); a timeline param track.
 *
 * - A param track writes its param through a hold on the param's set (`@render-riff/params`
 *   `holdParam` / `writeHeldParam`): never through `param.set`, so never into `userParams`, and
 *   the engine service saves the hold's base (not the shown value) as session value / last-good
 *   (`timelineParamBases`).
 * - The first frame a track writes the param, the hold takes the current value as BASE. While
 *   held, every other write (`setParamAny`) lands in the base; MIDI writes are counted apart
 *   (`ParamHold.midiWrites`; the iPhone remote's `remoteWrites` count the same, F5). A track with
 *   `liveOverride` pauses on the first MIDI / remote write while held (TL19, A2-2; TL22): it stops writing
 *   and releases the hold, so the param shows base (= the MIDI value) and later MIDI moves are
 *   plain writes, visible at once. The pause ends on Stop / Preview off, a seek, Restart or a
 *   play-at-end restart of its director (`unpauseTimelineParams`); the track then holds the param
 *   again with the then-current value as base.
 * - Each frame (`beginTimelineParams` -> `gatherTimelineParams` per evaluated director, in scene
 *   order -> `commitTimelineParams`): a later director overwrites a channel an earlier one wrote
 *   (the later director wins, as for entity fields). Numbers compose `base + (v − base)·w` (clip
 *   ease weight); non-numbers take the clip value (only written while `w > 0`); a vector
 *   channel no track writes keeps the base's channel.
 * - A held param no evaluated director writes this frame (outside clips with `none`, a seek
 *   before a clip, its director stopped / disabled / gone) is released: the base shows again.
 *   Stop / Preview off release every hold (`releaseTimelineParams`).
 * - A param no set knows (a stage-3 view param while the view is closed) or a value its type
 *   refuses warns once (the caller dedupes) and is not written.
 *
 * Steady state: no allocation for number / boolean / string params; a vector param allocates its
 * new (frozen) value only on a frame its value changes. Plain data + functions.
 */
import {
  heldParam,
  holdParam,
  overrideWrites,
  releaseParam,
  writeHeldParam,
  type ParamSet,
  type ParamValue,
} from '@render-riff/params';
import type { BoundTimeline, TimelineOutput } from '@render-riff/timeline';

/** Where a global param id lives: its set and the id inside it. */
export type TimelineParamTarget = { readonly set: ParamSet; readonly param: string };
export type TimelineParamResolver = (id: string) => TimelineParamTarget | null;

/** One param some timeline track writes (made the first time it is seen; kept). */
export type TimelineParamEntry = {
  /** Global param id (`canonical`). */
  readonly id: string;
  /** This frame's composed track values per channel (see `TimelineFieldOutput`). */
  numbers: Float64Array;
  weights: Float64Array;
  written: Uint8Array;
  values: (string | boolean | null)[];
  /** Written by some evaluated director this frame. */
  any: boolean;
  /** A tuple (channel-addressed) slot wrote it. */
  tuple: boolean;
  /** Resolved for the port's current key. */
  resolved: boolean;
  target: TimelineParamTarget | null;
  /** The set the hold is on (null: not held by the timeline). */
  held: ParamSet | null;
  /** TL19: the (last) writing track's `liveOverride`. */
  liveOverride: boolean;
  /** TL19: a MIDI move paused the track (until Stop / Preview off / a seek, Restart or restart of `owner`); TL22: the hold is released, the param shows base. */
  paused: boolean;
  /** TL19: the hold's `overrideWrites` (MIDI + remote) already accounted for. */
  seenMidi: number;
  /** TL19: who wrote it last (a director run; see `gatherTimelineParams`). */
  owner: object | null;
};

export type TimelineParamPort = {
  readonly entries: Map<string, TimelineParamEntry>;
  readonly list: TimelineParamEntry[];
  /** Global id -> set (null: no resolver yet, nothing is written). */
  resolve: TimelineParamResolver | null;
  /**
   * Changes when the answers of `resolve` / `canonical` may change (the stage-3 view opened /
   * closed, its lanes changed).
   */
  resolveKey: () => unknown;
  key: unknown;
  /**
   * FU3: the id a track's param is written and saved under. Two ids of one param
   * (`vfx.free-particles.throttle` and its entity's) are one entry, so one hold with one base.
   */
  canonical: ((id: string) => string) | null;
  /** Track id -> `canonical` of it, for the current key. */
  readonly ids: Map<string, string>;
  /** Reused vector value under composition. */
  readonly scratch: number[];
};

export function createTimelineParamPort(
  resolve: TimelineParamResolver | null = null,
  resolveKey: () => unknown = () => null,
): TimelineParamPort {
  return {
    entries: new Map(),
    list: [],
    resolve,
    resolveKey,
    key: undefined,
    canonical: null,
    ids: new Map(),
    scratch: [],
  };
}

/** Forget the cached ids and targets when the resolver's key changed. */
function refreshKey(port: TimelineParamPort): void {
  const key = port.resolveKey();
  if (key === port.key) return;
  port.key = key;
  port.ids.clear();
  for (const e of port.list) e.resolved = false;
}

function entryOf(port: TimelineParamPort, trackId: string, size: number): TimelineParamEntry {
  let id = port.ids.get(trackId);
  if (id === undefined) {
    id = port.canonical ? port.canonical(trackId) : trackId;
    port.ids.set(trackId, id);
  }
  let e = port.entries.get(id);
  if (!e) {
    e = {
      id,
      numbers: new Float64Array(size),
      weights: new Float64Array(size),
      written: new Uint8Array(size),
      values: new Array<string | boolean | null>(size).fill(null),
      any: false,
      tuple: false,
      resolved: false,
      target: null,
      held: null,
      liveOverride: false,
      paused: false,
      seenMidi: 0,
      owner: null,
    };
    port.entries.set(id, e);
    port.list.push(e);
  } else if (e.written.length < size) {
    // a wider slot than before (bind time): grow, keeping this frame's channels
    const grow = <T extends Float64Array | Uint8Array>(a: T, make: (n: number) => T): T => {
      const b = make(size);
      b.set(a);
      return b;
    };
    e.numbers = grow(e.numbers, (n) => new Float64Array(n));
    e.weights = grow(e.weights, (n) => new Float64Array(n));
    e.written = grow(e.written, (n) => new Uint8Array(n));
    while (e.values.length < size) e.values.push(null);
  }
  return e;
}

/** A new frame: nothing written yet. */
export function beginTimelineParams(port: TimelineParamPort): void {
  refreshKey(port);
  const list = port.list;
  for (let i = 0; i < list.length; i++) {
    const e = list[i]!;
    e.any = false;
    e.written.fill(0);
  }
}

/** One evaluated director's param slots (call in scene order: a later one overwrites). */
export function gatherTimelineParams(
  port: TimelineParamPort,
  bound: BoundTimeline,
  out: TimelineOutput,
  /** TL19: identifies the director for `unpauseTimelineParams` (default: `bound`). */
  owner: object = bound,
): void {
  const slots = bound.fields;
  for (let i = 0; i < slots.length; i++) {
    const s = slots[i]!;
    if (s.target !== 'param') continue;
    const f = out.fields[i];
    if (!f) continue;
    let e: TimelineParamEntry | null = null;
    const n = f.written.length;
    for (let ch = 0; ch < n; ch++) {
      if (f.written[ch] !== 1) continue;
      e ??= entryOf(port, s.field, n);
      e.numbers[ch] = f.numbers[ch]!;
      e.weights[ch] = f.weights[ch]!;
      e.values[ch] = f.values[ch]!;
      e.written[ch] = 1;
      e.any = true;
      e.tuple = s.tuple;
      e.liveOverride = s.liveOverride;
      e.owner = owner;
    }
  }
}

function release(e: TimelineParamEntry): void {
  const set = e.held;
  if (!set) return;
  e.held = null;
  // `held` is always the target's set (a new target releases first: `resolveEntry`)
  if (e.target) releaseParam(set, e.target.param);
}

/** Release every hold the timeline has (Stop, Preview off, dispose): each param shows its base. */
export function releaseTimelineParams(port: TimelineParamPort): void {
  for (const e of port.list) {
    release(e);
    e.paused = false;
  }
}

/** A seek of director `owner` (TL19): its paused tracks follow the timeline again. */
export function unpauseTimelineParams(port: TimelineParamPort, owner: object): void {
  for (const e of port.list) {
    if (e.owner !== owner || !e.paused) continue;
    e.paused = false;
    const t = e.target;
    const h = e.held && t ? heldParam(t.set, t.param) : undefined;
    if (h) e.seenMidi = overrideWrites(h); // moves while paused are already in base
  }
}

function resolveEntry(port: TimelineParamPort, e: TimelineParamEntry): void {
  const t = port.resolve ? port.resolve(e.id) : null;
  if (e.held && e.target && (!t || t.set !== e.target.set || t.param !== e.target.param))
    release(e);
  e.target = t;
  e.resolved = true;
}

/**
 * Write this frame's values: hold what the tracks write (base = the value now), release what
 * they no longer write. `warn` gets a message per problem (the caller shows each once).
 */
export function commitTimelineParams(port: TimelineParamPort, warn: (m: string) => void): void {
  refreshKey(port);
  const list = port.list;
  for (let i = 0; i < list.length; i++) {
    const e = list[i]!;
    if (!e.any) {
      release(e);
      continue;
    }
    if (!e.resolved) resolveEntry(port, e);
    const t = e.target;
    if (!t) {
      warn(
        `[timeline] param ${e.id} is not known here (a stage-3 view param while the view is closed?); its track writes nothing`,
      );
      continue;
    }
    if (e.paused) continue; // a MIDI move took the param (TL19): the shown value stays
    if (!e.held) {
      e.seenMidi = overrideWrites(holdParam(t.set, t.param));
      e.held = t.set;
    } else if (e.liveOverride && overrideWrites(heldParam(t.set, t.param)!) > e.seenMidi) {
      // base took the MIDI value (setParamAny); the track stops writing and lets go of the
      // param: it shows base, and later MIDI moves are plain writes (visible at once)
      e.paused = true;
      release(e);
      continue;
    }
    const err = writeEntry(port, e, t);
    if (err) warn(`[timeline] param ${e.id}: ${err}; the track does not write it`);
  }
}

function writeEntry(
  port: TimelineParamPort,
  e: TimelineParamEntry,
  t: TimelineParamTarget,
): string | null {
  const base = heldParam(t.set, t.param)!.base;
  if (Array.isArray(base)) {
    if (!e.tuple) return 'a vector param needs a channel on its curves';
    const v = port.scratch;
    const n = base.length;
    v.length = n;
    for (let ch = 0; ch < n; ch++) {
      const b = base[ch] as number;
      if (ch < e.written.length && e.written[ch] === 1) {
        if (e.values[ch] !== null) return 'a vector channel takes numbers';
        v[ch] = b + (e.numbers[ch]! - b) * e.weights[ch]!;
      } else v[ch] = b;
    }
    const shown = t.set.vals[t.param] as readonly number[];
    let same = shown.length === n;
    for (let ch = 0; same && ch < n; ch++) same = shown[ch] === v[ch];
    // a frame with the same value allocates nothing; a new value is a new (frozen) array
    return same ? null : writeHeldParam(t.set, t.param, v.slice());
  }
  if (e.tuple) return 'a single-value param takes curves without a channel';
  const value = e.values[0]!;
  if (value !== null) return writeHeldParam(t.set, t.param, value as ParamValue);
  if (typeof base !== 'number') return `a ${typeof base} param takes constant ${typeof base} keys`;
  return writeHeldParam(t.set, t.param, base + (e.numbers[0]! - base) * e.weights[0]!);
}

/** The base of every param the timeline holds, into `into` (what session / last-good save). */
export function timelineParamBases(port: TimelineParamPort, into: Record<string, unknown>): void {
  for (const e of port.list) {
    const t = e.target;
    if (!e.held || !t) continue;
    const h = heldParam(t.set, t.param);
    if (h) into[e.id] = h.base;
  }
}

/** M3c: the ids of the params the timeline holds now (the editor marks their rows). */
export const timelineHeldParams = (port: TimelineParamPort): string[] =>
  port.list.filter((e) => e.held !== null).map((e) => e.id);

/** The base of `id` when the timeline holds it, else undefined. */
export function timelineParamBase(port: TimelineParamPort, id: string): ParamValue | undefined {
  const e = port.entries.get(id);
  const t = e?.target;
  if (!e?.held || !t) return undefined;
  return heldParam(t.set, t.param)?.base;
}
