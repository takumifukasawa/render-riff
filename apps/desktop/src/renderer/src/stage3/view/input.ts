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
import type { CameraMode, CameraRig } from '../camera/camera-rig';
import { toggleCameraRig, modeCameraRig, reframeCameraRig } from '../camera/camera-rig';
import type { FreeCamera } from '../camera/free-camera';
import {
  dollyFreeCamera,
  orbitFreeCamera,
  panFreeCamera,
  zoomFreeCamera,
} from '../camera/free-camera';
import type { Stage3Input } from '../../host/protocol';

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

/** What `applyStage3Input` drives: the rig and the view-independent key actions. */
export interface Stage3InputTarget {
  rig: CameraRig;
  act(a: Stage3Action): void;
}

/**
 * Apply a camera input (keys / drag / wheel) to a free camera; `reframe` handles F. Returns false
 * for inputs that are not camera moves (view switch, actions). Shared by the game view's rig and
 * the scene view's own camera (T421).
 */
export function applyFreeCameraInput(
  free: FreeCamera,
  i: Stage3Input,
  reframe: () => void,
): boolean {
  switch (i.kind) {
    case 'cameraKey':
      if (i.dolly) dollyFreeCamera(free, i.dolly);
      if (i.yaw) orbitFreeCamera(free, i.yaw, 0);
      if (i.lift) panFreeCamera(free, 0, i.lift);
      if (i.reframe) reframe();
      return true;
    case 'drag': {
      if (i.pan) {
        const k = (free.state.distance / Math.max(1, i.viewHeight)) * 0.8;
        panFreeCamera(free, -i.dx * k, i.dy * k);
      } else {
        orbitFreeCamera(free, -i.dx * 0.005, i.dy * 0.005);
      }
      return true;
    }
    case 'wheel':
      zoomFreeCamera(free, Math.exp(i.deltaY * 0.001));
      return true;
    default:
      return false;
  }
}

/**
 * Engine side: apply one input message (protocol `stage3.input`) to the rig. Camera moves apply
 * in the free view only (the UI may not know the mode yet when it sends).
 */
export function applyStage3Input(t: Stage3InputTarget, i: Stage3Input): void {
  const rig = t.rig;
  if (i.kind === 'viewSwitch') toggleCameraRig(rig);
  else if (i.kind === 'action') t.act(i.action);
  else if (modeCameraRig(rig) === 'free')
    applyFreeCameraInput(rig.free, i, () => reframeCameraRig(rig));
}

/**
 * UI side: bind mouse (on `canvas`: the output canvas, or the editor's input pad, T411) and keys
 * (window) and turn them into input messages. `mode` is the UI's best knowledge of the camera
 * mode (it only decides preventDefault and whether a drag / wheel is worth sending; the engine
 * re-checks). Returns the detach function.
 */
export function attachStage3Input(
  canvas: HTMLElement,
  send: (i: Stage3Input) => void,
  mode: () => CameraMode,
  /** Where keys are read (default this page's window; a monitor window for the scene view). */
  keys: Pick<Window, 'addEventListener' | 'removeEventListener'> = window,
): () => void {
  let drag: { x: number; y: number; pan: boolean } | null = null;
  const onDown = (e: PointerEvent) => {
    drag = { x: e.clientX, y: e.clientY, pan: e.button === 2 || e.shiftKey };
    canvas.setPointerCapture(e.pointerId);
  };
  const onMove = (e: PointerEvent) => {
    if (!drag || mode() !== 'free') return;
    const dx = e.clientX - drag.x;
    const dy = e.clientY - drag.y;
    drag.x = e.clientX;
    drag.y = e.clientY;
    send({ kind: 'drag', dx, dy, pan: drag.pan, viewHeight: canvas.clientHeight });
  };
  const onUp = (e: PointerEvent) => {
    drag = null;
    if (canvas.hasPointerCapture(e.pointerId)) canvas.releasePointerCapture(e.pointerId);
  };
  const onWheel = (e: WheelEvent) => {
    if (mode() !== 'free') return;
    e.preventDefault();
    send({ kind: 'wheel', deltaY: e.deltaY });
  };
  const onContext = (e: MouseEvent) => e.preventDefault();
  const onKey = (e: KeyboardEvent) => {
    const editable = isEditableTarget(e.target);
    if (isViewSwitch(e, editable)) {
      e.preventDefault();
      send({ kind: 'viewSwitch' });
      return;
    }
    const action = stage3ActionKey(e, editable);
    if (action) {
      e.preventDefault();
      send({ kind: 'action', action });
      return;
    }
    if (editable || mod(e) || e.altKey || mode() !== 'free') return;
    const a = freeCameraKey(e.key);
    if (!a) return;
    e.preventDefault();
    send({ kind: 'cameraKey', ...a });
  };
  canvas.addEventListener('pointerdown', onDown);
  canvas.addEventListener('pointermove', onMove);
  canvas.addEventListener('pointerup', onUp);
  canvas.addEventListener('wheel', onWheel, { passive: false });
  canvas.addEventListener('contextmenu', onContext);
  keys.addEventListener('keydown', onKey);
  return () => {
    canvas.removeEventListener('pointerdown', onDown);
    canvas.removeEventListener('pointermove', onMove);
    canvas.removeEventListener('pointerup', onUp);
    canvas.removeEventListener('wheel', onWheel);
    canvas.removeEventListener('contextmenu', onContext);
    keys.removeEventListener('keydown', onKey);
  };
}

/** Binds mouse (on `canvas`) and keys (window) straight to the rig (same page, no messages). */
export function attachInput(
  canvas: HTMLCanvasElement,
  rig: CameraRig,
  onChange: () => void,
  onAction: (a: Stage3Action) => void = () => {},
): () => void {
  return attachStage3Input(
    canvas,
    (i) => {
      applyStage3Input({ rig, act: onAction }, i);
      if (i.kind === 'viewSwitch') onChange();
    },
    () => modeCameraRig(rig),
  );
}
