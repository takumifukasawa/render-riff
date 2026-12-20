import { describe, expect, it } from 'vitest';
import { curveColor, drawEndLine, type CurveTokens } from './index';

const c: CurveTokens = {
  x: 'X',
  y: 'Y',
  z: 'Z',
  w: 'W',
  scalar: ['s1', 's2', 's3', 's4', 's5', 's6', 's7', 's8'],
  grid: '',
  zero: '',
  handle: '',
  easeShade: '',
};

describe('curveColor', () => {
  it('maps channels and scalar slots (wrapping past 8)', () => {
    expect(curveColor(c, 'z')).toBe('Z');
    expect(curveColor(c, 0)).toBe('s1');
    expect(curveColor(c, 9)).toBe('s2');
    expect(curveColor(c, -1)).toBe('s8');
  });
});

describe('drawEndLine', () => {
  const t = { afterEnd: 'shade', end: 'line', endDash: 4, lineW: 1 };
  const rec = () => {
    const calls: [string, number, number, number, number][] = [];
    const ctx: {
      fillStyle: string;
      fillRect: (x: number, y: number, w: number, h: number) => void;
    } = {
      fillStyle: '',
      fillRect(x, y, w, h) {
        calls.push([ctx.fillStyle, x, y, w, h]);
      },
    };
    return { ctx: ctx as unknown as CanvasRenderingContext2D, calls };
  };
  it('shades after the end and dashes the line', () => {
    const { ctx, calls } = rec();
    drawEndLine(ctx, t, 50, 100, 20);
    expect(calls[0]).toEqual(['shade', 50, 0, 50, 20]);
    expect(calls.filter((k) => k[0] === 'line').map((k) => k[2])).toEqual([0, 8, 16]);
  });
  it('draws nothing visible when the end is left of the view', () => {
    const { ctx, calls } = rec();
    drawEndLine(ctx, t, -5, 100, 20);
    expect(calls.map((k) => k[0])).toEqual(['shade']);
    expect(calls[0]).toEqual(['shade', 0, 0, 100, 20]);
  });
});
