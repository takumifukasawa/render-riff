import { describe, expect, it } from 'vitest';
import {
  applyTimelineOps,
  checkTimelineDoc,
  type DocOp,
  type TimelineAsset,
} from '@render-riff/timeline';
import {
  clipEaseCurveOps,
  clipEaseFramesOps,
  clipExtrapolationOps,
  durationFramesOps,
  interpolationOps,
  keyValueOps,
  selectionDetail,
} from './edit-detail';
import { applyValid, gestureAsset, TPF } from './gesture-fixtures';
import type { KeyRef } from './gesture-refs';

/** TB7b (decision 0029 §7 / D7): the detail row of the Timeline panel. */

const asset = gestureAsset();
const kx = (tick: number): KeyRef => ({
  trackId: 'mv',
  clipId: 'c1',
  curve: 'transform.t:0',
  tick,
});
const c1 = { trackId: 'mv', clipId: 'c1' };
const c2 = { trackId: 'mv', clipId: 'c2' };
const keyOf = (a: TimelineAsset, tick: number) => {
  const t = a.tracks[0]!;
  if (t.kind !== 'property') throw new Error('fixture');
  return t.clips[0]!.curves[0]!.keys.find((k) => k.tick === tick)!;
};
const refused = (a: TimelineAsset, ops: DocOp[]) => {
  const r = applyTimelineOps(a, ops);
  return !r.ok || checkTimelineDoc(r.timeline) !== null;
};

describe('timeline detail row', () => {
  it('one key: its value, interpolation and absolute tick', () => {
    const d = selectionDetail(asset, { keys: [kx(400)], clips: [] });
    expect(d).toMatchObject({
      kind: 'key',
      tick: 4400,
      numeric: true,
      key: { value: 1, interpolation: 'linear' },
    });
  });

  it('several keys: a shared interpolation, or null when mixed', () => {
    const d = selectionDetail(asset, { keys: [kx(0), kx(400)], clips: [] });
    expect(d).toMatchObject({ kind: 'keys', interpolation: 'linear', numeric: true });
    const b = applyValid(asset, interpolationOps(asset, [kx(0)], 'cubic'));
    expect(selectionDetail(b, { keys: [kx(0), kx(400)], clips: [] })).toMatchObject({
      interpolation: null,
    });
  });

  it('one clip: eases, curves and effective extrapolation', () => {
    expect(selectionDetail(asset, { keys: [], clips: [c1] })).toMatchObject({
      kind: 'clip',
      easeIn: 800,
      easeOut: 400,
      easeInCurve: 'quadIn',
      easeOutCurve: 'linear',
      pre: 'none',
      post: 'none',
    });
    expect(selectionDetail(asset, { keys: [], clips: [c2] })).toMatchObject({
      pre: 'hold',
      post: 'hold',
    });
    expect(selectionDetail(asset, { keys: [], clips: [c1, c2] })).toBeNull();
  });

  it('value and interpolation edits; ease is present exactly with the ease interpolation', () => {
    const v = applyValid(asset, keyValueOps(asset, kx(400), 7.5));
    expect(keyOf(v, 400).value).toBe(7.5);
    const e = applyValid(asset, interpolationOps(asset, [kx(0), kx(400)], 'ease'));
    expect(keyOf(e, 0)).toMatchObject({ interpolation: 'ease', ease: 'sineInOut' });
    const q = applyValid(e, interpolationOps(e, [kx(0)], 'ease', 'quadOut'));
    expect(keyOf(q, 0).ease).toBe('quadOut');
    const back = applyValid(q, interpolationOps(q, [kx(0)], 'linear'));
    expect(keyOf(back, 0).ease).toBeUndefined();
    expect(interpolationOps(asset, [kx(0)], 'linear')).toEqual([]);
  });

  it('clip ease frames: clamped by the other side; an eased side gets extrapolation none', () => {
    const a = applyValid(asset, clipEaseFramesOps(asset, c1, 'in', 4, TPF));
    expect(selectionDetail(a, { keys: [], clips: [c1] })).toMatchObject({
      easeIn: 1600,
      easeInCurve: 'quadIn',
    });
    const big = applyValid(asset, clipEaseFramesOps(asset, c1, 'in', 1000, TPF));
    expect(selectionDetail(big, { keys: [], clips: [c1] })).toMatchObject({ easeIn: 8000 - 400 });
    const b = applyValid(asset, clipEaseFramesOps(asset, c2, 'out', 2, TPF));
    expect(selectionDetail(b, { keys: [], clips: [c2] })).toMatchObject({
      easeOut: 800,
      post: 'none',
      pre: 'hold',
    });
    const c = applyValid(asset, clipEaseCurveOps(asset, c1, 'out', 'cubicIn'));
    expect(selectionDetail(c, { keys: [], clips: [c1] })).toMatchObject({
      easeOut: 400,
      easeOutCurve: 'cubicIn',
    });
  });

  it('extrapolation: hold on an eased side is refused by the validation', () => {
    expect(refused(asset, clipExtrapolationOps(asset, c1, 'pre', 'hold'))).toBe(true);
    const ok = applyValid(asset, clipExtrapolationOps(asset, c2, 'post', 'none'));
    expect(selectionDetail(ok, { keys: [], clips: [c2] })).toMatchObject({ post: 'none' });
  });

  it('duration in display frames (at least 1)', () => {
    expect(durationFramesOps(asset, 900, TPF)).toEqual([
      { op: 'set', path: ['duration'], value: 360_000 },
    ]);
    expect(durationFramesOps(asset, 0, TPF)).toEqual([
      { op: 'set', path: ['duration'], value: TPF },
    ]);
    expect(durationFramesOps(asset, 600, TPF)).toEqual([]);
  });
});
