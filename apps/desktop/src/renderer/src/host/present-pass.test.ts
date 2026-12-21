import { describe, expect, it } from 'vitest';
import { activeRectOf } from '@render-riff/render-graph';
import { presentPlan } from './present-pass';

describe('presentPlan (T419c: dynamic resolution)', () => {
  it('full rect, same size: exact (nearest), the whole source', () => {
    const src = { width: 256, height: 144 };
    expect(presentPlan(src, src, activeRectOf(src), src)).toEqual({
      rect: { x: 0, y: 0, width: 256, height: 144 },
      exact: true,
      active: { width: 256, height: 144 },
    });
  });

  it('active rect at 0.5: the same letterboxed canvas rect, bilinear from the active 128x72', () => {
    const src = { width: 256, height: 144 };
    const dst = { width: 256, height: 144 };
    expect(presentPlan(src, dst, activeRectOf(src, 0.5), src)).toEqual({
      rect: { x: 0, y: 0, width: 256, height: 144 },
      exact: false,
      active: { width: 128, height: 72 },
    });
  });

  it('letterbox follows the full source aspect, not the rounded active one', () => {
    const src = { width: 1920, height: 1080 };
    const dst = { width: 1000, height: 1000 };
    const full = presentPlan(src, dst, activeRectOf(src), src);
    const half = presentPlan(src, dst, activeRectOf(src, 0.55), src);
    expect(half.rect).toEqual(full.rect);
    expect(half.active).toEqual({ width: 1056, height: 594 });
  });

  it('a source texture of another size than the render size scales the active rect', () => {
    const render = { width: 200, height: 100 };
    const tex = { width: 400, height: 200 };
    expect(presentPlan(tex, tex, activeRectOf(render, 0.5), render).active).toEqual({
      width: 200,
      height: 100,
    });
  });
});
