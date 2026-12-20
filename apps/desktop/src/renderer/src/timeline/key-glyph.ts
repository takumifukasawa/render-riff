/**
 * RC6: the Dope key glyph by interpolation (After Effects style). cubic = circle, linear = diamond,
 * ease (a named easing) = hourglass, constant = square. The right half of a key shows the segment
 * it leaves (its own interpolation), the left half the segment it enters (the previous key's);
 * the first key shows its own on both sides. Markers (no interpolation) stay diamonds.
 */
import type { Interpolation } from '@render-riff/timeline';

export type KeyGlyph = 'circle' | 'diamond' | 'hourglass' | 'square';
export type KeyGlyphs = { left: KeyGlyph; right: KeyGlyph };

export function glyphOf(i: Interpolation | null): KeyGlyph {
  switch (i) {
    case 'cubic':
      return 'circle';
    case 'ease':
      return 'hourglass';
    case 'constant':
      return 'square';
    default:
      return 'diamond';
  }
}

/** `prev`: the previous key of the same curve (null for the first key); `own`: the key itself. */
export function keyGlyphs(prev: Interpolation | null, own: Interpolation | null): KeyGlyphs {
  const right = glyphOf(own);
  return { left: prev === null ? right : glyphOf(prev), right };
}

/** Right-half points (unit box, x >= 0, top of the centre line to the bottom) per polygon shape. */
const HALF: Record<'diamond' | 'square' | 'hourglass', readonly number[]> = {
  diamond: [0, -1, 1, 0, 0, 1],
  square: [0, -1, 1, -1, 1, 1, 0, 1],
  hourglass: [0, -1, 1, -1, 0, 0, 1, 1, 0, 1],
};

function half(
  ctx: CanvasRenderingContext2D,
  g: KeyGlyph,
  sign: 1 | -1,
  x: number,
  y: number,
  r: number,
): void {
  if (g === 'circle') {
    // a right half goes clockwise from the top, a left half counter-clockwise
    ctx.moveTo(x, y - r);
    ctx.arc(x, y, r, -Math.PI / 2, Math.PI / 2, sign === -1);
  } else {
    const p = HALF[g];
    ctx.moveTo(x + sign * p[0]! * r, y + p[1]! * r);
    for (let i = 2; i < p.length; i += 2) ctx.lineTo(x + sign * p[i]! * r, y + p[i + 1]! * r);
  }
  ctx.closePath();
}

/** Trace the glyph into the current path (the caller fills and strokes). One shape when both sides agree. */
export function traceKeyGlyph(
  ctx: CanvasRenderingContext2D,
  left: KeyGlyph,
  right: KeyGlyph,
  x: number,
  y: number,
  r: number,
): void {
  ctx.beginPath();
  if (left === right) {
    switch (left) {
      case 'circle':
        ctx.arc(x, y, r, 0, 2 * Math.PI);
        return;
      case 'diamond':
        ctx.moveTo(x, y - r);
        ctx.lineTo(x + r, y);
        ctx.lineTo(x, y + r);
        ctx.lineTo(x - r, y);
        ctx.closePath();
        return;
      case 'square':
        ctx.rect(x - r, y - r, 2 * r, 2 * r);
        return;
      default:
        ctx.moveTo(x - r, y - r);
        ctx.lineTo(x + r, y - r);
        ctx.lineTo(x, y);
        ctx.lineTo(x + r, y + r);
        ctx.lineTo(x - r, y + r);
        ctx.closePath();
        return;
    }
  }
  half(ctx, left, -1, x, y, r);
  half(ctx, right, 1, x, y, r);
}
