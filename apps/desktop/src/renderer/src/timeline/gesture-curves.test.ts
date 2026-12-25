import { describe, expect, it } from 'vitest';
import {
  bindCurve,
  curveSlopeAt,
  evalCurve,
  type TimelineAsset,
  type TimelineKey,
} from '@render-riff/timeline';
import {
  applyTimelineSnapshot,
  createTimelineDocs,
  timelineDoc,
  timelineDocFile,
  undoTimelineDoc,
} from './docs';
import { cancelDrag, endDrag, modsDrag, moveDrag, startDrag } from './edit-drag';
import { docsEditTarget } from './edit-target';
import { curvesAsset, TIME_MODELS, x1, y1 } from './curve-fixtures';
import { HANDLE_MAX_SCREEN_SLOPE } from './curve-hit';
import {
  beginGesture,
  boxSelectKeys,
  cancelGesture,
  clickKeySelection,
  endGesture,
  moveGesture,
  NO_MODS,
  remodGesture,
  shapeKeptKeyOps,
  type CurveHandleSpec,
  type CurveKeyMoveSpec,
  type GestureInput,
  type GestureMods,
  type KeyRef,
} from './gesture';
import { applyValid, cutAsset, key, TPF } from './gesture-fixtures';

/**
 * CE3 (decision 0033 D3 / D4 / D7 / D8, U4): Curves gestures as file JSON, at several zooms and
 * time models. Every result is applied to the start document and checked valid (`applyValid`).
 */

const ZOOMS: readonly [number, number][] = [
  [2, 10], // px per frame, px per value unit
  [10, 40],
  [40, 4],
];
const cases = TIME_MODELS.flatMap(([tr, fps]) => ZOOMS.map(([ppf, ppv]) => [tr, fps, ppf, ppv]));

const mods = (m: Partial<GestureMods> = {}): GestureMods => ({ ...NO_MODS, ...m });
const xKeys = (a: TimelineAsset, clip = 0, curve = 0): TimelineKey[] =>
  (a.tracks[0] as { clips: { curves: { keys: TimelineKey[] }[] }[] }).clips[clip]!.curves[curve]!
    .keys;

function setup(tr: number, fps: number, ppf: number, ppv: number) {
  const tpf = tr / fps;
  const start = curvesAsset(tr, fps);
  const scale = { pxPerTick: ppf / tpf, pxPerValue: ppv };
  /** Input at absolute frame `f`, value `v`. */
  const at = (f: number, v: number, m: Partial<GestureMods> = {}): GestureInput => ({
    tick: f * tpf,
    value: v,
    mods: mods(m),
  });
  const keyMove = (anchor: KeyRef, q = 0.05, grid = 1): CurveKeyMoveSpec => ({
    kind: 'curve-key-move',
    anchor,
    scale,
    valueQuantum: q,
    valueGrid: grid,
  });
  return { tpf, start, scale, at, keyMove };
}

