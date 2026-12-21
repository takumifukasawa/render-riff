/**
 * LS2a: the dope sheet on clips with speed / loop (plan f2-w2-draft.md, slice LS). Keys sit at
 * their timeline positions (`start + u / speed`), the first loop cycle is editable, later cycles
 * are faint ghosts that nothing selects; writes round `u = round(r·speed)` half up.
 */
import { describe, expect, it } from 'vitest';
import {
  checkTimelineDoc,
  createTimelineAsset,
  type TimelineAsset,
  type TimelineKey,
} from '@render-riff/timeline';
import type { TimelineTokens } from '../kit';
import { applyValid, key, TPF } from './gesture-fixtures';
import { keyMoveOps } from './gesture-keys';
import { keyRefFromRowKey, type GestureClip, type KeyRef } from './gesture-refs';
import { copyKeys, duplicateKeysOps, pasteKeysOps } from './key-clipboard';
import { keysInRect, selectedKeyDrawIds, rowKeyDrawId } from './edit-selection';
import { drawLanes } from './lane-draw';
import { collectSnapPoints } from './scrub-snap';
import { buildRows, createVisibleMemo, flattenRows, type FlatRow } from './view-model';
import { hitTest } from './view-model-hit';
import { MAX_GHOSTS_PER_CURVE } from './view-model-rows';

const X = 'transform.t:0';

/**
 * `mv`: `sp` [1000, 5000) speed 2, keys u = 0 / 400 / 800 (drawn at 1000 / 1200 / 1400);
 * `lp` [10000, 13000) loop 1000 (speed 1), keys u = 0 / 400 / 1000 / 1600 (1600 is past the loop);
 * `pl` [20000, 24000) plain, key 0.
 */
function retimedAsset(): TimelineAsset {
  const a = createTimelineAsset(240_000);
  a.tracks = [
    {
      id: 'mv',
      kind: 'property',
      binding: 'Cam',
      clips: [
        {
          id: 'sp',
          start: 1000,
          duration: 4000,
          speed: 2,
          curves: [
            { property: 'transform.t', channel: 0, keys: [key(0, 0), key(400, 1), key(800, 2)] },
          ],
        },
        {
          id: 'lp',
          start: 10000,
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
          start: 20000,
          duration: 4000,
          curves: [{ property: 'transform.t', channel: 0, keys: [key(0, 5)] }],
        },
      ],
    },
  ];
  expect(checkTimelineDoc(a)).toBeNull();
  return a;
}

const leafOf = (a: TimelineAsset): FlatRow => {
  const rows = flattenRows(buildRows({ asset: a, scene: null, declaredParams: null }), new Set());
  return rows.find((r) => r.row.kind === 'channel')!;
};
const ref = (clipId: string, tick: number): KeyRef => ({ trackId: 'mv', clipId, curve: X, tick });
const clipOf = (a: TimelineAsset, id: string): GestureClip =>
  (a.tracks[0] as unknown as { clips: GestureClip[] }).clips.find((c) => c.id === id)!;
const keysOf = (a: TimelineAsset, id: string): number[] =>
  clipOf(a, id).curves![0]!.keys.map((k: TimelineKey) => k.tick);

describe('LS2a rows: keys at timeline positions, ghosts for later cycles', () => {
  it('speed scales key positions; a plain clip is unchanged', () => {
    const leaf = leafOf(retimedAsset());
    const sp = leaf.row.keys.filter((k) => k.clipId === 'sp').map((k) => k.tick);
    expect(sp).toEqual([1000, 1200, 1400]);
    expect(leaf.row.keys.filter((k) => k.clipId === 'pl').map((k) => k.tick)).toEqual([20000]);
  });

  it('a looped clip shows first-cycle keys (u <= loop.ticks) and ghosts of later cycles', () => {
    const leaf = leafOf(retimedAsset());
    const lp = leaf.row.keys.filter((k) => k.clipId === 'lp').map((k) => k.tick);
    expect(lp).toEqual([10000, 10400, 11000]);
    // cycles 1 and 2 (u < loop.ticks); a ghost at the clip end is not drawn
    expect(leaf.row.ghosts.map((k) => k.tick)).toEqual([11000, 11400, 12000, 12400]);
    expect(new Set(leaf.row.ghosts.map((k) => k.id)).size).toBe(4);
  });

  it('the clip carries its cycle length in timeline ticks and its speed', () => {
    const clips = leafOf(retimedAsset()).row.clips;
    expect(clips.find((c) => c.id === 'lp')).toMatchObject({ cycleTicks: 1000, speed: 1 });
    expect(clips.find((c) => c.id === 'sp')).toMatchObject({ cycleTicks: 0, speed: 2 });
    expect(clips.find((c) => c.id === 'pl')).toMatchObject({ cycleTicks: 0, speed: 1 });
  });

  it('a drawn key maps back to its clip-local tick and selection draw ids agree', () => {
    const a = retimedAsset();
    const leaf = leafOf(a);
    const k = leaf.row.keys.find((x) => x.clipId === 'sp' && x.tick === 1200)!;
    expect(keyRefFromRowKey(a, k)).toEqual(ref('sp', 400));
    const ids = selectedKeyDrawIds(a, { keys: [ref('sp', 400)], clips: [] });
    expect(ids.has(rowKeyDrawId(k))).toBe(true);
  });
});

