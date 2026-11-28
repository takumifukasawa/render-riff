/**
 * The Scene view dock tab (SC08, decision 0014 addendum Q16): the output window renders the scene
 * view at this tab's pixel size (aspect; at most the render preset x the scene-view scale, at its
 * rate divisor) and streams each frame as a transferred ImageBitmap; it is shown here with a
 * `bitmaprenderer` canvas (CSS stretches it to the tab: same aspect, so no distortion).
 *
 * - Size / visibility: a ResizeObserver on the tab (0 x 0 = hidden: another tab in front, panel
 *   closed, a layout without it) and the page's visibility; the client debounces resizes.
 * - Input while the tab has focus (click focuses it): free camera drag / wheel / W A S D Q E F,
 *   and the C / B / O actions, as `scene.input` (the same path as the scene monitor window). Keys
 *   handled here do not also reach the window-level stage-3 pad.
 * - `sceneEditScopeProps('scene-view')`: Delete / Backspace, Mod+D, F2 act on the selected entity
 *   while the tab has focus (SC06 hook; hierarchy/hierarchy-state.ts).
 * - States: output not running (no link), stage-3 view closed (with an Open button), waiting for
 *   the first frame. Selected-entity highlight: not yet (SC04 gizmo).
 */
import { useEffect, useLayoutEffect, useRef, useSyncExternalStore, type ReactNode } from 'react';
import { useEngineEvent } from '../host/engine-client';
import { sceneTabPixelSize } from '../host/scene-tab-stream';
import { sceneEditScopeProps } from '../hierarchy/hierarchy-state';
import { sendStage3 } from '../stage3/stage3-shell';
import { attachStage3Input } from '../stage3/view/input';
import { getSceneTabClient } from './scene-tab-boot';
import {
  attachCanvasSceneTabClient,
  setViewSceneTabClient,
  statusSceneTabClient,
  subscribeSceneTabClient,
} from './scene-tab-client';

export function SceneViewPanel() {
  const c = getSceneTabClient();
  const rootRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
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

  // free camera input while the tab has focus (keys) / under the pointer (drag, wheel)
  useEffect(() => {
    const el = rootRef.current;
    const canvas = canvasRef.current;
    if (!el || !canvas) return;
    // pointer on the picture only (it captures the pointer: the overlay's buttons must not be
    // under it), keys on the focused tab
    const detach = attachStage3Input(
      canvas,
      (input) => sendStage3({ type: 'scene.input', input }),
      () => 'free',
      el,
    );
    // a key the scene view used is not also a game-view key (the stage-3 pad listens on window)
    const stop = (e: KeyboardEvent) => {
      if (e.defaultPrevented) e.stopPropagation();
    };
    const focus = () => el.focus({ preventScroll: true });
    el.addEventListener('keydown', stop);
    el.addEventListener('pointerdown', focus);
    return () => {
      detach();
      el.removeEventListener('keydown', stop);
      el.removeEventListener('pointerdown', focus);
    };
  }, []);

  const overlay =
    status === 'unlinked' ? (
      <Notice title="Output not running" detail="The output window is closed or reloading." />
    ) : !stage3Open ? (
      <Notice title="Stage-3 view is closed" detail="The scene view shows the stage-3 scene.">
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
      {overlay}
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
