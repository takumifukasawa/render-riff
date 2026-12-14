import { describe, expect, it } from 'vitest';
import { createTimelineAsset, type TimelineKey, type TimelineTrack } from '@render-riff/timeline';
import type { TimelineTokens } from '../kit';
import { drawLanes, drawRuler, KEY_MIN_PX, type LaneMarks } from './lane-draw';
import { gestureAsset } from './gesture-fixtures';
import { rowKeyDrawId, selectedClipIds, selectedKeyDrawIds } from './edit-selection';
import { buildRows, createVisibleMemo, flattenRows, frameAll } from './view-model';

const tokens: TimelineTokens = {
  laneBg: 'a',
  laneAlt: 'b',
  laneLine: 'c',
  rulerBg: 'd',
  rulerTick: 'e',
  rulerFg: 'f',
  clipFill: 'g',
  clipEdge: 'h',
  ease: 'i',
  key: 'j',
  keyEdge: 'k',
  marker: 'l',
  end: 'm',
  afterEnd: 'shade',
  keySelected: 'sel',
  clipSelected: 'clipsel',
  invalid: 'bad',
  rowH: 24,
  endDash: 4,
  rulerH: 28,
  keyR: 5,
  clipInset: 3,
  tickMinor: 6,
  tickMajor: 12,
  font: '',
  lineW: 1,
};

/** A 2D context that only counts what is drawn. */
function countingCtx() {
  const n = { fill: 0, stroke: 0, rect: 0 };
  const ctx = new Proxy(
    {},
    {
      get: (_t, k: string) => {
        if (k === 'fill') return () => n.fill++;
        if (k === 'stroke') return () => n.stroke++;
        if (k === 'fillRect' || k === 'strokeRect') return () => n.rect++;
        return () => undefined;
      },
      set: () => true,
    },
  ) as unknown as CanvasRenderingContext2D;
  return { ctx, n };
}

/** 50 tracks x 200 keys = 10 000 keys over 100 000 ticks. */
function bigAsset() {
  const a = createTimelineAsset(100_000);
  const tracks: TimelineTrack[] = [];
  for (let t = 0; t < 50; t++) {
    const keys: TimelineKey[] = [];
    for (let i = 0; i < 200; i++) keys.push({ tick: i * 500, value: i, interpolation: 'linear' });
    tracks.push({
      id: `t${t}`,
      kind: 'property',
      binding: 'Cam',
      clips: [
        {
          id: 'c',
          start: 0,
          duration: 100_000,
          curves: [{ property: 'transform.t', channel: t % 3, keys }],
        },
      ],
    });
  }
  a.tracks = tracks;
  return a;
}

describe('TB7a: drawLanes draws only the visible range', () => {
  const asset = bigAsset();
  const rows = flattenRows(buildRows({ asset, scene: null, declaredParams: null }), new Set());
  const memo = createVisibleMemo();
  const draw = (originTick: number, pxPerTick: number, scrollTop = 0) => {
    const { ctx, n } = countingCtx();
    const keys = drawLanes(ctx, 800, 240, tokens, {
      rows,
      viewport: { originTick, pxPerTick },
      scrollTop,
      duration: asset.duration,
      memo,
    });
    return { keys, n };
  };

  it('zoomed in on a small range it draws a few keys, not all 10 000', () => {
    const r = draw(50_000, 0.1); // 800 px = 8000 ticks = 16 keys per track, ~10 rows in view
    expect(r.keys).toBeLessThan(400);
    expect(r.keys).toBeGreaterThan(0);
  });

  it('the row window bounds the work: scrolled rows are skipped', () => {
    const top = draw(0, 0.008);
    const far = draw(0, 0.008, 24 * 40);
    expect(top.keys).toBeGreaterThan(0);
    expect(far.keys).toBeGreaterThan(0);
    expect(top.keys).toBeLessThan(10_000);
  });

  it('a range with no keys draws none', () => {
    expect(draw(-1_000_000, 0.1).keys).toBe(0);
  });
});

