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
 *
 * TB7c: a first toolbar row (`TimelineNav.tsx`) with the timeline Select (panel-model.ts
 * `resolvePanelChoice`: the selected entity's director, else the last one shown, at first the main
 * director; or a file no director uses, edited without Preview), New timeline (new-timeline.ts),
 * the transport on the shown director and the Preview toggle (preview-boot.ts); a press on the
 * ruler away from the end line scrubs the playhead. The root is the timeline commands' focus scope
 * and registers the panel hook (commands-panel.ts) while it edits.
 *
 * AT4 (decision 0036): each entity row and the Scene params row carry a `+` (kit TrackRow end slot)
 * and a row menu ("Add track…") that open their picker (drawn by TimelineEditBar); an empty entity
 * row shows a lane hint; an empty timeline says how to add the first row.
 */
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent,
  type PointerEvent,
  type ReactNode,
} from 'react';
import type { Entity, Scene, SceneRegistry } from '@render-riff/scene';
import { ticksPerFrame, type TimelineAsset } from '@render-riff/timeline';
import {
  Button,
  IconButton,
  Menu,
  Notice,
  pointRect,
  readTimelineTokens,
  rectOf,
  Select,
  ScrollArea,
  TimelineCanvas,
  TimelineModeToggle,
  TimelinePlayhead,
  Tooltip,
  TrackRow,
  type TimelineMode,
} from '../kit';
import { appendConsoleLog, getConsoleLog } from '../console/console-log';
import { editorTimelineEditing } from '../api/editor/timeline';
import type { TimelineTransport } from '../api/timeline-transport';
import { clientTransport } from '../commands/timeline-commands';
import { getEngineClient, useEngineEvent } from '../host/engine-client';
import { playingEditorScene } from '../scene/scene-store';
import type { DeclaredParam } from '../host/protocol';
import { appSceneRegistry } from '../scene/app-registry';
import { useEditorScene } from '../scene/use-editor-scene';
import { useSelection } from '../selection/selection';
import { getTimelineDocs } from './docs-boot';
import {
  panelUnavailable,
  notifyTimelinePanel,
  registerTimelinePanel,
  skippedHint,
  timelinePanelProps,
  type ClipPanelContext,
  type KeyPanelContext,
  type TimelinePanelTransport,
} from './commands-panel';
import { deleteSelectionOps } from './gesture-keys';
import { emptyRowHint, rowAddBlocked } from './edit-tracks';
import { createNewTimeline } from './new-timeline';
import { createPanelTransport, stepTick } from './panel-transport';
import { setTimelinePreview } from './preview-boot';
import { TimelineNav, type NavRecord } from './TimelineNav';
import { getAppRecordEnv, getAppRecordState, syncRecord } from './record-state';
import { recordUnavailable, toggleRecord, useRecordUi } from './record-ui';
import { DURATION_HANDLE_PX } from './use-lane-edit';
import { reloadTimelineDocFromDisk, type TimelineDocBanner, type TimelineDocStatus } from './docs';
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
import { TempoSlot, TimeUnitSlot } from './TimelineTempo';
import { rowAddTestId, TimelineEditBar, type TrackPickerControl } from './TimelineEditBar';
import { TimelineCurves } from './TimelineCurves';
import {
  frameCurves,
  keyRefIds,
  updateCurvesSession,
  visibleCurves,
  toggleCurveHidden,
  type CurveId,
  type CurvesSession,
} from './curve-view';
import {
  curvesWheelAction,
  defaultValueRange,
  enterCurvesSelection,
  goToKeyTick,
  panValueByPx,
  zoomValueAround,
  type ValueRange,
} from './curves-nav';
import { useColours, useDeclaredParams } from './use-declared-params';
import { useLaneEdit } from './use-lane-edit';
import { useMarkerUi } from './marker-ui';
import { KEY_MENU_DELETE, keyMenuAction, keyMenuItems } from './key-menu';
import { keyPointMenuItems, type KeyPoint } from './key-point';
import type { ClipRef } from './gesture-refs';
import { snapTargetFor, timeUnitFor, useTimeUnit } from './time-unit';
import { beatRulerTicks, laneGridLines, snapEditTick } from './view-model-time';
import { dropAudio, leaveAudioDrop, overAudioDrop } from './audio-drop';
import { AUDIO_ROW_ID } from './audio-row';
import { sendAudioMute } from './audio-mute';
import { PinnedRows, usePinnedRows } from './pinned-rows';
import {
  clipBarTip,
  clipEaseToggle,
  clipMenuAction,
  clipMenuItems,
  gapMenuItems,
} from './clip-menu';
import { editorClipClipboard, pickedRowTrack, type LastPick } from './clip-commands';
import { keymapFor } from '../commands/keymap';
import { formatChord, parseChord } from '../commands/chord';
import { findCommand } from '../commands/registry';
import { currentPlatform, getWindowCommands } from '../commands/window-commands';
import { curveDragReadout, curvesRowDim } from './curves-press';
import { useTimelineDoc } from './use-timeline-doc';
import { drawLanes, drawRuler, type LaneMarks } from './lane-draw';
import { collectSnapPoints, releaseHeldScrub, SCRUB_SNAP_HINT, snapScrubTick } from './scrub-snap';
import {
  choiceOfValue,
  followSelection,
  frameLabel,
  panelFileTimeline,
  resolvePanelChoice,
  scrubFrame,
  sourceValue,
  timelineOptions,
  type PanelChoice,
  type PanelDirector,
  panelTimeline,
  secondsTip,
  visibleRowWindow,
  wheelAction,
} from './panel-model';
import { playheadTick, useTimelineDirector, type TimelineDirectorView } from './state';
import { useTimelineFiles } from './use-timeline-files';
import { readKeyValues, type KeyValueNeed, type KeyValues } from './key-values';
import {
  clampViewport,
  createFlattenMemo,
  createRowsMemo,
  createVisibleMemo,
  frameAll,
  rulerTicks,
  scrollByPx,
  tickToX,
  zoomAround,
  ZOOM_STEP,
  type FlatRow,
  type Row,
  type Viewport,
} from './view-model';

const FALLBACK_VIEWPORT: Viewport = { originTick: 0, pxPerTick: 1 };
const SAVE_STATUS_TEXT: Record<TimelineDocStatus, string> = {
  saved: 'Saved',
  unsaved: 'Unsaved',
  saving: 'Saving…',
  failed: 'Save failed (retrying; see the Console)',
};
const READ_ONLY = 'This timeline is read-only here (its document is not loaded for editing)';

/**
 * The panel: the timeline document the toolbar Select shows (TB7c: the selected entity's director,
 * else the last one shown, at first the main director; or a file no director uses), the scene and
 * the output's state.
 */
