import { describe, expect, it } from 'vitest';
import {
  boundCurveOf,
  curveBinds,
  curveInstances,
  curvesViewRange,
  frameCurves,
  MAX_SHOWN_CURVES,
  numberCurveIds,
  shownCurveIds,
  toShownCurves,
  toggleCurveHidden,
  updateCurvesSession,
  valueToY,
  visibleCurves,
  yToValue,
  type CurvesScale,
  type PickedRow,
} from './curve-view';
import { curvesAsset, TIME_MODELS, x1, y1 } from './curve-fixtures';
import { createTimelineAsset } from '@render-riff/timeline';

/** CE3 (decision 0033 D1 / D2 / D9): the Curves view model. */

const row = (id: string, curves: [string, string][]): PickedRow => ({
  id,
  keys: curves.map(([trackId, curve]) => ({ kind: 'key' as const, trackId, curve })),
});

describe('curves scale', () => {
  it('maps values to y downward and back', () => {
    const s: CurvesScale = { originTick: 0, pxPerTick: 0.01, valueTop: 10, pxPerValue: 20 };
    expect(valueToY(s, 10)).toBe(0);
    expect(valueToY(s, 5)).toBe(100);
    expect(yToValue(s, 100)).toBe(5);
    expect(curvesViewRange(s, 400, 200)).toEqual({
      tickFrom: 0,
      tickTo: 40_000,
      valueFrom: 0,
      valueTo: 10,
    });
  });
});

describe('shown set (D2)', () => {
  const a = curvesAsset();
  it('number curves only, deduped across clips, in document order', () => {
    expect(numberCurveIds(a)).toEqual([
      { trackId: 'mv', curve: 'transform.t:0' },
      { trackId: 'mv', curve: 'transform.t:1' },
      { trackId: 'p1', curve: ':' },
    ]);
    expect(
      curveInstances(a, { trackId: 'mv', curve: 'transform.t:0' }).map((i) => i.clip.clipId),
    ).toEqual(['c1', 'c2']);
  });

  it('picked row > selected keys > every number curve', () => {
    const pickedX = row('mv/x', [
      ['mv', 'transform.t:0'],
      ['mv', 'transform.t:0'],
    ]);
    expect(shownCurveIds({ asset: a, pickedRow: pickedX, selection: [] })).toEqual([
      { trackId: 'mv', curve: 'transform.t:0' },
    ]);
    const binding = row('Cam', [
      ['mv', 'transform.t:0'],
      ['mv', 'text/content:'],
      ['mv', 'transform.t:1'],
    ]);
    expect(
      shownCurveIds({ asset: a, pickedRow: binding, selection: [] }).map((c) => c.curve),
    ).toEqual(['transform.t:0', 'transform.t:1']);
    expect(
      shownCurveIds({ asset: a, pickedRow: null, selection: [y1(0, 400)] }).map((c) => c.curve),
    ).toEqual(['transform.t:1']);
    expect(shownCurveIds({ asset: a, pickedRow: null, selection: [] })).toHaveLength(3);
  });

  it('caps at 24 curves', () => {
    const big = createTimelineAsset(10_000);
    big.tracks = Array.from({ length: 30 }, (_, i) => ({
      id: `p${i}`,
      kind: 'param' as const,
      param: `x.p${i}`,
      clips: [
        {
          id: 'c',
          start: 0,
          duration: 1000,
          curves: [{ keys: [{ tick: 0, value: i, interpolation: 'linear' as const }] }],
        },
      ],
    }));
    expect(shownCurveIds({ asset: big, pickedRow: null, selection: [] })).toHaveLength(
      MAX_SHOWN_CURVES,
    );
  });

  it('is sticky: only a row-pick change or entering recomputes; swatches hide', () => {
    const pick = row('mv/pos', [
      ['mv', 'transform.t:0'],
      ['mv', 'transform.t:1'],
    ]);
    const s1 = updateCurvesSession(null, { asset: a, pickedRow: pick, selection: [] }, true);
    expect(s1.shown.map((c) => [c.curve, c.hue])).toEqual([
      ['transform.t:0', 'x'],
      ['transform.t:1', 'y'],
    ]);
    // A selection change keeps the set.
    expect(
      updateCurvesSession(s1, { asset: a, pickedRow: pick, selection: [y1(0, 400)] }, false),
    ).toBe(s1);
    const s2 = toggleCurveHidden(s1, 'mv/transform.t:0');
    expect(visibleCurves(s2).map((c) => c.curve)).toEqual(['transform.t:1']);
    expect(visibleCurves(toggleCurveHidden(s2, 'mv/transform.t:0'))).toHaveLength(2);
    // Re-entering keeps a hidden curve that is still shown.
    const s3 = updateCurvesSession(s2, { asset: a, pickedRow: pick, selection: [] }, true);
    expect(s3.hidden.has('mv/transform.t:0')).toBe(true);
    // Picking another row recomputes and drops hidden ids no longer shown.
    const s4 = updateCurvesSession(
      s3,
      { asset: a, pickedRow: row('p1', [['p1', ':']]), selection: [] },
      false,
    );
    expect(s4.shown.map((c) => [c.curve, c.hue])).toEqual([[':', 'scalar-1']]);
    expect(s4.hidden.size).toBe(0);
  });
});

describe('RC2 M2: hue and label per property', () => {
  const a = curvesAsset();
  const ids = [
    { trackId: 'mv', curve: 'transform.t:0' },
    { trackId: 'mv', curve: 'transform.t:1' },
    { trackId: 'mv', curve: 'transform.s:0' },
    { trackId: 'p1', curve: ':' },
  ];
  it('one property: channel hues x / y, no property name', () => {
    const shown = toShownCurves(ids.slice(0, 2), a);
    expect(shown.map((c) => [c.hue, c.prop])).toEqual([
      ['x', null],
      ['y', null],
    ]);
  });
  it('several properties: every curve a distinct hue, labelled by its property', () => {
    const shown = toShownCurves(ids, a);
    expect(new Set(shown.map((c) => c.hue)).size).toBe(4);
    expect(shown.map((c) => c.prop)).toEqual(['Pos', 'Pos', 'Scl', 'post.bloom']);
  });
});

