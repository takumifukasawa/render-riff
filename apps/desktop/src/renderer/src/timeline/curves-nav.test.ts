import { describe, expect, it } from 'vitest';
import { gestureAsset, retimedAsset } from './gesture-fixtures';
import {
  curvesWheelAction,
  defaultValueRange,
  enterCurvesSelection,
  goToKeyTick,
  panValueByPx,
  zoomValueAround,
} from './curves-nav';
import { EMPTY_SELECTION } from './edit-selection';

const wheel = (o: Partial<Record<string, number | boolean>> = {}) => ({
  deltaX: 0,
  deltaY: 0,
  ctrlKey: false,
  metaKey: false,
  shiftKey: false,
  altKey: false,
  ...o,
});

describe('curvesWheelAction (0033 D9)', () => {
  it('plain wheel scrolls the value (dy) and time (dx)', () => {
    expect(curvesWheelAction(wheel({ deltaY: 30 }))).toEqual({ kind: 'scroll', dx: 0, dy: 30 });
    expect(curvesWheelAction(wheel({ deltaX: 12, deltaY: 3 }))).toEqual({
      kind: 'scroll',
      dx: 12,
      dy: 3,
    });
  });
  it('Mod / pinch (ctrl) zooms time; Alt zooms value, also with the pinch ctrl', () => {
    expect(curvesWheelAction(wheel({ metaKey: true, deltaY: -100 }))).toMatchObject({
      kind: 'zoom-time',
    });
    expect(curvesWheelAction(wheel({ ctrlKey: true, deltaY: -100 }))).toMatchObject({
      kind: 'zoom-time',
    });
    const a = curvesWheelAction(wheel({ altKey: true, deltaY: -100 }));
    expect(a).toMatchObject({ kind: 'zoom-value' });
    expect((a as { factor: number }).factor).toBeGreaterThan(1);
    expect(curvesWheelAction(wheel({ altKey: true, ctrlKey: true, deltaY: 100 }))).toMatchObject({
      kind: 'zoom-value',
    });
  });
  it('Shift scrolls time with the dominant delta', () => {
    expect(curvesWheelAction(wheel({ shiftKey: true, deltaY: 40 }))).toEqual({
      kind: 'scroll',
      dx: 40,
      dy: 0,
    });
  });
});

describe('value range', () => {
  const r = { valueTop: 10, pxPerValue: 20 };
  it('zoom keeps the value under the anchor', () => {
    const z = zoomValueAround(r, 2, 100);
    expect(z.pxPerValue).toBe(40);
    const before = r.valueTop - 100 / r.pxPerValue;
    expect(z.valueTop - 100 / z.pxPerValue).toBeCloseTo(before);
  });
  it('zoom is clamped', () => {
    expect(zoomValueAround(r, 1e12, 0).pxPerValue).toBeLessThan(1e9);
    expect(zoomValueAround(r, 1e-12, 0).pxPerValue).toBeGreaterThan(0);
  });
  it('pan by px moves the window (down = lower values)', () => {
    expect(panValueByPx(r, 20).valueTop).toBeCloseTo(9);
    expect(panValueByPx(r, -40).valueTop).toBeCloseTo(12);
  });
  it('default range covers -1..1', () => {
    const d = defaultValueRange(240);
    expect(d.valueTop).toBeGreaterThan(1);
    expect(d.valueTop - 240 / d.pxPerValue).toBeLessThan(-1);
  });
});

describe('enterCurvesSelection (0033 D7)', () => {
  it('keeps keys and drops clips', () => {
    const s = {
      keys: [{ trackId: 'a', clipId: 'b', curve: 'c', tick: 0 }],
      clips: [{ trackId: 'a', clipId: 'b' }],
    };
    const out = enterCurvesSelection(s as never);
    expect(out.keys).toBe(s.keys);
    expect(out.clips).toEqual([]);
  });
  it('returns the same object when there are no clips', () => {
    expect(enterCurvesSelection(EMPTY_SELECTION)).toBe(EMPTY_SELECTION);
  });
});

describe('goToKeyTick', () => {
  const asset = gestureAsset();
  const mv = [{ trackId: 'mv', curve: 'transform.t:0' }];
  it('finds the next / previous key tick (absolute) of the curves', () => {
    // clip c1 starts 4000: keys at 4000, 4400, 4800, 12000; c2 (start 20000) key at 20000
    expect(goToKeyTick(asset, mv, 4000, 1, 1)).toBe(4400);
    expect(goToKeyTick(asset, mv, 4400, -1, 1)).toBe(4000);
    expect(goToKeyTick(asset, mv, 12000, 1, 1)).toBe(20000);
    expect(goToKeyTick(asset, mv, 4200, 1, 1)).toBe(4400);
    expect(goToKeyTick(asset, mv, 4200, -1, 1)).toBe(4000);
  });
  it('LSR: keys closer than the tolerance at a high speed are not skipped', () => {
    // speed 100: keys at 4000, 4004, 4008, 4080 (8 ticks per u 800); tpf 400 -> eps 4
    const fast = retimedAsset({ speed: 100 });
    expect(goToKeyTick(fast, mv, 4000, 1, 400)).toBe(4004);
    expect(goToKeyTick(fast, mv, 4004, 1, 400)).toBe(4008);
    expect(goToKeyTick(fast, mv, 4008, -1, 400)).toBe(4004);
  });
  it('null at the ends', () => {
    expect(goToKeyTick(asset, mv, 4000, -1, 1)).toBeNull();
    expect(goToKeyTick(asset, mv, 20000, 1, 1)).toBeNull();
  });
  it('null curves = every key of the asset', () => {
    expect(goToKeyTick(asset, null, 0, 1, 1)).toBe(4000);
  });
});
