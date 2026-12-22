/**
 * The Scene view dock tab (SC08, decision 0014 addendum Q16): the output window renders the scene
 * view at this tab's pixel size (aspect; at most the render preset x the scene-view scale, at its
 * rate divisor) and streams each frame as a transferred ImageBitmap; it is shown here with a
 * `bitmaprenderer` canvas, placed at the frame's aspect inside the tab (RS01, picture-fit.ts: while
 * the reported size is debounced the old frame is letterboxed, never stretched).
 *
 * - Size / visibility: a ResizeObserver on the tab (0 x 0 = hidden: another tab in front, panel
 *   closed, a layout without it) and the page's visibility; the client debounces resizes.
 * - SC04 / G401 / SV02f (scene-view-overlay.ts): the engine draws the light / camera helpers, the
 *   actor icons, the selection outline and the transform gizmo into the Scene view frame itself;
 *   the editor hit-tests the same layouts with the camera that came with the frame on screen, and
 *   shows only the C402 Live-lock note as UI text under a locked gizmo. Input
 *   (scene-view-input.ts): handles first, then icons / meshes (click = select / clear), drag =
 *   orbit; keys in scene-view-keys.ts (W Move, E Rotate, X world / local, WASDQE fly while the
 *   right button is held, Escape cancels a drag or leaves Pilot). The toolbar (top left) shows the
 *   tool, the axes (World / Local), the Cmd-snap step (editor setting `rr.sceneView`,
 *   gizmo-settings.ts), Gizmos, View / Show, Pilot and Align to View (commands:
 *   useSceneViewCommands.ts).
 * - Keys handled here do not also reach the window-level stage-3 pad.
 * - `sceneEditScopeProps('scene-view')`: Delete / Backspace, Mod+D, F2 act on the selected entity
 *   while the tab has focus (SC06 hook; hierarchy/hierarchy-state.ts).
 * - States: output not running (no link), stage-3 view closed (with an Open button), waiting for
 *   the first frame.
 * - PB04 (decision 0016 Q123): a Project panel item dropped on the tab is placed in the scene at
 *   the drop point on the ground plane (y = 0) when the ray under the cursor hits it, else in
 *   front of the camera (project/project-drop.ts `dropPoint`; SDF map -> SDF Object, LUT -> Post
 *   Process Volume; one undo step, selected). Other files show the no-drop cursor.
 */
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type DragEvent as ReactDragEvent,
  type ReactNode,
} from 'react';
import { Button, Checkbox, Select, Tooltip, useOutsidePress } from '../kit';
import { StartOutputButton } from '../ui/StartOutputButton';
import { execCommand } from '../commands/registry';
import { getWindowCommands } from '../commands/window-commands';
import { useEngineEvent } from '../host/engine-client';
import { sceneTabPixelSize } from '../host/scene-tab-stream';
import { sceneEditScopeProps } from '../hierarchy/hierarchy-state';
import {
  BUFFER_VIEW_MODES,
  SHOW_FLAG_LABELS,
  SHOW_FLAG_NAMES,
  VIEW_MODE_LABELS,
  isViewMode,
  type ShowFlags,
  type ViewMode,
} from '../host/scene-settings';
import { sendStage3 } from '../stage3/stage3-shell';
import {
  SNAP_STEPS,
  getGizmoSettingsStore,
  setGizmoSettings,
  type GizmoTool,
} from './gizmo-settings';
import { useGizmoSettings } from './use-gizmo-settings';
import { dropProject, leaveProjectDrop, overProjectDrop } from '../project/project-dnd';
import { dropPoint, type ProjectDropTarget } from '../project/project-drop';
import { useEditorSceneStore } from '../scene/use-editor-scene';
import { gizmoView, rayAt } from './gizmo-view';
import { getSceneTabClient } from './scene-tab-boot';
import {
  attachCanvasSceneTabClient,
  setViewSceneTabClient,
  statusSceneTabClient,
  subscribeFramesSceneTabClient,
  subscribeSceneTabClient,
} from './scene-tab-client';
import { placePictureCanvas } from './picture-fit';
import { RecordOverlay } from './RecordOverlay';
import { attachSceneViewOverlay } from './scene-view-overlay';
import { MOVE_TOOL_COMMAND, ROTATE_TOOL_COMMAND, SCALE_TOOL_COMMAND } from './scene-view-keys';
import {
  ALIGN_TO_VIEW_COMMAND,
  PILOT_COMMAND,
  usePilotUi,
  useSceneViewCommands,
  type PilotUi,
} from './useSceneViewCommands';

