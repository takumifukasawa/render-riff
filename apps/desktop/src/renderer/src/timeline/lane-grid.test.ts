// CA6: the lane grid draws one line per beat / bar, bars over beats, only inside the lanes.
import { describe, expect, it } from 'vitest';
import type { TimelineTokens } from '../kit';
import { drawLaneGrid } from './lane-grid';

const t = { gridBar: 'BAR', gridBeat: 'BEAT', lineW: 1 } as TimelineTokens;

function recordingCtx() {
  const rects: { fill: string; x: number; w: number; h: number }[] = [];
  let fill = '';
  const ctx = {
    set fillStyle(v: string) {
      fill = v;
    },
    fillRect: (x: number, _y: number, w: number, h: number) => rects.push({ fill, x, w, h }),
  } as unknown as CanvasRenderingContext2D;
  return { ctx, rects };
}

describe('drawLaneGrid', () => {
  const v = { originTick: 0, pxPerTick: 0.01 };
  it('draws nothing without a grid', () => {
    const { ctx, rects } = recordingCtx();
    drawLaneGrid(ctx, 500, 100, t, v, undefined);
    expect(rects).toEqual([]);
  });
  it('one full-height line per beat in the beat colour, bars after them in the bar colour', () => {
    const { ctx, rects } = recordingCtx();
    drawLaneGrid(ctx, 500, 100, t, v, { beats: [1000, 2000], bars: [0, 4000] });
    expect(rects).toEqual([
      { fill: 'BEAT', x: 10, w: 1, h: 100 },
      { fill: 'BEAT', x: 20, w: 1, h: 100 },
      { fill: 'BAR', x: 0, w: 1, h: 100 },
      { fill: 'BAR', x: 40, w: 1, h: 100 },
    ]);
  });
  it('skips lines outside the lane width', () => {
    const { ctx, rects } = recordingCtx();
    drawLaneGrid(ctx, 30, 100, t, v, { beats: [-500, 1000, 9000], bars: [] });
    expect(rects.map((r) => r.x)).toEqual([10]);
  });
});
