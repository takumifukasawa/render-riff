/**
 * The Curves view of the Timeline panel's right area (CE5a, decision 0033): a canvas painted by
 * `drawCurves` (CE4) with a swatch per shown channel on top (a click hides / shows it, D2) and
 * middle-drag panning (D9). Read-only here: key and handle gestures come with CE5b. The time
 * viewport is the panel's shared one; the value range is the panel's session state.
 *
 * The playhead is the panel's DOM line over this box; the end line is drawn by the painter.
 */
import { useCallback, useRef, type PointerEvent } from 'react';
import type { TimelineAsset } from '@render-riff/timeline';
import { Button, TimelineCanvas, type TimelineTokens } from '../kit';
import { drawCurves, curveLabelOf } from './curve-draw';
import type { CurvesScale, ShownCurve } from './curve-view';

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
  onSize: (w: number, h: number) => void;
  /** Middle-drag: move the view by this many px (the content follows the pointer). */
  onPan: (dxPx: number, dyPx: number) => void;
};

export function TimelineCurves(p: TimelineCurvesProps) {
  const { asset, scale, shown, hidden, selectedKeys, colorParams } = p;
  const draw = useCallback(
    (ctx: CanvasRenderingContext2D, w: number, h: number, t: TimelineTokens) => {
      drawCurves(ctx, w, h, t, {
        asset,
        scale,
        curves: shown.filter((c) => !hidden.has(c.id)),
        duration: asset.duration,
        colorParams: colorParams ?? null,
        marks: { keys: selectedKeys, invalid: false },
      });
    },
    [asset, scale, shown, hidden, selectedKeys, colorParams],
  );

  const pan = useRef<{ x: number; y: number } | null>(null);
  const onPointerDown = (e: PointerEvent<HTMLElement>) => {
    if (e.button !== 1) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture?.(e.pointerId);
    pan.current = { x: e.clientX, y: e.clientY };
  };
  const onPointerMove = (e: PointerEvent<HTMLElement>) => {
    const last = pan.current;
    if (!last) return;
    p.onPan(e.clientX - last.x, e.clientY - last.y);
    pan.current = { x: e.clientX, y: e.clientY };
  };
  const endPan = () => {
    pan.current = null;
  };

  return (
    <div
      className="rr-tl-curves"
      data-testid="timeline-curves"
      data-origin-tick={scale.originTick}
      data-px-per-tick={scale.pxPerTick}
      data-value-top={scale.valueTop}
      data-px-per-value={scale.pxPerValue}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={endPan}
      onPointerCancel={endPan}
      onLostPointerCapture={endPan}
    >
      <TimelineCanvas draw={draw} onSize={p.onSize} />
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
