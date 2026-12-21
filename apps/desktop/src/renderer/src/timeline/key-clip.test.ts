import { describe, expect, it } from 'vitest';
import { applyValid, gestureAsset, retimedAsset, TPF } from './gesture-fixtures';
import type { GestureClip } from './gesture-refs';
import { ensureClipAt, gapClipSpan, MAX_LEFT_EXTENSION_KEYS, planKeyClip } from './key-clip';
import type { TimelineAsset } from '@render-riff/timeline';
import { frameSnap } from './view-model-time';

const clipsOf = (a: TimelineAsset, trackId: string): GestureClip[] =>
  (a.tracks.find((t) => t.id === trackId) as { clips: GestureClip[] }).clips;
const mv = (a: TimelineAsset) => ({ id: 'mv', clips: clipsOf(a, 'mv') });

// mv: c1 [4000, 12000), c2 [20000, 24000); timeline 240000 (24000 ticks/s)
describe('planKeyClip (0035 amendment 2026-12-15: keys outside every clip)', () => {
  it('inside a clip: that clip', () => {
    const a = gestureAsset();
    expect(planKeyClip(a, mv(a), 5000, TPF)).toEqual({ kind: 'clip', trackId: 'mv', clipId: 'c1' });
  });

  it('in a gap nearer the previous clip: its end grows to tick + 1 frame', () => {
    const a = gestureAsset();
    expect(planKeyClip(a, mv(a), 14_000, TPF)).toEqual({
      kind: 'extend-end',
      trackId: 'mv',
      clipId: 'c1',
      duration: 10_400,
    });
    // at the clip end exactly (outside the half-open range)
    expect(planKeyClip(a, mv(a), 12_000, TPF)).toMatchObject({
      kind: 'extend-end',
      duration: 8400,
    });
  });

  it('in a gap nearer the next clip: its start moves to the tick (keys shift)', () => {
    const a = gestureAsset();
    expect(planKeyClip(a, mv(a), 19_000, TPF)).toEqual({
      kind: 'extend-start',
      trackId: 'mv',
      clipId: 'c2',
      start: 19_000,
      duration: 5000,
      shift: 1000,
    });
  });

  it('before the first clip: the first clip grows to the left; after the last: it grows right', () => {
    const a = gestureAsset();
    expect(planKeyClip(a, mv(a), 2000, TPF)).toMatchObject({
      kind: 'extend-start',
      clipId: 'c1',
      start: 2000,
      shift: 2000,
    });
    expect(planKeyClip(a, mv(a), 30_000, TPF)).toMatchObject({
      kind: 'extend-end',
      clipId: 'c2',
      duration: 10_400,
    });
  });

  it('a nearest next clip with too many keys: the previous one grows instead, else a new clip', () => {
    const a = gestureAsset();
    const c2 = clipsOf(a, 'mv')[1]!;
    c2.curves![0]!.keys = Array.from({ length: MAX_LEFT_EXTENSION_KEYS + 1 }, (_, i) => ({
      tick: i,
      value: i,
      interpolation: 'linear' as const,
    }));
    expect(planKeyClip(a, mv(a), 19_000, TPF)).toMatchObject({ kind: 'extend-end', clipId: 'c1' });
    const c1 = clipsOf(a, 'mv')[0]!;
    c1.curves![0]!.keys = c2.curves![0]!.keys;
    expect(planKeyClip(a, mv(a), 2000, TPF)).toEqual({
      kind: 'new-clip',
      trackId: 'mv',
      clipId: 'mv.clip',
      index: 0,
      start: 0,
      duration: 4000,
    });
  });

  it('a track without clips: a new clip of the + Clip length (2 s) at the tick', () => {
    const a = gestureAsset();
    expect(planKeyClip(a, { id: 'e', clips: [] }, 2010, TPF)).toEqual({
      kind: 'new-clip',
      trackId: 'e',
      clipId: 'e.clip',
      index: 0,
      start: 2000,
      duration: 48_000,
    });
  });

  it('gapClipSpan: whole short gap, else maxLen from the tick (earlier near the gap end)', () => {
    expect(gapClipSpan(0, 4000, 2000, frameSnap(TPF), 48_000)).toEqual({
      start: 0,
      duration: 4000,
    });
    expect(gapClipSpan(0, 100_000, 2010, frameSnap(TPF), 48_000)).toEqual({
      start: 2000,
      duration: 48_000,
    });
    expect(gapClipSpan(0, 100_000, 90_000, frameSnap(TPF), 48_000)).toEqual({
      start: 52_000,
      duration: 48_000,
    });
  });
});

