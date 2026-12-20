/**
 * The Game view dock tab (P404, PIE: decision 0015 Q106-Q109): the running world as the output
 * renders it (the Main Camera's view; one world, never a second simulation), streamed from the
 * output process like the Scene view tab (SC08: transferred ImageBitmaps into a `bitmaprenderer`
 * canvas) and only while the tab is visible. In Edit it shows the same world with the behaviours
 * paused. Input on the picture reaches that world: drag / wheel / A D W S move the Main Camera's
 * Orbit (C402), as in the output window; keys only while the tab has focus. SC03: with the MIDI
 * section's Keyboard device on, mapped keys feed a virtual MIDI device instead (midi/keymap.ts).
 *
 * GV01 (decision 0020): the toolbar's size menu (iPhone Camera = the output's frame, the default;
 * Free Aspect / 16:9 / 9:16 / 4:3 / 1920x1080 / 1080x1920 = a second Main Camera render at that
 * size for this tab only, `gameTab.preview`) and Scale slider (Fit, 1x..8x). The canvas keeps the
 * frame's aspect, fitted in the tab and zoomed by the scale (picture-zoom.ts); a middle or
 * Alt + left drag pans an overflowing picture, a plain left drag keeps orbiting the camera, and
 * camera drags are normalised by the shown picture. Both choices are editor preferences
 * (game-view-prefs.ts), never in the scene document.
 */
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { execCommand } from '../commands/registry';
import { attachMidiKeymap } from '../midi/keymap-attach';
import { getKeymapPrefsStore } from '../midi/keymap-prefs';
import { getWindowCommands } from '../commands/window-commands';
import { getEngineClient, useEngineEvent } from '../host/engine-client';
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
import { StartOutputButton } from '../ui/StartOutputButton';
import { Select } from '../kit/Select';
import { Slider } from '../kit/Slider';
import { getGameTabClient, setGameTabPreview } from './game-tab-boot';
import {
  GAME_VIEW_SCALE_MAX,
  GAME_VIEW_SIZES,
  getGameViewPrefsStore,
  previewRenderOf,
  setGameViewPrefs,
  useGameViewPrefs,
} from './game-view-prefs';
import { isPanDrag, mapDragToPicture, zoomPicture, type Pan } from './picture-zoom';
import { subscribeFramesSceneTabClient } from '../scene-view/scene-tab-client';
import type { Size } from '../host/render-resolution';
import type { PictureRect } from '../scene-view/picture-fit';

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
  const prefs = useGameViewPrefs();
  const [tabPx, setTabPx] = useState<Size | null>(null);
  const pan = useRef<Pan>({ x: 0, y: 0 });
  const rect = useRef<PictureRect>({ left: 0, top: 0, width: 0, height: 0 });
  const scale = useRef(prefs.scale);

  // GV01: the canvas at the fitted x scaled rect of its frame, moved by the pan
  const place = useCallback(() => {
    const el = rootRef.current;
    const cv = canvasRef.current;
    if (!el || !cv) return;
    const z = zoomPicture(
      el.clientWidth,
      el.clientHeight,
      cv.width,
      cv.height,
      scale.current,
      pan.current,
    );
    pan.current = z.pan;
    rect.current = z.rect;
    const st = cv.style;
    st.position = 'absolute';
    st.left = `${z.rect.left}px`;
    st.top = `${z.rect.top}px`;
    st.width = `${z.rect.width}px`;
    st.height = `${z.rect.height}px`;
  }, []);
  useLayoutEffect(() => {
    scale.current = prefs.scale;
    if (prefs.scale < 1) pan.current = { x: 0, y: 0 };
    place();
  }, [prefs.scale, place]);
  useEffect(() => subscribeFramesSceneTabClient(c, place), [c, place]);

  // GV01: what the output renders for this tab (null = its own frame, copied)
  useEffect(() => {
    setGameTabPreview(previewRenderOf(prefs.size, tabPx));
  }, [prefs.size, tabPx]);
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
      const px = shown ? sceneTabPixelSize(r.width, r.height, window.devicePixelRatio) : null;
      setViewSceneTabClient(c, px);
      if (px)
        setTabPx((was) => (was && was.width === px.width && was.height === px.height ? was : px));
      place();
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
  }, [c, place]);

  // input on the picture -> the world (`stage3.input`); keys while this tab has focus only
  useEffect(() => {
    const el = rootRef.current;
    if (!el) return;
    // GV01: middle / Alt drags pan the zoomed picture (caught before the camera input below)
    let panning: { id: number; x: number; y: number } | null = null;
    const onPanDown = (e: PointerEvent) => {
      if (!isPanDrag(e)) return;
      e.stopImmediatePropagation();
      e.preventDefault();
      el.focus({ preventScroll: true });
      panning = { id: e.pointerId, x: e.clientX, y: e.clientY };
      el.setPointerCapture(e.pointerId);
    };
    const onPanMove = (e: PointerEvent) => {
      if (!panning || e.pointerId !== panning.id) return;
      e.stopImmediatePropagation();
      pan.current = {
        x: pan.current.x + e.clientX - panning.x,
        y: pan.current.y + e.clientY - panning.y,
      };
      panning.x = e.clientX;
      panning.y = e.clientY;
      place();
    };
    const onPanUp = (e: PointerEvent) => {
      if (!panning || e.pointerId !== panning.id) return;
      e.stopImmediatePropagation();
      panning = null;
      if (el.hasPointerCapture(e.pointerId)) el.releasePointerCapture(e.pointerId);
    };
    el.addEventListener('pointerdown', onPanDown, { capture: true });
    el.addEventListener('pointermove', onPanMove, { capture: true });
    el.addEventListener('pointerup', onPanUp, { capture: true });
    el.addEventListener('pointercancel', onPanUp, { capture: true });
    const detach = attachStage3Input(
      el,
      (input) => sendStage3({ type: 'stage3.input', input: mapDragToPicture(input, rect.current) }),
      () => mode.current,
      (id) => void execCommand(getWindowCommands(), id),
      el,
    );
    // SC03: the MIDI debug keymap (off by default; a mapped key is consumed before the keys above)
    const detachMidiKeys = attachMidiKeymap(el, getKeymapPrefsStore(), (data) =>
      getEngineClient().send({ type: 'midi.virtual', data: [...data] }),
    );
    const focus = () => el.focus({ preventScroll: true });
    el.addEventListener('pointerdown', focus);
    return () => {
      detachMidiKeys();
      el.removeEventListener('pointerdown', focus);
      el.removeEventListener('pointerdown', onPanDown, { capture: true });
      el.removeEventListener('pointermove', onPanMove, { capture: true });
      el.removeEventListener('pointerup', onPanUp, { capture: true });
      el.removeEventListener('pointercancel', onPanUp, { capture: true });
      detach();
    };
  }, [place]);

  return (
    <div style={{ position: 'relative', width: '100%', height: '100%' }}>
      <div
        ref={rootRef}
        tabIndex={0}
        data-testid="game-view"
        data-status={status}
        data-size={prefs.size}
        data-scale={prefs.scale}
        className="rr-viewport"
      >
        <canvas ref={canvasRef} data-testid="game-view-canvas" className="rr-viewport-canvas" />
        <div className="rr-overlay-note rr-overlay-note-tl">{playLabel(play)}</div>
        {status !== 'live' && (
          <div className="rr-viewport-center rr-viewport-stack">
            <div>
              {status === 'unlinked' ? 'Output not running' : 'Waiting for the first frame'}
            </div>
            {status === 'unlinked' && <StartOutputButton />}
          </div>
        )}
      </div>
      <GameViewToolbar size={prefs.size} scale={prefs.scale} />
    </div>
  );
}

