/**
 * LS2b: the Curves view on clips with speed / loop (plan f2-w2-draft.md, slice LS). Curves and
 * keys sit at timeline positions (`start + u / speed`), the first loop cycle is editable, later
 * cycles are faint ghosts nothing hits; writes round `u = round(r·speed)` half up; handles are
 * drawn with screen slope = stored · speed while the stored / shown slope stays per clip-local
 * second.
 */
import { describe, expect, it } from 'vitest';
import { checkTimelineDoc, createTimelineAsset, type TimelineAsset } from '@render-riff/timeline';
import { cubic } from './curve-fixtures';
import { curveTokens, recordingCtx } from './curve-draw-fixtures';
import { drawCurves } from './curve-draw';
import { hitCurves, keyHandles, screenSlope, valueSlope } from './curve-hit';
import {
  curveInstances,
  frameCurves,
  instanceCurve,
  keyTickOf,
  localTickOfInstance,
  toShownCurves,
  type CurvesScale,
} from './curve-view';
import { goToKeyTick } from './curves-nav';
import { applyValid, key, TPF } from './gesture-fixtures';
import {
  boxSelectKeys,
  curveKeyMoveOps,
  handleDragOps,
  NO_MODS,
  shapeKeptKeyOps,
} from './gesture-curves';
import type { KeyRef } from './gesture-refs';
import { GHOST_ALPHA } from './lane-draw';
import { evalCurve } from '@render-riff/timeline';

const X = 'transform.t:0';
const ID = { trackId: 'mv', curve: X };
const shown = toShownCurves([ID]);
const scale: CurvesScale = { originTick: 0, pxPerTick: 0.1, valueTop: 12, pxPerValue: 20 };
const xOf = (tick: number) => (tick - scale.originTick) * scale.pxPerTick;
const yOf = (v: number) => (scale.valueTop - v) * scale.pxPerValue;

/**
 * `sp` [4000, 12000) speed 2, cubic keys u = 0 / 800 (user tangent 5) / 1600 (drawn at 4000 /
 * 4400 / 4800); `lp` [20000, 23000) loop 1000, linear keys u = 0 / 400 / 1000 / 1600 (1600 is
 * past the loop; cycles start at 20000 / 21000 / 22000); `pl` [30000, 34000) plain, 0 / 2000.
 */
function asset(): TimelineAsset {
  const a = createTimelineAsset(240_000);
  a.tracks = [
    {
      id: 'mv',
      kind: 'property',
      binding: 'Cam',
      clips: [
        {
          id: 'sp',
          start: 4000,
          duration: 8000,
          speed: 2,
          curves: [
            {
              property: 'transform.t',
              channel: 0,
              keys: [
                cubic(0, 0),
                cubic(800, 10, { tangentMode: 'user', tangent: 5 }),
                cubic(1600, 0),
              ],
            },
          ],
        },
        {
          id: 'lp',
          start: 20000,
          duration: 3000,
          loop: { ticks: 1000 },
          curves: [
            {
              property: 'transform.t',
              channel: 0,
              keys: [key(0, 0), key(400, 1), key(1000, 2), key(1600, 3)],
            },
          ],
        },
        {
          id: 'pl',
          start: 30000,
          duration: 4000,
          curves: [{ property: 'transform.t', channel: 0, keys: [key(0, 5), key(2000, 7)] }],
        },
      ],
    },
  ];
  expect(checkTimelineDoc(a)).toBeNull();
  return a;
}

const ref = (clipId: string, tick: number): KeyRef => ({ trackId: 'mv', clipId, curve: X, tick });
const inst = (a: TimelineAsset, clipId: string) =>
  curveInstances(a, ID).find((i) => i.clip.clipId === clipId)!;
const keysOf = (a: TimelineAsset, clipId: string) =>
  (
    a.tracks[0] as {
      clips: { id: string; curves: { keys: { tick: number; value: unknown }[] }[] }[];
    }
  ).clips
    .find((c) => c.id === clipId)!
    .curves[0]!.keys.map((k) => [k.tick, k.value]);

describe('LS2b instance helpers', () => {
  it('key positions and the evaluated tick go through the LS1 helpers', () => {
    const a = asset();
    expect(keyTickOf(inst(a, 'sp'), 800)).toBe(4400);
    expect(localTickOfInstance(inst(a, 'sp'), 4400)).toBe(800);
    expect(keyTickOf(inst(a, 'lp'), 400, 2)).toBe(22400);
    expect(localTickOfInstance(inst(a, 'lp'), 21400)).toBe(400);
    expect(keyTickOf(inst(a, 'pl'), 2000)).toBe(32000);
  });
});

