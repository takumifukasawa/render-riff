/**
 * Tempo edits as document ops (decision 0037 §4.1, F2 slice C): the Tempo popover's fields and the
 * `timeline.setTempo` / `tempoAtPlayhead` commands build their ops here, so every edit is one
 * `set` / `remove` of the `tempo` key (one undo step). The UI fields clamp to the valid ranges
 * (`clampBpm` ...) so a drag never produces a refused value; the commands pass values as given and
 * the document check refuses a bad one.
 */
import {
  DEFAULT_BEATS_PER_BAR,
  MAX_BEATS_PER_BAR,
  MAX_TEMPO_BPM,
  MIN_TEMPO_BPM,
  type DocOp,
  type TimelineAsset,
  type TimelineTempo,
} from '@render-riff/timeline';

/** The BPM a new tempo starts with (the Tempo popover's first value). */
export const DEFAULT_TEMPO_BPM = 120;

/** `128 BPM` (up to 2 decimals) or `No tempo`: the Tempo button's text. */
export const tempoText = (t: TimelineTempo | undefined): string =>
  t ? `${Number(t.bpm.toFixed(2))} BPM` : 'No tempo';

export const clampBpm = (bpm: number): number =>
  Math.min(MAX_TEMPO_BPM, Math.max(MIN_TEMPO_BPM, bpm));
export const clampBeatsPerBar = (n: number): number =>
  Math.min(MAX_BEATS_PER_BAR, Math.max(1, Math.round(n)));

/** The stored form: no zero offset, `beatsPerBar` only when given. */
function stored(t: TimelineTempo): TimelineTempo {
  return {
    bpm: t.bpm,
    ...(t.beatsPerBar !== undefined ? { beatsPerBar: t.beatsPerBar } : {}),
    ...(t.offset ? { offset: t.offset } : {}),
  };
}

const same = (a: TimelineTempo | undefined, b: TimelineTempo | undefined): boolean =>
  a === b ||
  (!!a &&
    !!b &&
    a.bpm === b.bpm &&
    (a.beatsPerBar ?? DEFAULT_BEATS_PER_BAR) === (b.beatsPerBar ?? DEFAULT_BEATS_PER_BAR) &&
    (a.offset ?? 0) === (b.offset ?? 0));

/** Set the tempo (`null`: remove it). No ops when it would not change. */
export function setTempoOps(asset: TimelineAsset, next: TimelineTempo | null): DocOp[] {
  if (next === null) return asset.tempo ? [{ op: 'remove', path: ['tempo'] }] : [];
  const value = stored(next);
  return same(asset.tempo, value) ? [] : [{ op: 'set', path: ['tempo'], value }];
}

/** The BPM field: clamped to 20..999; creates the tempo when there is none. NaN: nothing. */
export function tempoBpmOps(asset: TimelineAsset, bpm: number): DocOp[] {
  if (!Number.isFinite(bpm)) return [];
  return setTempoOps(asset, { ...(asset.tempo ?? {}), bpm: clampBpm(bpm) });
}

/** The beats-per-bar field: a whole number in 1..32; needs a tempo. */
export function tempoBeatsPerBarOps(asset: TimelineAsset, n: number): DocOp[] {
  if (!asset.tempo || !Number.isFinite(n)) return [];
  return setTempoOps(asset, { ...asset.tempo, beatsPerBar: clampBeatsPerBar(n) });
}

/** The offset field in display frames (fractions allowed): a whole tick; needs a tempo. */
export function tempoOffsetFramesOps(asset: TimelineAsset, frames: number, tpf: number): DocOp[] {
  if (!asset.tempo || !Number.isFinite(frames)) return [];
  return setTempoOps(asset, { ...asset.tempo, offset: Math.round(frames * tpf) });
}

/** "Beat 1 at playhead": bar 1 beat 1 on `tick` (rounded to a whole tick, not to a frame); needs a tempo. */
export function beatOneAtOps(asset: TimelineAsset, tick: number): DocOp[] {
  if (!asset.tempo || !Number.isFinite(tick)) return [];
  return setTempoOps(asset, { ...asset.tempo, offset: Math.round(tick) });
}