const SIZE_OPTIONS = GAME_VIEW_SIZES.map((e) => ({ value: e.id, label: e.label }));

/** GV01: top right, outside the picture's input: the size menu and the Scale slider. */
export function GameViewToolbar({ size, scale }: { size: string; scale: number }) {
  const store = getGameViewPrefsStore();
  return (
    <div
      data-testid="game-view-toolbar"
      className="rr-scene-toolbar"
      style={{ left: 'auto', right: 'var(--vj-space-2)' }}
    >
      <span className="rr-toolbar-field">
        <span id="game-view-size-label">Size</span>
        <Select
          testId="game-view-size"
          aria-labelledby="game-view-size-label"
          tip="Game view size (this tab only; the output window keeps its own)"
          options={SIZE_OPTIONS}
          value={size}
          onChange={(v) => setGameViewPrefs(store, { size: v })}
        />
      </span>
      <span className="rr-toolbar-field" style={{ minWidth: 180 }}>
        <span>Scale</span>
        <Slider
          testId="game-view-scale"
          label="Scale"
          min={0}
          max={GAME_VIEW_SCALE_MAX}
          step={1}
          typed={false}
          value={scale}
          valueText={(v) => (v < 1 ? 'Fit' : `${v}x`)}
          onChange={(v) => setGameViewPrefs(store, { scale: v })}
        />
        <span data-testid="game-view-scale-text">{scale < 1 ? 'Fit' : `${scale}x`}</span>
      </span>
    </div>
  );
}
