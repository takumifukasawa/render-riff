/**
 * The Scene view dock tab (SC08, decision 0014 addendum Q16): the output window renders the scene
 * view at this tab's pixel size (aspect; at most the render preset x the scene-view scale, at its
 * rate divisor) and streams each frame as a transferred ImageBitmap; it is shown here with a
 * `bitmaprenderer` canvas (CSS stretches it to the tab: same aspect, so no distortion).
 *
 * - Size / visibility: a ResizeObserver on the tab (0 x 0 = hidden: another tab in front, panel
 *   closed, a layout without it) and the page's visibility; the client debounces resizes.
 * - SC04 / G401 overlay (scene-view-overlay.ts): a 2D canvas over the picture draws the light /
 *   camera helpers, the actor icons, the selected entity's bounds box and the transform gizmo of
 *   the tool (move arrows / rotate rings) with the camera that came with the frame on screen, so
 *   the drawing and the hit-tests match the picture; no output round trip. Input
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
  useGizmoSettings,
  type GizmoTool,
} from './gizmo-settings';
import { dropProject, leaveProjectDrop, overProjectDrop } from '../project/project-dnd';
import { dropPoint, type ProjectDropTarget } from '../project/project-drop';
import { useEditorScene } from '../scene/use-editor-scene';
import { gizmoView, rayAt } from './gizmo-view';
import { getSceneTabClient } from './scene-tab-boot';
import {
  attachCanvasSceneTabClient,
  setViewSceneTabClient,
  statusSceneTabClient,
  subscribeSceneTabClient,
} from './scene-tab-client';
import { attachSceneViewOverlay } from './scene-view-overlay';
import { MOVE_TOOL_COMMAND, ROTATE_TOOL_COMMAND } from './scene-view-keys';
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
  const overlayRef = useRef<HTMLCanvasElement>(null);
  const gizmo = useGizmoSettings();
  const status = useSyncExternalStore(
    (cb) => subscribeSceneTabClient(c, cb),
    () => statusSceneTabClient(c),
  );
  const stage3Open = useEngineEvent('stage3.open')?.open ?? false;
  useSceneViewCommands(c);
  const pilot = usePilotUi();
  const sceneView = useEditorScene();
  const [dropNote, setDropNote] = useState<string | null>(null);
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
    void overProjectDrop(e, dropAt(e), sceneView?.store ?? null);
  const onFileDrop = (e: ReactDragEvent<HTMLDivElement>) => {
    const plan = dropProject(e, dropAt(e), sceneView?.store ?? null);
    if (!plan) return;
    if (!plan.ok) setDropNote(plan.reason);
    else rootRef.current?.focus({ preventScroll: true });
  };

  useLayoutEffect(() => {
    attachCanvasSceneTabClient(c, canvasRef.current);
    return () => attachCanvasSceneTabClient(c, null);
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

  // V401: the output draws the editor-only helpers (grid, axes, frustum) while Gizmos is on;
  // sent on every change and again whenever the link (re)comes up
  useEffect(() => {
    if (status === 'unlinked') return;
    sendStage3({ type: 'scene.settings', settings: { gizmos: gizmo.gizmos } });
  }, [gizmo.gizmos, status]);

  // V402: View Mode + Show Flags (Scene view only), sent on every change and when the link comes up
  useEffect(() => {
    if (status === 'unlinked') return;
    sendStage3({
      type: 'scene.settings',
      settings: { viewMode: gizmo.viewMode, flags: gizmo.flags },
    });
  }, [gizmo.viewMode, gizmo.flags, status]);

  // SC04 / G401: the overlay (helpers, icons, gizmo) + input, keys on the focused tab
  useEffect(() => {
    const el = rootRef.current;
    const canvas = canvasRef.current;
    const over = overlayRef.current;
    if (!el || !canvas || !over) return;
    const detach = attachSceneViewOverlay({ client: c, root: el, canvas, overlay: over });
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
      <Notice title="Output not running" detail="The output window is closed or reloading." />
    ) : !stage3Open ? (
      <Notice
        title="Stage-3 view is closed"
        detail="Meshes, lights, shadows and SDF objects are drawn by the stage-3 view: the output shows the stage-1 picture until it is open."
      >
        <button
          type="button"
          data-testid="scene-view-open-stage3"
          className="border-vj-control-border bg-vj-control-bg text-vj-control-fg mt-2 inline-flex min-h-6 items-center rounded border px-2 text-xs hover:brightness-125"
          onClick={() => sendStage3({ type: 'stage3.setOpen', open: true })}
        >
          Open stage 3
        </button>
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
      className="relative h-full w-full touch-none overflow-hidden bg-black outline-none select-none focus-visible:ring-1 focus-visible:ring-vj-control-border focus-visible:ring-inset"
    >
      <canvas
        ref={canvasRef}
        data-testid="scene-view-canvas"
        className="block h-full w-full"
        style={{ visibility: overlay ? 'hidden' : 'visible' }}
      />
      <canvas
        ref={overlayRef}
        data-testid="scene-view-overlay"
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 block h-full w-full"
        style={{ visibility: overlay ? 'hidden' : 'visible' }}
      />
      {!overlay && (
        <Toolbar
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
      {dropNote && (
        <div
          role="status"
          data-testid="scene-view-drop-note"
          className="absolute right-1.5 bottom-1.5 max-w-[80%] rounded bg-black/80 px-2 py-1 text-xs text-neutral-200"
        >
          {dropNote}
        </div>
      )}
    </div>
  );
}

const TOOL_BUTTON =
  'border-vj-control-border inline-flex min-h-6 items-center rounded border px-2 text-xs hover:brightness-125';

const run = (id: string) => void execCommand(getWindowCommands(), id);

/**
 * Top left: the tool (Move W / Rotate E), the gizmo axes (World / Local, X), the Cmd-snap step,
 * the Gizmos toggle, View / Show, Pilot and Align to View (G401).
 */
