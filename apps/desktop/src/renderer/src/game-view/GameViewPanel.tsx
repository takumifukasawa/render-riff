/**
 * The Game view dock tab (P404, PIE: decision 0015 Q106-Q109): the running world as the output
 * renders it (the Main Camera's view; one world, never a second simulation), streamed from the
 * output process like the Scene view tab (SC08: transferred ImageBitmaps into a `bitmaprenderer`
 * canvas) and only while the tab is visible. In Edit it shows the same world with the behaviours
 * paused. Input on the picture reaches that world: drag / wheel / A D W S move the Main Camera's
 * Orbit (C402), as in the output window; keys only while the tab has focus.
 *
 * The canvas keeps the frame's aspect (letterboxed in the tab, `object-fit: contain`).
 */
import { useEffect, useLayoutEffect, useRef, useSyncExternalStore } from 'react';
import { execCommand } from '../commands/registry';
import { getWindowCommands } from '../commands/window-commands';
import { useEngineEvent } from '../host/engine-client';
import { sceneTabPixelSize } from '../host/scene-tab-stream';
import { usePlayState } from '../play/play-commands';
import { playLabel } from '../play/play-mode';
import {
  attachCanvasSceneTabClient,
  setViewSceneTabClient,
  statusSceneTabClient,
  subscribeSceneTabClient,
} from '../scene-view/scene-tab-client';
import { sendStage3 } from '../stage3/stage3-shell';
import { attachStage3Input } from '../stage3/view/input';
import type { CameraMode } from '../stage3/camera/camera-rig';
import { getGameTabClient } from './game-tab-boot';

export function GameViewPanel() {
  const c = getGameTabClient();
  const rootRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const status = useSyncExternalStore(
    (cb) => subscribeSceneTabClient(c, cb),
    () => statusSceneTabClient(c),
  );
  const play = usePlayState();
  const hud = useEngineEvent('hud.tick');
  const mode = useRef<CameraMode | null>(null);
  useEffect(() => {
    mode.current = hud?.stage3?.state.mode ?? null;
  }, [hud]);

  useLayoutEffect(() => {
    attachCanvasSceneTabClient(c, canvasRef.current);
    return () => attachCanvasSceneTabClient(c, null);
  }, [c]);

  // the tab's pixel size, null while it is not shown (another tab in front, closed, window hidden)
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
    window.addEventListener('resize', measure);
    measure();
    return () => {
      ro.disconnect();
      document.removeEventListener('visibilitychange', measure);
      window.removeEventListener('resize', measure);
      setViewSceneTabClient(c, null);
    };
  }, [c]);

  // input on the picture -> the world (`stage3.input`); keys while this tab has focus only
  useEffect(() => {
    const el = rootRef.current;
    if (!el) return;
    const detach = attachStage3Input(
      el,
      (input) => sendStage3({ type: 'stage3.input', input }),
      () => mode.current,
      (id) => void execCommand(getWindowCommands(), id),
      el,
    );
    const focus = () => el.focus({ preventScroll: true });
    el.addEventListener('pointerdown', focus);
    return () => {
      el.removeEventListener('pointerdown', focus);
      detach();
    };
  }, []);

  return (
    <div
      ref={rootRef}
      tabIndex={0}
      data-testid="game-view"
      data-status={status}
      className="relative h-full w-full overflow-hidden bg-black outline-none focus-visible:outline focus-visible:outline-1 focus-visible:outline-[var(--vj-control-border)]"
    >
      <canvas
        ref={canvasRef}
        data-testid="game-view-canvas"
        className="absolute inset-0 h-full w-full object-contain"
      />
      <div className="pointer-events-none absolute top-1 left-1 rounded bg-black/70 px-1.5 py-0.5 text-[11px] text-neutral-200">
        {playLabel(play)}
      </div>
      {status !== 'live' && (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center text-xs text-neutral-300">
          {status === 'unlinked' ? 'Output not running' : 'Waiting for the first frame'}
        </div>
      )}
    </div>
  );
}