describe.each(cases)(
  'curves key drag (%i ticks/s, %i fps, %i px/frame, %i px/value)',
  (tr, fps, ppf, ppv) => {
    it('moves time to a frame and value by the quantised delta', () => {
      const { tpf, start, at, keyMove } = setup(tr, fps, ppf, ppv);
      const k = x1(20, tpf); // absolute frame 30, value 10
      const g = beginGesture(start, keyMove(k), at(30, 10), [k])!;
      const s = moveGesture(g, { ...at(35, 12.26), tick: 35.3 * tpf })!;
      expect(s).toMatchObject({ docChanged: true, invalid: false });
      expect(s.selection).toEqual([x1(25, tpf)]);
      expect(xKeys(applyValid(start, s.ops))).toEqual([
        { tick: 0, value: 0, interpolation: 'cubic' },
        { tick: 25 * tpf, value: 12.25, interpolation: 'cubic' },
        { tick: 60 * tpf, value: 0, interpolation: 'cubic' },
      ]);
    });

    it('a value move below the quantum applies nothing', () => {
      const { tpf, start, at, keyMove } = setup(tr, fps, ppf, ppv);
      const k = x1(20, tpf);
      const g = beginGesture(start, keyMove(k, 0.5), at(30, 10), [k])!;
      expect(moveGesture(g, at(30, 10.2))).toBeNull();
      expect(moveGesture(g, at(30, 10.3))).toMatchObject({ docChanged: true });
    });

    it('Mod snaps the value to the grid; Shift locks the dominant axis, also mid-drag', () => {
      const { tpf, start, at, keyMove } = setup(tr, fps, ppf, ppv);
      const k = x1(20, tpf);
      const g = beginGesture(start, keyMove(k, 0.05, 2), at(30, 10), [k])!;
      const s1 = moveGesture(g, at(31, 12.7, { mod: true }))!;
      expect(xKeys(applyValid(start, s1.ops))[1]).toMatchObject({ tick: 21 * tpf, value: 12 });
      // Shift: pick the axis that moved more pixels.
      const pxX = 1 * ppf;
      const pxY = 2.7 * ppv;
      const s2 = remodGesture(g, mods({ shift: true }))!;
      const k2 = xKeys(applyValid(start, s2.ops))[1]!;
      if (pxX >= pxY) expect(k2).toMatchObject({ tick: 21 * tpf, value: 10 });
      else expect(k2).toMatchObject({ tick: 20 * tpf, value: 12.7 });
      // Shift released: both axes again with the last pointer.
      const s3 = remodGesture(g, mods())!;
      expect(xKeys(applyValid(start, s3.ops))[1]).toMatchObject({ tick: 21 * tpf, value: 12.7 });
    });

    it('crossing keys re-sorts with the new values; every selected curve moves', () => {
      const { tpf, start, at, keyMove } = setup(tr, fps, ppf, ppv);
      const sel = [x1(20, tpf), y1(0, tpf)];
      const g = beginGesture(start, keyMove(x1(20, tpf)), at(30, 10), sel)!;
      const s = moveGesture(g, at(75, 11))!; // 20 -> 65: past the key at 60
      const end = applyValid(start, s.ops);
      expect(xKeys(end).map((k) => [k.tick / tpf, k.value])).toEqual([
        [0, 0],
        [60, 0],
        [65, 11],
      ]);
      expect(xKeys(end, 0, 1).map((k) => [k.tick / tpf, k.value])).toEqual([
        [40, 5],
        [45, 6],
      ]);
      expect(s.selection).toEqual([x1(65, tpf), y1(45, tpf)]);
    });

    it('an occupied frame keeps the last valid position', () => {
      const { tpf, start, at, keyMove } = setup(tr, fps, ppf, ppv);
      const k = x1(20, tpf);
      const g = beginGesture(start, keyMove(k), at(30, 10), [k])!;
      const s1 = moveGesture(g, at(40, 9))!;
      const ops1 = s1.ops;
      const s2 = moveGesture(g, at(70, 8))!; // frame 60 holds a key
      expect(s2).toMatchObject({ invalid: true, docChanged: false });
      expect(s2.ops).toBe(ops1);
      expect(endGesture(g).selection).toEqual([x1(30, tpf)]);
    });

    it('user / break numbers travel with the key', () => {
      const { tpf, start, at, keyMove } = setup(tr, fps, ppf, ppv);
      Object.assign(xKeys(start)[1]!, { tangentMode: 'user', tangent: 3 });
      const k = x1(20, tpf);
      const g = beginGesture(start, keyMove(k), at(30, 10), [k])!;
      const s = moveGesture(g, at(80, 10))!; // crossing: remove + insert
      expect(xKeys(applyValid(start, s.ops))[2]).toEqual({
        tick: 70 * tpf,
        value: 10,
        interpolation: 'cubic',
        tangentMode: 'user',
        tangent: 3,
      });
    });

    it('Escape returns the start document itself', () => {
      const { tpf, start, at, keyMove } = setup(tr, fps, ppf, ppv);
      const k = x1(20, tpf);
      const g = beginGesture(start, keyMove(k), at(30, 10), [k])!;
      moveGesture(g, at(33, 14));
      const c = cancelGesture(g);
      expect(c.doc).toBe(start);
      expect(c.selection).toEqual([k]);
    });
  },
);

