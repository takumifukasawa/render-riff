import { describe, expect, it } from 'vitest';
import { createTimelineAsset, type TimelineKey, type TimelineTrack } from '@render-riff/timeline';
import type { TimelineTokens } from '../kit';
import { drawLanes } from './lane-draw';
import { gestureAsset } from './gesture-fixtures';
import { selectedClipIds, selectedKeyDrawIds } from './edit-selection';
import { buildRows, createVisibleMemo, flattenRows } from './view-model';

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
  keySelected: 'sel',
  clipSelected: 'clipsel',
  invalid: 'bad',
  rowH: 24,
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
