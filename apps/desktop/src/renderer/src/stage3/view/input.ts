/**
 * Stage-3 shortcuts and free-camera input. Key predicates are pure (input.test.ts); `attachInput`
 * binds them to the DOM.
 *
 * - Cmd/Ctrl+Shift+<STAGE3_TOGGLE_KEY>: show / hide the stage-3 view (over the stage-1 visual).
 * - V (when no text field / editor has focus) or Cmd/Ctrl+Shift+V (always): phone <-> free view.
 * - Free camera: left drag = orbit, right drag or Shift+left drag = pan, wheel = zoom;
 *   keys (no text focus) W/S = dolly, A/D = orbit, Q/E = up/down, F = re-frame the phone.
 * - Any view (no text focus, no modifiers): C = place the M2 cube in front of the phone (again =
 *   re-place), B = cycle the background debug view (off / depth / occlusion / points), O = cycle
 *   the orientation mode (landscape / lock / 4-way).
 */
import { STAGE3_TOGGLE_KEY } from '../../../../shared/stage3-toggle';
import type { CameraRig } from '../camera/camera-rig';

const mod = (e: Pick<KeyboardEvent, 'metaKey' | 'ctrlKey'>): boolean =>
  Boolean(e.metaKey || e.ctrlKey);

type KeyLike = Pick<KeyboardEvent, 'key' | 'metaKey' | 'ctrlKey' | 'shiftKey' | 'altKey'>;

export function isStage3Toggle(e: KeyLike): boolean {
  return mod(e) && Boolean(e.shiftKey) && !e.altKey && e.key.toLowerCase() === STAGE3_TOGGLE_KEY;
}

/** `editable`: the event target is a text input / contenteditable (the code editor). */
export function isViewSwitch(e: KeyLike, editable: boolean): boolean {
  if (e.key.toLowerCase() !== 'v' || e.altKey) return false;
  if (mod(e)) return Boolean(e.shiftKey);
  return !editable && !e.shiftKey;
}

export function isEditableTarget(t: EventTarget | null): boolean {
  const el = t as (HTMLElement & { isContentEditable?: boolean }) | null;
  if (!el || typeof el.tagName !== 'string') return false;
  if (el.isContentEditable) return true;
  const tag = el.tagName.toLowerCase();
  return tag === 'input' || tag === 'textarea' || tag === 'select';
}

/** Free-camera key -> action (null when the key is not a camera key). */
export function freeCameraKey(
  key: string,
): { dolly?: number; yaw?: number; lift?: number; reframe?: true } | null {
  switch (key.toLowerCase()) {
    case 'w':
      return { dolly: 0.15 };
    case 's':
      return { dolly: -0.15 };
    case 'a':
      return { yaw: -0.08 };
    case 'd':
      return { yaw: 0.08 };
    case 'q':
      return { lift: -0.1 };
    case 'e':
      return { lift: 0.1 };
    case 'f':
      return { reframe: true };
    default:
      return null;
  }
}

export type Stage3Action = 'placeCube' | 'cycleDebug' | 'cycleOrientation';

/** View-independent stage-3 key -> action (null when not one). */
export function stage3ActionKey(e: KeyLike, editable: boolean): Stage3Action | null {
  if (editable || mod(e) || e.altKey || e.shiftKey) return null;
  switch (e.key.toLowerCase()) {
    case 'c':
      return 'placeCube';
    case 'b':
      return 'cycleDebug';
    case 'o':
      return 'cycleOrientation';
    default:
      return null;
  }
}

/** Binds mouse (on `canvas`) and keys (window) to the rig. Returns the detach function. */
export function attachInput(
  canvas: HTMLCanvasElement,
  rig: CameraRig,
  onChange: () => void,
  onAction: (a: Stage3Action) => void = () => {},
): () => void {
  let drag: { x: number; y: number; pan: boolean } | null = null;
  const onDown = (e: PointerEvent) => {
    drag = { x: e.clientX, y: e.clientY, pan: e.button === 2 || e.shiftKey };
    canvas.setPointerCapture(e.pointerId);
  };
  const onMove = (e: PointerEvent) => {
    if (!drag || rig.mode !== 'free') return;
    const dx = e.clientX - drag.x;
    const dy = e.clientY - drag.y;
    drag.x = e.clientX;
    drag.y = e.clientY;
    if (drag.pan) {
      const k = (rig.free.state.distance / Math.max(1, canvas.clientHeight)) * 0.8;
      rig.free.pan(-dx * k, dy * k);
    } else {
      rig.free.orbit(-dx * 0.005, dy * 0.005);
    }
  };
  const onUp = (e: PointerEvent) => {
    drag = null;
    if (canvas.hasPointerCapture(e.pointerId)) canvas.releasePointerCapture(e.pointerId);
  };
  const onWheel = (e: WheelEvent) => {
    if (rig.mode !== 'free') return;
    e.preventDefault();
    rig.free.zoom(Math.exp(e.deltaY * 0.001));
  };
  const onContext = (e: MouseEvent) => e.preventDefault();
  const onKey = (e: KeyboardEvent) => {
    const editable = isEditableTarget(e.target);
    if (isViewSwitch(e, editable)) {
      e.preventDefault();
      rig.toggle();
      onChange();
      return;
    }
    const action = stage3ActionKey(e, editable);
    if (action) {
      e.preventDefault();
      onAction(action);
      return;
    }
    if (editable || mod(e) || e.altKey || rig.mode !== 'free') return;
    const a = freeCameraKey(e.key);
    if (!a) return;
    e.preventDefault();
    if (a.dolly) rig.free.dolly(a.dolly);
    if (a.yaw) rig.free.orbit(a.yaw, 0);
    if (a.lift) rig.free.pan(0, a.lift);
    if (a.reframe) rig.reframe();
  };
  canvas.addEventListener('pointerdown', onDown);
  canvas.addEventListener('pointermove', onMove);
  canvas.addEventListener('pointerup', onUp);
  canvas.addEventListener('wheel', onWheel, { passive: false });
  canvas.addEventListener('contextmenu', onContext);
  window.addEventListener('keydown', onKey);
  return () => {
    canvas.removeEventListener('pointerdown', onDown);
    canvas.removeEventListener('pointermove', onMove);
    canvas.removeEventListener('pointerup', onUp);
    canvas.removeEventListener('wheel', onWheel);
    canvas.removeEventListener('contextmenu', onContext);
    window.removeEventListener('keydown', onKey);
  };
}
