/**
 * The Timeline panel, read-only (TB7a, decision 0029 §7; the editing comes in TB7b / TB7c). It shows
 * the main director's timeline file as main sends it (the same snapshot the output gets): the track
 * list on the left (bindings with collapsible child rows, red `problem` rows with a tooltip), the
 * ruler (frames; the tooltip of a label is the time in seconds) and the clip lanes on the right
 * (clip bars, ease ramps, key diamonds), and the playhead from the output's `timeline.state`
 * (TB4), interpolated while the clock runs. Mod+wheel zooms around the pointer, Shift+wheel / a
 * horizontal wheel scrolls sideways; the vertical scroll is the track list's own and the lanes
 * follow it.
 *
 * Drawing: the lanes and the ruler ticks are 2D canvas (kit TimelineCanvas), drawn from the view
 * model for the visible range only; the track list is DOM windowed to the visible rows. A canvas
 * draws one bitmap for any number of keys (10 000 keys cost the keys in view, not DOM nodes), and
 * only the ruler labels (a few dozen) and the visible track rows are DOM, which keeps the labels'
 * tooltips and the list's semantics. The playhead is a DOM line moved through a ref per frame.
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { Scene } from '@render-riff/scene';
import { ticksPerFrame, type TimelineAsset } from '@render-riff/timeline';
import {
  readTimelineTokens,
  ScrollArea,
  TimelineCanvas,
  TimelinePlayhead,
  Tooltip,
  TrackRow,
} from '../kit';
import { useEditorScene } from '../scene/use-editor-scene';
import { drawLanes, drawRuler } from './lane-draw';
import {
  frameLabel,
  mainDirector,
  type PanelDirector,
  panelTimeline,
  secondsTip,
  visibleRowWindow,
  wheelAction,
} from './panel-model';
import { playheadTick, useTimelineDirector, type TimelineDirectorView } from './state';
import { useTimelineFiles } from './use-timeline-files';
import {
  createFlattenMemo,
  createRowsMemo,
  createVisibleMemo,
  frameAll,
  rulerTicks,
  scrollByPx,
  tickToX,
  zoomAround,
  type FlatRow,
  type Viewport,
} from './view-model';

const FALLBACK_VIEWPORT: Viewport = { originTick: 0, pxPerTick: 1 };

/** The panel: the main director's timeline file (main's snapshot), the scene and the output's state. */
export function TimelinePanel() {
  const files = useTimelineFiles();
  const view = useEditorScene();
  const scene = view?.scene ?? null;
  const director = useMemo(() => mainDirector(scene), [scene]);
  const shown = useMemo(() => panelTimeline(director, files), [director, files]);
  const dirView = useTimelineDirector(director?.entity ?? '', director?.component ?? '');
  if (shown.kind !== 'ok') {
    return (
      <div
        className="rr-timeline rr-timeline-empty bg-vj-panel text-xs text-vj-panel-fg-muted"
        data-testid="timeline-panel"
        data-state="empty"
      >
        <span className="rr-truncate" data-testid="timeline-empty">
          {shown.message}
        </span>
      </div>
    );
  }
  return (
    <TimelineView
      name={shown.name}
      asset={shown.asset}
      scene={scene}
      director={director}
      dirView={dirView}
    />
  );
}

export type TimelineViewProps = {
  name: string;
  asset: TimelineAsset;
  scene: Scene | null;
  director: PanelDirector | null;
  /** The director's state from the output (null: none yet); drives the playhead. */
  dirView: TimelineDirectorView | null;
};

