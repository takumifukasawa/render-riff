/**
 * TimelineCanvas (TB7a, decision 0029 §6 / §7): a 2D canvas that fits its box at the device pixel
 * ratio and calls `draw` whenever the box or `draw` changes. The painter reads its colours and
 * sizes from the tokens (`readTimelineTokens`), never from literals. Used for the ruler and the
 * clip lanes: only what is on screen is drawn, so 10 000 keys stay cheap. It is `aria-hidden`;
 * the panel exposes the same content as text (track list, tooltips).
 */
import { useEffect, useLayoutEffect, useRef } from 'react';

/** Colours (CSS colour strings) and sizes (px) the painters use, read from `--vj-timeline-*`. */
export type TimelineTokens = {
  laneBg: string;
  laneAlt: string;
  laneLine: string;
  rulerBg: string;
  rulerTick: string;
  rulerFg: string;
  clipFill: string;
  clipEdge: string;
  ease: string;
  key: string;
  keyEdge: string;
  marker: string;
  end: string;
  /** TP1: the shade over the time after the end line. */
  afterEnd: string;
  /** TB7b: a selected key / clip edge, and the mark of a drag at an invalid position. */
  keySelected: string;
  clipSelected: string;
  invalid: string;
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
    rulerBg: col(cs, '--vj-timeline-ruler-bg'),
    rulerTick: col(cs, '--vj-timeline-ruler-tick'),
    rulerFg: col(cs, '--vj-timeline-ruler-fg'),
    clipFill: col(cs, '--vj-timeline-clip-fill'),
    clipEdge: col(cs, '--vj-timeline-clip-edge'),
    ease: col(cs, '--vj-timeline-ease'),
    key: col(cs, '--vj-timeline-key'),
    keyEdge: col(cs, '--vj-timeline-key-edge'),
    marker: col(cs, '--vj-timeline-marker'),
    end: col(cs, '--vj-timeline-end'),
    afterEnd: col(cs, '--vj-timeline-after-end'),
    keySelected: col(cs, '--vj-timeline-key-selected'),
    clipSelected: col(cs, '--vj-timeline-clip-selected'),
    invalid: col(cs, '--vj-timeline-invalid'),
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