describe('LSR: ghost generation stays cheap', () => {
  const longAsset = (keys: TimelineKey[], loopTicks: number): TimelineAsset => {
    const a = createTimelineAsset(2_000_000_000);
    a.tracks = [
      {
        id: 'mv',
        kind: 'property',
        binding: 'Cam',
        clips: [
          {
            id: 'lp',
            start: 0,
            duration: 1_000_000_000,
            loop: { ticks: loopTicks },
            curves: [{ property: 'transform.t', channel: 0, keys }],
          },
        ],
      },
    ];
    expect(checkTimelineDoc(a)).toBeNull();
    return a;
  };
  it('no key can be ghosted (the only key sits on the loop end): returns at once', () => {
    const a = longAsset([key(1, 0)], 1);
    const t0 = performance.now();
    const leaf = leafOf(a);
    expect(performance.now() - t0).toBeLessThan(100);
    expect(leaf.row.ghosts).toEqual([]);
    expect(leaf.row.keys).toHaveLength(1);
  });
  it('a 1-tick loop over a long clip builds at most MAX_GHOSTS_PER_CURVE ghosts, fast', () => {
    const a = longAsset([key(0, 0)], 1);
    const t0 = performance.now();
    const leaf = leafOf(a);
    expect(performance.now() - t0).toBeLessThan(500);
    expect(leaf.row.ghosts.length).toBe(MAX_GHOSTS_PER_CURVE);
  });
});

describe('LS2a: ghosts are not selectable', () => {
  const viewport = { originTick: 0, pxPerTick: 0.1 };
  it('hit test at a ghost finds no key; marquee over ghosts selects none', () => {
    const a = retimedAsset();
    const leaf = leafOf(a);
    const rows = [leaf];
    const h = hitTest({ rows, viewport, rowHeight: 24, x: 1240, y: 12 }); // 12400 = ghost
    expect(h.kind).not.toBe('key');
    const inRect = keysInRect(a, rows, viewport, 24, { x0: 1150, y0: 0, x1: 1290, y1: 20 });
    expect(inRect).toEqual([]);
    const first = keysInRect(a, rows, viewport, 24, { x0: 995, y0: 0, x1: 1045, y1: 20 });
    expect(first).toEqual([ref('lp', 0), ref('lp', 400)]);
  });
});

describe('LS2a scrub snap', () => {
  it('snaps to every drawn position (ghosts too), rounded to a tick', () => {
    const a = retimedAsset();
    (clipOf(a, 'sp') as { speed?: number }).speed = 3; // u 400 -> 133.33
    const leaf = leafOf(a);
    const pts = collectSnapPoints({ rows: [leaf], duration: a.duration, curves: null });
    expect(pts).toContain(1133);
    expect(pts).toContain(12400);
    expect(pts.every(Number.isInteger)).toBe(true);
  });
});

describe('LS2a key drag', () => {
  it('speed 2: the anchor lands on the snapped frame, u = round(r·speed)', () => {
    const a = retimedAsset();
    // anchor u 400 (tick 1200) moved by +400 ticks -> tick 1600 -> u 1200
    const r = keyMoveOps(a, TPF, [ref('sp', 400)], ref('sp', 400), 400);
    expect(r.valid).toBe(true);
    if (!r.valid) return;
    const b = applyValid(a, r.ops);
    expect(keysOf(b, 'sp')).toEqual([0, 800, 1200]);
    expect(r.selection).toEqual([ref('sp', 1200)]);
  });

  it('a looped clip clamps the drag to [0, loop.ticks] (last frame inside: u 800)', () => {
    const a = retimedAsset();
    const r = keyMoveOps(a, TPF, [ref('lp', 400)], ref('lp', 400), 4000);
    expect(r.valid).toBe(true);
    if (r.valid) expect(keysOf(applyValid(a, r.ops), 'lp')).toEqual([0, 800, 1000, 1600]);
  });

  it('a plain clip moves as before', () => {
    const a = retimedAsset();
    const r = keyMoveOps(a, TPF, [ref('pl', 0)], ref('pl', 0), 800);
    expect(r.valid && keysOf(applyValid(a, r.ops), 'pl')).toEqual([800]);
  });
});

