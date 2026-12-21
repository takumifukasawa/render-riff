import { describe, expect, it } from 'vitest';
import {
  bindClipEase,
  bindClipTime,
  blendClipValue,
  clipEaseWeight as weightOf,
  createClipSample,
  localTickAt,
  localTickBound,
  localWriteTickAt,
  sampleClips,
  speedMilliOf,
  timelineTicksOf,
} from './clip';
import { bindCurve, evalCurve } from './curve';
import { bindEasings } from './easing-custom';
import type { ClipBase, Extrapolation } from './types';

const clip = (
  id: string,
  start: number,
  duration: number,
  pre?: Extrapolation,
  post?: Extrapolation,
): ClipBase => ({
  id,
  start,
  duration,
  ...(pre ? { preExtrapolation: pre } : {}),
  ...(post ? { postExtrapolation: post } : {}),
});

const pick = (clips: ClipBase[], t: number) => {
  const out = createClipSample();
  const ok = sampleClips(clips, t, out);
  return ok ? [out.index, out.r] : null;
};

describe('sampleClips: extrapolation hold / none (0028 §3, A0-2)', () => {
  it('inside a clip: r relative to its start; end − 1 tick inside, end exactly outside', () => {
    const clips = [clip('a', 1000, 1000, 'none', 'none')];
    expect(pick(clips, 1000)).toEqual([0, 0]);
    expect(pick(clips, 1999)).toEqual([0, 999]);
    expect(pick(clips, 1999.5)).toEqual([0, 999.5]);
    expect(pick(clips, 2000)).toBeNull();
    expect(pick(clips, 999)).toBeNull();
  });
  it('clip end with post hold: sampled at r = duration (the curve value at the end)', () => {
    const clips = [clip('a', 1000, 1000)];
    const curve = bindCurve(
      [
        { tick: 0, value: 0, interpolation: 'linear' },
        { tick: 1000, value: 10, interpolation: 'linear' },
      ],
      24_000,
    );
    const out = createClipSample();
    sampleClips(clips, 1999, out);
    expect(evalCurve(curve, out.r)).toBeCloseTo(9.99, 12);
    sampleClips(clips, 2000, out);
    expect([out.index, out.r]).toEqual([0, 1000]);
    expect(evalCurve(curve, out.r)).toBe(10);
    sampleClips(clips, 1e9, out);
    expect(evalCurve(curve, out.r)).toBe(10);
  });
  it('before the first clip: pre hold -> r = 0, none -> nothing', () => {
    expect(pick([clip('a', 1000, 10)], 0)).toEqual([0, 0]);
    expect(pick([clip('a', 1000, 10, 'none')], 0)).toBeNull();
  });
  it('in a gap: post of the previous clip wins over pre of the next', () => {
    const both = [clip('a', 0, 100), clip('b', 200, 100)];
    expect(pick(both, 150)).toEqual([0, 100]);
    const nextOnly = [clip('a', 0, 100, 'hold', 'none'), clip('b', 200, 100)];
    expect(pick(nextOnly, 150)).toEqual([1, 0]);
    const neither = [clip('a', 0, 100, 'hold', 'none'), clip('b', 200, 100, 'none')];
    expect(pick(neither, 150)).toBeNull();
    expect(pick(both, 200)).toEqual([1, 0]);
  });
  it('no clips -> nothing; out.index reset to -1', () => {
    const out = createClipSample();
    out.index = 3;
    expect(sampleClips([], 0, out)).toBe(false);
    expect(out.index).toBe(-1);
  });
  it('many clips: picks by binary search', () => {
    const clips = Array.from({ length: 1000 }, (_, i) =>
      clip(`c${i}`, i * 100, 50, 'none', 'none'),
    );
    expect(pick(clips, 73_525)).toEqual([735, 25]);
    expect(pick(clips, 73_560)).toBeNull();
  });
});

const clipEaseWeight = (
  clip: Parameters<typeof bindClipEase>[0],
  r: number,
  easings?: Parameters<typeof bindClipEase>[1],
) => weightOf(bindClipEase(clip, easings), r);

describe('clipEaseWeight (0028 §3, A0-3)', () => {
  it('no ease -> 1 everywhere', () => {
    for (const r of [0, 10, 100]) expect(clipEaseWeight({ duration: 100 }, r)).toBe(1);
  });
  it('ease in linear, ease out quadIn of (d − r)/b', () => {
    const c = {
      duration: 1000,
      easeIn: { ticks: 100 },
      easeOut: { ticks: 200, ease: 'quadIn' as const },
    };
    expect(clipEaseWeight(c, 0)).toBe(0);
    expect(clipEaseWeight(c, 50)).toBe(0.5);
    expect(clipEaseWeight(c, 100)).toBe(1);
    expect(clipEaseWeight(c, 500)).toBe(1);
    expect(clipEaseWeight(c, 800)).toBe(1);
    expect(clipEaseWeight(c, 900)).toBeCloseTo(0.25, 12);
    expect(clipEaseWeight(c, 1000)).toBe(0);
  });
  it('w = min(wIn, wOut) when the eases meet', () => {
    const c = { duration: 100, easeIn: { ticks: 60 }, easeOut: { ticks: 40 } };
    expect(clipEaseWeight(c, 30)).toBeCloseTo(0.5, 12);
    expect(clipEaseWeight(c, 70)).toBeCloseTo(0.75, 12);
    const overlapLike = { duration: 100, easeIn: { ticks: 50 }, easeOut: { ticks: 50 } };
    expect(clipEaseWeight(overlapLike, 50)).toBe(1);
    expect(clipEaseWeight(overlapLike, 51)).toBeCloseTo(49 / 50, 12);
  });
  it('custom ease through bound easings', () => {
    const easings = bindEasings({
      half: {
        keys: [
          { x: 0, y: 0, interpolation: 'constant' },
          { x: 0.5, y: 0.5, interpolation: 'constant' },
          { x: 1, y: 1, interpolation: 'constant' },
        ],
      },
    });
    const c = { duration: 100, easeIn: { ticks: 10, ease: 'custom:half' as const } };
    expect(clipEaseWeight(c, 7, easings)).toBe(0.5);
    expect(clipEaseWeight(c, 3, easings)).toBe(0);
  });
  it('blendClipValue: base + (clipValue − base)·w', () => {
    expect(blendClipValue(10, 20, 0)).toBe(10);
    expect(blendClipValue(10, 20, 0.25)).toBe(12.5);
    expect(blendClipValue(10, 20, 1)).toBe(20);
  });
});