describe.each(cases)(
  'curves handle drag (%i ticks/s, %i fps, %i px/frame, %i px/value)',
  (tr, fps, ppf, ppv) => {
    /** The slope (value / second) from the key point to the input. */
    const slopeTo = (kt: number, kv: number, i: GestureInput) =>
      (i.value - kv) / ((i.tick - kt) / tr);

    it('auto -> user with the pointer slope (mirrored)', () => {
      const { tpf, start, scale, at } = setup(tr, fps, ppf, ppv);
      const spec: CurveHandleSpec = { kind: 'curve-handle', key: x1(20, tpf), side: 'out', scale };
      const g = beginGesture(start, spec, at(32, 10), [x1(20, tpf)])!;
      const p = at(34, 11);
      const s = moveGesture(g, p)!;
      expect(s).toMatchObject({ docChanged: true, invalid: false, selection: [x1(20, tpf)] });
      const k = xKeys(applyValid(start, s.ops))[1]!;
      expect(k).toMatchObject({ tick: 20 * tpf, value: 10, tangentMode: 'user' });
      expect(k.tangent).toBeCloseTo(slopeTo(30 * tpf, 10, p), 6);
      // The in side drags the same mirrored slope from the left.
      const gi = beginGesture(start, { ...spec, side: 'in' }, at(28, 10), [])!;
      const pi = at(26, 9);
      const ki = xKeys(applyValid(start, moveGesture(gi, pi)!.ops))[1]!;
      expect(ki.tangent).toBeCloseTo(slopeTo(30 * tpf, 10, pi), 6);
    });

    it('clamps: dx >= 1 px on the handle side, |screen slope| <= tan 89°', () => {
      const { tpf, start, scale, at } = setup(tr, fps, ppf, ppv);
      const spec: CurveHandleSpec = { kind: 'curve-handle', key: x1(20, tpf), side: 'out', scale };
      const g = beginGesture(start, spec, at(32, 10), [])!;
      const s = moveGesture(g, at(29, 10 + 1 / ppv))!; // wrong side, 1 px up
      expect(s.invalid).toBe(true);
      const k = xKeys(applyValid(start, s.ops))[1]!;
      // dx = 1 px, dy = 1 px: screen slope 1.
      expect(k.tangent).toBeCloseTo((scale.pxPerTick / scale.pxPerValue) * tr, 6);
      const s2 = moveGesture(g, at(30.0001, 1e6))!;
      const k2 = xKeys(applyValid(start, s2.ops))[1]!;
      expect(k2.tangent).toBeCloseTo(
        HANDLE_MAX_SCREEN_SLOPE * (scale.pxPerTick / scale.pxPerValue) * tr,
        3,
      );
      expect(Number.isFinite(k2.tangent)).toBe(true);
    });

    it('a modifier change before the first move changes nothing (RC1, review L1)', () => {
      const { tpf, start, scale, at } = setup(tr, fps, ppf, ppv);
      Object.assign(xKeys(start)[1]!, { tangentMode: 'user', tangent: 4 });
      const spec: CurveHandleSpec = { kind: 'curve-handle', key: x1(20, tpf), side: 'out', scale };
      // pressed a few px off the handle centre (within the hit radius)
      const g = beginGesture(start, spec, at(32, 10.5), [])!;
      expect(remodGesture(g, mods({ shift: true }))).toBeNull();
      expect(remodGesture(g, mods())).toBeNull();
      expect(endGesture(g).ops).toEqual([]);
      // the first real move still drags the slope
      const s = moveGesture(g, at(34, 11))!;
      expect(s.docChanged).toBe(true);
    });

    it('Alt breaks first: the other side keeps its slope; a break key moves one side', () => {
      const { tpf, start, scale, at } = setup(tr, fps, ppf, ppv);
      Object.assign(xKeys(start)[1]!, { tangentMode: 'user', tangent: 4 });
      const spec: CurveHandleSpec = { kind: 'curve-handle', key: x1(20, tpf), side: 'out', scale };
      const g = beginGesture(start, spec, at(32, 10), [])!;
      const p = at(34, 8);
      moveGesture(g, p);
      const s = remodGesture(g, mods({ alt: true }))!; // Alt pressed mid-drag
      const k = xKeys(applyValid(start, s.ops))[1]!;
      expect(k).toMatchObject({ tangentMode: 'break', inTangent: 4 });
      expect(k.tangent).toBeUndefined();
      expect(k.outTangent).toBeCloseTo(slopeTo(30 * tpf, 10, p), 6);

      const broken = applyValid(start, s.ops);
      const g2 = beginGesture(broken, { ...spec, side: 'in' }, at(28, 10), [])!;
      const pi = at(25, 10);
      const k3 = xKeys(applyValid(broken, moveGesture(g2, pi)!.ops))[1]!;
      expect(k3).toMatchObject({ tangentMode: 'break', inTangent: 0, outTangent: k.outTangent });
    });
  },
);

