// CE5b (decision 0033 D6 / D7 / D10): the Curves press plans, the drag readout and the dimmed rows.
import { describe, expect, it } from 'vitest';
import { curvesAsset, x1 } from './curve-fixtures';
import type { CurvesHit } from './curve-hit';
import type { CurvesScale } from './curve-view';
import {
  CURVE_VALUE_QUANTUM,
  curveDragReadout,
  curvesRowDim,
  planCurvesPress,
} from './curves-press';
import { applyTimelineSnapshot, createTimelineDocs } from './docs';
import { docsEditTarget } from './edit-target';
import { moveDrag, startDrag } from './edit-drag';
import { NO_MODS, type GestureMods } from './gesture';
import { buildRows, flattenRows } from './view-model';

const TPF = 400;

function docsWithAsset(asset: ReturnType<typeof curvesAsset>) {
  const docs = createTimelineDocs({
    save: () => new Promise(() => {}),
    log: () => {},
    setTimer: () => 0,
    clearTimer: () => {},
  });
  applyTimelineSnapshot(docs, {
    seq: 1,
    timelines: [{ name: 'a', status: 'ok', timeline: asset, rev: 1 }],
  });
  return { docs, target: docsEditTarget(docs, 'a') };
}
const scale: CurvesScale = { originTick: 0, pxPerTick: 0.01, valueTop: 12, pxPerValue: 20 };
const mods = (m: Partial<GestureMods>): GestureMods => ({ ...NO_MODS, ...m });
const k20 = x1(20, TPF);
const k60 = x1(60, TPF);

describe('planCurvesPress', () => {
  it('a handle drags the tangent, the selection unchanged', () => {
    const p = planCurvesPress({ kind: 'handle', key: k20, side: 'out' }, [k20], NO_MODS, scale);
    expect(p).toEqual({
      kind: 'drag',
      spec: {
        kind: 'curve-handle',
        key: k20,
        side: 'out',
        scale: { pxPerTick: 0.01, pxPerValue: 20 },
      },
      selection: [k20],
      label: 'Tangent',
    });
  });

  it('a key: plain selects it alone and drags; Shift adds and drags; Mod on a selected one only deselects', () => {
    const hit = {
      kind: 'key',
      key: k20,
      candidates: [k20],
      cycle: { x: 0, y: 0, keyId: '' },
    } satisfies CurvesHit;
    const plain = planCurvesPress(hit, [k60], NO_MODS, scale);
    expect(plain.kind).toBe('drag');
    if (plain.kind !== 'drag') return;
    expect(plain.selection).toEqual([k20]);
    expect(plain.spec).toMatchObject({
      kind: 'curve-key-move',
      anchor: k20,
      valueQuantum: CURVE_VALUE_QUANTUM,
      valueGrid: 2, // 40 px apart at 20 px per value
    });
    const add = planCurvesPress(hit, [k60], mods({ shift: true }), scale);
    expect(add.kind === 'drag' && add.selection).toEqual([k60, k20]);
    const off = planCurvesPress(hit, [k60, k20], mods({ mod: true }), scale);
    expect(off).toEqual({ kind: 'select', selection: [k60] });
  });

  it('Alt on a curve inserts; a plain press on a curve or empty space starts a box', () => {
    const curve = {
      kind: 'curve',
      curve: {
        trackId: 'mv',
        curve: 'transform.t:0',
        id: 'mv/transform.t:0',
        channel: 0,
        hue: 'x',
      },
      clip: { trackId: 'mv', clipId: 'c1' },
      tick: 1234,
      value: 1,
    } as const;
    expect(planCurvesPress(curve, [k20], mods({ alt: true }), scale)).toEqual({
      kind: 'insert',
      curve: { trackId: 'mv', curve: 'transform.t:0' },
      tick: 1234,
    });
    expect(planCurvesPress(curve, [k20], NO_MODS, scale)).toEqual({ kind: 'box', base: [] });
    expect(planCurvesPress({ kind: 'empty' }, [k20], mods({ shift: true }), scale)).toEqual({
      kind: 'box',
      base: [k20],
    });
  });
});