describe('RB2 (L4): fit-all decimates keys closer than KEY_MIN_PX', () => {
  /** One track with `n` keys over 100 000 ticks. */
  function denseAsset(n: number) {
    const a = createTimelineAsset(100_000);
    const keys: TimelineKey[] = [];
    for (let i = 0; i < n; i++)
      keys.push({ tick: Math.floor((i * 100_000) / n), value: i, interpolation: 'linear' });
    a.tracks = [
      {
        id: 't',
        kind: 'property',
        binding: 'Cam',
        clips: [
          {
            id: 'c',
            start: 0,
            duration: 100_000,
            curves: [{ property: 'transform.t', channel: 0, keys }],
          },
        ],
      },
    ];
    return a;
  }
  const fit = (asset: ReturnType<typeof createTimelineAsset>, w: number, marks?: LaneMarks) => {
    const rows = flattenRows(buildRows({ asset, scene: null, declaredParams: null }), new Set());
    const { ctx } = countingCtx();
    const t0 = performance.now();
    const keys = drawLanes(ctx, w, 24 * 60, tokens, {
      rows,
      viewport: frameAll(asset.duration, w, 1),
      scrollTop: 0,
      duration: asset.duration,
      memo: createVisibleMemo(),
      ...(marks ? { marks } : {}),
    });
    return { keys, ms: performance.now() - t0, rows };
  };

  it('10 000 keys in one row draw at most one per KEY_MIN_PX', () => {
    const r = fit(denseAsset(10_000), 1200);
    expect(r.keys).toBeGreaterThan(100);
    expect(r.keys).toBeLessThanOrEqual(1200 / KEY_MIN_PX + 1);
  });

  it('50 tracks x 200 keys at fit-all stay bounded by the width per row, in a few ms', () => {
    const asset = bigAsset();
    const r = fit(asset, 400);
    const visibleRows = r.rows.filter((x) => x.drawKeys).length;
    expect(r.keys).toBeLessThanOrEqual(visibleRows * (400 / KEY_MIN_PX + 1));
    expect(r.ms).toBeLessThan(50);
  });

  it('a selected key is drawn even when a neighbour is closer than KEY_MIN_PX', () => {
    const asset = denseAsset(10_000);
    const all = fit(asset, 800).keys;
    const rows = flattenRows(buildRows({ asset, scene: null, declaredParams: null }), new Set());
    const row = rows.find((x) => x.row.keys.length > 0)!.row;
    const ids = new Set(row.keys.slice(1, 4).map((k) => rowKeyDrawId(k)));
    const marked = fit(asset, 800, { keys: ids, clips: new Set(), invalid: false }).keys;
    expect(marked).toBeGreaterThan(all);
  });
});

describe('TB7b: drawLanes marks the selection', () => {
  /** Colours assigned to fillStyle / strokeStyle, in order. */
  function styleCtx() {
    const styles: string[] = [];
    const ctx = new Proxy(
      {},
      {
        get: () => () => undefined,
        set: (_t, k: string, v: unknown) => {
          if (k === 'fillStyle' || k === 'strokeStyle') styles.push(String(v));
          return true;
        },
      },
    ) as unknown as CanvasRenderingContext2D;
    return { ctx, styles };
  }
  const asset = gestureAsset();
  const rows = flattenRows(buildRows({ asset, scene: null, declaredParams: null }), new Set());
  const sel = {
    keys: [{ trackId: 'mv', clipId: 'c1', curve: 'transform.t:0', tick: 400 }],
    clips: [{ trackId: 'mv', clipId: 'c2' }],
  };
  const draw = (invalid: boolean) => {
    const { ctx, styles } = styleCtx();
    drawLanes(ctx, 800, 400, tokens, {
      rows,
      viewport: { originTick: 0, pxPerTick: 0.02 },
      scrollTop: 0,
      duration: asset.duration,
      memo: createVisibleMemo(),
      marks: { keys: selectedKeyDrawIds(asset, sel), clips: selectedClipIds(sel), invalid },
    });
    return styles;
  };

  it('selected keys and clips get their colours; an invalid drag marks them red', () => {
    const ok = draw(false);
    // the key is drawn on its channel row and on the collapsed summaries above it: here the leaf
    expect(ok.filter((c) => c === 'sel').length).toBeGreaterThan(0);
    expect(ok.filter((c) => c === 'clipsel').length).toBeGreaterThan(0);
    expect(ok).not.toContain('bad');
    const bad = draw(true);
    expect(bad).toContain('bad');
    expect(bad).not.toContain('sel');
  });
});

