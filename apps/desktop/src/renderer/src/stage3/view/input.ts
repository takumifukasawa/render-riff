/**
 * Stage-3 shortcuts and free-camera input. Key predicates are pure (input.test.ts); `attachInput`
 * binds them to the DOM.
 *
 * - Cmd/Ctrl+Shift+<STAGE3_TOGGLE_KEY>: show / hide the stage-3 view (command `stage3.toggle`,
 *   bound in commands/keymap.ts; not here).
 * - V (when no text field / editor has focus): command `camera.next` (C401: the Main Camera's
 *   next virtual camera; Cmd/Ctrl+Shift+V and +Alt (previous) are keymap rows, commands/keymap.ts).
 * - Game view camera (C401): the input goes to the LIVE camera's Orbit params (scene-cameras.ts
 *   `applyOrbitInput`): left drag = yaw / pitch, wheel = distance, A/D = yaw, W/S = distance.
 *   Right / Shift drag (pan), Q/E and F are the Scene view's free camera only.
 * - Any view (no text focus, no modifiers): C = place the M2 cube in front of the phone (again =
 *   re-place), B = cycle the background debug view (off / depth / occlusion / points), O = cycle
 *   the orientation mode (landscape / lock / 4-way).
 */
import type { CameraMode } from '../camera/camera-rig';
import type { FreeCamera } from '../camera/free-camera';
import {
  dollyFreeCamera,
  lookPilot,
  movePilot,
  orbitFreeCamera,
  panFreeCamera,
  zoomFreeCamera,
} from '../camera/free-camera';
import type { Stage3Input } from '../../host/protocol';

const mod = (e: Pick<KeyboardEvent, 'metaKey' | 'ctrlKey'>): boolean =>
  Boolean(e.metaKey || e.ctrlKey);

type KeyLike = Pick<KeyboardEvent, 'key' | 'metaKey' | 'ctrlKey' | 'shiftKey' | 'altKey'>;

/**
 * The plain V key (`editable`: the event target is a text input / contenteditable, the code
 * editor): command `camera.next`. The modified chords are keymap rows (they work in text too).
 */
export function isViewSwitch(e: KeyLike, editable: boolean): boolean {
  if (e.key.toLowerCase() !== 'v' || e.altKey || mod(e) || e.shiftKey) return false;
  return !editable;
}

/** The command the plain V key runs (C401; was the phone / free switch). */
export const VIEW_SWITCH_COMMAND = 'camera.next';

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

/** What `applyStage3Input` drives: the game camera (C401: the live Orbit) and the key actions. */
export interface Stage3InputTarget {
  camera(i: Stage3Input): void;
  act(a: Stage3Action): void;
}

/**
 * Apply a camera input (keys / drag / wheel) to a free camera; `reframe` handles F. Returns false
 * for inputs that are not camera moves (view switch, actions). Shared by the game view's rig and
 * the scene view's own camera (T421).
 */
/** G402 pilot: radians per dragged pixel; metres per key step / per drag pixel (pan) / per wheel unit. */
export const PILOT_LOOK_RAD_PER_PX = 0.004;
export const PILOT_PAN_M_PER_PX = 0.01;
export const PILOT_WHEEL_M = 0.005;
/** The orbit camera's strafe key step (0.08 yaw units) mapped to metres (W / S = 0.15 m). */
export const PILOT_STRAFE_PER_YAW = 0.15 / 0.08;

/**
 * G402: input while the free camera is in Pilot mode: RMB / left drag = look about the camera's
 * own axes, Shift + left drag = move in its right / up plane, W S = forward / back, A D = strafe,
 * Q E = down / up (along its own axes), wheel = dolly forward / back (scroll up = ahead).
 */
export function applyPilotInput(free: FreeCamera, i: Stage3Input): boolean {
  const p = free.state.pilot;
  if (!p) return false;
  switch (i.kind) {
    case 'cameraKey':
      movePilot(p, (i.yaw ?? 0) * PILOT_STRAFE_PER_YAW, i.lift ?? 0, i.dolly ?? 0);
      return true;
    case 'drag':
      if (i.pan && !i.right) movePilot(p, -i.dx * PILOT_PAN_M_PER_PX, i.dy * PILOT_PAN_M_PER_PX, 0);
      else lookPilot(p, -i.dx * PILOT_LOOK_RAD_PER_PX, -i.dy * PILOT_LOOK_RAD_PER_PX);
      return true;
    case 'wheel':
      movePilot(p, 0, 0, -i.deltaY * PILOT_WHEEL_M);
      return true;
    default:
      return false;
  }
}

export function applyFreeCameraInput(
  free: FreeCamera,
  i: Stage3Input,
  reframe: () => void,
): boolean {
  if (free.state.pilot) {
    // G402: the in-place pose; F (reframe) does not apply while piloting
    return applyPilotInput(free, i);
  }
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
 * Engine side: apply one input message (protocol `stage3.input`): the C / B / O actions, else a
 * camera move for the live camera (it decides what it takes: the Orbit params, or nothing).
 */
export function applyStage3Input(t: Stage3InputTarget, i: Stage3Input): void {
  if (i.kind === 'action') t.act(i.action);
  else t.camera(i);
}

/**
 * UI side: bind mouse (on `canvas`: the output canvas, or the editor's input pad, T411) and keys
 * (window) and turn them into input messages; the V key runs `command(VIEW_SWITCH_COMMAND)`.
 * `mode` is the UI's best knowledge of the camera mode (it only decides preventDefault and
 * whether a drag / wheel is worth sending; the engine re-checks). `null` = not known yet (before
 * the first HUD tick after the view opened): send, as only a known `phone` mode makes the input
 * pointless (F407: a drag in that first 250 ms was dropped). Returns the detach function.
 */
export function attachStage3Input(
  canvas: HTMLElement,
  send: (i: Stage3Input) => void,
  mode: () => CameraMode | null,
  command: (id: string) => void,
  /** Where keys are read (default this page's window; a monitor window for the scene view). */
  keys: Pick<Window, 'addEventListener' | 'removeEventListener'> = window,
): () => void {
  let drag: { x: number; y: number; pan: boolean } | null = null;
  const onDown = (e: PointerEvent) => {
    drag = { x: e.clientX, y: e.clientY, pan: e.button === 2 || e.shiftKey };
    canvas.setPointerCapture(e.pointerId);
  };
  const onMove = (e: PointerEvent) => {
    if (!drag || mode() === 'phone') return;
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
    if (mode() === 'phone') return;
    e.preventDefault();
    send({ kind: 'wheel', deltaY: e.deltaY });
  };
  const onContext = (e: MouseEvent) => e.preventDefault();
  const onKey = (e: KeyboardEvent) => {
    const editable = isEditableTarget(e.target);
    if (isViewSwitch(e, editable)) {
      e.preventDefault();
      command(VIEW_SWITCH_COMMAND);
      return;
    }
    const action = stage3ActionKey(e, editable);
    if (action) {
      e.preventDefault();
      send({ kind: 'action', action });
      return;
    }
    if (editable || mod(e) || e.altKey || mode() === 'phone') return;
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

/** Binds mouse (on `canvas`) and keys (window) straight to `target` (same page, no messages). */
export function attachInput(
  canvas: HTMLCanvasElement,
  target: Stage3InputTarget,
  mode: () => CameraMode,
  command: (id: string) => void = () => {},
): () => void {
  return attachStage3Input(canvas, (i) => applyStage3Input(target, i), mode, command);
}
