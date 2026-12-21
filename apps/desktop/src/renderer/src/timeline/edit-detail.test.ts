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
  tangentFieldOps,
  tangentModeDetailOps,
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
      speed: 1, // LS3
      loop: null,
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

  describe('tangents (CE5c, 0033 D12)', () => {
    const one = (a: TimelineAsset, tick: number) =>
      selectionDetail(a, { keys: [kx(tick)], clips: [] });
    const withMode = (a: TimelineAsset, tick: number, action: 'auto' | 'user' | 'break' | 'flat') =>
      applyValid(a, tangentModeDetailOps(a, [kx(tick)], action));

    it('one key: the mode and the slope per second (auto: the resolved one)', () => {
      const d = one(asset, 400);
      expect(d).toMatchObject({ kind: 'key', tangent: { mode: 'auto' } });
      if (d?.kind !== 'key' || !d.tangent) throw new Error('detail');
      expect(d.tangent.in).toBeCloseTo(d.tangent.out);
      expect(Number.isFinite(d.tangent.out)).toBe(true);
    });

    it('mode switches keep the shape: auto -> user stores the resolved slope, user -> break copies it', () => {
      const auto = one(asset, 400);
      const slope = auto?.kind === 'key' ? auto.tangent!.out : NaN;
      const user = withMode(asset, 400, 'user');
      expect(one(user, 400)).toMatchObject({ tangent: { mode: 'user', in: slope, out: slope } });
      const brk = withMode(user, 400, 'break');
      expect(one(brk, 400)).toMatchObject({ tangent: { mode: 'break', in: slope, out: slope } });
      expect(one(withMode(brk, 400, 'auto'), 400)).toMatchObject({ tangent: { mode: 'auto' } });
    });

    it('field edits: User one slope, Break in / out; Auto and the wrong side change nothing', () => {
      const user = withMode(asset, 400, 'user');
      const u = applyValid(user, tangentFieldOps(user, kx(400), 'both', 2.5));
      expect(keyOf(u, 400)).toMatchObject({ tangentMode: 'user', tangent: 2.5 });
      const brk = withMode(user, 400, 'break');
      const b = applyValid(brk, tangentFieldOps(brk, kx(400), 'in', -1));
      const b2 = applyValid(b, tangentFieldOps(b, kx(400), 'out', 4));
      expect(keyOf(b2, 400)).toMatchObject({ inTangent: -1, outTangent: 4 });
      expect(tangentFieldOps(asset, kx(400), 'both', 1)).toEqual([]);
      expect(tangentFieldOps(user, kx(400), 'in', 1)).toEqual([]);
      expect(tangentFieldOps(u, kx(400), 'both', 2.5)).toEqual([]);
    });

    it('several keys: one mode, null ("—") when mixed; non-number keys do not count', () => {
      const user = withMode(asset, 400, 'user');
      const sel = { keys: [kx(0), kx(400)], clips: [] };
      expect(selectionDetail(asset, sel)).toMatchObject({ kind: 'keys', tangentMode: 'auto' });
      expect(selectionDetail(user, sel)).toMatchObject({ kind: 'keys', tangentMode: null });
      const both = applyValid(user, tangentModeDetailOps(user, [kx(0), kx(400)], 'user'));
      expect(selectionDetail(both, sel)).toMatchObject({ tangentMode: 'user' });
    });

    it('flat: user with slope 0', () => {
      const f = withMode(asset, 400, 'flat');
      expect(keyOf(f, 400)).toMatchObject({ tangentMode: 'user', tangent: 0 });
    });
  });
});