export function TimelinePanel() {
  const files = useTimelineFiles();
  const view = useEditorScene();
  const scene = view?.scene ?? null;
  const picked = useSelection();
  const entityId = picked.find((x) => x.kind === 'entity')?.id ?? null;
  const selectedIds = useMemo(
    () => picked.filter((x) => x.kind === 'entity').map((x) => x.id),
    [picked],
  );

  // TB7c: which timeline (0029 §7 U2): the selection's director wins when the selection changes
  const [choice, setChoice] = useState<PanelChoice>(null);
  const sceneRef = useRef(scene);
  useEffect(() => {
    sceneRef.current = scene;
  });
  useEffect(() => setChoice((c) => followSelection(sceneRef.current, entityId, c)), [entityId]);
  const source = useMemo(() => resolvePanelChoice(scene, choice), [scene, choice]);
  const director = source.director;
  const docView = useTimelineDoc(source.file);
  const shown = useMemo(
    () =>
      docView && source.file
        ? ({ kind: 'ok', name: source.file, asset: docView.asset } as const)
        : !director && source.file
          ? panelFileTimeline(source.file, files)
          : panelTimeline(director, files, scene !== null),
    [director, docView, files, source.file, scene],
  );
  const dirView = useTimelineDirector(director?.entity ?? '', director?.component ?? '');
  const { params, refresh } = useDeclaredParams(docView !== null);
  const entity = useMemo(
    () => (scene && entityId ? (scene.entities.find((e) => e.id === entityId) ?? null) : null),
    [scene, entityId],
  );
  const name = shown.kind === 'ok' ? shown.name : null;
  // RB2 (0029 D2): + Key reads the current values at the press (Play: the output's live ones)
  const store = view?.store ?? null;
  const readValues = useCallback(
    (need: KeyValueNeed) =>
      readKeyValues(
        {
          playing: () => !!store && playingEditorScene(store),
          declared: () =>
            getEngineClient()
              .request('params.declared', {})
              .then((r) => r.params),
          liveEntities: (ids) =>
            getEngineClient()
              .request('scene.liveEntities', { ids: [...ids] })
              .then((r) => r.entities),
        },
        need,
      ),
    [store],
  );
  const edit = useMemo<TimelineEdit | null>(
    () =>
      docView && name
        ? {
            target: docView.target,
            banner: docView.banner,
            saveStatus: docView.status,
            onReload: () => {
              const docs = getTimelineDocs();
              if (docs) void reloadTimelineDocFromDisk(docs, name);
            },
            params: params?.list ?? null,
            declaredIds: params?.ids ?? null,
            colorIds: params?.colorIds ?? null,
            refreshParams: refresh,
            entity,
            selectedIds,
            outputLinked: () => getAppRecordEnv()?.linked() ?? true,
            registry: appSceneRegistry,
            readValues,
          }
        : null,
    [docView, name, params, refresh, entity, selectedIds, readValues],
  );

  // TB7c: the toolbar Select and New timeline
  const [note, setNote] = useState<string | null>(null);
  const fileNames = useMemo(() => files?.timelines.map((t) => t.name) ?? [], [files]);
  const options = useMemo(() => timelineOptions(scene, fileNames), [scene, fileNames]);
  const [creating, setCreating] = useState(false);
  const onNew = () => {
    setCreating(true);
    setNote(null);
    createNewTimeline({
      docs: getTimelineDocs(),
      editing: editorTimelineEditing,
      store: view?.store ?? null,
      names: fileNames,
      selected: entityId,
      panelDirector: director,
    }).then(
      (r) => {
        setChoice(r.choice);
        setNote(r.note);
        setCreating(false);
      },
      (e: unknown) => {
        const msg = e instanceof Error ? e.message : String(e);
        setNote(msg);
        appendConsoleLog(getConsoleLog(), { level: 'warn', source: 'file', message: msg });
        setCreating(false);
      },
    );
  };
  // TBR4: Record. The state's file / director are checked against what the panel shows after
  // every render (D7: a change of the shown file turns Record off; the press-time check is not
  // enough for the badge and the red playhead)
  const rui = useRecordUi();
  useEffect(() => {
    const env = getAppRecordEnv();
    if (env) syncRecord(getAppRecordState(), env);
  });
  const onRecordToggle = () => {
    const r = toggleRecord();
    setNote(r.refusal);
  };
  const record: NavRecord = {
    on: rui.on,
    active: rui.active,
    suspended: rui.suspended,
    unavailable: recordUnavailable(),
    onToggle: onRecordToggle,
  };
  // the reason Record is suspended / went off by itself wins over the panel's own note
  const navNote = (n: string | null) => (n === null && !rui.note ? null : (rui.note ?? n));
  const value = sourceValue(source);
  const head = (
    <>
      <Select
        size="sm"
        aria-label="Timeline"
        testId="timeline-select"
        options={options}
        value={value}
        placeholder={options.length === 0 ? 'No timelines' : 'Choose a timeline'}
        disabled={options.length === 0}
        onChange={(v) => {
          setNote(null);
          setChoice(choiceOfValue(v));
        }}
      />
      <Button
        data-testid="timeline-new"
        disabled={creating}
        tip={
          view && playingEditorScene(view.store)
            ? 'New timeline file (in Play only the file is made)'
            : 'New timeline: a file, played by a director (one scene undo step)'
        }
        onClick={onNew}
      >
        New
      </Button>
    </>
  );

  if (shown.kind !== 'ok')
    return (
      <TimelineEmpty head={head} note={navNote(note)} message={shown.message} director={director} />
    );
  return (
    <TimelineView
      name={shown.name}
      asset={shown.asset}
      scene={scene}
      director={director}
      dirView={dirView}
      edit={edit}
      nav={{
        head,
        note: navNote(
          director ? note : (note ?? 'No director plays this timeline: edited without Preview'),
        ),
        record,
      }}
    />
  );
}

/**
 * The panel without a timeline to show (`message` says why). RB2 (L6): it still registers the
 * panel hook, so K / Delete / F answer with that reason instead of "no Timeline panel".
 */
export function TimelineEmpty(p: {
  head: ReactNode;
  note: string | null;
  message: string;
  director: PanelDirector | null;
}) {
  const live = useRef(p);
  useEffect(() => {
    live.current = p;
  });
  useEffect(() => {
    const none = () => panelUnavailable(`No timeline shown: ${live.current.message}`);
    return registerTimelinePanel({
      timeline: () => null,
      director: () => {
        const d = live.current.director;
        return d ? { entity: d.entity, component: d.component } : undefined;
      },
      addKey: none,
      deleteSelection: none,
      frameAll: none,
    });
  }, []);
  return (
    <div
      className="rr-timeline bg-vj-panel"
      data-testid="timeline-panel"
      data-state="empty"
      tabIndex={0}
      {...timelinePanelProps()}
    >
      <div className="rr-tl-toolbar" data-testid="timeline-nav">
        {p.head}
        {p.note && (
          <span className="rr-truncate rr-tl-info" role="status" data-testid="timeline-note">
            {p.note}
          </span>
        )}
      </div>
      <div className="rr-timeline-empty flex min-h-0 flex-1 text-xs text-vj-panel-fg-muted">
        <span className="rr-truncate" data-testid="timeline-empty">
          {p.message}
        </span>
      </div>
    </div>
  );
}

/** TB7b: what the panel edits with (absent: read-only, e.g. the design reference). */
export type TimelineEdit = {
  target: EditTarget;
  /** The file on disk cannot be read (the next edit overwrites it). */
  banner: TimelineDocBanner | null;
  /** RB2 (review M5): the file's save state, shown in the toolbar unless saved. */
  saveStatus?: TimelineDocStatus | null;
  onReload: () => void;
  /** The params the output declares (null: not known yet). */
  params: readonly DeclaredParam[] | null;
  declaredIds: ReadonlySet<string> | null;
  /** Declared params that are colours (channel letters r / g / b / a). */
  colorIds?: ReadonlySet<string> | null;
  refreshParams: () => void;
  /** The entity selected in the scene (+ Track / Rebind). */
  entity: Entity | null;
  /** AT4: the Hierarchy selection (entity ids; listed first in the `+ Track` picker). */
  selectedIds?: readonly string[];
  /** AT4: an output window is linked (read when a picker opens). */
  outputLinked?: () => boolean;
  registry: SceneRegistry;
  /** RB2 (0029 D2): the values a new key takes, read at the press (absent: the scene's, at once). */
  readValues?: ((need: KeyValueNeed) => Promise<KeyValues>) | undefined;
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
  /**
   * TB7c: the first toolbar row (timeline Select / New from the panel, transport, frame readout,
   * Preview); absent: none (the design reference). The transport acts on `director`.
   */
  nav?: { head: ReactNode; note: string | null; record?: NavRecord } | null;
  /** The `timeline.*` transport (tests pass a fake; default the page's engine client). */
  transport?: () => TimelineTransport;
};

const pageTransport = (): TimelineTransport => clientTransport(getEngineClient());

/**
 * The panel's content for one timeline (also drawn by the design reference page with fixtures).
 * RB2: keyed by the file and the director, so a timeline switch starts afresh (selection, row,
 * problem text, scrub, local playhead, fit) instead of carrying the previous file's view state.
 */
export function TimelineView(props: TimelineViewProps) {
  const d = props.director;
  return (
    <TimelineViewBody key={`${props.name}|${d ? `${d.entity}/${d.component}` : ''}`} {...props} />
  );
}

