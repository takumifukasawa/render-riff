import { describe, expect, it } from 'vitest';
import { evalCurve } from '@render-riff/timeline';
import {
  HANDLE_PX,
  hitCurves,
  keyHandles,
  nearestCurveAt,
  segmentLabelOf,
  screenSlope,
  valueSlope,
  type CurvesHit,
} from './curve-hit';
import { curvesAsset, TIME_MODELS, x1, y1 } from './curve-fixtures';
import {
  curveInstances,
  instanceCurve,
  toShownCurves,
  valueToY,
  type CurvesScale,
} from './curve-view';
import { tickToX } from './view-model-time';

/** CE3 (decision 0033 D4 / D7): handles and the Curves hit test, at several zooms and time models. */

const ZOOMS: readonly [number, number][] = [
  [2, 10], // px per frame, px per value unit
  [10, 40],
  [40, 4],
];
const shown = toShownCurves([
  { trackId: 'mv', curve: 'transform.t:0' },
  { trackId: 'mv', curve: 'transform.t:1' },
]);

const cases = TIME_MODELS.flatMap(([tr, fps]) => ZOOMS.map(([ppf, ppv]) => [tr, fps, ppf, ppv]));

function setup(tr: number, fps: number, ppf: number, ppv: number) {
  const tpf = tr / fps;
  const asset = curvesAsset(tr, fps);
  const scale: CurvesScale = { originTick: 0, pxPerTick: ppf / tpf, valueTop: 12, pxPerValue: ppv };
  const at = (frameAbs: number, value: number) => ({
    x: tickToX(scale, frameAbs * tpf),
    y: valueToY(scale, value),
  });
  return { tpf, asset, scale, at };
}

describe.each(cases)(
  'curves hit (%i ticks/s, %i fps, %i px/frame, %i px/value)',
  (tr, fps, ppf, ppv) => {
    it('a key under the pointer; nothing elsewhere', () => {
      const { tpf, asset, scale, at } = setup(tr, fps, ppf, ppv);
      const p = at(30, 10); // x key at relative frame 20
      const h = hitCurves({ asset, curves: shown, selection: [], scale, ...p });
      expect(h).toMatchObject({ kind: 'key', key: x1(20, tpf) });
      expect(
        hitCurves({ asset, curves: shown, selection: [], scale, x: p.x, y: p.y + 30 }).kind,
      ).not.toBe('key');
    });

    it('coincident keys: the curve drawn last, unless a selected curve holds one; clicks cycle', () => {
      const { tpf, asset, scale, at } = setup(tr, fps, ppf, ppv);
      // Move y's first key onto x's first key (frame 10, value 0).
      const c1 = (asset.tracks[0] as { clips: { curves: { keys: { value: unknown }[] }[] }[] })
        .clips[0]!;
      c1.curves[1]!.keys[0]!.value = 0;
      const p = at(10, 0);
      const h1 = hitCurves({ asset, curves: shown, selection: [], scale, ...p }) as Extract<
        CurvesHit,
        { kind: 'key' }
      >;
      expect(h1.key).toEqual(y1(0, tpf)); // y drawn last
      expect(h1.candidates).toEqual([y1(0, tpf), x1(0, tpf)]);
      const h2 = hitCurves({ asset, curves: shown, selection: [], scale, ...p, cycle: h1.cycle });
      expect(h2).toMatchObject({ key: x1(0, tpf) });
      const h3 = hitCurves({
        asset,
        curves: shown,
        selection: [],
        scale,
        ...p,
        cycle: (h2 as typeof h1).cycle,
      });
      expect(h3).toMatchObject({ key: y1(0, tpf) });
      // A selected key on x's curve puts x's keys first.
      const sel = [x1(60, tpf)];
      expect(hitCurves({ asset, curves: shown, selection: sel, scale, ...p })).toMatchObject({
        key: x1(0, tpf),
      });
    });

    it('handles: selected keys only, cubic sides, 48 px or half the neighbour distance; they win over keys', () => {
      const { tpf, asset, scale } = setup(tr, fps, ppf, ppv);
      expect(keyHandles(asset, scale, y1(0, tpf)).map((h) => h.side)).toEqual(['out']);
      const hs = keyHandles(asset, scale, x1(20, tpf));
      expect(hs.map((h) => h.side)).toEqual(['in', 'out']);
      for (const h of hs) {
        const len = Math.hypot(h.x - h.keyX, h.y - h.keyY);
        const nbX = tickToX(scale, (10 + (h.side === 'in' ? 0 : 60)) * tpf);
        const near = Math.abs(nbX - h.keyX);
        expect(len).toBeCloseTo(near < 96 ? near / 2 : HANDLE_PX);
        // Along the drawn slope.
        expect((h.y - h.keyY) / (h.x - h.keyX)).toBeCloseTo(screenSlope(scale, h.slope, tr));
      }
      const out = hs[1]!;
      expect(
        hitCurves({ asset, curves: shown, selection: [], scale, x: out.x, y: out.y }).kind,
      ).not.toBe('handle');
      expect(
        hitCurves({ asset, curves: shown, selection: [x1(20, tpf)], scale, x: out.x, y: out.y }),
      ).toEqual({
        kind: 'handle',
        key: x1(20, tpf),
        side: 'out',
      });
      // A hidden curve's selected key shows no handle.
      expect(
        hitCurves({
          asset,
          curves: shown.slice(1),
          selection: [x1(20, tpf)],
          scale,
          x: out.x,
          y: out.y,
        }).kind,
      ).not.toBe('handle');
    });

    it('the curve line between keys', () => {
      const { tpf, asset, scale } = setup(tr, fps, ppf, ppv);
      const inst = curveInstances(asset, shown[0]!)[0]!;
      const rel = 45 * tpf;
      const v = evalCurve(instanceCurve(asset, inst), rel);
      const x = tickToX(scale, inst.clipStart + rel);
      const y = valueToY(scale, v);
      expect(hitCurves({ asset, curves: shown, selection: [], scale, x, y: y + 2 })).toMatchObject({
        kind: 'curve',
        clip: { trackId: 'mv', clipId: 'c1' },
        curve: { curve: 'transform.t:0' },
      });
      expect(hitCurves({ asset, curves: shown, selection: [], scale, x, y: y + 20 }).kind).toBe(
        'empty',
      );
    });
  },
);