describe('TP1: the end line is not the playhead', () => {
  /** Records fillRect calls with the fillStyle in force. */
  function recordingCtx() {
    const rects: { style: string; x: number; y: number; w: number; h: number }[] = [];
    let style = '';
    const ctx = new Proxy(
      {},
      {
        get: (_t, k: string) =>
          k === 'fillRect'
            ? (x: number, y: number, w: number, h: number) => rects.push({ style, x, y, w, h })
            : () => undefined,
        set: (_t, k: string, v: unknown) => {
          if (k === 'fillStyle') style = String(v);
          return true;
        },
      },
    ) as unknown as CanvasRenderingContext2D;
    return { ctx, rects };
  }
  const asset = createTimelineAsset(1000);
  const rows = flattenRows(buildRows({ asset, scene: null, declaredParams: null }), new Set());
  const vp = { originTick: 0, pxPerTick: 0.1 }; // end at x = 100 in a 200 px wide canvas

  it('the lanes draw the end line dashed and shade the time after it', () => {
    const { ctx, rects } = recordingCtx();
    drawLanes(ctx, 200, 48, tokens, {
      rows,
      viewport: vp,
      scrollTop: 0,
      duration: asset.duration,
      memo: createVisibleMemo(),
    });
    expect(rects.filter((r) => r.style === 'shade')).toEqual([
      { style: 'shade', x: 100, y: 0, w: 100, h: 48 },
    ]);
    const dashes = rects.filter((r) => r.style === 'm');
    expect(dashes.length).toBe(6); // 48 px / (4 on + 4 off)
    expect(dashes.every((r) => r.x === 100 && r.h === 4)).toBe(true);
  });

  it('the ruler shades after the end and marks it with a solid 2 px line', () => {
    const { ctx, rects } = recordingCtx();
    drawRuler(ctx, 200, 28, tokens, vp, 1, { num: 60, den: 1 }, asset.duration);
    expect(rects.some((r) => r.style === 'shade' && r.x === 100 && r.w === 100)).toBe(true);
    expect(rects.filter((r) => r.style === 'm')).toEqual([
      { style: 'm', x: 99, y: 0, w: 2, h: 28 },
    ]);
  });
});

describe('RC6: drawLanes draws each key by interpolation', () => {
  /** Path calls between two fills, per drawn key. */
  function pathCtx() {
    const keys: string[][] = [];
    let cur: string[] = [];
    const ctx = new Proxy(
      {},
      {
        get: (_t, k: string) => () => {
          if (k === 'beginPath') cur = [];
          else if (k === 'fill') keys.push(cur);
          else cur.push(k);
        },
        set: () => true,
      },
    ) as unknown as CanvasRenderingContext2D;
    return { ctx, keys };
  }
  const asset = createTimelineAsset(1000);
  asset.tracks = [
    {
      id: 't',
      kind: 'property',
      binding: 'Cam',
      clips: [
        {
          id: 'c',
          start: 0,
          duration: 1000,
          curves: [
            {
              property: 'transform.t',
              channel: 0,
              keys: [
                { tick: 0, value: 0, interpolation: 'cubic' },
                { tick: 300, value: 1, interpolation: 'cubic' },
                { tick: 600, value: 2, interpolation: 'constant' },
                { tick: 900, value: 3, interpolation: 'constant' },
              ],
            },
          ],
        },
      ],
    },
  ];
  const rows = flattenRows(buildRows({ asset, scene: null, declaredParams: null }), new Set());

  it('a circle, a circle, a half circle + half square, a square', () => {
    const { ctx, keys } = pathCtx();
    drawLanes(ctx, 1000, 240, tokens, {
      rows,
      viewport: { originTick: -100, pxPerTick: 1 },
      scrollTop: 0,
      duration: asset.duration,
      memo: createVisibleMemo(),
    });
    // the leaf channel row draws the keys; the group row above draws the same union
    const leaf = keys.slice(-4);
    expect(leaf[0]).toContain('arc'); // first key: its own (cubic) on both sides
    expect(leaf[1]).toContain('arc');
    expect(leaf[2]).toContain('arc'); // left half circle (entered cubic) ...
    expect(leaf[2]!.filter((c) => c === 'closePath')).toHaveLength(2); // ... right half square
    expect(leaf[3]).toContain('rect'); // constant to constant: a full square
  });
});
