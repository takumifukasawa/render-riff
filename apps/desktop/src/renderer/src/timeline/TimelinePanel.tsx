/**
 * The Timeline panel (TB7a read-only, TB7b editing; decision 0029 §7). It shows the main director's
 * timeline document (the editor's `TimelineDocs`; main's snapshot only says why a file cannot be
 * shown): the track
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
 *
 * Editing (TB7b, with an `edit` prop; the design reference shows the panel without one): drags on
 * the lanes through `use-lane-edit.ts` (one replace transaction each, Escape cancels), the detail
 * row for the selection (`TimelineDetail.tsx`), the toolbar's duration / + Track / + Key / Remove /
 * Rebind (`TimelineEditBar.tsx`), selection marks drawn on the canvas, refusals shown in the
 * toolbar and written to the Console.
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { Entity, Scene, SceneRegistry } from '@render-riff/scene';
import { ticksPerFrame, type TimelineAsset } from '@render-riff/timeline';
import {
  Notice,
  readTimelineTokens,
  ScrollArea,
  TimelineCanvas,
  TimelinePlayhead,
  Tooltip,
  TrackRow,
} from '../kit';
import { appendConsoleLog, getConsoleLog } from '../console/console-log';
import type { DeclaredParam } from '../host/protocol';
import { appSceneRegistry } from '../scene/app-registry';
import { useEditorScene } from '../scene/use-editor-scene';
import { useSelection } from '../selection/selection';
import { getTimelineDocs } from './docs-boot';
import { reloadTimelineDocFromDisk, type TimelineDocBanner } from './docs';
import { selectionDetail } from './edit-detail';
import {
  EMPTY_SELECTION,
  pruneSelection,
  selectedClipIds,
  selectedKeyDrawIds,
  type PanelSelection,
} from './edit-selection';
import type { EditTarget } from './edit-target';
import type { KeyRef } from './gesture-refs';
import { TimelineDetail, useNumberEdit } from './TimelineDetail';
import { TimelineEditBar } from './TimelineEditBar';
import { useDeclaredParams } from './use-declared-params';
import { useLaneEdit } from './use-lane-edit';
import { useTimelineDoc } from './use-timeline-doc';
import { drawLanes, drawRuler, type LaneMarks } from './lane-draw';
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

/** The panel: the main director's timeline document, the scene and the output's state. */
export function TimelinePanel() {
  const files = useTimelineFiles();
  const view = useEditorScene();
  const scene = view?.scene ?? null;
  const director = useMemo(() => mainDirector(scene), [scene]);
  const docView = useTimelineDoc(director?.timeline || null);
  const shown = useMemo(
    () =>
      docView && director
        ? ({ kind: 'ok', name: director.timeline, asset: docView.asset } as const)
        : panelTimeline(director, files),
    [director, docView, files],
  );
  const dirView = useTimelineDirector(director?.entity ?? '', director?.component ?? '');
  const { params, refresh } = useDeclaredParams(docView !== null);
  const picked = useSelection();
  const entityId = picked.find((x) => x.kind === 'entity')?.id ?? null;
  const entity = useMemo(
    () => (scene && entityId ? (scene.entities.find((e) => e.id === entityId) ?? null) : null),
    [scene, entityId],
  );
  const name = shown.kind === 'ok' ? shown.name : null;
  const edit = useMemo<TimelineEdit | null>(
    () =>
      docView && name
        ? {
            target: docView.target,
            banner: docView.banner,
            onReload: () => {
              const docs = getTimelineDocs();
              if (docs) void reloadTimelineDocFromDisk(docs, name);
            },
            params: params?.list ?? null,
            declaredIds: params?.ids ?? null,
            refreshParams: refresh,
            entity,
            registry: appSceneRegistry,
          }
        : null,
    [docView, name, params, refresh, entity],
  );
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
      edit={edit}
    />
  );
}

