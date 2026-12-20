// CA6: tempo edits as document ops (decision 0037 §4.1 / §8).
import { describe, expect, it } from 'vitest';
import { applyDocOps, createTimelineAsset, type TimelineAsset } from '@render-riff/timeline';
import {
  beatOneAtOps,
  DEFAULT_TEMPO_BPM,
  setTempoOps,
  tempoBeatsPerBarOps,
  tempoBpmOps,
  tempoOffsetFramesOps,
  tempoText,
} from './tempo-ops';

const base = createTimelineAsset(24000 * 10);
const withTempo = (t: NonNullable<TimelineAsset['tempo']>): TimelineAsset => ({
  ...base,
  tempo: t,
});
const run = (a: TimelineAsset, ops: ReturnType<typeof setTempoOps>) => {
  const r = applyDocOps(a, ops);
  if (!r.ok) throw new Error(r.error.message);
  return r.doc as TimelineAsset;
};

describe('tempoText', () => {
  it('shows the BPM with up to 2 decimals, or No tempo', () => {
    expect(tempoText(undefined)).toBe('No tempo');
    expect(tempoText({ bpm: 128 })).toBe('128 BPM');
    expect(tempoText({ bpm: 99.5 })).toBe('99.5 BPM');
    expect(tempoText({ bpm: 174.256 })).toBe('174.26 BPM');
  });
});

describe('setTempoOps', () => {
  it('sets, replaces and removes the tempo key', () => {
    expect(run(base, setTempoOps(base, { bpm: 128 })).tempo).toEqual({ bpm: 128 });
    const a = withTempo({ bpm: 128, beatsPerBar: 3, offset: 100 });
    expect(run(a, setTempoOps(a, { bpm: 90, beatsPerBar: 3, offset: 100 })).tempo?.bpm).toBe(90);
    expect(run(a, setTempoOps(a, null)).tempo).toBeUndefined();
  });
  it('writes no ops when nothing changes', () => {
    expect(setTempoOps(base, null)).toEqual([]);
    const a = withTempo({ bpm: 128 });
    expect(setTempoOps(a, { bpm: 128 })).toEqual([]);
  });
  it('drops a zero offset and keeps beatsPerBar only when given', () => {
    expect(run(base, setTempoOps(base, { bpm: 120, offset: 0 })).tempo).toEqual({ bpm: 120 });
    expect(run(base, setTempoOps(base, { bpm: 120, beatsPerBar: 3 })).tempo).toEqual({
      bpm: 120,
      beatsPerBar: 3,
    });
  });
});

describe('the popover fields', () => {
  it('BPM: clamped to 20..999; without a tempo it creates one', () => {
    expect(run(base, tempoBpmOps(base, 128)).tempo).toEqual({ bpm: 128 });
    expect(run(base, tempoBpmOps(base, 5)).tempo?.bpm).toBe(20);
    expect(run(base, tempoBpmOps(base, 5000)).tempo?.bpm).toBe(999);
    expect(run(base, tempoBpmOps(base, Number.NaN)).tempo).toBeUndefined();
  });
  it('beats per bar: whole numbers in 1..32, the other fields kept', () => {
    const a = withTempo({ bpm: 128, offset: 480 });
    expect(run(a, tempoBeatsPerBarOps(a, 7.4)).tempo).toEqual({
      bpm: 128,
      offset: 480,
      beatsPerBar: 7,
    });
    expect(run(a, tempoBeatsPerBarOps(a, 0)).tempo?.beatsPerBar).toBe(1);
    expect(run(a, tempoBeatsPerBarOps(a, 99)).tempo?.beatsPerBar).toBe(32);
    expect(tempoBeatsPerBarOps(base, 4)).toEqual([]); // needs a tempo
  });
  it('offset in frames becomes a whole tick, negative allowed', () => {
    const a = withTempo({ bpm: 128 });
    expect(run(a, tempoOffsetFramesOps(a, 2.5, 400)).tempo?.offset).toBe(1000);
    expect(run(a, tempoOffsetFramesOps(a, -1, 400)).tempo?.offset).toBe(-400);
    expect(tempoOffsetFramesOps(base, 1, 400)).toEqual([]);
  });
  it('Beat 1 at the playhead: the offset is the playhead tick, off-frame kept', () => {
    const a = withTempo({ bpm: 128 });
    expect(run(a, beatOneAtOps(a, 12345)).tempo?.offset).toBe(12345);
    expect(run(a, beatOneAtOps(a, 100.4)).tempo?.offset).toBe(100);
    expect(beatOneAtOps(base, 100)).toEqual([]);
  });
  it('the new tempo starts at a default BPM', () => {
    expect(DEFAULT_TEMPO_BPM).toBe(120);
  });
});
