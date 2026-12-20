import { describe, expect, it } from 'vitest';
import { ent, sampleAsset, sceneOf } from './view-model-fixtures';
import { hitTest, type HitInput } from './view-model-hit';
import { buildRows, flattenRows } from './view-model-rows';

const rows = buildRows({
  asset: sampleAsset(),
  scene: sceneOf(ent('e1', 'Cam', ['light'])),
  declaredParams: null,
});
const flat = flattenRows(rows, new Set());
const RH = 20;
// 10 px per 400-tick frame => 0.025 px / tick; x = tick * 0.025
const viewport = { originTick: 0, pxPerTick: 0.025 };
const rowOf = (suffix: string) => flat.findIndex((f) => f.row.id.endsWith(suffix));
const at = (rowIdx: number, x: number, dy = RH * 0.75): HitInput => ({
  rows: flat,
  viewport,
  rowHeight: RH,
  x,
  y: rowIdx * RH + dy,
});
const xch0 = rowOf('transform.t/ch:0'); // keys; its clips c1 4000..12000 (x 100..300), c2 20000..24000 (x 500..600)
// CE2: clip gestures live on the property row (the channel rows only tint the clip range)
const xpos = rowOf('transform.t');

describe('hitTest', () => {
  it('hits a key within tolerance, nearest first', () => {
    const r = hitTest(at(xch0, 200 + 4)); // key at tick 8000 => x 200
    expect(r.kind).toBe('key');
    if (r.kind === 'key') expect(r.key.tick).toBe(8000);
    expect(hitTest(at(xch0, 200 + 7)).kind).not.toBe('key');
  });
  it('key wins over clip body and clip edge', () => {
    expect(hitTest(at(xch0, 100)).kind).toBe('key'); // key at the clip start
  });
  it('clip body, away from keys / edges / handles', () => {
    const r = hitTest(at(xpos, 150));
    expect(r.kind).toBe('clip-body');
    if (r.kind === 'clip-body') expect(r.clip.id).toBe('c1');
  });
  it('clip edge (lower half, no key nearby)', () => {
    const r = hitTest(at(xpos, 600 - 3)); // c2 end at x 600; key at tick 20000 is x 500
    expect(r.kind).toBe('clip-edge');
    if (r.kind === 'clip-edge') expect(r).toMatchObject({ side: 'end' });
  });
  it('ease handles in the top band at start+easeIn / end-easeOut', () => {
    // c1 easeIn 800 => tick 4800 => x 120; easeOut 400 => tick 11600 => x 290
    expect(hitTest(at(xpos, 120, 3))).toMatchObject({ kind: 'ease-handle', side: 'in' });
    expect(hitTest(at(xpos, 290, 3))).toMatchObject({ kind: 'ease-handle', side: 'out' });
    // the same x in the lower half is the clip body
    expect(hitTest(at(xpos, 120, RH * 0.8)).kind).toBe('clip-body');
  });
  it('UX3: a clip with no ease has no handle on its edges: the edge resizes in the top band too', () => {
    expect(hitTest(at(xch0, 500 + 2, 2))).toMatchObject({ kind: 'key' }); // key still wins
    expect(hitTest(at(xpos, 600, 2))).toMatchObject({ kind: 'clip-edge', side: 'end' });
    expect(hitTest(at(xpos, 500, 2))).toMatchObject({ kind: 'clip-edge', side: 'start' });
  });
  it('UX3: the edge zone is at least 6 px each side of the edge', () => {
    expect(hitTest(at(xpos, 600 - 6))).toMatchObject({ kind: 'clip-edge', side: 'end' });
    expect(hitTest(at(xpos, 600 + 6))).toMatchObject({ kind: 'clip-edge', side: 'end' });
    expect(hitTest(at(xpos, 500 + 6))).toMatchObject({ kind: 'clip-edge', side: 'start' });
  });
  it('UX3: a wide clip (>= 24 px) with an ease keeps its handle above the edge; a narrow one does not', () => {
    // c1 is 200 px wide; easeIn 800 ticks => handle at x 120, 20 px from the edge: handle in the band
    expect(hitTest(at(xpos, 120, 3))).toMatchObject({ kind: 'ease-handle', side: 'in' });
    expect(hitTest(at(xpos, 100, 3))).toMatchObject({ kind: 'clip-edge', side: 'start' });
    // zoomed out until c1 is 20 px wide: the handle yields to the edge
    const tiny = { originTick: 0, pxPerTick: 0.0025 };
    const r = hitTest({ ...at(xpos, 0, 3), viewport: tiny, x: 10 + 6 });
    expect(r.kind).not.toBe('ease-handle');
  });
  it('UX3: a channel row hits the clip edges of its tint (not the tint body)', () => {
    expect(hitTest(at(xch0, 600 - 3))).toMatchObject({ kind: 'clip-edge', side: 'end' });
    expect(hitTest(at(xch0, 150)).kind).toBe('empty');
  });
  it('empty lane gives the tick and the row; below the rows gives no row', () => {
    const e = hitTest(at(xch0, 400));
    expect(e.kind).toBe('empty');
    if (e.kind === 'empty') {
      expect(e.tick).toBeCloseTo(16000);
      expect(e.row?.index).toBe(xch0);
    }
    const below = hitTest({ ...at(0, 10), y: flat.length * RH + 5 });
    expect(below).toMatchObject({ kind: 'empty', row: null });
  });
  it('narrow clips keep a reachable body', () => {
    const tiny = { originTick: 0, pxPerTick: 0.001 }; // c2 is 4 px wide
    const r = hitTest({
      ...at(xpos, 0),
      viewport: tiny,
      x: 22,
      y: xpos * RH + 15,
      tolerances: { keyPx: 1 },
    });
    expect(r.kind === 'clip-body' || r.kind === 'clip-edge').toBe(true);
  });
  it('expanded binding rows draw no keys / clips, so they are not hit', () => {
    expect(hitTest(at(0, 200)).kind).toBe('empty');
  });
  it('CE2: a channel row hits its keys, its tint is empty lane (a marquee, never a clip gesture)', () => {
    expect(hitTest(at(xch0, 150)).kind).toBe('empty');
    expect(hitTest(at(xch0, 120, 3)).kind).toBe('empty');
  });
  it('collapsed parent hits the union of its children', () => {
    const c = flattenRows(rows, new Set(['binding:Cam']));
    const r = hitTest({ rows: c, viewport, rowHeight: RH, x: 150, y: 3 });
    expect(r.kind).toBe('key'); // marker at tick 6000 => x 150
    if (r.kind === 'key') expect(r.key.kind).toBe('marker');
  });
});