describe('curveDragReadout', () => {
  it('a key drag names the anchor frame and value where it is now', () => {
    const { target } = docsWithAsset(curvesAsset(24_000, 60));
    const d = startDrag(
      target,
      {
        kind: 'curve-key-move',
        anchor: k20,
        scale,
        valueQuantum: CURVE_VALUE_QUANTUM,
        valueGrid: 0,
      },
      { tick: 30 * TPF, value: 10, mods: NO_MODS },
      [k20, k60],
      'Move keys',
    )!;
    moveDrag(target, d, { tick: 33 * TPF, value: 11.5, mods: NO_MODS });
    const r = curveDragReadout(target.doc()!, d, scale, TPF)!;
    expect(r.text).toBe('f33  11.500');
    expect(r.x).toBeCloseTo(33 * TPF * scale.pxPerTick);
    expect(r.y).toBeCloseTo((12 - 11.5) * 20);
    target.cancel();
  });

  it('a handle drag names the side and the slope per second (the unit of the detail fields)', () => {
    const { target } = docsWithAsset(curvesAsset(24_000, 60));
    const d = startDrag(
      target,
      { kind: 'curve-handle', key: k20, side: 'out', scale },
      { tick: 30 * TPF, value: 10, mods: NO_MODS },
      [k20],
      'Tangent',
    )!;
    // before a move the key is auto: nothing stored to show
    expect(curveDragReadout(target.doc()!, d, scale, TPF)).toBeNull();
    // 10 frames right at 60 fps, 1 value up: 0.1 per frame = 6 per second
    moveDrag(target, d, { tick: 40 * TPF, value: 11, mods: NO_MODS });
    expect(curveDragReadout(target.doc()!, d, scale, TPF)!.text).toBe('out 6.000/s');
    target.cancel();
  });
});

describe('curveDragReadout on a clip with speed (LS2b)', () => {
  // c1 at frame 10 with speed 2: the key at clip-local frame 20 sits at frame 20
  const sped = () => {
    const a = curvesAsset(24_000, 60);
    (a.tracks[0] as { clips: { speed?: number }[] }).clips[0]!.speed = 2;
    return a;
  };

  it('a key drag shows the anchor at its timeline position', () => {
    const { target } = docsWithAsset(sped());
    const d = startDrag(
      target,
      { kind: 'curve-key-move', anchor: k20, scale, valueQuantum: 0, valueGrid: 0 },
      { tick: 20 * TPF, value: 10, mods: NO_MODS },
      [k20],
      'Move keys',
    )!;
    // 3 timeline frames = 6 clip-local frames: u 26f at frame 10 + 13
    moveDrag(target, d, { tick: 23 * TPF, value: 10, mods: NO_MODS });
    const r = curveDragReadout(target.doc()!, d, scale, TPF)!;
    expect(r.text.startsWith('f23 ')).toBe(true);
    expect(r.x).toBeCloseTo(23 * TPF * scale.pxPerTick);
    target.cancel();
  });

  it('a handle drag shows the stored slope (per clip-local second) at the key', () => {
    const { target } = docsWithAsset(sped());
    const d = startDrag(
      target,
      { kind: 'curve-handle', key: k20, side: 'out', scale },
      { tick: 20 * TPF, value: 10, mods: NO_MODS },
      [k20],
      'Tangent',
    )!;
    // 10 timeline frames, 1 value up: 6 per timeline second = 3 per clip-local second
    moveDrag(target, d, { tick: 30 * TPF, value: 11, mods: NO_MODS });
    const r = curveDragReadout(target.doc()!, d, scale, TPF)!;
    expect(r.text).toBe('out 3.000/s');
    expect(r.x).toBeCloseTo(20 * TPF * scale.pxPerTick);
    target.cancel();
  });
});

describe('curvesRowDim (D6)', () => {
  it('dims activation / event rows and rows without number curves, with the reason', () => {
    const a = curvesAsset();
    a.tracks.push({ id: 'act', kind: 'activation', binding: 'Cam', clips: [] });
    const rows = flattenRows(buildRows({ asset: a, scene: null, declaredParams: null }), new Set());
    const dim = Object.fromEntries(rows.map((r) => [r.row.id, curvesRowDim(a, r.row)]));
    const ids = Object.keys(dim);
    const textRow = ids.find((id) => id.includes('text'))!;
    expect(dim[textRow]).toBe('No number curves: not drawn in Curves');
    const act = ids.find((id) => id.includes('act'))!;
    expect(dim[act]).toBe('Activation tracks are not drawn in Curves');
    expect(dim['binding:Cam']).toBeNull();
    expect(dim[ids.find((id) => id.includes('p1'))!]).toBeNull();
  });
});