export function SceneViewPanel() {
  const c = getSceneTabClient();
  const rootRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const noteRef = useRef<HTMLDivElement>(null);
  const gizmo = useGizmoSettings();
  const status = useSyncExternalStore(
    (cb) => subscribeSceneTabClient(c, cb),
    () => statusSceneTabClient(c),
  );
  const stage3Open = useEngineEvent('stage3.open')?.open ?? false;
  useSceneViewCommands(c);
  const pilot = usePilotUi();
  const sceneStore = useEditorSceneStore();
  const [dropNote, setDropNote] = useState<string | null>(null);
  // RR2 (L1, 0031 U9 a): the Pilot stopped because the timeline took the camera: say why
  const [stopSeen, setStopSeen] = useState(0);
  useEffect(() => {
    if (!pilot.stopReason) return;
    const seq = pilot.stopSeq;
    const t = setTimeout(() => setStopSeen(seq), 4000);
    return () => clearTimeout(t);
  }, [pilot.stopReason, pilot.stopSeq]);
  const stopNote =
    pilot.stopReason && pilot.stopSeq !== stopSeen ? `Pilot stopped: ${pilot.stopReason}` : null;
  useEffect(() => {
    if (!dropNote) return;
    const t = setTimeout(() => setDropNote(null), 4000);
    return () => clearTimeout(t);
  }, [dropNote]);

  /** PB04: the Scene view drop target under a drag event (the ground point under the cursor). */
  const dropAt = (e: { clientX: number; clientY: number }): ProjectDropTarget => {
    const r = gizmoView.rect;
    const ray = r ? rayAt(gizmoView, e.clientX - r.left, e.clientY - r.top) : null;
    return { kind: 'scene-view', point: dropPoint(ray) };
  };
  const onFileOver = (e: ReactDragEvent<HTMLDivElement>) =>
    void overProjectDrop(e, dropAt(e), sceneStore);
  const onFileDrop = (e: ReactDragEvent<HTMLDivElement>) => {
    const plan = dropProject(e, dropAt(e), sceneStore);
    if (!plan) return;
    if (!plan.ok) setDropNote(plan.reason);
    else rootRef.current?.focus({ preventScroll: true });
  };

  useLayoutEffect(() => {
    attachCanvasSceneTabClient(c, canvasRef.current);
    return () => attachCanvasSceneTabClient(c, null);
  }, [c]);

  // RS01: the canvas sits at its frame's aspect inside the tab (on every frame and tab resize)
  useLayoutEffect(() => {
    const el = rootRef.current;
    const canvas = canvasRef.current;
    if (!el || !canvas) return;
    const place = () => void placePictureCanvas(canvas, el);
    const off = subscribeFramesSceneTabClient(c, place);
    const ro = new ResizeObserver(place);
    ro.observe(el);
    place();
    return () => {
      off();
      ro.disconnect();
    };
  }, [c]);

  // the tab's pixel size, null while it is not shown
  useEffect(() => {
    const el = rootRef.current;
    if (!el) return;
    const measure = () => {
      const r = el.getBoundingClientRect();
      const shown = el.isConnected && document.visibilityState === 'visible';
      setViewSceneTabClient(
        c,
        shown ? sceneTabPixelSize(r.width, r.height, window.devicePixelRatio) : null,
      );
    };
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    document.addEventListener('visibilitychange', measure);
    window.addEventListener('resize', measure); // also a dpr change (display move)
    measure();
    return () => {
      ro.disconnect();
      document.removeEventListener('visibilitychange', measure);
      window.removeEventListener('resize', measure);
      setViewSceneTabClient(c, null);
    };
  }, [c]);

  // V401 / SV02R: Gizmos reaches the output only inside `sceneView.state` (scene-view-overlay.ts,
  // sent on change and on every link); the output's scene setting follows it (one source)

  // V402: View Mode + Show Flags (Scene view only), sent on every change and when the link comes up
  useEffect(() => {
    if (status === 'unlinked') return;
    sendStage3({
      type: 'scene.settings',
      settings: { viewMode: gizmo.viewMode, flags: gizmo.flags },
    });
  }, [gizmo.viewMode, gizmo.flags, status]);

  // SC04 / G401: input + hit-testing (the engine draws the parts), keys on the focused tab
  useEffect(() => {
    const el = rootRef.current;
    const canvas = canvasRef.current;
    const note = noteRef.current;
    if (!el || !canvas || !note) return;
    const detach = attachSceneViewOverlay({ client: c, root: el, canvas, note });
    // a key the scene view used is not also a game-view key (the stage-3 pad listens on window)
    const stop = (e: KeyboardEvent) => {
      if (e.defaultPrevented) e.stopPropagation();
    };
    // a press on the picture focuses the tab (keys); the toolbar keeps its own focus
    const focus = (e: PointerEvent) => {
      if ((e.target as HTMLElement | null)?.closest?.('[data-scene-toolbar]')) return;
      el.focus({ preventScroll: true });
    };
    el.addEventListener('keydown', stop);
    el.addEventListener('pointerdown', focus);
    return () => {
      detach();
      el.removeEventListener('keydown', stop);
      el.removeEventListener('pointerdown', focus);
    };
  }, [c]);

  const overlay =
    status === 'unlinked' ? (
      <Notice title="Output not running" detail="The output window is closed or reloading.">
        <StartOutputButton />
      </Notice>
    ) : !stage3Open ? (
      <Notice
        title="Stage-3 view is closed"
        detail="Meshes, lights, shadows and SDF objects are drawn by the stage-3 view: the output shows the stage-1 picture until it is open."
      >
        <Button
          className="rr-spaced"
          data-testid="scene-view-open-stage3"
          onClick={() => sendStage3({ type: 'stage3.setOpen', open: true })}
        >
          Open stage 3
        </Button>
      </Notice>
    ) : status !== 'live' ? (
      <Notice title="Waiting for output…" />
    ) : null;

  return (
    <div
      ref={rootRef}
      tabIndex={0}
      aria-label="Scene view"
      data-slot="scene-view"
      data-testid="scene-view"
      data-status={stage3Open || status === 'unlinked' ? status : 'stage3-closed'}
      {...sceneEditScopeProps('scene-view')}
      onDragEnter={onFileOver}
      onDragOver={onFileOver}
      onDragLeave={leaveProjectDrop}
      onDrop={onFileDrop}
      className="rr-viewport rr-viewport-scene"
    >
      <canvas
        ref={canvasRef}
        data-testid="scene-view-canvas"
        className="rr-viewport-canvas"
        style={{ visibility: overlay ? 'hidden' : 'visible' }}
      />
      {/* C402: the Live-lock note under a locked gizmo (placed by scene-view-overlay.ts) */}
      <div
        ref={noteRef}
        hidden
        role="status"
        data-testid="scene-view-live-lock"
        className="rr-overlay-note"
        style={{
          right: 'auto',
          bottom: 'auto',
          transform: 'translateX(-50%)',
          whiteSpace: 'nowrap',
          pointerEvents: 'none',
          visibility: overlay ? 'hidden' : 'visible',
        }}
      />
      {!overlay && <RecordOverlay />}
      {!overlay && (
        <SceneViewToolbar
          tool={gizmo.tool}
          pilot={pilot}
          space={gizmo.space}
          snap={gizmo.snap}
          gizmos={gizmo.gizmos}
          viewMode={gizmo.viewMode}
          flags={gizmo.flags}
        />
      )}
      {overlay}
      {(dropNote ?? stopNote) && (
        <div role="status" data-testid="scene-view-drop-note" className="rr-overlay-note">
          {dropNote ?? stopNote}
        </div>
      )}
    </div>
  );
}

