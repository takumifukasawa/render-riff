/**
 * The Curves view of the Timeline panel's right area (CE5a, decision 0033): a canvas painted by
 * `drawCurves` (CE4) with a swatch per shown channel on top (a click hides / shows it, D2) and
 * middle-drag panning (D9). CE5b: the left button edits through the panel's `useLaneEdit` (`edit`:
 * key / handle drags, Alt+click insert, box select); the box and the drag readout are drawn here.
 * The time viewport is the panel's shared one; the value range is the panel's session state.
 *
 * The playhead is the panel's DOM line over this box; the end line is drawn by the painter.
 */
import { useCallback, useRef, useState, type PointerEvent } from 'react';
import type { TimelineAsset } from '@render-riff/timeline';
import { Button, TimelineCanvas, type TimelineTokens } from '../kit';
import { drawCurves, curveLabelOf, type CurvesReadout } from './curve-draw';
import { hitCurves, segmentLabelOf } from './curve-hit';
import type { KeyRef } from './gesture-refs';
import type { CurvesScale, ShownCurve } from './curve-view';
import type { LaneRect } from './edit-selection';
import type { LaneEdit } from './use-lane-edit';

export type TimelineCurvesProps = {
  asset: TimelineAsset;
  scale: CurvesScale;
  /** Every shown curve (the swatches), and the ids hidden by their swatch. */
  shown: readonly ShownCurve[];
  hidden: ReadonlySet<string>;
  onToggleCurve: (id: string) => void;
  /** Ids of keys drawn selected (`keyRefId`). */
  selectedKeys: ReadonlySet<string>;
  colorParams?: ReadonlySet<string> | null;
  /** RC7: the selected keys (hover hit priority: a handle / key under the pointer wins over a segment). */
  selection?: readonly KeyRef[];
  onSize: (w: number, h: number) => void;
  /** Middle-drag: move the view by this many px (the content follows the pointer). */
  onPan: (dxPx: number, dyPx: number) => void;
  /** CE5b: the left button's editing (absent: read-only). */
  edit?: LaneEdit['curves'] | null;
  /** The box select (canvas px), null when none. */
  box?: LaneRect | null;
  /** The drag readout, null when none. */
  readout?: CurvesReadout | null;
  /** A drag is at a position it cannot apply (the selected keys are marked). */
  invalid?: boolean;
};

export function TimelineCurves(p: TimelineCurvesProps) {
  const { asset, scale, shown, hidden, selectedKeys, colorParams, edit = null } = p;
  const readout = p.readout ?? null;
  const invalid = p.invalid ?? false;
  const draw = useCallback(
    (ctx: CanvasRenderingContext2D, w: number, h: number, t: TimelineTokens) => {
      drawCurves(ctx, w, h, t, {
        asset,
        scale,
        curves: shown.filter((c) => !hidden.has(c.id)),
        duration: asset.duration,
        colorParams: colorParams ?? null,
        marks: { keys: selectedKeys, invalid },
        readout,
      });
    },
    [asset, scale, shown, hidden, selectedKeys, colorParams, invalid, readout],
  );

  const pan = useRef<{ x: number; y: number } | null>(null);
  const onPointerDown = (e: PointerEvent<HTMLElement>) => {
    setTip(null);
    if (e.button !== 1) return edit?.onPointerDown(e);
    e.preventDefault();
    e.currentTarget.setPointerCapture?.(e.pointerId);
    pan.current = { x: e.clientX, y: e.clientY };
  };
  /**
   * RC7: the interpolation of the segment under the pointer, drawn beside it (no layout change).
   * The text is state (a render only when it changes); the position is written to the element.
   */
  const [tip, setTipState] = useState<string | null>(null);
  const tipNow = useRef<string | null>(null);
  /** (a same-value setState can still cost a render: only set on a change) */
  const setTip = (t: string | null) => {
    if (tipNow.current === t) return;
    tipNow.current = t;
    setTipState(t);
  };
  const tipEl = useRef<HTMLDivElement>(null);
  const hover = (e: PointerEvent<HTMLElement>) => {
    // (a drag or a box select is running: its readout / box is up; no hover then)
    if (e.buttons !== 0 || readout || p.box) return setTip(null);
    const r = e.currentTarget.getBoundingClientRect();
    const x = e.clientX - r.left;
    const y = e.clientY - r.top;
    const hit = hitCurves({
      asset,
      curves: shown.filter((c) => !hidden.has(c.id)),
      selection: p.selection ?? [],
      scale,
      x,
      y,
    });
    const text = segmentLabelOf(asset, hit);
    if (text !== null && tipEl.current) {
      tipEl.current.style.left = `${x}px`;
      tipEl.current.style.top = `${y}px`;
    }
    setTip(text);
  };
  const onPointerMove = (e: PointerEvent<HTMLElement>) => {
    const last = pan.current;
    if (!last) {
      hover(e);
      return edit?.onPointerMove(e);
    }
    setTip(null);
    p.onPan(e.clientX - last.x, e.clientY - last.y);
    pan.current = { x: e.clientX, y: e.clientY };
  };
  /** Ends a pan; false when no pan was running (the event belongs to the editing). */
  const endPan = () => {
    const was = pan.current !== null;
    pan.current = null;
    return was;
  };
  const box = p.box ?? null;

  return (
    <div
      className="rr-tl-curves"
      data-testid="timeline-curves"
      data-origin-tick={scale.originTick}
      data-px-per-tick={scale.pxPerTick}
      data-value-top={scale.valueTop}
      data-px-per-value={scale.pxPerValue}
      data-invalid={invalid ? '' : undefined}
      data-readout={readout?.text}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerLeave={() => setTip(null)}
      onPointerUp={(e) => endPan() || edit?.onPointerUp(e)}
      onPointerCancel={(e) => endPan() || edit?.onPointerCancel(e)}
      onLostPointerCapture={(e) => endPan() || edit?.onLostPointerCapture(e)}
    >
      <TimelineCanvas draw={draw} onSize={p.onSize} />
      <div
        ref={tipEl}
        role="tooltip"
        data-testid="timeline-curve-tip"
        className="rr-popup rr-tooltip rr-tl-curve-tip"
        hidden={tip === null}
      >
        {tip}
      </div>
      {box && (
        <div
          className="rr-tl-marquee"
          data-testid="timeline-curves-box"
          style={{
            left: Math.min(box.x0, box.x1),
            top: Math.min(box.y0, box.y1),
            width: Math.abs(box.x1 - box.x0),
            height: Math.abs(box.y1 - box.y0),
          }}
        />
      )}
      <div className="rr-tl-swatches" role="group" aria-label="Shown curves">
        {shown.map((c) => {
          const label = curveLabelOf(asset, c, colorParams);
          const track = asset.tracks.find((t) => t.id === c.trackId);
          const name = `${track ? trackName(track) : c.trackId} ${c.curve}`;
          return (
            <Button
              key={c.id}
              size="sm"
              data-testid={`timeline-curve-swatch-${c.id}`}
              data-hue={c.hue}
              aria-pressed={!hidden.has(c.id)}
              tip={`${hidden.has(c.id) ? 'Show' : 'Hide'} ${name}`}
              onClick={() => p.onToggleCurve(c.id)}
            >
              <span className="rr-tl-swatch-dot" aria-hidden />
              {label}
            </Button>
          );
        })}
      </div>
    </div>
  );
}

function trackName(t: TimelineAsset['tracks'][number]): string {
  return t.kind === 'param' ? t.param : t.kind === 'property' ? t.binding : t.id;
}