describe('curves drag through the document', () => {
  function setupDocs() {
    const docs = createTimelineDocs({
      save: () => new Promise(() => {}),
      log: () => {},
      setTimer: () => 0,
      clearTimer: () => {},
    });
    applyTimelineSnapshot(docs, {
      seq: 1,
      timelines: [{ name: 'a', status: 'ok', timeline: curvesAsset(), rev: 1 }],
    });
    return { docs, target: docsEditTarget(docs, 'a') };
  }
  const tpf = 400;
  const scale = { pxPerTick: 10 / tpf, pxPerValue: 20 };
  const at = (f: number, v: number, m: Partial<GestureMods> = {}): GestureInput => ({
    tick: f * tpf,
    value: v,
    mods: mods(m),
  });
  const spec: CurveKeyMoveSpec = {
    kind: 'curve-key-move',
    anchor: x1(20, tpf),
    scale,
    valueQuantum: 0.05,
    valueGrid: 1,
  };

  it('many moves and a modifier change end as one undo step', () => {
    const { docs, target } = setupDocs();
    const start = timelineDoc(docs, 'a')!;
    const d = startDrag(target, spec, at(30, 10), [x1(20, tpf)], 'Move keys')!;
    for (let i = 0; i < 50; i++) moveDrag(target, d, at(30 + (i % 5), 10 + i / 10));
    moveDrag(target, d, at(32, 11.42));
    expect(modsDrag(target, d, mods({ mod: true }))).toBe(true);
    const r = endDrag(target, d);
    expect(r).toEqual({ selection: [x1(22, tpf)], problem: null });
    expect(xKeys(timelineDoc(docs, 'a')!)[1]).toMatchObject({ tick: 22 * tpf, value: 11 });
    expect(timelineDocFile(docs, 'a')!.history!.undo).toHaveLength(1);
    undoTimelineDoc(docs, 'a');
    expect(timelineDoc(docs, 'a')).toEqual(start);
  });

  it('Escape returns the start document (===) and selection', () => {
    const { docs, target } = setupDocs();
    const start = timelineDoc(docs, 'a')!;
    const handle: CurveHandleSpec = { kind: 'curve-handle', key: x1(20, tpf), side: 'out', scale };
    const d = startDrag(target, handle, at(32, 10), [x1(20, tpf)], 'Tangent')!;
    moveDrag(target, d, at(34, 12));
    expect(timelineDoc(docs, 'a')).not.toBe(start);
    expect(cancelDrag(target, d)).toEqual([x1(20, tpf)]);
    expect(timelineDoc(docs, 'a')).toBe(start);
  });
});

describe('Dope gestures unchanged', () => {
  it('a tick pointer equals a GestureInput with value 0 and no modifiers', () => {
    const tpf = 400;
    const a = curvesAsset();
    const k = x1(20, tpf);
    const g1 = beginGesture(a, { kind: 'key-move', anchor: k }, 1000, [k])!;
    const g2 = beginGesture(
      a,
      { kind: 'key-move', anchor: k },
      { tick: 1000, value: 0, mods: NO_MODS },
      [k],
    )!;
    expect(moveGesture(g1, 1000 + 5 * tpf)).toEqual(
      moveGesture(g2, { tick: 1000 + 5 * tpf, value: 0, mods: NO_MODS }),
    );
    // Modifiers and values do not change a Dope move.
    expect(remodGesture(g1, mods({ shift: true, mod: true, alt: true }))).toBeNull();
    expect(moveGesture(g1, { tick: 1000 + 5 * tpf, value: 99, mods: NO_MODS })).toBeNull();
  });
});