const run = (id: string) => void execCommand(getWindowCommands(), id);

/**
 * Top left: the tool (Move W / Rotate E / Scale R), the gizmo axes (World / Local, X), the Cmd-snap step,
 * the Gizmos toggle, View / Show, Pilot and Align to View (G401).
 */
export function SceneViewToolbar({
  tool,
  pilot,
  space,
  snap,
  gizmos,
  viewMode,
  flags,
}: {
  tool: GizmoTool;
  pilot: PilotUi;
  space: 'world' | 'local';
  snap: number;
  gizmos: boolean;
  viewMode: ViewMode;
  flags: ShowFlags;
}) {
  const store = getGizmoSettingsStore();
  return (
    <div data-scene-toolbar="" data-testid="scene-view-toolbar" className="rr-scene-toolbar">
      <Button
        aria-pressed={tool === 'move'}
        tip="Move tool (W)"
        data-testid="scene-view-tool-move"
        onClick={() => run(MOVE_TOOL_COMMAND)}
      >
        Move
      </Button>
      <Button
        aria-pressed={tool === 'rotate'}
        tip="Rotate tool (E): drag a ring (Cmd / Ctrl snaps to 15 degrees), or the sphere inside the rings to rotate freely"
        data-testid="scene-view-tool-rotate"
        onClick={() => run(ROTATE_TOOL_COMMAND)}
      >
        Rotate
      </Button>
      <Button
        aria-pressed={tool === 'scale'}
        tip="Scale tool (R): drag a cube along its axis, the centre cube for all three; Cmd / Ctrl snaps to 0.1"
        data-testid="scene-view-tool-scale"
        onClick={() => run(SCALE_TOOL_COMMAND)}
      >
        Scale
      </Button>
      <Button
        tip="Gizmo axes: world / local (X)"
        data-testid="scene-view-space"
        data-space={space}
        onClick={() => setGizmoSettings(store, { space: space === 'world' ? 'local' : 'world' })}
      >
        {space === 'world' ? 'World' : 'Local'}
      </Button>
      <Tooltip text="Snap step while Cmd / Ctrl is held during a gizmo drag">
        <span className="rr-toolbar-field">
          <span id="scene-view-snap-label">Snap</span>
          <Select
            testId="scene-view-snap"
            aria-labelledby="scene-view-snap-label"
            options={SNAP_STEPS.map((v) => ({ value: String(v), label: String(v) }))}
            value={String(snap)}
            onChange={(v) => setGizmoSettings(store, { snap: Number(v) })}
          />
        </span>
      </Tooltip>
      <Button
        aria-pressed={gizmos}
        tip="Gizmos: editor-only helpers (grid, axes, capture frustum) and the transform gizmo"
        data-testid="scene-view-gizmos"
        onClick={() => setGizmoSettings(store, { gizmos: !gizmos })}
      >
        Gizmos
      </Button>
      <Tooltip text="View Mode (Scene view only): Lit, Unlit, Wireframe, Buffer Visualization">
        <span className="rr-toolbar-field">
          <span id="scene-view-mode-label">View</span>
          <Select
            testId="scene-view-mode"
            aria-labelledby="scene-view-mode-label"
            options={VIEW_MODE_OPTIONS}
            value={viewMode}
            onChange={(v) => {
              if (isViewMode(v)) setGizmoSettings(store, { viewMode: v });
            }}
          />
        </span>
      </Tooltip>
      <Button
        aria-pressed={pilot.piloting !== null}
        disabled={pilot.piloting === null && !pilot.check.ok}
        tip={
          pilot.piloting !== null
            ? 'Piloting: navigation moves the actor. Click or Escape to leave'
            : pilot.check.ok
              ? 'Pilot: look through the selected camera / light; navigating moves it'
              : pilot.check.reason
        }
        data-testid="scene-view-pilot"
        data-piloting={pilot.piloting ?? ''}
        onClick={() => run(PILOT_COMMAND)}
      >
        Pilot
      </Button>
      <Button
        disabled={!pilot.canAlign}
        tip={
          pilot.canAlign
            ? 'Align to View: the selected actor takes the Scene view camera pose'
            : (pilot.lock ??
              pilot.alignNote ??
              'Select an actor (not the runtime-driven iPhone Camera)')
        }
        data-testid="scene-view-align"
        onClick={() => run(ALIGN_TO_VIEW_COMMAND)}
      >
        Align to View
      </Button>
      <ShowFlagsMenu flags={flags} />
    </div>
  );
}