describe('LS2b slopes', () => {
  it('screen slope = stored · speed; valueSlope is the inverse', () => {
    expect(screenSlope(scale, 5, 24_000, 2)).toBeCloseTo(screenSlope(scale, 10, 24_000));
    expect(valueSlope(scale, screenSlope(scale, 5, 24_000, 2), 24_000, 2)).toBeCloseTo(5);
  });

  it('handles of a speed-2 key point along the timeline slope; the geometry keeps the stored slope', () => {
    const a = asset();
    const hs = keyHandles(a, scale, ref('sp', 800));
    expect(hs.map((h) => h.side)).toEqual(['in', 'out']);
    const out = hs.find((h) => h.side === 'out')!;
    expect(out.keyX).toBeCloseTo(xOf(4400));
    expect(out.slope).toBe(5);
    expect((out.y - out.keyY) / (out.x - out.keyX)).toBeCloseTo(screenSlope(scale, 10, 24_000));
  });

  it('handle drag stores the timeline slope / speed', () => {
    const a = asset();
    const r = handleDragOps(
      a,
      { kind: 'curve-handle', key: ref('sp', 800), side: 'out', scale },
      { tick: 4400 + 2400, value: 11, mods: NO_MODS },
    )!;
    // 1 value per 0.1 s of timeline = 10 / s on the timeline = 5 per clip-local second
    expect(r.slope).toBeCloseTo(5);
    const b = applyValid(a, r.ops);
    const k = (b.tracks[0] as { clips: { curves: { keys: { tangent?: number }[] }[] }[] }).clips[0]!
      .curves[0]!.keys[1]!;
    expect(k.tangent).toBeCloseTo(5);
  });

  it('plain clips keep their slope (speed 1)', () => {
    const a = asset();
    const r = handleDragOps(
      a,
      { kind: 'curve-handle', key: ref('pl', 0), side: 'out', scale },
      { tick: 30000 + 2400, value: 6, mods: NO_MODS },
    );
    // linear keys have no handles but the drag math is the same: 1 per 0.1 s = 10 / s
    expect(r!.slope).toBeCloseTo(10);
  });
});

describe('LS2b hit test', () => {
  it('a speed-2 key is hit at its timeline position, with its clip-local tick in the ref', () => {
    const a = asset();
    const h = hitCurves({
      asset: a,
      curves: shown,
      selection: [],
      scale,
      x: xOf(4400),
      y: yOf(10),
    });
    expect(h.kind).toBe('key');
    expect(h.kind === 'key' && h.key).toEqual(ref('sp', 800));
    // nothing at the stored tick read as a timeline offset (4000 + 800)
    const miss = hitCurves({
      asset: a,
      curves: shown,
      selection: [],
      scale,
      x: xOf(4800),
      y: yOf(10),
    });
    expect(miss.kind).not.toBe('key');
  });

  it('ghost keys and the curve of later cycles are not hit; the first cycle is', () => {
    const a = asset();
    const ghost = hitCurves({
      asset: a,
      curves: shown,
      selection: [],
      scale,
      x: xOf(21400),
      y: yOf(1),
    });
    expect(ghost.kind).toBe('empty');
    const line2 = hitCurves({
      asset: a,
      curves: shown,
      selection: [],
      scale,
      x: xOf(21200),
      y: yOf(0.5),
    });
    expect(line2.kind).toBe('empty');
    const first = hitCurves({
      asset: a,
      curves: shown,
      selection: [],
      scale,
      x: xOf(20400),
      y: yOf(1),
    });
    expect(first.kind === 'key' && first.key).toEqual(ref('lp', 400));
    const line = hitCurves({
      asset: a,
      curves: shown,
      selection: [],
      scale,
      x: xOf(20200),
      y: yOf(0.5),
    });
    expect(line.kind).toBe('curve');
    // a key past the loop is not shown, so not hit
    const past = hitCurves({
      asset: a,
      curves: shown,
      selection: [],
      scale,
      x: xOf(21600),
      y: yOf(3),
    });
    expect(past.kind).toBe('empty');
  });

  it('the curve line of a speed clip is evaluated at u = r·speed', () => {
    const a = asset();
    const v = evalCurve(instanceCurve(a, inst(a, 'sp')), 1200);
    const h = hitCurves({ asset: a, curves: shown, selection: [], scale, x: xOf(4600), y: yOf(v) });
    expect(h.kind).toBe('curve');
  });
});

describe('LS2b navigation and framing', () => {
  it('goToKey steps through first-cycle keys at their timeline positions only', () => {
    const a = asset();
    const next = (from: number) => goToKeyTick(a, null, from, 1, TPF);
    expect(next(4000)).toBe(4400);
    expect(next(4400)).toBe(4800);
    expect(next(4800)).toBe(20000);
    expect(next(20400)).toBe(21000); // u = loop.ticks is a first-cycle key
    expect(next(21000)).toBe(30000); // no ghosts, no key past the loop
    expect(goToKeyTick(a, null, 30000, -1, TPF)).toBe(21000);
  });

  it('F frames a speed key at its timeline position', () => {
    const a = asset();
    const s = frameCurves({
      asset: a,
      curves: [ID],
      keys: [ref('sp', 800)],
      widthPx: 800,
      heightPx: 200,
    })!;
    expect(s.originTick + 400 / s.pxPerTick).toBeCloseTo(4400);
  });
});