describe('clip speed / loop time map (LS1)', () => {
  const rc = (duration: number, speed?: number, loopTicks?: number) => ({
    duration,
    ...(speed !== undefined ? { speed } : {}),
    ...(loopTicks !== undefined ? { loop: { ticks: loopTicks } } : {}),
  });

  it('no speed / loop: u = r exactly (fractional r too)', () => {
    for (const r of [0, 1, 0.1, 123.456, 1000]) expect(localTickAt(rc(1000), r)).toBe(r);
  });
  it('speed scales: u = r·speed, exact for integer r (speed 0.1)', () => {
    expect(localTickAt(rc(1000, 2), 300)).toBe(600);
    expect(localTickAt(rc(1000, 0.1), 30)).toBe(3); // 30 * 0.1 = 3.0000000000000004 in floats
    expect(localTickAt(rc(1000, 1.5), 7)).toBe(10.5);
  });
  it('loop wraps: u − floor(u / L)·L; a cycle start inside the clip is 0', () => {
    const c = rc(1000, undefined, 100);
    expect(localTickAt(c, 50)).toBe(50);
    expect(localTickAt(c, 100)).toBe(0);
    expect(localTickAt(c, 250)).toBe(50);
    expect(localTickAt(rc(1000, 2, 100), 75)).toBe(50);
  });
  it('end of the clip (post hold, r = duration) at an exact cycle end is L, not 0', () => {
    expect(localTickAt(rc(400, undefined, 100), 400)).toBe(100);
    // speed 0.1: 1000 ticks of timeline = 100 local ticks = exactly one cycle
    expect(localTickAt(rc(1000, 0.1, 100), 1000)).toBe(100);
    expect(localTickAt(rc(3000, 0.1, 100), 3000)).toBe(100);
    // speed < 1 not at a cycle end: wraps as usual
    expect(localTickAt(rc(1050, 0.1, 100), 1050)).toBeCloseTo(5);
    expect(localTickAt(rc(1000, 1.5, 100), 1000)).toBe(100); // 1500 = 15 cycles -> L
    expect(localTickAt(rc(1000, 1.5, 100), 999)).toBeCloseTo(98.5);
  });
  it('inverse: timelineTicksOf(u, cycle) = (u + cycle·L) / speed', () => {
    expect(timelineTicksOf(rc(1000), 300)).toBe(300);
    expect(timelineTicksOf(rc(1000, 2), 300)).toBe(150);
    expect(timelineTicksOf(rc(1000, 0.1), 3)).toBe(30);
    expect(timelineTicksOf(rc(1000, 2, 100), 50, 3)).toBe(175);
    for (const r of [0, 7, 33, 99]) {
      const c = rc(1000, 1.5);
      expect(timelineTicksOf(c, localTickAt(c, r))).toBeCloseTo(r, 9);
    }
  });
  it('writes round u half up: localWriteTickAt', () => {
    expect(localWriteTickAt(rc(1000, 1.5), 7)).toBe(11); // 10.5 -> 11
    expect(localWriteTickAt(rc(1000, 1.5), 6)).toBe(9);
    expect(localWriteTickAt(rc(1000, 0.333), 10)).toBe(3); // 3.33
    expect(localWriteTickAt(rc(1000), 12)).toBe(12);
    expect(localWriteTickAt(rc(1000, 2, 100), 75)).toBe(50);
  });
  it('speedMilli quantizes speed to thousandths', () => {
    expect(speedMilliOf({})).toBe(1000);
    expect(speedMilliOf({ speed: 1.001 })).toBe(1001);
    expect(speedMilliOf({ speed: 0.01 })).toBe(10);
  });
  it('bindClipTime: not retimed without fields; localTickBound matches localTickAt', () => {
    expect(bindClipTime(rc(1000)).retimed).toBe(false);
    expect(bindClipTime(rc(1000, 1)).retimed).toBe(false);
    const c = rc(3000, 0.1, 100);
    const b = bindClipTime(c);
    expect(b.retimed).toBe(true);
    for (const r of [0, 1, 999, 1000, 1001, 2500.5, 3000])
      expect(localTickBound(b, r)).toBe(localTickAt(c, r));
  });
});