describe('ensureClipAt', () => {
  it('extend-start keeps the keys at their absolute times and removes the ease in (0029, M2)', () => {
    const a = gestureAsset();
    const r = ensureClipAt(a, TPF, 'mv', 2000);
    if (!r.ok) throw new Error(r.message);
    expect(r.clip).toEqual({ trackId: 'mv', clipId: 'c1' });
    expect(r.made).toBe('extension');
    expect(r.easeRemoved).toBe('in');
    const doc = applyValid(a, r.ops);
    const c1 = clipsOf(doc, 'mv')[0]!;
    expect(c1).toMatchObject({ start: 2000, duration: 10_000 });
    expect(c1.easeIn).toBeUndefined();
    expect(c1.curves![0]!.keys.map((k) => k.tick + c1.start)).toEqual([4000, 4400, 4800, 12_000]);
    // the returned asset is the document after the ops
    expect(clipsOf(r.asset, 'mv')[0]).toEqual(c1);
  });

  it('inside a clip: no ops; outside the timeline or on an activation track: refused', () => {
    const a = gestureAsset();
    expect(ensureClipAt(a, TPF, 'mv', 5000)).toMatchObject({ ok: true, ops: [], made: null });
    expect(ensureClipAt(a, TPF, 'mv', 240_000).ok).toBe(false);
    expect(ensureClipAt(a, TPF, 'act', 20_000).ok).toBe(false);
  });

  it('a new clip is inserted in start order with no curves', () => {
    const a = gestureAsset();
    const t = a.tracks.find((x) => x.id === 'p1') as { clips: GestureClip[] };
    t.clips = [];
    const r = ensureClipAt(a, TPF, 'p1', 2000);
    if (!r.ok) throw new Error(r.message);
    expect(r.made).toBe('clip');
    const doc = applyValid(a, r.ops);
    expect(clipsOf(doc, 'p1')).toEqual([
      { id: 'p1.clip', start: 2000, duration: 48_000, curves: [] },
    ]);
  });
});

describe('LS2c (Q-LS3 a): no start-side growth of a clip with loop / speed', () => {
  it('nearer a retimed next clip: a new clip in the gap instead of growing its start', () => {
    for (const fields of [{ speed: 2 }, { loop: { ticks: 800 } }]) {
      const a = retimedAsset(fields, 'c2');
      expect(planKeyClip(a, mv(a), 19_000, TPF)).toMatchObject({
        kind: 'new-clip',
        start: 12_000,
        duration: 8000,
      });
      const b = retimedAsset(fields, 'c1');
      expect(planKeyClip(b, mv(b), 2000, TPF)).toMatchObject({
        kind: 'new-clip',
        start: 0,
        duration: 4000,
      });
    }
  });

  it('speed 1 without loop is a plain clip: its start still grows', () => {
    const a = retimedAsset({ speed: 1 }, 'c2');
    expect(planKeyClip(a, mv(a), 19_000, TPF)).toMatchObject({ kind: 'extend-start' });
  });

  it('the end side grows and keeps the content (keys, speed, loop)', () => {
    const a = retimedAsset({ speed: 2, loop: { ticks: 800 } });
    const r = ensureClipAt(a, TPF, 'mv', 14_000);
    if (!r.ok) throw new Error(r.message);
    expect(r.plan).toMatchObject({ kind: 'extend-end', clipId: 'c1', duration: 10_400 });
    const c = clipsOf(applyValid(a, r.ops), 'mv')[0]! as GestureClip & { speed?: number };
    expect(c).toMatchObject({ start: 4000, duration: 10_400, speed: 2, loop: { ticks: 800 } });
    expect(c.curves![0]!.keys.map((k) => k.tick)).toEqual([0, 400, 800, 8000]);
  });
});
