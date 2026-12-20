// CA0 (decision 0037): the lane painter split; the tempo grid seam draws nothing without a grid.
// CA7 (0037 §5.5): an event row draws flags with their names (clipped at the next marker), the
// selection colour when picked, the warning colour for unknown names, dimmed after the end.
import { describe, expect, it } from 'vitest';
import { createTimelineAsset } from '@render-riff/timeline';
import type { TimelineTokens } from '../kit';
import { drawLanes } from './lane-draw';
import { drawLaneGrid } from './lane-grid';
import { AFTER_END_ALPHA } from './lane-markers';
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

/** A 2D context that records the fill style of every `fill()` / `fillText` and counts every call. */
function recordingCtx() {
  const fills: string[] = [];
  const texts: { text: string; style: string; clip: number[] | null; alpha: number }[] = [];
  const alphas: number[] = [];
  let calls = 0;
  let style = '';
  let alpha = 1;
  let rect: number[] | null = null;
  let clip: number[] | null = null;
  const ctx = new Proxy(
    {},
    {
      get:
        (_t, k: string) =>
        (...a: unknown[]) => {
          calls++;
          if (k === 'fill') {
            fills.push(style);
            alphas.push(alpha);
          }
          if (k === 'rect') rect = a as number[];
          if (k === 'clip') clip = rect;
          if (k === 'restore') clip = null;
          if (k === 'fillText') texts.push({ text: String(a[0]), style, clip, alpha });
        },
      set: (_t, k: string, v: unknown) => {
        calls++;
        if (k === 'fillStyle') style = String(v);
        if (k === 'globalAlpha') alpha = Number(v);
        return true;
      },
    },
  ) as unknown as CanvasRenderingContext2D;
  return { ctx, fills, texts, alphas, calls: () => calls };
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

describe('CA0: a collapsed row draws its markers as flags', () => {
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

function eventRows(markers: { id: string; tick: number; event: string }[]): FlatRow[] {
  const asset = createTimelineAsset(2400);
  asset.tracks = [{ id: 'ev', kind: 'event', binding: 'Cube', markers }];
  return flattenRows(buildRows({ asset, scene: null, declaredParams: null }), new Set());
}

const tok = { ...tokens, markerWarn: 'warn', markerText: 'text', font: '10px x' } as TimelineTokens;

describe('CA7: an event row', () => {
  const vp = { originTick: 0, pxPerTick: 0.25 };
  const draw = (rows: FlatRow[], extra: Partial<Parameters<typeof drawLanes>[4]> = {}) => {
    const rec = recordingCtx();
    const n = drawLanes(rec.ctx, 800, 24 * rows.length, tok, {
      rows,
      viewport: vp,
      scrollTop: 0,
      duration: 2400,
      memo: createVisibleMemo(),
      ...extra,
    });
    return { ...rec, n };
  };

  it('draws each flag and its name, clipped at the next marker', () => {
    const rows = eventRows([
      { id: 'm1', tick: 400, event: 'hit' },
      { id: 'm2', tick: 1200, event: 'drop' },
    ]);
    const { fills, texts, n } = draw(rows);
    expect(n).toBe(2);
    expect(fills.filter((f) => f === 'marker')).toHaveLength(2);
    expect(texts.map((x) => [x.text, x.style])).toEqual([
      ['hit', 'text'],
      ['drop', 'text'],
    ]);
    // the first label ends before the second flag (x = 300), the last one at the lane's end
    const [x0, , w0] = texts[0]!.clip!;
    expect(x0! + w0!).toBeLessThan(300);
    const [x1, , w1] = texts[1]!.clip!;
    expect(x1! + w1!).toBeLessThanOrEqual(800);
  });

  it('a name the entity does not handle is drawn in the warning colour', () => {
    const rows = eventRows([
      { id: 'm1', tick: 400, event: 'hit' },
      { id: 'm2', tick: 1200, event: 'typo' },
    ]);
    const known = new Set(['hit']);
    const { fills, texts } = draw(rows, { markers: { known: () => known } });
    expect(fills).toContain('warn');
    expect(texts.find((x) => x.text === 'typo')!.style).toBe('warn');
    expect(texts.find((x) => x.text === 'hit')!.style).toBe('text');
    // names not known yet: nothing warns
    expect(draw(rows).fills).not.toContain('warn');
  });

  it('a selected marker uses the selection colour (picked by id, not by tick)', () => {
    const rows = eventRows([
      { id: 'm1', tick: 400, event: 'a' },
      { id: 'm2', tick: 400, event: 'b' },
    ]);
    const ev = rows.find((r) => r.row.kind === 'event')!;
    const picked = rowKeyDrawId(ev.row.keys[1]!);
    const { fills } = draw(rows, {
      marks: { keys: new Set([picked]), clips: new Set(), invalid: false },
    });
    expect(fills.filter((f) => f === 'sel')).toHaveLength(1);
  });

  it('a marker after the end is dimmed', () => {
    const rows = eventRows([
      { id: 'm1', tick: 400, event: 'a' },
      { id: 'm2', tick: 2800, event: 'late' },
    ]);
    const { alphas, texts } = draw(rows);
    expect(alphas).toEqual([1, AFTER_END_ALPHA]);
    expect(texts.find((x) => x.text === 'late')!.alpha).toBe(AFTER_END_ALPHA);
  });
});
