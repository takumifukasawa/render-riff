import type { TimelineAsset } from '@render-riff/timeline';
import { describe, expect, it } from 'vitest';
import {
  addTrackOps,
  clipMoveOps,
  clipResizeOps,
  durationOps,
  easeHandleOps,
  removeTracksOps,
  shiftKeyRefs,
  uniqueTrackId,
} from './gesture-clips';
import { applyValid, gestureAsset, ticksOf, TPF } from './gesture-fixtures';
import { resolveKeyRefs, type KeyRef } from './gesture-refs';

type C = {
  id: string;
  start: number;
  duration: number;
  easeIn?: { ticks: number; ease?: string };
  easeOut?: { ticks: number };
  preExtrapolation?: string;
  postExtrapolation?: string;
};
const clip = (a: TimelineAsset, trackId: string, clipId: string): C =>
  (a.tracks.find((t) => t.id === trackId) as unknown as { clips: C[] }).clips.find(
    (c) => c.id === clipId,
  )!;
const c1 = { trackId: 'mv', clipId: 'c1' };
const c2 = { trackId: 'mv', clipId: 'c2' };

describe('clipMoveOps', () => {
  it('snaps the start to a frame; keys move with the clip', () => {
    const a = gestureAsset();
    const r = clipMoveOps(a, TPF, c1, 1190)!;
    expect(r).toMatchObject({ value: 5200, blocked: false });
    const b = applyValid(a, r.ops);
    expect(clip(b, 'mv', 'c1').start).toBe(5200);
    expect(ticksOf(b, 'mv', 'c1')).toEqual(ticksOf(a, 'mv', 'c1'));
  });

  it('stops at the neighbour and at 0 (no overlap, no jumping over)', () => {
    const a = gestureAsset();
    expect(clipMoveOps(a, TPF, c1, 50_000)).toMatchObject({ value: 12_000, blocked: true });
    expect(clipMoveOps(a, TPF, c2, -50_000)).toMatchObject({ value: 12_000, blocked: true });
    expect(clipMoveOps(a, TPF, c1, -50_000)).toMatchObject({ value: 0, blocked: true });
  });

  it('returns no ops when the snapped start did not change', () => {
    expect(clipMoveOps(gestureAsset(), TPF, c1, 100)!.ops).toEqual([]);
  });
});

describe('clipResizeOps', () => {
  it('end edge: snaps, stops at the next clip and at max(easeIn + easeOut, 1 frame)', () => {
    const a = gestureAsset();
    const r = clipResizeOps(a, TPF, c1, 'end', 2000)!;
    expect(clip(applyValid(a, r.ops), 'mv', 'c1').duration).toBe(10_000);
    expect(clipResizeOps(a, TPF, c1, 'end', 50_000)).toMatchObject({
      value: 20_000,
      blocked: true,
    });
    expect(clipResizeOps(a, TPF, c1, 'end', -50_000)).toMatchObject({
      value: 4000 + 1200,
      blocked: true,
    });
    expect(clipResizeOps(a, TPF, c2, 'end', -50_000)).toMatchObject({ value: 20_400 });
  });

  it('start edge: keys keep their absolute time; refs shift with them', () => {
    const a = gestureAsset();
    const r = clipResizeOps(a, TPF, c1, 'start', 400)!;
    expect(r.shift).toBe(400);
    const b = applyValid(a, r.ops);
    expect(clip(b, 'mv', 'c1')).toMatchObject({ start: 4400, duration: 7600 });
    expect(ticksOf(b, 'mv', 'c1')).toEqual([-400, 0, 400, 7600]); // absolute 4000, 4400, ...
    const sel: KeyRef[] = [{ ...c1, curve: 'transform.t:0', tick: 800 }];
    expect(resolveKeyRefs(b, shiftKeyRefs(sel, c1, r.shift))).toEqual([
      { ...c1, curve: 'transform.t:0', tick: 400 },
    ]);
  });

  it('start edge: stops at the previous clip, 0 and the minimum duration', () => {
    const a = gestureAsset();
    expect(clipResizeOps(a, TPF, c2, 'start', -50_000)).toMatchObject({
      value: 12_000,
      blocked: true,
    });
    expect(clipResizeOps(a, TPF, c1, 'start', -50_000)).toMatchObject({ value: 0, blocked: true });
    expect(clipResizeOps(a, TPF, c1, 'start', 50_000)).toMatchObject({
      value: 12_000 - 1200,
      blocked: true,
    });
  });

  it('works on activation clips', () => {
    const a = gestureAsset();
    const r = clipResizeOps(a, TPF, { trackId: 'act', clipId: 'a1' }, 'start', 800)!;
    expect(clip(applyValid(a, r.ops), 'act', 'a1')).toMatchObject({ start: 800, duration: 15_200 });
  });
});

