// CA0 (decision 0037): the lane painter split. Markers go through lane-markers.ts and look as
// before (the key glyph in the marker colour, the selection colour when picked); the tempo grid
// seam draws nothing without a grid.
import { describe, expect, it } from 'vitest';
import { createTimelineAsset } from '@render-riff/timeline';
import type { TimelineTokens } from '../kit';
import { drawLanes } from './lane-draw';
import { drawLaneGrid } from './lane-grid';
import { rowKeyDrawId } from './edit-selection';
import { buildRows, createVisibleMemo, flattenRows } from './view-model';
import type { FlatRow } from './view-model';

const tokens = {
  laneBg: 'bg',
  laneAlt: 'alt',
  laneLine: 'line',
  clipFill: 'clip',
  clipEdge: 'edge',
  ease: 'ease',
  key: 'key',
  keyEdge: 'keyEdge',
  marker: 'marker',
  end: 'end',
  afterEnd: 'shade',
  keySelected: 'sel',
  clipSelected: 'clipsel',
  invalid: 'bad',
  rowH: 24,
  endDash: 4,
  keyR: 5,
  clipInset: 3,
  lineW: 1,
} as unknown as TimelineTokens;

/** A 2D context that records the fill style of every `fill()` and counts every call. */
function recordingCtx() {
  const fills: string[] = [];
  let calls = 0;
  let style = '';
  const ctx = new Proxy(
    {},
    {
      get: (_t, k: string) => () => {
        calls++;
        if (k === 'fill') fills.push(style);
      },
      set: (_t, k: string, v: unknown) => {
        calls++;
        if (k === 'fillStyle') style = String(v);
        return true;
      },
    },
  ) as unknown as CanvasRenderingContext2D;
  return { ctx, fills, calls: () => calls };
}

function markerRows(): FlatRow[] {
  const asset = createTimelineAsset(2400);
  asset.tracks = [
    {
      id: 'ev',
      kind: 'event',
      binding: 'Cube',
      markers: [
        { id: 'm1', tick: 400, event: 'hit' },
        { id: 'm2', tick: 1200, event: 'drop' },
      ],
    },
  ];
  const tree = buildRows({ asset, scene: null, declaredParams: null });
  const all = flattenRows(tree, new Set());
  // expand everything so the event row is listed
  return flattenRows(tree, new Set(all.map((r) => r.row.id)));
}

describe('CA0: event markers are drawn by lane-markers', () => {
  const vp = { originTick: 0, pxPerTick: 0.25 };

  it('draws each marker in the marker colour', () => {
    const rows = markerRows();
    const { ctx, fills } = recordingCtx();
    const n = drawLanes(ctx, 800, 24 * rows.length, tokens, {
      rows,
      viewport: vp,
      scrollTop: 0,
      duration: 2400,
      memo: createVisibleMemo(),
    });
    expect(n).toBe(2);
    expect(fills.filter((f) => f === 'marker')).toHaveLength(2);
  });

  it('draws a selected marker in the selection colour', () => {
    const rows = markerRows();
    const ev = rows.find((r) => r.row.keys.length > 0)!;
    const picked = rowKeyDrawId(ev.row.keys[0]!);
    const { ctx, fills } = recordingCtx();
    drawLanes(ctx, 800, 24 * rows.length, tokens, {
      rows,
      viewport: vp,
      scrollTop: 0,
      duration: 2400,
      memo: createVisibleMemo(),
      marks: { keys: new Set([picked]), clips: new Set(), invalid: false },
    });
    expect(fills.filter((f) => f === 'sel')).toHaveLength(1);
    expect(fills.filter((f) => f === 'marker')).toHaveLength(1);
  });
});

describe('CA0: the tempo grid seam', () => {
  it('draws nothing without a grid', () => {
    const { ctx, calls } = recordingCtx();
    drawLaneGrid(ctx, 800, 240, tokens, { originTick: 0, pxPerTick: 1 }, undefined);
    expect(calls()).toBe(0);
  });
});