describe('slope conversion', () => {
  it('screen and value slopes invert each other', () => {
    const s: CurvesScale = { originTick: 0, pxPerTick: 0.03, valueTop: 0, pxPerValue: 7 };
    expect(valueSlope(s, screenSlope(s, 2.5, 24_000), 24_000)).toBeCloseTo(2.5);
    expect(screenSlope(s, 1, 24_000)).toBeLessThan(0); // rising = up = negative y
  });
});

describe('RC7: segment interpolation label', () => {
  const tpf = 24_000 / 60;
  function labelled() {
    const asset = curvesAsset();
    const keys = (asset.tracks[0] as { clips: { curves: { keys: Record<string, unknown>[] }[] }[] })
      .clips[0]!.curves[0]!.keys;
    keys[0]!.interpolation = 'linear';
    keys[1]!.interpolation = 'ease';
    keys[1]!.ease = 'quadInOut';
    keys[2]!.interpolation = 'constant';
    return asset;
  }
  const hit = (asset: ReturnType<typeof curvesAsset>, frame: number) => {
    const curve = shown[0]!;
    const clip = { trackId: 'mv', clipId: 'c1' };
    return segmentLabelOf(asset, {
      kind: 'curve',
      curve,
      clip,
      tick: (10 + frame) * tpf,
      value: 0,
    });
  };

  it('names the interpolation of the key the segment leaves', () => {
    const a = labelled();
    expect(hit(a, 10)).toBe('Linear');
    expect(hit(a, 40)).toBe('Ease: quadInOut');
    const c = curvesAsset();
    expect(hit(c, 10)).toBe('Cubic');
    const k = (c.tracks[0] as { clips: { curves: { keys: { interpolation: string }[] }[] }[] })
      .clips[0]!.curves[0]!.keys;
    k[0]!.interpolation = 'constant';
    expect(hit(c, 10)).toBe('Constant');
  });

  it('a custom easing is named as is; no segment past the last key or for other hits', () => {
    const a = labelled();
    const k = (a.tracks[0] as { clips: { curves: { keys: { ease?: string }[] }[] }[] }).clips[0]!
      .curves[0]!.keys;
    k[1]!.ease = 'custom:snap';
    expect(hit(a, 40)).toBe('Ease: custom:snap');
    expect(hit(a, 60)).toBeNull(); // on the last key: nothing leaves it
    expect(hit(a, 80)).toBeNull(); // held after the last key
    expect(segmentLabelOf(a, { kind: 'empty' })).toBeNull();
  });
});

describe('nearestCurveAt (UX5)', () => {
  it('picks the shown curve whose value at the pointer tick is nearest in pixels', () => {
    const { asset, scale, at } = setup(24_000, 60, 10, 40);
    const near = (frame: number, value: number) => {
      const p = at(frame, value);
      return nearestCurveAt(asset, shown, scale, p.x, p.y)?.curve;
    };
    // frame 60 (relative 50): x is ~1.5 (falling to 0), y holds 5
    expect(near(60, 0.5)).toBe('transform.t:0');
    expect(near(60, 4.5)).toBe('transform.t:1');
    expect(near(60, 9)).toBe('transform.t:1');
  });

  it('is null where no shown curve has a clip', () => {
    const { asset, scale, at } = setup(24_000, 60, 10, 40);
    const p = at(2, 1);
    expect(nearestCurveAt(asset, shown, scale, p.x, p.y)).toBeNull();
    expect(nearestCurveAt(asset, [], scale, p.x, p.y)).toBeNull();
  });
});
