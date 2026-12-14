import { describe, expect, it } from 'vitest';
import type { TimelineTokens } from '../kit';
import { drawLanes } from './lane-draw';
import { keysInRect } from './edit-selection';
import { ent, sampleAsset, sceneOf } from './view-model-fixtures';
import { hitTest } from './view-model-hit';
import { buildRows, createVisibleMemo, flattenRows, type FlatRow } from './view-model';

/**
 * CE2 (U2 a): the strips of a compound property. Characterization of the press / hit / draw
 * behaviour of the rows (what `FlatRow.summary` did), then the explicit flags.
 */
const RH = 20;
const viewport = { originTick: 0, pxPerTick: 0.025 }; // 10 px per 400-tick frame
const asset = sampleAsset();
const roots = buildRows({
  asset,
  scene: sceneOf(ent('e1', 'Cam', ['light'])),
  declaredParams: null,
});
const expandedRows = flattenRows(roots, new Set());
const find = (rows: readonly FlatRow[], suffix: string): FlatRow =>
  rows.find((f) => f.row.id.endsWith(suffix))!;
const hitAt = (rows: readonly FlatRow[], suffix: string, x: number, dy = RH * 0.75) =>
  hitTest({ rows, viewport, rowHeight: RH, x, y: find(rows, suffix).index * RH + dy });

const tokens = {
  laneBg: 'bg',
  laneAlt: 'alt',
  laneLine: 'line',
  clipFill: 'clip',
  clipEdge: 'edge',
  ease: 'ease',
  key: 'key',
  keyEdge: 'keyedge',
  marker: 'marker',
  end: 'end',
  afterEnd: 'after',
  keySelected: 'sel',
  clipSelected: 'clipsel',
  invalid: 'bad',
  rowH: RH,
  endDash: 4,
  keyR: 4,
  clipInset: 3,
  lineW: 1,
} as unknown as TimelineTokens;

/** Per row id: clip bars (clipFill fillRect) and key diamonds (key fill) drawn by `drawLanes`. */
function painted(
  rows: readonly FlatRow[],
): Map<string, { bars: number; tints: number; keys: number }> {
  let fill = '';
  let alpha = 1;
  let y = 0;
  const rects: { fill: string; y: number; alpha: number }[] = [];
  const keys: number[] = [];
  const ctx = new Proxy(
    {},
    {
      get: (_t, k: string) => {
        if (k === 'fillRect') return (_x: number, ry: number) => rects.push({ fill, y: ry, alpha });
        if (k === 'moveTo') return (_x: number, my: number) => (y = my);
        if (k === 'fill') return () => fill === 'key' && keys.push(y);
        return () => undefined;
      },
      set: (_t, k: string, v: unknown) => {
        if (k === 'fillStyle') fill = String(v);
        if (k === 'globalAlpha') alpha = Number(v);
        return true;
      },
    },
  ) as unknown as CanvasRenderingContext2D;
  drawLanes(ctx, 800, rows.length * RH, tokens, {
    rows,
    viewport,
    scrollTop: 0,
    duration: asset.duration,
    memo: createVisibleMemo(),
  });
  const out = new Map<string, { bars: number; tints: number; keys: number }>();
  for (const fr of rows) {
    const lo = fr.index * RH;
    out.set(fr.row.id, {
      bars: rects.filter((r) => r.fill === 'clip' && r.alpha === 1 && r.y >= lo && r.y < lo + RH)
        .length,
      tints: rects.filter((r) => r.fill === 'clip' && r.alpha < 1 && r.y >= lo && r.y < lo + RH)
        .length,
      keys: keys.filter((ky) => ky >= lo && ky < lo + RH).length,
    });
  }
  return out;
}

describe('CE2: the Position case (expanded)', () => {
  const POS = 'transform.t';
  it('one clip bar for Position (was one per channel row), none on the channel rows', () => {
    const p = painted(expandedRows);
    const pos = find(expandedRows, POS).row.id;
    const x = find(expandedRows, `${POS}/ch:0`).row.id;
    const y = find(expandedRows, `${POS}/ch:1`).row.id;
    // before CE2: no bar on the property row, a bar per channel row (x: c1 + c2, y: c1)
    expect(p.get(pos)!.bars).toBe(2); // c1 + c2 of the property, once each
    expect(p.get(x)!.bars).toBe(0);
    expect(p.get(y)!.bars).toBe(0);
    expect([p.get(x)!.tints, p.get(y)!.tints]).toEqual([2, 1]); // a tint of the clip range instead
  });
  it('keys only on the channel rows (a tint under them), none on the expanded property row', () => {
    const p = painted(expandedRows);
    expect(p.get(find(expandedRows, POS).row.id)!.keys).toBe(0);
    expect(p.get(find(expandedRows, `${POS}/ch:0`).row.id)!.keys).toBeGreaterThan(0);
  });
  it('clip gestures start on the property row; a channel row tint is empty lane (marquee)', () => {
    // x 150 = tick 6000, inside c1 away from its keys on ch:0
    expect(hitAt(expandedRows, POS, 150).kind).toBe('clip-body'); // was empty
    expect(hitAt(expandedRows, `${POS}/ch:0`, 150).kind).toBe('empty'); // was clip-body
    expect(hitAt(expandedRows, `${POS}/ch:0`, 120, 3).kind).toBe('empty'); // was ease-handle
    expect(hitAt(expandedRows, POS, 120, 3).kind).toBe('ease-handle');
  });
  it('keys of a channel row are still hit and box-selected', () => {
    expect(hitAt(expandedRows, `${POS}/ch:0`, 200).kind).toBe('key');
    const refs = keysInRect(asset, expandedRows, viewport, RH, {
      x0: 0,
      x1: 700,
      y0: 0,
      y1: expandedRows.length * RH,
    });
    expect(refs.length).toBeGreaterThan(0);
  });
});

describe('CE2: collapsed rows keep the union', () => {
  const collapsed = flattenRows(roots, new Set(['binding:Cam/prop:transform.t']));
  it('the property row draws its bar and the union of its keys, and is hit', () => {
    const p = painted(collapsed);
    const pos = find(collapsed, 'transform.t');
    expect(p.get(pos.row.id)!.bars).toBe(2);
    expect(p.get(pos.row.id)!.keys).toBeGreaterThan(0);
    expect(hitAt(collapsed, 'transform.t', 200).kind).toBe('key');
    expect(hitAt(collapsed, 'transform.t', 250).kind).toBe('clip-body');
  });
});