describe('LS2a paste / duplicate', () => {
  it('paste into a speed-2 clip maps the playhead to u and keeps the timeline spacing', () => {
    const a = retimedAsset();
    const c = copyKeys(a, [ref('pl', 0)]);
    if (!c.ok) throw new Error(c.message);
    // a second key 400 ticks later in the clipboard
    const board = {
      ...c.clipboard,
      curves: [{ ...c.clipboard.curves[0]!, keys: [key(0, 7), key(400, 8)] }],
    };
    const r = pasteKeysOps(a, board, 'mv', 1600, TPF); // r 600 -> u 1200; +400 ticks -> u 2000
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(keysOf(applyValid(a, r.ops), 'sp')).toEqual([0, 400, 800, 1200, 2000]);
    expect(r.keys.map((k) => k.tick)).toEqual([1200, 2000]);
  });

  it('paste in a later loop cycle writes first-cycle u; keys past loop.ticks are refused', () => {
    const a = retimedAsset();
    const c = copyKeys(a, [ref('pl', 0)]);
    if (!c.ok) throw new Error(c.message);
    const one = pasteKeysOps(a, c.clipboard, 'mv', 12200, TPF); // cycle 2, u 200
    expect(one.ok).toBe(true);
    if (one.ok) expect(keysOf(applyValid(a, one.ops), 'lp')).toEqual([0, 200, 400, 1000, 1600]);
    const board = {
      ...c.clipboard,
      curves: [{ ...c.clipboard.curves[0]!, keys: [key(0, 7), key(900, 8)] }],
    };
    const two = pasteKeysOps(a, board, 'mv', 12200, TPF); // u 200, 1100 > 1000
    expect(two).toMatchObject({ ok: false, reason: 'outside-loop' });
  });

  it('copy from a speed-2 clip and duplicate in place keeps clip-local spacing', () => {
    const a = retimedAsset();
    const r = duplicateKeysOps(a, [ref('sp', 0), ref('sp', 400)], TPF);
    // latest drawn at 1200, +1 frame -> 1600 -> u 1200; spacing 200 ticks -> u 400 apart
    expect(r.ok).toBe(true);
    if (r.ok) expect(keysOf(applyValid(a, r.ops), 'sp')).toEqual([0, 400, 800, 1200, 1600]);
  });

  it('a plain clip pastes as before', () => {
    const a = retimedAsset();
    const c = copyKeys(a, [ref('pl', 0)]);
    if (!c.ok) throw new Error(c.message);
    const r = pasteKeysOps(a, c.clipboard, 'mv', 20800, TPF);
    expect(r.ok && keysOf(applyValid(a, r.ops), 'pl')).toEqual([0, 800]);
  });
});

describe('LS2a lane drawing', () => {
  const tokens = {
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
  } as TimelineTokens;

  it('draws cycle dividers, faint ghosts and the speed label', () => {
    const a = retimedAsset();
    const rows = flattenRows(buildRows({ asset: a, scene: null, declaredParams: null }), new Set());
    const calls: { op: string; x?: number; alpha: number; text?: string }[] = [];
    let alpha = 1;
    const ctx = new Proxy(
      {},
      {
        get: (_t, k: string) => {
          if (k === 'globalAlpha') return alpha;
          if (k === 'moveTo') return (x: number) => calls.push({ op: 'moveTo', x, alpha });
          if (k === 'fill') return () => calls.push({ op: 'fill', alpha });
          if (k === 'fillText') return (text: string) => calls.push({ op: 'text', text, alpha });
          return () => undefined;
        },
        set: (_t, k: string, v: unknown) => {
          if (k === 'globalAlpha') alpha = v as number;
          return true;
        },
      },
    ) as unknown as CanvasRenderingContext2D;
    drawLanes(ctx, 2000, 240, tokens, {
      rows,
      viewport: { originTick: 0, pxPerTick: 0.1 },
      scrollTop: 0,
      duration: a.duration,
      memo: createVisibleMemo(),
    });
    const xs = calls.filter((c) => c.op === 'moveTo').map((c) => c.x);
    expect(xs).toEqual(expect.arrayContaining([1100, 1200])); // dividers at 11000 / 12000
    expect(calls.some((c) => c.op === 'fill' && c.alpha < 1)).toBe(true); // ghosts
    expect(calls.some((c) => c.op === 'text' && c.text === '×2')).toBe(true);
  });
});
