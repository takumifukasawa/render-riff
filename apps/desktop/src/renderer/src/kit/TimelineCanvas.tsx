/**
 * TimelineCanvas (TB7a, decision 0029 §6 / §7): a 2D canvas that fits its box at the device pixel
 * ratio and calls `draw` whenever the box or `draw` changes. The painter reads its colours and
 * sizes from the tokens (`readTimelineTokens`), never from literals. Used for the ruler and the
 * clip lanes: only what is on screen is drawn, so 10 000 keys stay cheap. It is `aria-hidden`;
 * the panel exposes the same content as text (track list, tooltips).
 */
import { useEffect, useLayoutEffect, useRef } from 'react';

/** CE-kit: vector channel hues, scalar slots 1..8 (`curveColor`), grid, zero line, handle mark and
 *  the shade of a clip ease range (`--vj-timeline-curve-*`). */
export type CurveTokens = {
  x: string;
  y: string;
  z: string;
  w: string;
  scalar: string[];
  grid: string;
  zero: string;
  handle: string;
  easeShade: string;
};

/** Colours (CSS colour strings) and sizes (px) the painters use, read from `--vj-timeline-*`. */
export type TimelineTokens = {
  laneBg: string;
  laneAlt: string;
  laneLine: string;
  /** CA6: the tempo grid's bar lines and (fainter) beat lines in the lanes; optional like `curves`. */
  gridBar?: string;
  gridBeat?: string;
  rulerBg: string;
  rulerTick: string;
  rulerFg: string;
  clipFill: string;
  clipEdge: string;
  ease: string;
  key: string;
  keyEdge: string;
  marker: string;
  /** CA5: the Audio row's waveform. Optional like `curves` (fallback: `clipEdge`). */
  wave?: string;
  /** CA7: a marker whose name no component handles (warning), and a marker's name label. Optional
   *  so hand-built token objects of tests stay valid (fallbacks: `invalid`, `rulerFg`). */
  markerWarn?: string;
  markerText?: string;
  end: string;
  /** TP1: the shade over the time after the end line. */
  afterEnd: string;
  /** TB7b: a selected key / clip edge, and the mark of a drag at an invalid position. */
  keySelected: string;
  clipSelected: string;
  invalid: string;
  /** CE-kit: the Curves view marks; always set by `readTimelineTokens` (optional only so hand-built
   *  token objects of Dope tests stay valid). */
  curves?: CurveTokens;
  rowH: number;
  /** TP1: dash length (px) of the end line in the lanes. */
  endDash: number;
  rulerH: number;
  keyR: number;
  clipInset: number;
  tickMinor: number;
  tickMajor: number;
  font: string;
  lineW: number;
};

const px = (cs: CSSStyleDeclaration, name: string): number =>
  parseFloat(cs.getPropertyValue(name)) || 0;
const col = (cs: CSSStyleDeclaration, name: string): string => cs.getPropertyValue(name).trim();

/** The tokens as the element sees them (a subtree may re-point them). */
export function readTimelineTokens(el: Element): TimelineTokens {
  const cs = getComputedStyle(el);
  return {
    laneBg: col(cs, '--vj-timeline-lane-bg'),
    laneAlt: col(cs, '--vj-timeline-lane-alt'),
    laneLine: col(cs, '--vj-timeline-lane-line'),
    gridBar: col(cs, '--vj-timeline-grid-bar'),
    gridBeat: col(cs, '--vj-timeline-grid-beat'),
    rulerBg: col(cs, '--vj-timeline-ruler-bg'),
    rulerTick: col(cs, '--vj-timeline-ruler-tick'),
    rulerFg: col(cs, '--vj-timeline-ruler-fg'),
    clipFill: col(cs, '--vj-timeline-clip-fill'),
    clipEdge: col(cs, '--vj-timeline-clip-edge'),
    ease: col(cs, '--vj-timeline-ease'),
    key: col(cs, '--vj-timeline-key'),
    keyEdge: col(cs, '--vj-timeline-key-edge'),
    marker: col(cs, '--vj-timeline-marker'),
    wave: col(cs, '--vj-timeline-wave'),
    markerWarn: col(cs, '--vj-timeline-marker-warn'),
    markerText: col(cs, '--vj-timeline-marker-text'),
    end: col(cs, '--vj-timeline-end'),
    afterEnd: col(cs, '--vj-timeline-after-end'),
    keySelected: col(cs, '--vj-timeline-key-selected'),
    clipSelected: col(cs, '--vj-timeline-clip-selected'),
    invalid: col(cs, '--vj-timeline-invalid'),
    curves: {
      x: col(cs, '--vj-timeline-curve-x'),
      y: col(cs, '--vj-timeline-curve-y'),
      z: col(cs, '--vj-timeline-curve-z'),
      w: col(cs, '--vj-timeline-curve-w'),
      scalar: Array.from({ length: 8 }, (_, i) => col(cs, `--vj-timeline-curve-scalar-${i + 1}`)),
      grid: col(cs, '--vj-timeline-curve-grid'),
      zero: col(cs, '--vj-timeline-curve-zero'),
      handle: col(cs, '--vj-timeline-curve-handle'),
      easeShade: col(cs, '--vj-timeline-curve-ease-shade'),
    },
    rowH: px(cs, '--vj-size-timeline-row'),
    endDash: px(cs, '--vj-size-timeline-end-dash'),
    rulerH: px(cs, '--vj-size-timeline-ruler'),
    keyR: px(cs, '--vj-size-timeline-key'),
    clipInset: px(cs, '--vj-size-timeline-clip-inset'),
    tickMinor: px(cs, '--vj-size-timeline-ruler-tick'),
    tickMajor: px(cs, '--vj-size-timeline-ruler-tick-major'),
    font: `${col(cs, '--vj-type-size-xs')} ${col(cs, '--vj-font-ui')}`,
    lineW: px(cs, '--vj-border-w') || 1,
  };
}