describe('easeHandleOps', () => {
  it('drags ease in, clamped so easeIn + easeOut <= duration, keeping the ease', () => {
    const a = gestureAsset();
    const r = easeHandleOps(a, TPF, c1, 'in', 1200)!;
    expect(clip(applyValid(a, r.ops), 'mv', 'c1').easeIn).toEqual({ ticks: 2000, ease: 'quadIn' });
    expect(easeHandleOps(a, TPF, c1, 'in', 50_000)).toMatchObject({ value: 7600, blocked: true });
    expect(easeHandleOps(a, TPF, c1, 'in', -50_000)).toMatchObject({ value: 0, blocked: true });
    expect(easeHandleOps(a, TPF, c1, 'out', 50_000)).toMatchObject({ value: 0, blocked: true });
    expect(easeHandleOps(a, TPF, c1, 'out', -50_000)).toMatchObject({ value: 7200, blocked: true });
  });

  it('sets the eased side to none when needed (property default hold)', () => {
    const a = gestureAsset();
    const r = easeHandleOps(a, TPF, c2, 'out', -800)!;
    const b = clip(applyValid(a, r.ops), 'mv', 'c2');
    expect(b).toMatchObject({ easeOut: { ticks: 800 }, postExtrapolation: 'none' });
    expect(b.preExtrapolation).toBeUndefined();
    // param clips default to none: no extrapolation op
    const p = easeHandleOps(a, TPF, { trackId: 'p1', clipId: 'pc' }, 'in', 400)!;
    expect(p.ops).toHaveLength(1);
    applyValid(a, p.ops);
  });

  it('has no handles on activation clips', () => {
    expect(
      easeHandleOps(gestureAsset(), TPF, { trackId: 'act', clipId: 'a1' }, 'in', 400),
    ).toBeNull();
  });
});

describe('durationOps', () => {
  it('snaps and keeps at least one frame', () => {
    const a = gestureAsset();
    expect(applyValid(a, durationOps(a, TPF, 1000).ops).duration).toBe(241_200);
    expect(durationOps(a, TPF, -1e9)).toMatchObject({ value: TPF, blocked: true });
  });
});

describe('tracks', () => {
  it('adds and removes tracks', () => {
    const a = gestureAsset();
    const id = uniqueTrackId(a, 'mv');
    expect(id).toBe('mv-2');
    const b = applyValid(a, addTrackOps(a, { id, kind: 'activation', binding: 'Box', clips: [] })!);
    expect(b.tracks.map((t) => t.id)).toEqual(['mv', 'act', 'p1', 'mv-2']);
    expect(addTrackOps(a, { id: 'mv', kind: 'activation', binding: 'B', clips: [] })).toBeNull();
    const c = applyValid(b, removeTracksOps(b, ['act', 'nope', 'mv-2']));
    expect(c.tracks.map((t) => t.id)).toEqual(['mv', 'p1']);
  });
});

describe('invalid positions never produce an invalid document', () => {
  it('sweeps every clip gesture over a range of pointer deltas', () => {
    const a = gestureAsset();
    const refs = [c1, c2, { trackId: 'act', clipId: 'a1' }, { trackId: 'p1', clipId: 'pc' }];
    for (let d = -30_000; d <= 30_000; d += 173) {
      for (const ref of refs) {
        applyValid(a, clipMoveOps(a, TPF, ref, d)!.ops);
        applyValid(a, clipResizeOps(a, TPF, ref, 'start', d)!.ops);
        applyValid(a, clipResizeOps(a, TPF, ref, 'end', d)!.ops);
        for (const side of ['in', 'out'] as const) {
          const e = easeHandleOps(a, TPF, ref, side, d);
          if (e) applyValid(a, e.ops);
        }
      }
      applyValid(a, durationOps(a, TPF, d * 10).ops);
    }
  });
});
