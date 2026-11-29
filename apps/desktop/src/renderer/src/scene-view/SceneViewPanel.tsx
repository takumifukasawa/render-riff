/**
 * The Scene view dock tab (SC08, decision 0014 addendum Q16): the output window renders the scene
 * view at this tab's pixel size (aspect; at most the render preset x the scene-view scale, at its
 * rate divisor) and streams each frame as a transferred ImageBitmap; it is shown here with a
 * `bitmaprenderer` canvas (CSS stretches it to the tab: same aspect, so no distortion).
 *
 * - Size / visibility: a ResizeObserver on the tab (0 x 0 = hidden: another tab in front, panel
 *   closed, a layout without it) and the page's visibility; the client debounces resizes.
 * - SC04 move gizmo: a 2D overlay canvas over the picture draws the selected entity's bounds box
 *   and the move gizmo (gizmo-draw.ts) with the camera that came with the frame on screen, so the
 *   drawing and the hit-tests match the picture; no output round trip. Input (scene-view-input.ts):
 *   handles first, then click = pick / clear, drag = orbit; keys in scene-view-keys.ts (W Move,
 *   X world / local, WASDQE fly while the right button is held, Escape cancels a drag). The
 *   toolbar (top left) shows the tool, the axes (World / Local) and the Cmd-snap step (editor
 *   setting `rr.sceneView`, gizmo-settings.ts).
 * - Keys handled here do not also reach the window-level stage-3 pad.
 * - `sceneEditScopeProps('scene-view')`: Delete / Backspace, Mod+D, F2 act on the selected entity
 *   while the tab has focus (SC06 hook; hierarchy/hierarchy-state.ts).
 * - States: output not running (no link), stage-3 view closed (with an Open button), waiting for
 *   the first frame.
 */