/** The View Mode options: Lit / Unlit / Wireframe, then the buffer visualisations. */
const VIEW_MODE_OPTIONS = [
  ...(['lit', 'unlit', 'wireframe'] as const).map((m) => ({
    value: m as string,
    label: VIEW_MODE_LABELS[m],
  })),
  ...BUFFER_VIEW_MODES.map((m) => ({
    value: m as string,
    label: VIEW_MODE_LABELS[m],
  })),
];

/**
 * Show Flags: a button that opens a small panel of checkboxes. The panel stays in the DOM while
 * closed (hidden), so the flags' states can be read at any time (as the old <details> did).
 */
function ShowFlagsMenu({ flags }: { flags: ShowFlags }) {
  const store = getGizmoSettingsStore();
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLSpanElement>(null);
  useOutsidePress([root], () => setOpen(false), open);
  return (
    <span
      ref={root}
      className="rr-toolbar-popover-anchor"
      onKeyDown={(e) => {
        if (e.key === 'Escape' && open) {
          e.stopPropagation();
          setOpen(false);
        }
      }}
    >
      <Button
        data-testid="scene-view-flags"
        aria-haspopup="true"
        aria-expanded={open}
        tip="Show Flags (Scene view only)"
        onClick={() => setOpen((o) => !o)}
      >
        Show
      </Button>
      <div
        role="group"
        aria-label="Show Flags"
        className="rr-popup rr-popover"
        hidden={!open}
        data-testid="scene-view-flags-panel"
      >
        {SHOW_FLAG_NAMES.map((k) => (
          <Checkbox
            key={k}
            data-testid={`scene-view-flag-${k}`}
            checked={flags[k]}
            onChange={(on) => setGizmoSettings(store, { flags: { [k]: on } })}
          >
            {SHOW_FLAG_LABELS[k]}
          </Checkbox>
        ))}
      </div>
    </span>
  );
}

function Notice({
  title,
  detail,
  children,
}: {
  title: string;
  detail?: string;
  children?: ReactNode;
}) {
  return (
    <div className="rr-viewport-center rr-viewport-stack">
      <div className="rr-readout">{title}</div>
      {detail && <div className="rr-readout rr-readout-muted">{detail}</div>}
      {children}
    </div>
  );
}