/** The panel's content for one timeline (also drawn by the design reference page with fixtures). */
export function TimelineView({ name, asset, scene, director, dirView }: TimelineViewProps) {
  const rowsMemo = useRef(createRowsMemo()).current;
  const flattenMemo = useRef(createFlattenMemo()).current;
  const visibleMemo = useRef(createVisibleMemo()).current;
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(() => new Set());
  const roots = useMemo(
    () => rowsMemo({ asset, scene, director: director?.data as never, declaredParams: null }),
    [asset, scene, director, rowsMemo],
  );
  const rows = useMemo(() => flattenMemo(roots, collapsed), [roots, collapsed, flattenMemo]);

  const tpf = ticksPerFrame(asset.tickResolution, asset.displayRate) ?? 1;
  const [viewport, setViewport] = useState<Viewport>(FALLBACK_VIEWPORT);
  const [lanes, setLanes] = useState({ w: 0, h: 0 });
  const [scrollTop, setScrollTop] = useState(0);
  const listRef = useRef<HTMLDivElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const lanesBoxRef = useRef<HTMLDivElement>(null);
  const playheadRef = useRef<HTMLDivElement>(null);

  // fit the whole timeline once per file (and once the lane width is known)
  const fitted = useRef<string | null>(null);
  const fitKey = `${name}:${asset.duration}`;
  useEffect(() => {
    if (lanes.w <= 0 || fitted.current === fitKey) return;
    fitted.current = fitKey;
    setViewport(frameAll(asset.duration, lanes.w, tpf));
  }, [asset.duration, fitKey, lanes.w, tpf]);

  const onSize = useCallback((w: number, h: number) => setLanes({ w, h }), []);
  // the row height is a token: read it where the panel is
  const [rowH, setRowH] = useState(0);
  useLayoutEffect(() => {
    if (bodyRef.current) setRowH(readTimelineTokens(bodyRef.current).rowH);
  }, []);

  // wheel: Mod = zoom around the pointer, Shift / horizontal = scroll sideways, else vertical list
  useEffect(() => {
    const el = bodyRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      const box = lanesBoxRef.current;
      const overLanes = !!box && box.contains(e.target as Node);
      const a = wheelAction(e);
      if (a.kind === 'scroll-y') {
        if (overLanes && listRef.current) {
          listRef.current.scrollTop += a.dy;
          e.preventDefault();
        }
        return; // over the list: its own scrolling
      }
      if (!overLanes || !box) return;
      e.preventDefault();
      if (a.kind === 'zoom') {
        const x = e.clientX - box.getBoundingClientRect().left;
        setViewport((v) => zoomAround(v, a.factor, x, tpf));
      } else {
        setViewport((v) => scrollByPx(v, a.dx));
      }
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [asset, tpf]);

  const drawLaneCanvas = useCallback(
    (ctx: CanvasRenderingContext2D, w: number, h: number, t: Parameters<typeof drawLanes>[3]) => {
      drawLanes(ctx, w, h, t, {
        rows,
        viewport,
        scrollTop,
        duration: asset.duration,
        memo: visibleMemo,
      });
    },
    [asset, rows, viewport, scrollTop, visibleMemo],
  );
  const drawRulerCanvas = useCallback(
    (ctx: CanvasRenderingContext2D, w: number, h: number, t: Parameters<typeof drawRuler>[3]) => {
      drawRuler(ctx, w, h, t, viewport, tpf, asset.displayRate);
    },
    [asset, viewport, tpf],
  );

  // the playhead: a ref-driven line; advances per animation frame only while the clock runs
  const viewportRef = useRef(viewport);
  viewportRef.current = viewport;
  useEffect(() => {
    const el = playheadRef.current;
    if (!el) return;
    if (!dirView) {
      el.style.visibility = 'hidden';
      return;
    }
    const place = () => {
      const x = tickToX(viewportRef.current, playheadTick(dirView, Date.now()));
      el.style.visibility = x >= 0 && x <= lanes.w ? 'visible' : 'hidden';
      el.style.transform = `translateX(${x}px)`;
    };
    place();
    if (!dirView.director.playing) return;
    let raf = requestAnimationFrame(function step() {
      place();
      raf = requestAnimationFrame(step);
    });
    return () => cancelAnimationFrame(raf);
  }, [dirView, viewport, lanes.w]);

  const labels = useMemo(
    () => rulerTicks(viewport, lanes.w, tpf, asset.displayRate).filter((k) => k.major),
    [asset.displayRate, viewport, lanes.w, tpf],
  );

  const toggle = (id: string) =>
    setCollapsed((cur) => {
      const next = new Set(cur);
      if (!next.delete(id)) next.add(id);
      return next;
    });

  return (
    <div className="rr-timeline bg-vj-panel" data-testid="timeline-panel" tabIndex={0}>
      <div className="rr-tl-toolbar">
        <span className="rr-truncate rr-tl-name" data-testid="timeline-name">
          {name}
        </span>
        <span className="rr-tl-info" data-testid="timeline-info">
          {Math.round(asset.duration / tpf)} frames @{' '}
          {asset.displayRate.num / asset.displayRate.den} fps · read-only
        </span>
      </div>
      <div className="rr-tl-body" ref={bodyRef}>
        <div className="rr-tl-list">
          <div className="rr-tl-list-head" />
          <ScrollArea
            ref={listRef}
            axis="y"
            className="rr-tl-list-scroll"
            role="tree"
            aria-label="Timeline tracks"
            onScroll={(e) => setScrollTop(e.currentTarget.scrollTop)}
          >
            <div className="rr-tl-list-content" style={{ ['--rr-rows' as string]: rows.length }}>
              <TrackRows
                rows={rows}
                scrollTop={scrollTop}
                viewH={lanes.h}
                rowH={rowH}
                onToggle={toggle}
              />
            </div>
          </ScrollArea>
        </div>
        <div className="rr-tl-lanes" ref={lanesBoxRef}>
          <div className="rr-tl-ruler" data-testid="timeline-ruler">
            <TimelineCanvas draw={drawRulerCanvas} />
            {labels.map((k) => (
              <Tooltip key={k.frame} text={secondsTip(k.tick, asset.tickResolution, tpf)}>
                <span
                  className="rr-tl-ruler-label"
                  data-frame={k.frame}
                  style={{ transform: `translateX(${k.x}px)` }}
                >
                  {frameLabel(k.frame)}
                </span>
              </Tooltip>
            ))}
          </div>
          <div className="rr-tl-lane-area" data-testid="timeline-lanes">
            <TimelineCanvas draw={drawLaneCanvas} onSize={onSize} />
          </div>
          <TimelinePlayhead ref={playheadRef} testId="timeline-playhead" />
        </div>
      </div>
    </div>
  );
}

/** Row count rendered before the row height is known (first layout pass). */
const FIRST_PASS_ROWS = 64;

function TrackRows(p: {
  rows: readonly FlatRow[];
  scrollTop: number;
  viewH: number;
  rowH: number;
  onToggle: (id: string) => void;
}) {
  const { first, last } =
    p.rowH > 0
      ? visibleRowWindow(p.scrollTop, p.viewH, p.rowH, p.rows.length)
      : { first: 0, last: Math.min(p.rows.length, FIRST_PASS_ROWS) };
  const out = [];
  for (let i = first; i < last; i++) {
    const fr = p.rows[i]!;
    const r = fr.row;
    out.push(
      <TrackRow
        key={r.id}
        label={r.label}
        depth={r.depth}
        kind={r.kind}
        expandable={fr.hasChildren}
        expanded={fr.expanded}
        onToggle={() => p.onToggle(r.id)}
        problem={r.problem?.message ?? null}
        index={i}
        testId={`timeline-row-${r.id}`}
      />,
    );
  }
  return <>{out}</>;
}