describe('selection (D7)', () => {
  const tpf = 400;
  const a = curvesAsset();
  const curves = [
    { trackId: 'mv', curve: 'transform.t:0' },
    { trackId: 'mv', curve: 'transform.t:1' },
  ];

  it('click: plain / Shift add / Mod toggle', () => {
    const k1 = x1(0, tpf);
    const k2 = x1(20, tpf);
    expect(clickKeySelection([k1], k2, NO_MODS)).toEqual([k2]);
    expect(clickKeySelection([k1, k2], k2, NO_MODS)).toEqual([k1, k2]); // keeps for a drag
    expect(clickKeySelection([k1], k2, mods({ shift: true }))).toEqual([k1, k2]);
    expect(clickKeySelection([k1, k2], k2, mods({ mod: true }))).toEqual([k1]);
    expect(clickKeySelection([k1], k2, mods({ mod: true }))).toEqual([k1, k2]);
  });

  it('box select in time x value; Shift adds, Mod toggles', () => {
    // Frames 5..55 absolute, values 4..11: x at 30 (10), y at 10 (5) and 50 (5).
    const box = { tick0: 55 * tpf, tick1: 5 * tpf, value0: 11, value1: 4 };
    expect(boxSelectKeys(a, curves, box, [x1(0, tpf)], NO_MODS)).toEqual([
      x1(20, tpf),
      y1(0, tpf),
      y1(40, tpf),
    ]);
    expect(boxSelectKeys(a, curves.slice(1), box, [x1(0, tpf)], mods({ shift: true }))).toEqual([
      x1(0, tpf),
      y1(0, tpf),
      y1(40, tpf),
    ]);
    expect(boxSelectKeys(a, curves.slice(1), box, [y1(0, tpf)], mods({ mod: true }))).toEqual([
      y1(40, tpf),
    ]);
  });
});

describe.each(TIME_MODELS)('shape-kept insert (U4) (%i ticks/s, %i fps)', (tr, fps) => {
  it('a cubic segment gets a user key with the curve value and slope', () => {
    const tpf = tr / fps;
    const a = curvesAsset(tr, fps);
    const curve = { trackId: 'mv', curve: 'transform.t:0' };
    const before = bindCurve(xKeys(a), tr);
    const r = shapeKeptKeyOps(a, tpf, curve, 50.4 * tpf); // nearest frame: 50 abs = 40 rel
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.key).toEqual(x1(40, tpf));
    const k = xKeys(applyValid(a, r.ops))[2]!;
    expect(k).toMatchObject({ tick: 40 * tpf, interpolation: 'cubic', tangentMode: 'user' });
    expect(k.value).toBeCloseTo(evalCurve(before, 40 * tpf), 9);
    expect(k.tangent).toBeCloseTo(curveSlopeAt(before, 40 * tpf), 9);
  });

  it('a linear segment, an existing key, no clip', () => {
    const tpf = tr / fps;
    const a = curvesAsset(tr, fps);
    const p = { trackId: 'p1', curve: ':' };
    const r = shapeKeptKeyOps(a, tpf, p, 10 * tpf);
    expect(r.ok && r.ops).toEqual([
      {
        op: 'insert',
        path: ['tracks', 'p1', 'clips', 'pc', 'curves', 0, 'keys'],
        index: 1,
        value: { tick: 10 * tpf, value: 0.2, interpolation: 'linear' },
      },
    ]);
    expect(shapeKeptKeyOps(a, tpf, p, 0)).toMatchObject({ ok: true, ops: [] });
    // UX6 (0035 amendment): between clips the nearer (here: the previous, a tie) clip grows
    const gap = shapeKeptKeyOps(a, tpf, { trackId: 'mv', curve: 'transform.t:1' }, 115 * tpf);
    expect(gap.ok && gap.ops[0]).toEqual({
      op: 'set',
      path: ['tracks', 'mv', 'clips', 'c1', 'duration'],
      value: 106 * tpf,
    });
    expect(gap).toMatchObject({ key: { clipId: 'c1', tick: 105 * tpf } });
    // The second curve of the clip is addressed by its own index.
    const ry = shapeKeptKeyOps(a, tpf, { trackId: 'mv', curve: 'transform.t:1' }, 30 * tpf);
    expect(ry.ok && ry.ops[0]!.path).toEqual(['tracks', 'mv', 'clips', 'c1', 'curves', 1, 'keys']);
  });
});

describe('TF1: shape-kept insert on the cut between two touching clips', () => {
  const X = { trackId: 'mv', curve: 'transform.t:0' };

  it('keys the clip that is shown (the right one)', () => {
    const r = shapeKeptKeyOps(cutAsset(), TPF, X, 4000);
    expect(r).toMatchObject({ ok: true, key: { clipId: 'R', tick: 0 } });
    expect(r.ok && r.ops[0]).toMatchObject({ op: 'insert', value: { tick: 0, value: 50 } });
  });

  it('a key on the left end does not make it a no-op', () => {
    const a = cutAsset();
    xKeys(a, 0).push(key(4000, 1));
    const r = shapeKeptKeyOps(a, TPF, X, 4000);
    expect(r).toMatchObject({ ok: true, key: { clipId: 'R', tick: 0 } });
    expect(r.ok && r.ops).toHaveLength(1);
  });
});