function TimelineViewBody({
  name,
  asset,
  scene,
  director,
  dirView,
  edit = null,
  nav = null,
  transport = pageTransport,
}: TimelineViewProps) {
  const rowsMemo = useRef(createRowsMemo()).current;
  const flattenMemo = useRef(createFlattenMemo()).current;
  const visibleMemo = useRef(createVisibleMemo()).current;
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(() => new Set());
  const colours = useColours(edit?.colorIds ?? null, asset, scene, director?.data);
  const roots = useMemo(
    () =>
      rowsMemo({
        asset,
        scene,
        director: director?.data as never,
        declaredParams: edit?.declaredIds ?? null,
        colorParams: colours,
      }),
    [asset, scene, director, rowsMemo, edit?.declaredIds, colours],
  );
  const rows = useMemo(() => flattenMemo(roots, collapsed), [roots, collapsed, flattenMemo]);

  const tpf = ticksPerFrame(asset.tickResolution, asset.displayRate) ?? 1;
  // CA6 (0037 §4.3): the Frames | Beats unit; Beats applies only with a tempo
  useTimeUnit();
  const tempo = asset.tempo;
  const beatsOn = timeUnitFor(asset) === 'beats';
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

  // the row height is a token: read it where the panel is (RC1, L4: on mount, on every lane
  // resize and lazily at a press, so a stylesheet applied after the last render still reads; a
  // mount-only read left rowH 0 and every Dope lane press ignored, CE7)
  const [rowH, setRowH] = useState(0);
  const readRowH = useCallback(() => {
    const h = bodyRef.current ? readTimelineTokens(bodyRef.current).rowH : 0;
    if (h > 0) setRowH(h);
    return h;
  }, []);
  useLayoutEffect(() => void readRowH(), [readRowH]);
  const onSize = useCallback(
    (w: number, h: number) => {
      readRowH();
      setLanes((l) => (l.w === w && l.h === h ? l : { w, h }));
    },
    [readRowH],
  );
  // CE5a (0033 D1): the Dope / Curves mode and the value axis are panel session state
  const [mode, setMode] = useState<TimelineMode>('dope');
  const modeRef = useRef<TimelineMode>(mode);
  modeRef.current = mode;
  const [valueRange, setValueRange] = useState<ValueRange>(() => defaultValueRange(0));
  const laneAreaRef = useRef<HTMLDivElement>(null);

  // RB2 (L9): every zoom / sideways scroll keeps part of the timeline in view (clampViewport)
  const bounds = useRef({ duration: asset.duration, w: lanes.w });
  useEffect(() => {
    bounds.current = { duration: asset.duration, w: lanes.w };
  });
  const setView = useCallback(
    (f: (v: Viewport) => Viewport) =>
      setViewport((v) => clampViewport(f(v), bounds.current.duration, bounds.current.w)),
    [],
  );
  const zoomBy = (factor: number) => setView((v) => zoomAround(v, factor, lanes.w / 2, tpf));

  // wheel: Mod = zoom around the pointer, Shift / horizontal = scroll sideways, else vertical list
  useEffect(() => {
    const el = bodyRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      const box = lanesBoxRef.current;
      const overLanes = !!box && box.contains(e.target as Node);
      const area = laneAreaRef.current;
      if (modeRef.current === 'curves' && box && area && area.contains(e.target as Node)) {
        // Curves (0033 D9): wheel = value scroll, Alt = value zoom, Mod / pinch = time zoom
        e.preventDefault();
        const r = area.getBoundingClientRect();
        const a = curvesWheelAction(e);
        if (a.kind === 'zoom-time')
          setView((v) => zoomAround(v, a.factor, e.clientX - r.left, tpf));
        else if (a.kind === 'zoom-value')
          setValueRange((v) => zoomValueAround(v, a.factor, e.clientY - r.top));
        else {
          if (a.dx !== 0) setView((v) => scrollByPx(v, a.dx));
          if (a.dy !== 0) setValueRange((v) => panValueByPx(v, a.dy));
        }
        return;
      }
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
        setView((v) => zoomAround(v, a.factor, x, tpf));
      } else {
        setView((v) => scrollByPx(v, a.dx));
      }
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [asset, tpf, setView]);

  // ---- TB7b editing ----------------------------------------------------------------------------
  const target = edit?.target ?? null;
  const [selection, setSelection] = useState<PanelSelection>(EMPTY_SELECTION);
  const [rowSel, setRowSelRaw] = useState<string | null>(null);
  // FX2 (S2): the most recent pick (row or clip) is the target of add / paste
  const lastPick = useRef<LastPick>('row');
  const setRowSel = useCallback((id: string | null) => {
    lastPick.current = 'row';
    setRowSelRaw(id);
  }, []);
  const [problem, setProblem] = useState<string | null>(null);
  /** A refused edit: shown in the panel and written to the Console. */
  const report = useCallback((p: string | null, log = true) => {
    setProblem(p);
    if (p && log)
      appendConsoleLog(getConsoleLog(), {
        level: 'warn',
        source: 'file',
        message: `timeline ${p}`,
      });
  }, []);
  /** RB2: a hint (nothing to act on, e.g. no row selected): shown in the panel only. */
  const hint = useCallback((h: string) => setProblem(h), []);
  // AR2: one thing looks selected: picking a key / clip / marker drops the Audio row's selection
  // (the reverse of AR1: selecting the Audio row empties the key / clip selection)
  useEffect(() => {
    // set only when it changes: a no-op setState still renders the panel once more per drag move
    if (rowSel !== AUDIO_ROW_ID) return;
    if (selection.keys.length === 0 && selection.clips.length === 0) return;
    setRowSelRaw(null);
  }, [selection, rowSel]);
  // a key stays selected while its tick still exists (undo / apply / takeover, 0029 §7)
  // CE5b: set only when something was pruned (an updater that returns the same state still
  // renders the panel once more after every document change, e.g. per drag move)
  const selectionRef = useRef(selection);
  selectionRef.current = selection;
  useEffect(() => {
    const s = selectionRef.current;
    const next = pruneSelection(asset, s);
    if (next !== s) setSelection(next);
  }, [asset]);
  // CE5a / CE5b: the Curves session (shown set, sticky) and the view a Curves press edits in
  const [session, setSession] = useState<CurvesSession | null>(null);
  const curvesScale = useMemo(() => ({ ...viewport, ...valueRange }), [viewport, valueRange]);
  const visible = useMemo(() => (session ? visibleCurves(session) : []), [session]);
  const curvesLive = useMemo(
    () => (mode === 'curves' && session ? { scale: curvesScale, visible } : null),
    [mode, session, curvesScale, visible],
  );
  const laneEdit = useLaneEdit(
    target,
    { rows, viewport, rowH, readRowH, scrollTop, asset, selection, curves: curvesLive },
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
  const rowById = useCallback(
    (id: string) => rows.find((r) => r.row.id === id)?.row ?? null,
    [rows],
  );
  // AT4 (0036 §3): a row's `+` selects the row and opens its picker next to the `+`
  const openRowPicker = (row: Row, el: Element) => {
    setRowSel(row.id);
    pickerRef.current?.openRow(row, rectOf(el), true);
  };
  const [rowMenu, setRowMenu] = useState<{ row: Row; x: number; y: number } | null>(null);
  // ---- CE5a: the Curves view (0033): shown set (sticky), framing, previous / next key ---------------
  const framed = useRef(false);
  const selectedKeyIds = useMemo(() => keyRefIds(selection.keys), [selection.keys]);
  const readout = useMemo(
    () =>
      mode === 'curves' && laneEdit.curveDrag
        ? curveDragReadout(asset, laneEdit.curveDrag, curvesScale, tpf)
        : null,
    [mode, laneEdit.curveDrag, asset, curvesScale, tpf],
  );
  // D6: rows with nothing drawn in Curves are dimmed with the reason (per shown row)
  const dimOf = useMemo(() => {
    if (mode !== 'curves') return undefined;
    const memo = new Map<string, boolean>();
    return (row: FlatRow['row']) => curvesRowDim(asset, row, memo);
  }, [mode, asset]);
  // a pick change recomputes the set while Curves is shown (hidden ids that are still shown stay)
  // (CE5b: set only on a change, as the selection pruning above: no extra render per drag move)
  const sessionRef = useRef(session);
  sessionRef.current = session;
  useEffect(() => {
    if (mode !== 'curves') return;
    const prev = sessionRef.current;
    const next = updateCurvesSession(
      prev,
      { asset, pickedRow: selectedRow, selection: selection.keys },
      false,
    );
    if (next !== prev) setSession(next);
  }, [mode, asset, selectedRow, selection.keys]);
  /** Frame the shown curves (the selected keys when given); `valueOnly` keeps the time viewport. */
  const frameShown = useCallback(
    (s: CurvesSession, keys: readonly KeyRef[] = [], valueOnly = false) => {
      const scale =
        lanes.w > 0 && lanes.h > 0
          ? frameCurves({
              asset,
              curves: visibleCurves(s),
              ...(keys.length > 0 ? { keys } : {}),
              widthPx: lanes.w,
              heightPx: lanes.h,
            })
          : null;
      if (!scale) return false;
      if (!valueOnly)
        setViewport(
          clampViewport(
            { originTick: scale.originTick, pxPerTick: scale.pxPerTick },
            asset.duration,
            lanes.w,
          ),
        );
      setValueRange({ valueTop: scale.valueTop, pxPerValue: scale.pxPerValue });
      return true;
    },
    [asset, lanes.w, lanes.h],
  );
  // RC1 (review M1): a view switch (the toggle, `C`, the API's timeline.toggleCurves) during a
  // press cancels it as Escape does (start document, transaction closed): the other view's
  // handlers must not finish a press they did not start
  const enterCurves = () => {
    laneEdit.cancel();
    setSelection(enterCurvesSelection);
    const next = updateCurvesSession(
      session,
      { asset, pickedRow: selectedRow, selection: selection.keys },
      true,
    );
    setSession(next);
    if (!framed.current && lanes.w > 0 && lanes.h > 0) {
      framed.current = true;
      // RC1 (0033 §5-1): the toggle keeps the time zoom, so the first entry frames the values only
      if (!frameShown(next, [], true)) setValueRange(defaultValueRange(lanes.h));
    }
    modeRef.current = 'curves';
    setMode('curves');
  };
  const leaveCurves = () => {
    laneEdit.cancel();
    modeRef.current = 'dope';
    setMode('dope');
  };
  const onMode = (m: TimelineMode) => (m === 'curves' ? enterCurves() : leaveCurves());

  // ---- TB7c: the playhead: the director's (pushed + interpolated), held by a scrub until the
  // output answers; a file no director uses has a local one ---------------------------------------
  const live = useRef({ dirView, asset, tpf });
  live.current = { dirView, asset, tpf };
  /** While scrubbing (`active`) and after it until an event newer than `releasedAt` arrives. */
  const scrub = useRef<{ tick: number; active: boolean; releasedAt: number } | null>(null);
  const [localTick, setLocalTick] = useState(0);
  const localRef = useRef(0);
  localRef.current = localTick;
  const playheadNow = useCallback(() => {
    const { dirView: v } = live.current;
    const s = scrub.current;
    if (s && (s.active || !v || v.at < s.releasedAt)) return s.tick;
    if (v) return playheadTick(v, Date.now());
    return director ? 0 : localRef.current;
  }, [director]);
  const placeRef = useRef<() => void>(() => {});
  // UX1: the curves a previous / next key press looks at (the picked row; none: every number curve)
  const keyScope = useMemo<CurveId[] | null>(
    () =>
      selectedRow
        ? [
            ...new Map(
              selectedRow.keys
                .filter((k) => k.kind === 'key')
                .map((k) => [`${k.trackId}/${k.curve}`, { trackId: k.trackId, curve: k.curve }]),
            ).values(),
          ]
        : null,
    [selectedRow],
  );
  const keyScopeRef = useRef({ asset, ids: keyScope, tpf });
  keyScopeRef.current = { asset, ids: keyScope, tpf };
  // where a previous / next key exists from the playhead; the playhead loop re-renders on a change
  const keyAvailAt = (tick: number) => {
    const k = keyScopeRef.current;
    return {
      prev: goToKeyTick(k.asset, k.ids, tick, -1, k.tpf) !== null,
      next: goToKeyTick(k.asset, k.ids, tick, 1, k.tpf) !== null,
    };
  };
  const [, bumpKeyAvail] = useState(0);
  const keyAvailRef = useRef({ prev: false, next: false });
  keyAvailRef.current = keyAvailAt(playheadNow());
  const readoutRef = useRef<HTMLSpanElement>(null);
  const directorParam = useMemo(
    () => (director ? { entity: director.entity, component: director.component } : null),
    [director],
  );
  const panelTransport = useMemo(
    () => (directorParam ? createPanelTransport(transport, directorParam, report) : null),
    [transport, directorParam, report],
  );
  // CA5 (0037 §2.2): rows pinned above the track list (the Audio row)
  const pinned = usePinnedRows({
    asset,
    target,
    tpf,
    viewport,
    report,
    numberEdit,
    audio: dirView?.director.audio,
    canMute: directorParam !== null,
    onMute: (muted) => directorParam && sendAudioMute(muted, directorParam),
    selected: rowSel === AUDIO_ROW_ID,
    // AR1: the marker section outranks a pinned row's in the Detail bar, so selecting the Audio
    // row also drops the key / clip / marker selection (as a drag on another row does)
    onSelect: () => {
      setSelection(EMPTY_SELECTION);
      setRowSel(AUDIO_ROW_ID);
    },
    focusPanel: () => focusPanel(),
  });
  const pinnedDetail = pinned.find((r) => r.detail)?.detail ?? null;
  // CA5 (0037 §2.2, D6): an audio file dragged from the Project panel becomes the timeline's audio
  const audioDropProps = {
    onDragEnter: (e: DragEvent<HTMLDivElement>) => void overAudioDrop(e, asset),
    onDragOver: (e: DragEvent<HTMLDivElement>) => void overAudioDrop(e, asset),
    onDragLeave: leaveAudioDrop,
    onDrop: (e: DragEvent<HTMLDivElement>) => {
      if (!target) return;
      const r = dropAudio(e, asset, target);
      if (!r) return;
      report(r.problem);
      if (!r.problem && r.file) setRowSel(AUDIO_ROW_ID);
    },
  };
  /** Move the playhead to `tick` now (held until the output answers) and seek the director. */
  const moveTo = useCallback(
    (tick: number, seek: boolean) => {
      if (!director) setLocalTick(tick);
      scrub.current = { tick, active: scrub.current?.active ?? false, releasedAt: Date.now() };
      placeRef.current();
      if (seek) panelTransport?.seek(tick);
    },
    [director, panelTransport],
  );
  const step = useCallback(
    (delta: number) => moveTo(stepTick(playheadNow(), delta, tpf, asset.duration), true),
    [moveTo, playheadNow, tpf, asset.duration],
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

  // CA7 (0037 §5): markers (names, tooltip, double-click, popover, the handle's `markers`)
  const scriptsState = useEngineEvent('scripts.state');
  const markerUi = useMarkerUi({
    asset,
    roots,
    rows,
    scene,
    schemas: scriptsState?.components,
    registry: edit?.registry ?? null,
    target,
    tpf,
    viewport,
    scrollTop,
    rowH,
    selection,
    setSelection,
    selectedRow,
    playheadNow,
    playing: () => dirView?.director.playing ?? false,
    hint,
    report,
    laneAreaRef,
    focusPanel: () => focusPanel(),
  });
  const drawLaneCanvas = useCallback(
    (ctx: CanvasRenderingContext2D, w: number, h: number, t: Parameters<typeof drawLanes>[3]) => {
      drawLanes(ctx, w, h, t, {
        rows,
        viewport,
        scrollTop,
        duration: asset.duration,
        memo: visibleMemo,
        ...(marks ? { marks } : {}),
        ...(tempo ? { grid: laneGridLines(viewport, w, tempo, asset.tickResolution) } : {}),
        markers: markerUi.info,
      });
    },
    [asset, tempo, rows, viewport, scrollTop, visibleMemo, marks, markerUi.info],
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
        beatsOn && tempo ? { tempo, tickResolution: asset.tickResolution } : undefined,
      );
    },
    [asset, viewport, tpf, target, beatsOn, tempo],
  );

  // the playhead: a ref-driven line (and the frame readout); advances per animation frame only
  // while the clock runs
  const viewportRef = useRef(viewport);
  viewportRef.current = viewport;
  useEffect(() => {
    const el = playheadRef.current;
    if (!el) return;
    const place = () => {
      const tick = playheadNow();
      const shown = !!dirView || !director || scrub.current !== null;
      const x = tickToX(viewportRef.current, tick);
      el.style.visibility = shown && x >= 0 && x <= lanes.w ? 'visible' : 'hidden';
      el.style.transform = `translateX(${x}px)`;
      const r = readoutRef.current;
      if (r) r.textContent = frameLabel(tick / tpf);
      // UX1: the previous / next key buttons are enabled where such a key exists
      const a = keyAvailAt(tick);
      if (a.prev !== keyAvailRef.current.prev || a.next !== keyAvailRef.current.next)
        bumpKeyAvail((n) => n + 1);
    };
    placeRef.current = place;
    place();
    if (!dirView?.director.playing) return;
    let raf = requestAnimationFrame(function stepFrame() {
      place();
      raf = requestAnimationFrame(stepFrame);
    });
    return () => cancelAnimationFrame(raf);
  }, [dirView, director, viewport, lanes.w, playheadNow, tpf]);

  // TB7c: playhead scrub on the ruler (not at the duration's end line, which TB7b drags): the
  // local playhead rules until pointerup; at most one seek per animation frame, not waiting for
  // answers (0029 §5)
  const scrubRaf = useRef(0);
  const scrubSent = useRef<number | null>(null);
  useEffect(() => () => cancelAnimationFrame(scrubRaf.current), []);
  const scrubAt = (e: PointerEvent<HTMLElement>) => {
    const x = e.clientX - e.currentTarget.getBoundingClientRect().left;
    let { tick } = scrubFrame(x, viewportRef.current, tpf, asset.duration);
    // UX7: Shift snaps to the nearest key / clip edge / end within a pixel radius (read per move)
    let snapped = false;
    if (e.shiftKey) {
      const v = viewportRef.current;
      const s = snapScrubTick(
        v.originTick + x / v.pxPerTick,
        collectSnapPoints({
          rows,
          duration: asset.duration,
          curves: mode === 'curves' ? new Set(visible.map((c) => c.id)) : null,
          ...(tempo
            ? {
                tempo: {
                  tempo,
                  tickResolution: asset.tickResolution,
                  start: v.originTick,
                  end: v.originTick + lanes.w / v.pxPerTick,
                  pxPerTick: v.pxPerTick,
                },
              }
            : {}),
          extra: asset.tracks.flatMap((t) =>
            t.kind === 'event' ? t.markers.map((m) => m.tick) : [],
          ),
        }),
        v.pxPerTick,
      );
      if (s.snapped) {
        // a snap point keeps its tick (0037 D12): a beat or marker is not re-rounded to a frame
        tick = Math.max(0, Math.min(asset.duration, s.tick));
        snapped = true;
      }
    }
    setSnapMark(snapped);
    scrub.current = { tick, active: true, releasedAt: Date.now() };
    if (!director) setLocalTick(tick);
    placeRef.current();
    sendScrub();
  };
  // CA4 (0037 §3.8, M2): each step is a scrub seek (the output holds the director: silent, no
  // events); the step after the release carries scrub false (the output resumes its state)
  const scrubHeld = useRef(false);
  // F5: unmount or another timeline / director mid-drag cancels the pending frame that carries the
  // release: send it now (to the transport the scrub went through)
  useEffect(
    () => () => {
      if (releaseHeldScrub(scrubHeld.current, scrubSent.current, panelTransport?.seek))
        scrubHeld.current = false;
    },
    [panelTransport],
  );
  const sendScrub = () => {
    if (!scrubRaf.current)
      scrubRaf.current = requestAnimationFrame(() => {
        scrubRaf.current = 0;
        const t = scrub.current?.tick;
        const active = scrub.current?.active === true;
        if (t === undefined || (t === scrubSent.current && (active || !scrubHeld.current))) return;
        scrubSent.current = t;
        scrubHeld.current = active;
        panelTransport?.seek(t, active);
      });
  };
  const scrubbing = () => scrub.current?.active === true;
  /** UX7: the playhead head highlights while the scrub is snapped (a data attribute: no layout). */
  const setSnapMark = (on: boolean) => {
    const el = playheadRef.current;
    if (!el) return;
    if (on) el.setAttribute('data-snap', '');
    else el.removeAttribute('data-snap');
  };
  // RB2 (L2): Escape during a scrub puts the playhead back where the press found it
  const scrubEsc = useRef<((e: KeyboardEvent) => void) | null>(null);
  const endScrubEsc = () => {
    if (scrubEsc.current) window.removeEventListener('keydown', scrubEsc.current, true);
    scrubEsc.current = null;
  };
  useEffect(() => endScrubEsc, []);
  const startScrubEsc = (el: HTMLElement, pointerId: number) => {
    endScrubEsc();
    const from = playheadNow();
    const onKey = (k: KeyboardEvent) => {
      if (k.key !== 'Escape' || !scrubbing()) return;
      k.preventDefault();
      k.stopPropagation();
      endScrubEsc();
      scrub.current = { tick: from, active: false, releasedAt: Date.now() };
      setSnapMark(false);
      scrubSent.current = from;
      scrubHeld.current = false; // the one-shot seek below releases the output's hold
      moveTo(from, true);
      el.releasePointerCapture?.(pointerId);
    };
    scrubEsc.current = onKey;
    window.addEventListener('keydown', onKey, true);
  };
  const rulerEdit = target ? laneEdit.ruler : null;
  const rulerProps = {
    onPointerDown: (e: PointerEvent<HTMLElement>) => {
      if (e.button !== 0) return;
      const x = e.clientX - e.currentTarget.getBoundingClientRect().left;
      if (rulerEdit && Math.abs(x - tickToX(viewport, asset.duration)) <= DURATION_HANDLE_PX)
        return rulerEdit.onPointerDown(e);
      e.currentTarget.setPointerCapture?.(e.pointerId);
      startScrubEsc(e.currentTarget, e.pointerId);
      scrubSent.current = null;
      scrubAt(e);
    },
    onPointerMove: (e: PointerEvent<HTMLElement>) => {
      if (scrubbing()) scrubAt(e);
      else rulerEdit?.onPointerMove(e);
    },
    onPointerUp: (e: PointerEvent<HTMLElement>) => {
      endScrubEsc();
      if (scrubbing()) {
        scrubAt(e);
        setSnapMark(false);
        scrub.current = { ...scrub.current!, active: false, releasedAt: Date.now() };
      } else rulerEdit?.onPointerUp(e);
    },
    onPointerCancel: (e: PointerEvent<HTMLElement>) => {
      endScrubEsc();
      setSnapMark(false);
      if (scrubbing()) {
        scrub.current = { ...scrub.current!, active: false };
        sendScrub(); // CA4: the output resumes
      } else rulerEdit?.onPointerCancel(e);
    },
    onLostPointerCapture: (e: PointerEvent<HTMLElement>) => {
      endScrubEsc();
      setSnapMark(false);
      if (scrubbing()) {
        scrub.current = { ...scrub.current!, active: false };
        sendScrub(); // CA4: the output resumes
      } else rulerEdit?.onLostPointerCapture(e);
    },
  };

  // TB7c: the commands that need the panel (TB5 commands-panel.ts) while it edits a timeline
  const actions = useRef({
    addKey: (): unknown => null,
    deleteSelection: (): unknown => null,
    addTrack: (): unknown => null,
    addTrackToRow: (): unknown => null,
  });
  const addKeyRef = useRef<(() => unknown) | null>(null);
  const pickerRef = useRef<TrackPickerControl | null>(null);
  actions.current = {
    addKey: () => {
      if (!target) return panelUnavailable(READ_ONLY);
      if (!addKeyRef.current)
        // 0036 §6: an empty entity row / the Scene params row has nothing to key
        return hint(selectedRow ? 'Select a property row to key' : 'Select a track row to key');
      return addKeyRef.current();
    },
    addTrack: () => {
      if (!target || !pickerRef.current) return panelUnavailable(READ_ONLY);
      pickerRef.current.openToolbar();
    },
    addTrackToRow: () => {
      if (!target || !pickerRef.current) return panelUnavailable(READ_ONLY);
      const why = selectedRow ? rowAddBlocked(selectedRow) : 'Select an entity row';
      if (why !== null) return hint(why);
      pickerRef.current.openRow(selectedRow!, null);
    },
    deleteSelection: () => {
      if (!target) return panelUnavailable(READ_ONLY);
      const ops = deleteSelectionOps(asset, selection);
      if (ops.length === 0) return hint('Nothing selected to delete');
      const p = target.apply(ops, 'Delete');
      report(p);
      if (!p) setSelection(EMPTY_SELECTION);
    },
  };
  const nameRef = useRef(name);
  nameRef.current = name;
  const directorRef = useRef(directorParam);
  directorRef.current = directorParam;
  // RK1: the shown file / director are refs (read by the panel handle): tell the Inspector's markers
  useEffect(() => {
    notifyTimelinePanel();
  }, [name, directorParam?.entity, directorParam?.component]);
  // TB7d: the toolbar's transport, for the keys (the latest closures)
  const transportRef = useRef<TimelinePanelTransport>({
    step: () => {},
    goToStart: () => {},
    goToEnd: () => {},
    playPause: () => {},
  });
  transportRef.current = {
    step,
    goToStart: () => moveTo(0, true),
    goToEnd: () => moveTo(asset.duration, true),
    playPause: () => panelTransport?.play(!(dirView?.director.playing ?? false)),
  };
  const frameAllRef = useRef(() => {});
  frameAllRef.current = () => setViewport(frameAll(asset.duration, lanes.w, tpf));
  // CE5a: the Curves members of the panel handle (CE6, commands-panel.ts)
  const curvesActions = useRef({
    toggle: (): unknown => null,
    frameSelection: (): unknown => null,
    frameAll: (): unknown => null,
    goToKey: ((): unknown => null) as (delta: number) => unknown,
    selectedKeys: (): readonly KeyRef[] => [],
  });
  curvesActions.current = {
    toggle: () => onMode(modeRef.current === 'curves' ? 'dope' : 'curves'),
    frameSelection: () => {
      if (session) frameShown(session, selection.keys);
    },
    frameAll: () => {
      if (session) frameShown(session);
    },
    goToKey: (delta) => {
      const ids = keyScope;
      const t = goToKeyTick(asset, ids, playheadNow(), delta, tpf);
      if (t === null) {
        hint(delta < 0 ? 'No previous key' : 'No next key');
        return { moved: false };
      }
      moveTo(t, true);
      return { moved: true, tick: t };
    },
    selectedKeys: () => selection.keys,
  };
  useEffect(() => {
    if (selection.clips.length > 0) lastPick.current = 'clip';
  }, [selection.clips]);
  // CL2: the clip commands' view of the panel (clip-commands.ts)
  const clipCtx = useRef<ClipPanelContext>(null as never);
  clipCtx.current = {
    selectedClips: () => selection.clips,
    trackId: () =>
      pickedRowTrack(selectedRow?.trackId ?? null, selection.clips.length > 0, lastPick.current),
    playhead: playheadNow,
    editable: () => target !== null,
    hint,
    select: (ref) => setSelection({ keys: [], clips: [ref] }),
  };
  // KC2: the key copy / paste / duplicate commands' view of the panel (commands-keyclip.ts)
  const keyCtx = useRef<KeyPanelContext>(null as never);
  keyCtx.current = {
    selected: () => selection.keys,
    trackId: () => clipCtx.current.trackId() ?? selection.clips[0]?.trackId ?? null,
    playhead: playheadNow,
    editable: () => target !== null,
    hint,
    select: (refs) => setSelection({ keys: [...refs], clips: [] }),
  };
  // CE5c (0033 D11): the key menu (right-click on a key, `T`); its items are the CE6 commands
  const [keyMenu, setKeyMenu] = useState<{ x: number; y: number } | null>(null);
  const lastPointer = useRef<{ x: number; y: number } | null>(null);
  const menuActions = useRef({ open: () => {} });
  menuActions.current = {
    open: () => {
      if (!target || selection.keys.length === 0) return;
      const a = laneAreaRef.current?.getBoundingClientRect();
      setKeyMenu(lastPointer.current ?? { x: (a?.left ?? 0) + 24, y: (a?.top ?? 0) + 24 });
    },
  };
  const focusPanel = () =>
    laneAreaRef.current
      ?.closest<HTMLElement>('[data-timeline-panel]')
      ?.focus({ preventScroll: true });
  const runCommandById = (command: string, args?: Record<string, unknown>) => {
    const cmd = findCommand(getWindowCommands(), command);
    if (!cmd) return report(`${command} is not available`);
    try {
      void Promise.resolve(cmd.run(args))
        .then((answer) => {
          const h = skippedHint(answer);
          if (h) hint(h);
        })
        .catch((e: unknown) => report(e instanceof Error ? e.message : String(e)));
    } catch (e) {
      report(e instanceof Error ? e.message : String(e));
    }
  };
  // UX3: "Add key here" (right-click on a channel row's lane, on empty Curves space or a curve)
  const [keyPointMenu, setKeyPointMenu] = useState<{
    x: number;
    y: number;
    point: KeyPoint;
  } | null>(null);
  const runKeyMenu = (id: string) => {
    const action = keyMenuAction(id);
    setKeyMenu(null);
    focusPanel();
    if (id === KEY_MENU_DELETE) return runCommandById('timeline.deleteSelection');
    if (action) runCommandById(action.command, action.args);
  };
  // CL3 (0035 §4): the clip menu (right-click on a clip bar), the gap menu (right-click in a gap of
  // a clip track; double-click adds a clip there), and the clip bar's hover tooltip
  type ClipMenuState =
    | { x: number; y: number; kind: 'clip'; ref: ClipRef; tick: number; keyPoint: KeyPoint | null }
    | { x: number; y: number; kind: 'gap'; trackId: string; tick: number };
  const [clipMenu, setClipMenu] = useState<ClipMenuState | null>(null);
  const [clipHover, setClipHover] = useState<{
    key: string;
    left: number;
    top: number;
    width: number;
    height: number;
  } | null>(null);
  // set only on a change: an updater that returns the same state still renders the panel (a drag
  // would render it per move)
  const clipHoverRef = useRef<typeof clipHover>(null);
  const hoverClip = (next: typeof clipHover) => {
    if (clipHoverRef.current?.key === next?.key) return;
    clipHoverRef.current = next;
    setClipHover(next);
  };
  const shortcutOf = (command: string): string => {
    const e = keymapFor('editor').find((k) => k.command === command);
    return e ? formatChord(parseChord(e.key), currentPlatform()) : '';
  };
  const clipMenuEntries = (m: ClipMenuState) =>
    m.kind === 'clip'
      ? clipMenuItems(asset, tpf, m.ref, m.tick, shortcutOf, m.keyPoint !== null)
      : gapMenuItems(asset, tpf, m.trackId, m.tick, editorClipClipboard.get(), shortcutOf);
  const runClipMenu = (id: string) => {
    const m = clipMenu;
    setClipMenu(null);
    focusPanel();
    if (!m) return;
    if (m.kind === 'clip' && id === 'addKey') return m.keyPoint && laneEdit.addKeyPoint(m.keyPoint);
    if (m.kind === 'clip' && (id === 'easeIn' || id === 'easeOut')) {
      const r = clipEaseToggle(asset, tpf, m.ref, id === 'easeIn' ? 'in' : 'out');
      if (!r) return;
      if (!r.ok) return report(r.message);
      return report(target?.apply(r.ops, r.label) ?? null);
    }
    const action = clipMenuAction(
      id,
      m.kind === 'clip' ? { clip: m.ref } : { trackId: m.trackId, tick: m.tick },
    );
    if (action) runCommandById(action.command, action.args);
  };
  const markerCtx = markerUi.ctx;
  // RB2 (L6): registered read-only too (K / Delete answer why; F and the transport work)
  useEffect(
    () =>
      registerTimelinePanel({
        timeline: () => nameRef.current,
        director: () => directorRef.current ?? undefined,
        addKey: () => actions.current.addKey(),
        deleteSelection: () => actions.current.deleteSelection(),
        addTrack: () => actions.current.addTrack(),
        addTrackToRow: () => actions.current.addTrackToRow(),
        frameAll: () => frameAllRef.current(),
        curvesShown: () => modeRef.current === 'curves',
        toggleCurves: () => curvesActions.current.toggle(),
        frameSelection: () => curvesActions.current.frameSelection(),
        frameAllCurves: () => curvesActions.current.frameAll(),
        selectedKeys: () => curvesActions.current.selectedKeys(),
        goToKey: (d) => curvesActions.current.goToKey(d),
        tangentMenu: () => menuActions.current.open(),
        clips: {
          selectedClips: () => clipCtx.current.selectedClips(),
          trackId: () => clipCtx.current.trackId(),
          playhead: () => clipCtx.current.playhead(),
          editable: () => clipCtx.current.editable(),
          hint: (m) => clipCtx.current.hint(m),
          select: (r) => clipCtx.current.select(r),
        },
        keys: {
          selected: () => keyCtx.current.selected(),
          trackId: () => keyCtx.current.trackId(),
          playhead: () => keyCtx.current.playhead(),
          editable: () => keyCtx.current.editable(),
          hint: (m) => keyCtx.current.hint(m),
          select: (r) => keyCtx.current.select(r),
        },
        markers: markerCtx,
        transport: {
          step: (d) => transportRef.current.step(d),
          goToStart: () => transportRef.current.goToStart(),
          goToEnd: () => transportRef.current.goToEnd(),
          playPause: () => transportRef.current.playPause(),
        },
      }),
    [markerCtx],
  );

  const labels = useMemo(
    () =>
      beatsOn && tempo
        ? beatRulerTicks(viewport, lanes.w, tempo, asset.tickResolution)
            .filter((k) => k.label !== null)
            .map((k) => ({ tick: k.tick, x: k.x, key: `b${k.tick}`, text: k.label! }))
        : rulerTicks(viewport, lanes.w, tpf, asset.displayRate)
            .filter((k) => k.major)
            .map((k) => ({ tick: k.tick, x: k.x, key: `f${k.frame}`, text: frameLabel(k.frame) })),
    [asset.displayRate, asset.tickResolution, viewport, lanes.w, tpf, beatsOn, tempo],
  );

  /** TP1: where the end line is (the "end" label sits right of it). */
  const endX = tickToX(viewport, asset.duration);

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
      // TBR4: red playhead / ruler while Record writes keys (suspended: tinted, not red)
      data-record={nav?.record?.on ? (nav.record.active ? 'active' : 'suspended') : undefined}
      tabIndex={0}
      {...timelinePanelProps()}
      // the panel takes focus on a press (its commands act while it has focus, 0029 §7)
      onPointerDown={(e) => {
        if (target && !(e.target as Element).closest('input, [contenteditable]'))
          e.currentTarget.focus({ preventScroll: true });
      }}
    >
      {nav && (
        <TimelineNav
          head={nav.head}
          live={director !== null}
          playing={dirView?.director.playing ?? false}
          previewing={dirView?.previewing ?? false}
          onStart={() => transportRef.current.goToStart()}
          onStep={step}
          onPlayPause={() => transportRef.current.playPause()}
          onEnd={() => transportRef.current.goToEnd()}
          keys={{ ...keyAvailRef.current, onGo: (d) => curvesActions.current.goToKey(d) }}
          onPreview={setTimelinePreview}
          record={nav.record}
          readoutRef={readoutRef}
          readoutTip={() => secondsTip(playheadNow(), asset.tickResolution, tpf, tempo)}
          note={nav.note}
        />
      )}
      <div className="rr-tl-toolbar">
        <span className="rr-truncate rr-tl-name" data-testid="timeline-name">
          {name}
        </span>
        {/* CA6 (0037 §4): left of the info slot, so `+ Track` and the buttons right of it keep their place */}
        <TempoSlot
          asset={asset}
          target={target ?? null}
          tpf={tpf}
          playheadTick={playheadNow}
          report={report}
          numberEdit={numberEdit}
        />
        <TimeUnitSlot
          asset={asset}
          target={target ?? null}
          tpf={tpf}
          playheadTick={playheadNow}
          report={report}
          numberEdit={numberEdit}
        />
        <span className="rr-tl-info" data-testid="timeline-info">
          {Math.round(asset.duration / tpf)} frames @{' '}
          {asset.displayRate.num / asset.displayRate.den} fps{target ? '' : ' · read-only'}
        </span>
        {edit?.saveStatus && edit.saveStatus !== 'saved' && (
          <span
            className="rr-truncate rr-tl-info"
            role="status"
            data-testid="timeline-save-status"
            data-status={edit.saveStatus}
          >
            {SAVE_STATUS_TEXT[edit.saveStatus]}
          </span>
        )}
        <TimelineModeToggle mode={mode} onMode={onMode} testId="timeline-mode" />
        <IconButton
          label="Zoom out (Mod+wheel)"
          data-testid="timeline-zoom-out"
          onClick={() => zoomBy(1 / ZOOM_STEP)}
        >
          −
        </IconButton>
        <IconButton
          label="Zoom in (Mod+wheel)"
          data-testid="timeline-zoom-in"
          onClick={() => zoomBy(ZOOM_STEP)}
        >
          +
        </IconButton>
        <Button
          data-testid="timeline-zoom-fit"
          tip={
            mode === 'curves'
              ? 'Frame every curve (A); F frames the selected keys'
              : 'Zoom to fit the whole timeline (F)'
          }
          onClick={() =>
            mode === 'curves' ? curvesActions.current.frameAll() : frameAllRef.current()
          }
        >
          Fit
        </Button>
        {target && edit && (
          <TimelineEditBar
            // RA1 (review C1): another file starts with both pickers closed
            key={name}
            asset={asset}
            target={target}
            tpf={tpf}
            scene={scene}
            director={director?.data}
            registry={edit.registry}
            entity={edit.entity}
            selectedIds={edit.selectedIds}
            outputLinked={edit.outputLinked}
            params={edit.params}
            onOpenTrackMenu={edit.refreshParams}
            row={selectedRow}
            rowById={rowById}
            onSelectRow={setRowSel}
            pickerRef={pickerRef}
            playheadTick={playheadNow}
            report={report}
            hint={hint}
            numberEdit={numberEdit}
            onKeysAdded={onKeysAdded}
            addKeyRef={addKeyRef}
            readValues={edit.readValues}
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
      {/* RC1 (review H1, 0017): the detail bar keeps its slot while the panel edits, empty when
          nothing is selected, so a selection or a problem appearing mid-gesture never moves the
          lanes under the pointer */}
      {target && (
        <div className="rr-tl-detail-wrap">
          <div className="rr-tl-detail-bar" data-testid="timeline-detail-bar">
            {!detail && (markerUi.detail ?? pinnedDetail)}
            {detail && (
              <TimelineDetail
                detail={detail}
                asset={asset}
                target={target}
                tpf={tpf}
                report={report}
                hint={hint}
                numberEdit={numberEdit}
                colours={colours}
              />
            )}
          </div>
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
      {clipMenu && (
        <Menu
          items={clipMenuEntries(clipMenu)}
          x={clipMenu.x}
          y={clipMenu.y}
          aria-label={clipMenu.kind === 'clip' ? 'Clip actions' : 'Gap actions'}
          testId="timeline-clip-menu"
          onRun={runClipMenu}
          onClose={(refocus) => {
            setClipMenu(null);
            if (refocus) focusPanel();
          }}
        />
      )}
      {keyPointMenu && (
        <Menu
          items={keyPointMenuItems()}
          x={keyPointMenu.x}
          y={keyPointMenu.y}
          aria-label="Key actions here"
          testId="timeline-keypoint-menu"
          onRun={() => {
            const m = keyPointMenu;
            setKeyPointMenu(null);
            focusPanel();
            laneEdit.addKeyPoint(m.point);
          }}
          onClose={(refocus) => {
            setKeyPointMenu(null);
            if (refocus) focusPanel();
          }}
        />
      )}
      {rowMenu && (
        <Menu
          items={[
            {
              id: 'addTrack',
              label: 'Add track…',
              testId: 'timeline-rowmenu-add',
              ...(rowAddBlocked(rowMenu.row) === null
                ? {}
                : { enabled: false, reason: rowAddBlocked(rowMenu.row)! }),
            },
          ]}
          x={rowMenu.x}
          y={rowMenu.y}
          aria-label="Track row actions"
          testId="timeline-rowmenu"
          onRun={() => {
            const m = rowMenu;
            setRowMenu(null);
            pickerRef.current?.openRow(m.row, pointRect(m.x, m.y));
          }}
          onClose={(refocus) => {
            setRowMenu(null);
            if (refocus) focusPanel();
          }}
        />
      )}
      {keyMenu && (
        <Menu
          items={keyMenuItems()}
          x={keyMenu.x}
          y={keyMenu.y}
          aria-label="Key actions"
          testId="timeline-key-menu"
          onRun={runKeyMenu}
          onClose={(refocus) => {
            setKeyMenu(null);
            if (refocus) focusPanel();
          }}
        />
      )}
      <div className="rr-tl-body" ref={bodyRef} {...(target ? audioDropProps : {})}>
        <div className="rr-tl-list">
          <div className="rr-tl-list-head" />
          <PinnedRows rows={pinned} side="label" />
          <ScrollArea
            ref={listRef}
            axis="y"
            className="rr-tl-list-scroll"
            role="tree"
            aria-label="Timeline tracks"
            onScroll={(e) => setScrollTop(e.currentTarget.scrollTop)}
          >
            <div className="rr-tl-list-content" style={{ ['--rr-rows' as string]: rows.length }}>
              {rows.length === 0 && (
                // RB2 (L12): an empty timeline says how to start
                <span
                  className="rr-truncate text-xs text-vj-panel-fg-muted"
                  data-testid="timeline-no-tracks"
                >
                  {target ? NO_TRACKS_HINT : 'No tracks'}
                </span>
              )}
              <TrackRows
                rows={rows}
                scrollTop={scrollTop}
                viewH={lanes.h}
                rowH={rowH}
                onToggle={toggle}
                selected={target || mode === 'curves' ? rowSel : null}
                onSelect={target || mode === 'curves' ? setRowSel : undefined}
                dimOf={dimOf}
                onAdd={target ? openRowPicker : undefined}
                onRowMenu={target ? (r, x, y) => setRowMenu({ row: r, x, y }) : undefined}
              />
            </div>
          </ScrollArea>
        </div>
        <div className="rr-tl-lanes" ref={lanesBoxRef}>
          <div
            className="rr-tl-ruler"
            data-testid="timeline-ruler"
            {...(nav || target ? rulerProps : {})}
          >
            <TimelineCanvas draw={drawRulerCanvas} />
            {labels.map((k) => (
              <Tooltip
                key={k.key}
                text={`${secondsTip(k.tick, asset.tickResolution, tpf, tempo)} · ${SCRUB_SNAP_HINT}`}
              >
                <span
                  className="rr-tl-ruler-label"
                  data-frame={Math.round(k.tick / tpf)}
                  style={{ transform: `translateX(${k.x}px)` }}
                >
                  {k.text}
                </span>
              </Tooltip>
            ))}
            {endX >= 0 && endX <= lanes.w && (
              <span
                className="rr-tl-end-label"
                data-testid="timeline-end-label"
                style={{ transform: `translateX(${endX + 4}px)` }}
              >
                end
              </span>
            )}
          </div>
          <PinnedRows rows={pinned} side="lane" />
          <div
            ref={laneAreaRef}
            className="rr-tl-lane-area"
            data-testid="timeline-lanes"
            data-mode={mode}
            data-invalid={laneEdit.invalid ? '' : undefined}
            {...(target && mode === 'dope' ? laneEdit.lanes : {})}
            onPointerMoveCapture={(e) => {
              lastPointer.current = { x: e.clientX, y: e.clientY };
              if (mode === 'dope' && markerUi.hoverAt(e)) return void hoverClip(null);
              const h = mode === 'dope' && !clipMenu ? laneEdit.clipHitAt(e) : null;
              // UX3: the edges trim the clip (ease handles and keys have their own cursors)
              e.currentTarget.style.cursor =
                h?.kind === 'clip' && h.zone === 'edge' ? 'ew-resize' : '';
              if (h?.kind !== 'clip') return void hoverClip(null);
              hoverClip({
                key: `${h.ref.trackId}/${h.ref.clipId}/${h.start}/${h.duration}/${viewport.pxPerTick}/${scrollTop}`,
                left: tickToX(viewport, h.start),
                top: h.rowIndex * rowH - scrollTop,
                width: Math.max(1, h.duration * viewport.pxPerTick),
                height: rowH,
              });
            }}
            onPointerLeave={(e) => {
              e.currentTarget.style.cursor = '';
              hoverClip(null);
              markerUi.clearHover();
            }}
            onContextMenu={(e) => {
              e.preventDefault();
              if (laneEdit.pickKeyAt(e)) return setKeyMenu({ x: e.clientX, y: e.clientY });
              const point = laneEdit.keyPointAt(e);
              if (point) return setKeyPointMenu({ x: e.clientX, y: e.clientY, point });
              const h = laneEdit.clipHitAt(e);
              if (!h) return;
              const tick = snapEditTick(
                h.kind === 'clip' ? playheadNow() : h.tick,
                snapTargetFor(asset, tpf),
              );
              const at = { x: e.clientX, y: e.clientY };
              if (h.kind === 'clip') {
                clipCtx.current.select(h.ref);
                const keyPoint = laneEdit.clipKeyPointAt(e);
                setClipMenu({ ...at, kind: 'clip', ref: h.ref, tick, keyPoint });
              } else setClipMenu({ ...at, kind: 'gap', trackId: h.trackId, tick });
            }}
            onDoubleClick={(e) => {
              if (mode === 'curves') {
                const point = laneEdit.keyPointAt(e);
                if (point) laneEdit.addKeyPoint(point);
                return;
              }
              if (markerUi.doubleClickAt(e)) return;
              const h = laneEdit.clipHitAt(e);
              if (h?.kind === 'gap')
                runCommandById('timeline.addClip', {
                  track: h.trackId,
                  tick: snapEditTick(h.tick, snapTargetFor(asset, tpf)),
                });
            }}
          >
            {mode === 'dope' && clipHover && (
              <Tooltip text={clipBarTip(shortcutOf)}>
                <div
                  className="rr-tl-clip-hover"
                  data-testid="timeline-clip-hover"
                  style={{
                    left: clipHover.left,
                    top: clipHover.top,
                    width: clipHover.width,
                    height: clipHover.height,
                  }}
                />
              </Tooltip>
            )}
            {mode === 'dope' && markerUi.overlay}
            {mode === 'dope' && target && (
              <EmptyRowHints rows={rows} scrollTop={scrollTop} viewH={lanes.h} rowH={rowH} />
            )}
            {mode === 'curves' && session ? (
              <TimelineCurves
                asset={asset}
                scale={curvesScale}
                shown={session.shown}
                hidden={session.hidden}
                onToggleCurve={(id) => setSession((c) => (c ? toggleCurveHidden(c, id) : c))}
                selectedKeys={selectedKeyIds}
                selection={selection.keys}
                colorParams={colours}
                onSize={onSize}
                edit={target ? laneEdit.curves : null}
                box={laneEdit.box}
                readout={readout}
                invalid={laneEdit.invalid}
                onPan={(dx, dy) => {
                  setView((v) => scrollByPx(v, -dx));
                  setValueRange((r) => panValueByPx(r, dy));
                }}
              />
            ) : (
              <TimelineCanvas draw={drawLaneCanvas} onSize={onSize} />
            )}
            {mode === 'dope' && marquee && (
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

/** 0036 §7: the track list of an editable timeline without rows. */
const NO_TRACKS_HINT =
  '+ Track adds an entity or a scene param; a key marker in the Inspector adds a track for its field';

/** 0036 §7: an empty entity row's lane says how to fill it (visible rows only). */
function EmptyRowHints(p: {
  rows: readonly FlatRow[];
  scrollTop: number;
  viewH: number;
  rowH: number;
}) {
  if (p.rowH <= 0) return null;
  const { first, last } = visibleRowWindow(p.scrollTop, p.viewH, p.rowH, p.rows.length);
  const out = [];
  for (let i = first; i < last; i++) {
    const r = p.rows[i]!.row;
    const hint = emptyRowHint(r);
    if (hint === null) continue;
    out.push(
      <span
        key={r.id}
        className="rr-truncate rr-tl-lane-hint"
        data-testid={`timeline-lane-hint-${r.id}`}
        style={{ top: i * p.rowH - p.scrollTop, height: p.rowH }}
      >
        {hint}
      </span>,
    );
  }
  return <>{out}</>;
}

function TrackRows(p: {
  rows: readonly FlatRow[];
  scrollTop: number;
  viewH: number;
  rowH: number;
  onToggle: (id: string) => void;
  /** TB7b: the selected row (its track actions), and the press that selects one. */
  selected?: string | null;
  onSelect?: ((id: string) => void) | undefined;
  /** CE5b (0033 D6): why a row is dimmed in Curves (undefined: Dope). */
  dimOf?: ((row: FlatRow['row']) => string | null) | undefined;
  /** AT4 (0036 §3): the `+` of an entity / Scene params row (absent: read-only, no `+`). */
  onAdd?: ((row: Row, el: Element) => void) | undefined;
  /** AT4: a right-click on an entity / Scene params row (the row menu). */
  onRowMenu?: ((row: Row, x: number, y: number) => void) | undefined;
}) {
  const { first, last } =
    p.rowH > 0
      ? visibleRowWindow(p.scrollTop, p.viewH, p.rowH, p.rows.length)
      : { first: 0, last: Math.min(p.rows.length, FIRST_PASS_ROWS) };
  const out = [];
  for (let i = first; i < last; i++) {
    const fr = p.rows[i]!;
    const r = fr.row;
    const addable = r.kind === 'binding' || r.kind === 'group';
    const blocked = addable ? rowAddBlocked(r) : null;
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
        dimmed={p.dimOf?.(r) ?? null}
        selected={p.selected === r.id}
        onSelect={p.onSelect ? () => p.onSelect!(r.id) : undefined}
        index={i}
        testId={`timeline-row-${r.id}`}
        end={
          addable && p.onAdd ? (
            <IconButton
              variant="ghost"
              label={
                blocked ??
                (r.kind === 'group' ? 'Add a scene param track' : `Add a track to ${r.label}`)
              }
              data-testid={rowAddTestId(r.id)}
              disabled={blocked !== null}
              onClick={(e) => p.onAdd!(r, e.currentTarget)}
            >
              +
            </IconButton>
          ) : undefined
        }
        onContextMenu={
          addable && p.onRowMenu
            ? (e) => {
                e.preventDefault();
                p.onSelect?.(r.id);
                p.onRowMenu!(r, e.clientX, e.clientY);
              }
            : undefined
        }
      />,
    );
  }
  return <>{out}</>;
}