/**
 * The colour of a curve: a vector channel (`x` .. `w`), or a scalar by its slot (0-based, wraps
 * past 8). Callers pass what the curve is, never a literal colour.
 */
export function curveColor(t: CurveTokens, c: 'x' | 'y' | 'z' | 'w' | number): string {
  if (c === 'x') return t.x;
  if (c === 'y') return t.y;
  if (c === 'z') return t.z;
  if (c === 'w') return t.w;
  return t.scalar[((Math.trunc(c) % 8) + 8) % 8]!;
}

/**
 * TP1's end line, shared by the Dope lanes and the Curves canvas: the time after `x` shaded and a
 * dashed line at `x` (the playhead is the solid red DOM line, see `TimelinePlayhead`).
 */
export function drawEndLine(
  ctx: CanvasRenderingContext2D,
  t: Pick<TimelineTokens, 'afterEnd' | 'end' | 'endDash' | 'lineW'>,
  x: number,
  w: number,
  h: number,
): void {
  if (x < w) {
    ctx.fillStyle = t.afterEnd;
    ctx.fillRect(Math.max(0, x), 0, w - Math.max(0, x), h);
  }
  if (x >= 0 && x <= w) {
    ctx.fillStyle = t.end;
    const dash = Math.max(1, t.endDash);
    for (let y = 0; y < h; y += 2 * dash) ctx.fillRect(x, y, t.lineW, Math.min(dash, h - y));
  }
}

export type TimelineCanvasProps = {
  /** Paint into a context already scaled to CSS px; `w` / `h` are the CSS size. */
  draw: (ctx: CanvasRenderingContext2D, w: number, h: number, tokens: TimelineTokens) => void;
  /** Reports the CSS size on every change of the box. */
  onSize?: (w: number, h: number) => void;
  className?: string;
  testId?: string;
};

export function TimelineCanvas({ draw, onSize, className, testId }: TimelineCanvasProps) {
  const ref = useRef<HTMLCanvasElement>(null);
  const size = useRef({ w: 0, h: 0 });
  const drawRef = useRef(draw);
  const sizeCb = useRef(onSize);
  useLayoutEffect(() => {
    drawRef.current = draw;
    sizeCb.current = onSize;
  });

  const paint = () => {
    const cv = ref.current;
    if (!cv) return;
    const { w, h } = size.current;
    if (w <= 0 || h <= 0) return;
    const dpr = window.devicePixelRatio || 1;
    const pw = Math.round(w * dpr);
    const ph = Math.round(h * dpr);
    if (cv.width !== pw || cv.height !== ph) {
      cv.width = pw;
      cv.height = ph;
    }
    const ctx = cv.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    drawRef.current(ctx, w, h, readTimelineTokens(cv));
  };

  useLayoutEffect(() => {
    const cv = ref.current;
    if (!cv) return;
    const measure = () => {
      const r = cv.getBoundingClientRect();
      if (r.width === size.current.w && r.height === size.current.h) return;
      size.current = { w: r.width, h: r.height };
      sizeCb.current?.(r.width, r.height);
      paint();
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(cv);
    return () => ro.disconnect();
  }, []);

  // `draw` changed (new viewport / rows): repaint (after the layout effect above stored it)
  useEffect(paint, [draw]);

  return (
    <canvas
      ref={ref}
      aria-hidden
      className={`rr-tl-canvas ${className ?? ''}`}
      data-testid={testId}
    />
  );
}
