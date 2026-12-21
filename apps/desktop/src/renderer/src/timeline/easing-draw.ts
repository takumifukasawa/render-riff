/**
 * Custom easing painter (EE2a): grid with the 0 and 1 lines, the overshoot bands (y outside 0..1,
 * allowed by Q-EE4), the curve sampled through the same binding the engine uses, keys and the
 * handles of the selected key. Colours come from `TimelineTokens.curves`. Plain data + functions.
 */
import { bindCustomEasing, type CustomEasing } from '@render-riff/timeline';
import type { TimelineTokens } from '../kit';
import { gridStep, stepDecimals } from './curve-draw';
import { easingKeyHandles } from './easing-hit';
import { EASING_SAMPLES, easingX, easingY, pxPerY, type EasingView } from './easing-view';

const KEY_R = 4;
const HANDLE_MARK_PX = 3;
const PAD = 4;

export type EasingScene = {
  easing: CustomEasing;
  view: EasingView;
  /** Selected key index (its handles are drawn). */
  selected?: number | null;
  /** Text box with its corner at the pointer (hover / drag readout). */
  readout?: { x: number; y: number; text: string } | null;
};

export type EasingDrawStats = { vertices: number; keys: number; handles: number };

/** The readout text of a point on the easing. */
export const easingReadout = (x: number, y: number): string =>
  `x ${x.toFixed(3)}  y ${y.toFixed(3)}`;

function line(ctx: CanvasRenderingContext2D, x0: number, y0: number, x1: number, y1: number) {
  ctx.beginPath();
  ctx.moveTo(x0, y0);
  ctx.lineTo(x1, y1);
  ctx.stroke();
}

export function drawEasing(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  t: TimelineTokens,
  s: EasingScene,
): EasingDrawStats {
  const stats: EasingDrawStats = { vertices: 0, keys: 0, handles: 0 };
  ctx.fillStyle = t.laneBg;
  ctx.fillRect(0, 0, w, h);
  const ct = t.curves;
  if (!ct) return stats;
  const v = s.view;
  const x0 = easingX(v, 0);
  const x1 = easingX(v, 1);
  const y0 = easingY(v, 0);
  const y1 = easingY(v, 1);

  // overshoot bands: above the 1 line and below the 0 line, inside the box
  ctx.fillStyle = ct.easeShade;
  const top = v.top;
  const bottom = v.top + v.height;
  if (y1 > top) ctx.fillRect(x0, top, x1 - x0, y1 - top);
  if (y0 < bottom) ctx.fillRect(x0, y0, x1 - x0, bottom - y0);

  // grid: x quarters, y by step
  ctx.fillStyle = ct.grid;
  for (let i = 0; i <= 4; i++) ctx.fillRect(easingX(v, i / 4), top, 1, v.height);
  const step = gridStep(pxPerY(v));
  const dec = stepDecimals(step);
  ctx.font = t.font;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  const first = Math.ceil(v.yMin / step);
  for (let n = first; n * step <= v.yMax; n++) {
    const y = easingY(v, n * step);
    ctx.fillStyle = ct.grid;
    ctx.fillRect(x0, y, x1 - x0, 1);
    ctx.fillStyle = t.rulerFg;
    ctx.fillText((n * step).toFixed(dec), x1 + PAD, y);
  }
  // the 0 and 1 lines
  ctx.fillStyle = ct.zero;
  ctx.fillRect(x0, y0, x1 - x0, 1);
  ctx.fillRect(x0, y1, x1 - x0, 1);

  // curve
  const f = bindCustomEasing(s.easing);
  ctx.strokeStyle = ct.scalar[0] ?? ct.x;
  ctx.lineWidth = t.lineW;
  ctx.beginPath();
  for (let i = 0; i <= EASING_SAMPLES; i++) {
    const x = i / EASING_SAMPLES;
    const px = easingX(v, x);
    const py = easingY(v, f(x));
    if (i === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
    stats.vertices++;
  }
  ctx.stroke();

  // keys, then the selected key's handles
  const sel = s.selected ?? null;
  s.easing.keys.forEach((k, i) => {
    const px = easingX(v, k.x);
    const py = easingY(v, k.y);
    if (i === sel) {
      for (const g of easingKeyHandles(s.easing, v, i)) {
        ctx.strokeStyle = ct.handle;
        line(ctx, g.keyX, g.keyY, g.x, g.y);
        ctx.fillStyle = ct.handle;
        ctx.fillRect(
          g.x - HANDLE_MARK_PX,
          g.y - HANDLE_MARK_PX,
          2 * HANDLE_MARK_PX,
          2 * HANDLE_MARK_PX,
        );
        stats.handles++;
      }
    }
    ctx.beginPath();
    ctx.arc(px, py, KEY_R, 0, Math.PI * 2);
    ctx.fillStyle = i === sel ? t.keySelected : t.key;
    ctx.fill();
    ctx.strokeStyle = t.keyEdge;
    ctx.stroke();
    stats.keys++;
  });

  if (s.readout) {
    ctx.font = t.font;
    ctx.textBaseline = 'top';
    ctx.textAlign = 'left';
    const bw = ctx.measureText(s.readout.text).width + 2 * PAD;
    const bh = parseFloat(t.font) * 1.4 + 2 * PAD || 20;
    const x = Math.max(0, Math.min(s.readout.x + 10, w - bw));
    const y = Math.max(0, Math.min(s.readout.y + 10, h - bh));
    ctx.fillStyle = t.rulerBg;
    ctx.fillRect(x, y, bw, bh);
    ctx.strokeStyle = t.clipEdge;
    ctx.strokeRect(x, y, bw, bh);
    ctx.fillStyle = t.rulerFg;
    ctx.fillText(s.readout.text, x + PAD, y + PAD);
  }
  return stats;
}