function Toolbar({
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
    <div
      data-scene-toolbar=""
      data-testid="scene-view-toolbar"
      className="absolute top-1.5 left-1.5 flex flex-wrap items-center gap-1"
    >
      <button
        type="button"
        aria-pressed={tool === 'move'}
        title="Move tool (W)"
        data-testid="scene-view-tool-move"
        className={`${TOOL_BUTTON} ${tool === 'move' ? 'bg-vj-control-on text-white' : 'bg-vj-control-bg text-vj-control-fg'}`}
        onClick={() => run(MOVE_TOOL_COMMAND)}
      >
        Move
      </button>
      <button
        type="button"
        aria-pressed={tool === 'rotate'}
        title="Rotate tool (E): drag a ring; Cmd / Ctrl snaps to 15 degrees"
        data-testid="scene-view-tool-rotate"
        className={`${TOOL_BUTTON} ${tool === 'rotate' ? 'bg-vj-control-on text-white' : 'bg-vj-control-bg text-vj-control-fg'}`}
        onClick={() => run(ROTATE_TOOL_COMMAND)}
      >
        Rotate
      </button>
      <button
        type="button"
        title="Gizmo axes: world / local (X)"
        data-testid="scene-view-space"
        data-space={space}
        className={`${TOOL_BUTTON} bg-vj-control-bg text-vj-control-fg`}
        onClick={() => setGizmoSettings(store, { space: space === 'world' ? 'local' : 'world' })}
      >
        {space === 'world' ? 'World' : 'Local'}
      </button>
      <label
        className="border-vj-control-border bg-vj-control-bg text-vj-control-fg inline-flex min-h-6 items-center gap-1 rounded border px-1.5 text-xs"
        title="Snap step while Cmd / Ctrl is held during a gizmo drag"
      >
        Snap
        <select
          data-testid="scene-view-snap"
          value={String(snap)}
          className="bg-vj-control-bg text-vj-control-fg text-xs outline-none"
          onChange={(e) => setGizmoSettings(store, { snap: Number(e.target.value) })}
        >
          {SNAP_STEPS.map((v) => (
            <option key={v} value={String(v)}>
              {v}
            </option>
          ))}
        </select>
      </label>
      <button
        type="button"
        aria-pressed={gizmos}
        title="Gizmos: editor-only helpers (grid, axes, capture frustum) and the transform gizmo"
        data-testid="scene-view-gizmos"
        className={`${TOOL_BUTTON} ${gizmos ? 'bg-vj-control-on text-white' : 'bg-vj-control-bg text-vj-control-fg'}`}
        onClick={() => setGizmoSettings(store, { gizmos: !gizmos })}
      >
        Gizmos
      </button>
      <label
        className="border-vj-control-border bg-vj-control-bg text-vj-control-fg inline-flex min-h-6 items-center gap-1 rounded border px-1.5 text-xs"
        title="View Mode (Scene view only): Lit, Unlit, Wireframe, Buffer Visualization"
      >
        View
        <select
          data-testid="scene-view-mode"
          value={viewMode}
          className="bg-vj-control-bg text-vj-control-fg text-xs outline-none"
          onChange={(e) => {
            if (isViewMode(e.target.value)) setGizmoSettings(store, { viewMode: e.target.value });
          }}
        >
          {(['lit', 'unlit', 'wireframe'] as const).map((m) => (
            <option key={m} value={m}>
              {VIEW_MODE_LABELS[m]}
            </option>
          ))}
          <optgroup label="Buffer Visualization">
            {BUFFER_VIEW_MODES.map((m) => (
              <option key={m} value={m}>
                {VIEW_MODE_LABELS[m]}
              </option>
            ))}
          </optgroup>
        </select>
      </label>
      <button
        type="button"
        aria-pressed={pilot.piloting !== null}
        disabled={pilot.piloting === null && !pilot.check.ok}
        title={
          pilot.piloting !== null
            ? 'Piloting: navigation moves the actor. Click or Escape to leave'
            : pilot.check.ok
              ? 'Pilot: look through the selected camera / light; navigating moves it'
              : pilot.check.reason
        }
        data-testid="scene-view-pilot"
        data-piloting={pilot.piloting ?? ''}
        className={`${TOOL_BUTTON} ${pilot.piloting !== null ? 'bg-vj-control-on text-white' : 'bg-vj-control-bg text-vj-control-fg'} disabled:cursor-not-allowed disabled:opacity-60`}
        onClick={() => run(PILOT_COMMAND)}
      >
        Pilot
      </button>
      <button
        type="button"
        disabled={!pilot.canAlign}
        title={
          pilot.canAlign
            ? 'Align to View: the selected actor takes the Scene view camera pose'
            : (pilot.lock ?? 'Select an actor (not the runtime-driven iPhone Camera)')
        }
        data-testid="scene-view-align"
        className={`${TOOL_BUTTON} bg-vj-control-bg text-vj-control-fg disabled:cursor-not-allowed disabled:opacity-60`}
        onClick={() => run(ALIGN_TO_VIEW_COMMAND)}
      >
        Align to View
      </button>
      <details data-testid="scene-view-flags" className="relative">
        <summary
          className={`${TOOL_BUTTON} bg-vj-control-bg text-vj-control-fg cursor-pointer list-none`}
          title="Show Flags (Scene view only)"
        >
          Show
        </summary>
        <div className="border-vj-control-border bg-vj-control-bg text-vj-control-fg absolute top-7 left-0 z-10 flex min-w-28 flex-col gap-1 rounded border p-1.5 text-xs">
          {SHOW_FLAG_NAMES.map((k) => (
            <label key={k} className="flex items-center gap-1.5">
              <input
                type="checkbox"
                data-testid={`scene-view-flag-${k}`}
                checked={flags[k]}
                onChange={(e) => setGizmoSettings(store, { flags: { [k]: e.target.checked } })}
              />
              {SHOW_FLAG_LABELS[k]}
            </label>
          ))}
        </div>
      </details>
    </div>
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
    <div className="absolute inset-0 flex flex-col items-center justify-center p-3 text-center">
      <div className="text-xs text-neutral-200">{title}</div>
      {detail && <div className="mt-0.5 text-[11px] text-neutral-400">{detail}</div>}
      {children}
    </div>
  );
}