describe('RC2 M4: the shown set follows the document', () => {
  const a = curvesAsset();
  const withExtra = () => {
    const b = structuredClone(a);
    const clip = (b.tracks[0] as { clips: { curves: unknown[] }[] }).clips[0]!;
    clip.curves.push({
      property: 'transform.s',
      channel: 0,
      keys: [{ tick: 0, value: 1, interpolation: 'linear' }],
    });
    return b;
  };
  const binding = (b: typeof a) =>
    row('binding:Cam', [
      ['mv', 'transform.t:0'],
      ['mv', 'transform.t:1'],
      ...(b === a ? [] : [['mv', 'transform.s:0'] as [string, string]]),
    ]);

  it('a curve added to the picked row appears; the others stay (and keep their hidden state)', () => {
    const s1 = updateCurvesSession(null, { asset: a, pickedRow: binding(a), selection: [] }, true);
    const s2 = toggleCurveHidden(s1, 'mv/transform.t:0');
    const b = withExtra();
    const s3 = updateCurvesSession(s2, { asset: b, pickedRow: binding(b), selection: [] }, false);
    expect(s3.shown.map((c) => c.curve)).toEqual([
      'transform.t:0',
      'transform.t:1',
      'transform.s:0',
    ]);
    expect(s3.hidden.has('mv/transform.t:0')).toBe(true);
    // nothing changed: the same session
    expect(updateCurvesSession(s3, { asset: b, pickedRow: binding(b), selection: [] }, false)).toBe(
      s3,
    );
  });

  it('with no row picked, a removed curve drops and a new one appears', () => {
    const b = withExtra();
    const s1 = updateCurvesSession(null, { asset: b, pickedRow: null, selection: [] }, true);
    expect(s1.shown.map((c) => c.curve)).toContain('transform.s:0');
    const s2 = updateCurvesSession(s1, { asset: a, pickedRow: null, selection: [] }, false);
    expect(s2.shown.map((c) => c.curve)).not.toContain('transform.s:0');
    const s3 = updateCurvesSession(s2, { asset: b, pickedRow: null, selection: [] }, false);
    expect(s3.shown.map((c) => c.curve)).toContain('transform.s:0');
  });

  it('a key selection does not change the set of an unchanged document', () => {
    const s1 = updateCurvesSession(null, { asset: a, pickedRow: null, selection: [] }, true);
    expect(
      updateCurvesSession(s1, { asset: a, pickedRow: null, selection: [y1(0, 400)] }, false),
    ).toBe(s1);
  });
});

describe('bound-curve memo (D15)', () => {
  it('binds once per keys array, tickResolution and easings', () => {
    const a = curvesAsset();
    const keys = curveInstances(a, { trackId: 'mv', curve: 'transform.t:0' })[0]!.keys;
    const n = curveBinds();
    const c = boundCurveOf(keys, 24_000, undefined);
    expect(boundCurveOf(keys, 24_000, undefined)).toBe(c);
    expect(curveBinds()).toBe(n + 1);
    boundCurveOf(keys, 48_000, undefined);
    expect(curveBinds()).toBe(n + 2);
  });
});

describe('framing (D9)', () => {
  it.each(TIME_MODELS)(
    'A frames every shown curve with 8 %% padding (%i ticks/s, %i fps)',
    (tr, fps) => {
      const tpf = tr / fps;
      const a = curvesAsset(tr, fps);
      const s = frameCurves({
        asset: a,
        curves: [{ trackId: 'p1', curve: ':' }],
        widthPx: 1160,
        heightPx: 232,
      })!;
      // p1: frames 0..50, values 0..1; span 50 frames * 1.16 = 1160 px.
      expect(s.pxPerTick).toBeCloseTo(1160 / (50 * tpf * 1.16));
      expect(s.originTick).toBe(0); // would be -4 frames: clamped at frame 0 (TP1)
      expect(s.pxPerValue).toBeCloseTo(200);
      expect(s.valueTop).toBeCloseTo(1.08);
    },
  );

  it('F frames the selected keys only; a single key gets a minimum span', () => {
    const tpf = 400;
    const a = curvesAsset();
    const s = frameCurves({
      asset: a,
      curves: [{ trackId: 'mv', curve: 'transform.t:0' }],
      keys: [x1(20, tpf)],
      widthPx: 1000,
      heightPx: 500,
    })!;
    // key at absolute frame 30, value 10: centred.
    const midTick = s.originTick + 500 / s.pxPerTick;
    expect(midTick).toBeCloseTo(30 * tpf);
    expect(yToValue(s, 250)).toBeCloseTo(10);
  });

  it('A includes the cubic overshoot of the drawn curve', () => {
    const a = curvesAsset();
    const s = frameCurves({
      asset: a,
      curves: [{ trackId: 'mv', curve: 'transform.t:0' }],
      widthPx: 1000,
      heightPx: 500,
    })!;
    // auto tangents: the curve does not dip below 0 or rise above 10 much; keys at 0 / 10 / 0 / 3.
    expect(s.valueTop).toBeGreaterThanOrEqual(10);
    expect(yToValue(s, 500)).toBeLessThanOrEqual(0);
  });

  it('nothing to frame: null', () => {
    expect(
      frameCurves({ asset: curvesAsset(), curves: [], widthPx: 100, heightPx: 100 }),
    ).toBeNull();
  });
});