describe('LS2b selection and edits', () => {
  it('box select takes first-cycle keys at their timeline positions, never ghosts', () => {
    const a = asset();
    const box = (t0: number, t1: number, v0: number, v1: number) =>
      boxSelectKeys(a, [ID], { tick0: t0, tick1: t1, value0: v0, value1: v1 }, [], NO_MODS);
    expect(box(4300, 4500, 9, 11)).toEqual([ref('sp', 800)]);
    expect(box(21300, 21500, 0.5, 1.5)).toEqual([]);
    expect(box(20300, 20500, 0.5, 1.5)).toEqual([ref('lp', 400)]);
    expect(box(21500, 21700, 2.5, 3.5)).toEqual([]);
  });

  it('a key drag with a value change across other keys keeps the new value (u moves by round(d·speed))', () => {
    const a = asset();
    const r = curveKeyMoveOps(
      a,
      TPF,
      [ref('sp', 0)],
      {
        kind: 'curve-key-move',
        anchor: ref('sp', 0),
        scale,
        valueQuantum: 0,
        valueGrid: 0,
      },
      { tick: 4000, value: 0, mods: NO_MODS },
      { tick: 5200, value: 1, mods: NO_MODS },
    );
    expect(r.valid).toBe(true);
    const b = applyValid(a, r.valid ? r.ops : []);
    expect(keysOf(b, 'sp')).toEqual([
      [800, 10],
      [1600, 0],
      [2400, 1],
    ]);
  });

  it('Alt+click on a speed curve inserts the key at u = round(r·speed) with the value shown there', () => {
    const a = asset();
    // frame 13 (5200) = r 1200 -> u 2400 (a timeline offset would put it at 1200)
    const r = shapeKeptKeyOps(a, TPF, ID, 5150);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.key).toEqual(ref('sp', 2400));
    const b = applyValid(a, r.ops);
    const v = evalCurve(instanceCurve(a, inst(a, 'sp')), 2400);
    expect(keysOf(b, 'sp')[3]).toEqual([2400, Number(v.toPrecision(12))]);
  });

  it('Alt+click on a loop curve in the first cycle writes the wrapped u', () => {
    const a = asset();
    const r = shapeKeptKeyOps(a, TPF, ID, 20800);
    expect(r.ok && r.key).toEqual(ref('lp', 800));
  });
});

describe('LS2b drawing', () => {
  const W = 800;
  const H = 300;

  it('a loop clip draws first-cycle keys, faint ghosts of later cycles and the cycle dividers', () => {
    const a = asset();
    const { ctx, calls } = recordingCtx();
    const sc: CurvesScale = { ...scale, originTick: 19000 };
    const stats = drawCurves(ctx, W, H, curveTokens, {
      asset: a,
      scale: sc,
      duration: a.duration,
      curves: shown,
    });
    // first cycle: u 0 / 400 / 1000 (1600 is past the loop); pl is outside the view
    expect(stats.keys).toBe(3);
    const ghostFills = calls.filter(
      (c) => c.op === 'fill' && (c as { alpha?: number }).alpha === GHOST_ALPHA,
    );
    expect(ghostFills).toHaveLength(4); // cycles 1 and 2: u 0 / 400
    const x = (t: number) => (t - 19000) * sc.pxPerTick;
    for (const t of [21000, 22000])
      expect(calls.some((c) => c.op === 'lineTo' && c.args[0] === x(t) && c.args[1] === H)).toBe(
        true,
      );
    // ghost curve strokes are faint too
    expect(
      calls.some((c) => c.op === 'stroke' && (c as { alpha?: number }).alpha === GHOST_ALPHA),
    ).toBe(true);
  });

  it('a speed clip draws its keys at start + u / speed and its curve up to the clip end', () => {
    const a = asset();
    const { ctx, calls } = recordingCtx();
    const sc: CurvesScale = { ...scale, originTick: 3000 };
    const stats = drawCurves(ctx, W, H, curveTokens, {
      asset: a,
      scale: sc,
      duration: a.duration,
      curves: shown,
    });
    expect(stats.keys).toBe(3);
    const x = (t: number) => (t - 3000) * sc.pxPerTick;
    // the polyline reaches the clip end (12000 is past the view: clipped at the right edge)
    const lines = calls.filter((c) => c.op === 'lineTo').map((c) => c.args[0] as number);
    expect(Math.max(...lines)).toBeGreaterThanOrEqual(W);
    // a vertex at the middle key's position
    expect(
      calls.some(
        (c) =>
          (c.op === 'lineTo' || c.op === 'moveTo') &&
          Math.abs((c.args[0] as number) - x(4400)) < 1e-6,
      ),
    ).toBe(true);
  });
});