import { useEffect, useLayoutEffect, useRef, useSyncExternalStore, type ReactNode } from 'react';
import { useEngineEvent } from '../host/engine-client';
import { sceneTabPixelSize } from '../host/scene-tab-stream';
import { entityItems, sceneEditScopeProps, selectedEntityIds } from '../hierarchy/hierarchy-state';
import { getEditorScene, onEditorSceneReady } from '../scene/scene-boot';
import { subscribeEditorSceneView } from '../scene/use-editor-scene';
import {
  getAppSelection,
  getSelection,
  setSelection,
  subscribeSelection,
} from '../selection/selection';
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
import { drawOverlay } from './gizmo-draw';
import { boxCorners, gizmoLayout, pickEntity, type Handle } from './gizmo-math';
import {
  beginGizmoMove,
  gizmoTargetOf,
  highlightOf,
  pickablesOf,
  sceneWorlds,
} from './gizmo-scene';
import {
  SNAP_STEPS,
  getGizmoSettingsStore,
  setGizmoSettings,
  subscribeGizmoSettings,
  useGizmoSettings,
} from './gizmo-settings';
import { gizmoView, rayAt, viewCameraOf } from './gizmo-view';
import { getSceneTabClient } from './scene-tab-boot';
import {
  attachCanvasSceneTabClient,
  setViewSceneTabClient,
  statusSceneTabClient,
  subscribeFramesSceneTabClient,
  subscribeSceneTabClient,
} from './scene-tab-client';
import { attachSceneViewInput } from './scene-view-input';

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

  // SC04: the gizmo overlay + input (handles first, then pick / orbit), keys on the focused tab
  useEffect(() => {
    const el = rootRef.current;
    const canvas = canvasRef.current;
    const over = overlayRef.current;
    if (!el || !canvas || !over) return;
    const settings = getGizmoSettingsStore();
    const sel = getAppSelection();
    const store = () => getEditorScene()?.store ?? null;
    const selectedId = () => selectedEntityIds(getSelection(sel))[0] ?? null;

    const redraw = () => {
      const r = canvas.getBoundingClientRect();
      gizmoView.rect = { left: r.left, top: r.top, width: r.width, height: r.height };
      const live = statusSceneTabClient(c) === 'live';
      const vc = live ? viewCameraOf(c.camera, gizmoView.rect) : null;
      gizmoView.vc = vc;
      const dpr = window.devicePixelRatio || 1;
      const pw = Math.max(1, Math.round(r.width * dpr));
      const ph = Math.max(1, Math.round(r.height * dpr));
      if (over.width !== pw) over.width = pw;
      if (over.height !== ph) over.height = ph;
      const g = over.getContext('2d');
      const s = store();
      let layout = null;
      let box = null;
      let target: string | null = null;
      if (s && vc && settings.state.gizmos) {
        const worlds = sceneWorlds(s.doc.scene, s.doc.runtime);
        const id = selectedId();
        const t = gizmoTargetOf(s.doc.scene, worlds, id, settings.state.space);
        const hl = highlightOf(s.doc.scene, s.doc.runtime, worlds, id);
        box = hl ? boxCorners(hl) : null;
        layout = t ? gizmoLayout(vc, t.position, t.basis) : null;
        target = t?.id ?? null;
      }
      gizmoView.layout = layout;
      gizmoView.target = target;
      if (!g) return;
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      // V401: Gizmos off = no transform gizmo / selection box either (box, layout stay null)
      drawOverlay(g, vc, { box, gizmo: layout, hover: gizmoView.hover, active: gizmoView.active });
    };

    const input = attachSceneViewInput({
      canvas,
      root: el,
      send: (i) => sendStage3({ type: 'scene.input', input: i }),
      gizmo: () => gizmoView.layout,
      ray: (x, y) => rayAt(gizmoView, x, y),
      beginMove: (handle: Handle, ray) => {
        const s = store();
        if (!s) return null;
        const worlds = sceneWorlds(s.doc.scene, s.doc.runtime);
        const t = gizmoTargetOf(s.doc.scene, worlds, selectedId(), settings.state.space);
        return t ? beginGizmoMove(s, t, handle, ray, worlds) : null;
      },
      click: (ray) => {
        const s = store();
        if (!s || !ray) return;
        const worlds = sceneWorlds(s.doc.scene, s.doc.runtime);
        const hit = pickEntity(ray, pickablesOf(s.doc.scene, s.doc.runtime, worlds));
        // Unity: a click on empty space clears the selection
        setSelection(sel, hit ? entityItems([hit.id]) : []);
      },
      snap: () => ({ step: settings.state.snap, space: settings.state.space }),
      toggleSpace: () =>
        setGizmoSettings(settings, { space: settings.state.space === 'world' ? 'local' : 'world' }),
      setHandles: (hover, active) => {
        gizmoView.hover = hover;
        gizmoView.active = active;
        redraw();
      },
    });
    const offs = [
      subscribeFramesSceneTabClient(c, redraw),
      subscribeSceneTabClient(c, redraw),
      subscribeEditorSceneView(store, onEditorSceneReady, redraw),
      subscribeSelection(sel, redraw),
      subscribeGizmoSettings(settings, redraw),
    ];
    const ro = new ResizeObserver(redraw);
    ro.observe(canvas);
    redraw();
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
      input.detach();
      for (const off of offs) off();
      ro.disconnect();
      el.removeEventListener('keydown', stop);
      el.removeEventListener('pointerdown', focus);
      gizmoView.rect = null;
      gizmoView.vc = null;
      gizmoView.layout = null;
      gizmoView.target = null;
      gizmoView.hover = null;
      gizmoView.active = null;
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
          space={gizmo.space}
          snap={gizmo.snap}
          gizmos={gizmo.gizmos}
          viewMode={gizmo.viewMode}
          flags={gizmo.flags}
        />
      )}
      {overlay}
    </div>
  );
}

const TOOL_BUTTON =
  'border-vj-control-border inline-flex min-h-6 items-center rounded border px-2 text-xs hover:brightness-125';

/** Top left: the tool (Move, W), the gizmo axes (World / Local, X), the Cmd-snap step and the Gizmos toggle. */
function Toolbar({
  space,
  snap,
  gizmos,
  viewMode,
  flags,
}: {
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
        aria-pressed="true"
        title="Move tool (W)"
        data-testid="scene-view-tool-move"
        className={`${TOOL_BUTTON} bg-vj-control-on text-white`}
      >
        Move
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