/** TB7b: what the panel edits with (absent: read-only, e.g. the design reference). */
export type TimelineEdit = {
  target: EditTarget;
  /** The file on disk cannot be read (the next edit overwrites it). */
  banner: TimelineDocBanner | null;
  onReload: () => void;
  /** The params the output declares (null: not known yet). */
  params: readonly DeclaredParam[] | null;
  declaredIds: ReadonlySet<string> | null;
  refreshParams: () => void;
  /** The entity selected in the scene (+ Track / Rebind). */
  entity: Entity | null;
  registry: SceneRegistry;
};

export type TimelineViewProps = {
  name: string;
  asset: TimelineAsset;
  scene: Scene | null;
  director: PanelDirector | null;
  /** The director's state from the output (null: none yet); drives the playhead. */
  dirView: TimelineDirectorView | null;
  /** TB7b: editing (absent / null: read-only). */
  edit?: TimelineEdit | null;
};

/** The panel's content for one timeline (also drawn by the design reference page with fixtures). */
export function TimelineView({
  name,
  asset,
  scene,
  director,
  dirView,
  edit = null,
}: TimelineViewProps) {
  const rowsMemo = useRef(createRowsMemo()).current;
  const flattenMemo = useRef(createFlattenMemo()).current;
  const visibleMemo = useRef(createVisibleMemo()).current;
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(() => new Set());
  const roots = useMemo(
    () =>
      rowsMemo({
        asset,
        scene,
        director: director?.data as never,
        declaredParams: edit?.declaredIds ?? null,
      }),
    [asset, scene, director, rowsMemo, edit?.declaredIds],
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

  // fit the whole timeline once per file (and once the lane width is known); TB7b: not again when
  // the duration is edited (a drag of the end would refit under the pointer)
  const fitted = useRef<string | null>(null);
  const fitKey = name;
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

  // ---- TB7b editing ----------------------------------------------------------------------------
  const target = edit?.target ?? null;
  const [selection, setSelection] = useState<PanelSelection>(EMPTY_SELECTION);
  const [rowSel, setRowSel] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const report = useCallback((p: string | null) => {
    setProblem(p);
    if (p)
      appendConsoleLog(getConsoleLog(), {
        level: 'warn',
        source: 'file',
        message: `timeline ${p}`,
      });
  }, []);
  // a key stays selected while its tick still exists (undo / apply / takeover, 0029 §7)
  useEffect(() => setSelection((s) => pruneSelection(asset, s)), [asset]);
  const laneEdit = useLaneEdit(
    target,
    { rows, viewport, rowH, scrollTop, asset, selection },
    setSelection,
    report,
  );
  const numberEdit = useNumberEdit(target, report);
  const marks = useMemo<LaneMarks | undefined>(
    () =>
      target
        ? {
            keys: selectedKeyDrawIds(asset, selection),
            clips: selectedClipIds(selection),
            invalid: laneEdit.invalid,
          }
        : undefined,
    [target, asset, selection, laneEdit.invalid],
  );
  const detail = useMemo(
    () => (target ? selectionDetail(asset, selection) : null),
    [target, asset, selection],
  );
  const selectedRow = useMemo(
    () => (rowSel ? (rows.find((r) => r.row.id === rowSel)?.row ?? null) : null),
    [rows, rowSel],
  );
  const playheadNow = useCallback(
    () => (dirView ? playheadTick(dirView, Date.now()) : 0),
    [dirView],
  );
  const onKeysAdded = useCallback((keys: KeyRef[]) => setSelection({ keys, clips: [] }), []);
  // Escape cancels a drag (before the panel's / app's other Escape handlers)
  useEffect(() => {
    if (!laneEdit.dragging) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || !laneEdit.cancel()) return;
      e.preventDefault();
      e.stopPropagation();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [laneEdit]);

  const drawLaneCanvas = useCallback(
    (ctx: CanvasRenderingContext2D, w: number, h: number, t: Parameters<typeof drawLanes>[3]) => {
      drawLanes(ctx, w, h, t, {
        rows,
        viewport,
        scrollTop,
        duration: asset.duration,
        memo: visibleMemo,
        ...(marks ? { marks } : {}),
      });
    },
    [asset, rows, viewport, scrollTop, visibleMemo, marks],
  );
  const drawRulerCanvas = useCallback(
    (ctx: CanvasRenderingContext2D, w: number, h: number, t: Parameters<typeof drawRuler>[3]) => {
      drawRuler(
        ctx,
        w,
        h,
        t,
        viewport,
        tpf,
        asset.displayRate,
        target ? asset.duration : undefined,
      );
    },
    [asset, viewport, tpf, target],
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

  const marquee = laneEdit.marquee;
  return (
    <div
      className="rr-timeline bg-vj-panel"
      data-testid="timeline-panel"
      tabIndex={0}
      // the panel takes focus on a press (its commands act while it has focus, 0029 §7)
      onPointerDown={(e) => {
        if (target && !(e.target as Element).closest('input, [contenteditable]'))
          e.currentTarget.focus({ preventScroll: true });
      }}
    >
      <div className="rr-tl-toolbar">
        <span className="rr-truncate rr-tl-name" data-testid="timeline-name">
          {name}
        </span>
        <span className="rr-tl-info" data-testid="timeline-info">
          {Math.round(asset.duration / tpf)} frames @{' '}
          {asset.displayRate.num / asset.displayRate.den} fps{target ? '' : ' · read-only'}
        </span>
        {target && edit && (
          <TimelineEditBar
            asset={asset}
            target={target}
            tpf={tpf}
            scene={scene}
            director={director?.data}
            registry={edit.registry}
            entity={edit.entity}
            params={edit.params}
            onOpenTrackMenu={edit.refreshParams}
            row={selectedRow}
            playheadTick={playheadNow}
            report={report}
            numberEdit={numberEdit}
            onKeysAdded={onKeysAdded}
          />
        )}
      </div>
      {edit?.banner && (
        <Notice
          tone="warn"
          label="Timeline file"
          slot="timeline-banner"
          message={edit.banner.message}
          actions={[
            { label: 'Reload from disk', onClick: edit.onReload, testId: 'timeline-reload' },
          ]}
        />
      )}
      {target && (problem || detail) && (
        <div className="rr-tl-detail-bar">
          {detail && (
            <TimelineDetail
              detail={detail}
              asset={asset}
              target={target}
              tpf={tpf}
              report={report}
              numberEdit={numberEdit}
            />
          )}
          {problem && (
            <Tooltip text={problem} ifTruncated>
              <span
                className="rr-truncate rr-tl-problem"
                role="status"
                data-testid="timeline-problem"
              >
                {problem}
              </span>
            </Tooltip>
          )}
        </div>
      )}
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
                selected={target ? rowSel : null}
                onSelect={target ? setRowSel : undefined}
              />
            </div>
          </ScrollArea>
        </div>
        <div className="rr-tl-lanes" ref={lanesBoxRef}>
          <div
            className="rr-tl-ruler"
            data-testid="timeline-ruler"
            {...(target ? laneEdit.ruler : {})}
          >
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
          <div
            className="rr-tl-lane-area"
            data-testid="timeline-lanes"
            data-invalid={laneEdit.invalid ? '' : undefined}
            {...(target ? laneEdit.lanes : {})}
          >
            <TimelineCanvas draw={drawLaneCanvas} onSize={onSize} />
            {marquee && (
              <div
                className="rr-tl-marquee"
                data-testid="timeline-marquee"
                style={{
                  left: Math.min(marquee.x0, marquee.x1),
                  top: Math.min(marquee.y0, marquee.y1) - scrollTop,
                  width: Math.abs(marquee.x1 - marquee.x0),
                  height: Math.abs(marquee.y1 - marquee.y0),
                }}
              />
            )}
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
  /** TB7b: the selected row (its track actions), and the press that selects one. */
  selected?: string | null;
  onSelect?: ((id: string) => void) | undefined;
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
        selected={p.selected === r.id}
        onSelect={p.onSelect ? () => p.onSelect!(r.id) : undefined}
        index={i}
        testId={`timeline-row-${r.id}`}
      />,
    );
  }
  return <>{out}</>;
}
