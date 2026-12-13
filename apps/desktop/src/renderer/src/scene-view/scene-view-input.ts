/**
 * EDITOR window, Scene view tab (SC04): pointer + keys of the tab, Unity style. Replaces the
 * plain free-camera binding of SC08 (`attachStage3Input`) for the tab; the scene monitor window
 * keeps that one.
 *
 * Pointer on the picture (left button):
 * 1. On a gizmo handle (hit-tested in the editor against the shown frame's camera): drag moves /
 *    rotates (G401) the selected entity (live; one undo step on release; Escape cancels and
 *    restores; Cmd / Ctrl held = snap).
 * 2. Elsewhere: a drag (> CLICK_SLOP_PX) orbits the scene camera as before; a click (no drag)
 *    picks the icon (G401) or the entity under the cursor, or clears the selection on empty space.
 * G401 Pilot: every camera drag (left / right / Shift, from press to release) and wheel step is
 * reported through `navigate` (the pilot batches each gesture into one transaction).
 * Right drag or Shift+left drag = pan (as before); while the right button is held W A S D Q E
 * fly (scene-view-keys.ts). Wheel = zoom. Hovering a handle highlights it.
 *
 * Keys on the focused tab: scene-view-keys.ts (W Move / E Rotate tool, X world / local, Escape
 * cancels a drag, else `escape` (leave Pilot)). Keys this handler used get preventDefault (the panel then stops them from reaching the
 * window-level stage-3 pad).
 */
import { execCommand } from '../commands/registry';
import { getWindowCommands } from '../commands/window-commands';
import type { Stage3Input } from '../host/protocol';
import { isEditableTarget } from '../stage3/view/input';
import type { Ray, Snap, V2 } from './gizmo-math';
import type { GizmoMove } from './gizmo-scene';
import type { ToolHandle } from './gizmo-view';
import { sceneViewKey } from './scene-view-keys';

/** A press that moves less than this (CSS px) before release is a click (pick), not an orbit. */
export const CLICK_SLOP_PX = 4;

/**
 * RF04: during a press (gizmo drag, camera drag) the pointer is read from `pointerrawupdate` too.
 * Chromium dispatches `pointermove` aligned to the page's next frame (measured 5-6 ms after the OS
 * event at 120 Hz), so each edit reached the output just after the output's own frame tick had
 * started and waited almost a whole output frame (7.9 ms of 8.3); a raw update is dispatched when
 * the OS event arrives. Raw updates closer than this (ms) to the last one used are skipped (a
 * 1 kHz mouse must not send 1000 edits / s); the frame-aligned `pointermove` still brings the
 * latest point every frame.
 */
export const RAW_MIN_INTERVAL_MS = 4;

/** RF04: which pointer samples of a press are used (see RAW_MIN_INTERVAL_MS). Plain data. */
export type PressGate = { x: number; y: number; rawAt: number };

export function createPressGate(x: number, y: number): PressGate {
  return { x, y, rawAt: -Infinity };
}

/**
 * Use this sample? Not when it is the point already used (a `pointermove` repeating a raw
 * update), nor a raw update within RAW_MIN_INTERVAL_MS of the last raw one used.
 */
export function admitPressGate(
  g: PressGate,
  raw: boolean,
  x: number,
  y: number,
  t: number,
): boolean {
  if (x === g.x && y === g.y) return false;
  if (raw && t - g.rawAt < RAW_MIN_INTERVAL_MS) return false;
  if (raw) g.rawAt = t;
  g.x = x;
  g.y = y;
  return true;
}

export type SceneViewInputDeps = {
  /** The picture (pointer events; it captures the pointer). */
  canvas: HTMLElement;
  /** The focusable tab root (keys). */
  root: HTMLElement;
  send(i: Stage3Input): void;
  /** The gizmo handle (move or rotate) under a point of the picture now (null: none). */
  hit(at: V2): ToolHandle | null;
  /** The world ray under a point of the picture (CSS px inside it), null without a frame. */
  ray(x: number, y: number): Ray | null;
  /** Start moving / rotating the selected entity with `handle` (null: cannot). */
  beginMove(handle: ToolHandle, ray: Ray, at: V2): GizmoMove | null;
  /** A click (no drag) at a point: pick or clear. */
  click(at: V2, ray: Ray | null): void;
  snap(): Snap;
  toggleSpace(): void;
  /** Hover / drag state for drawing. */
  setHandles(hover: ToolHandle | null, active: ToolHandle | null): void;
  /** G401: a camera gesture began / ended, or a wheel step (Pilot batching). */
  navigate?(what: 'press' | 'release' | 'wheel'): void;
  /** G401: Escape with no gizmo drag (leave Pilot); true = it was used. */
  escape?(): boolean;
};

type Press =
  | { kind: 'move'; id: number; move: GizmoMove; cancelled: boolean }
  | { kind: 'pending'; id: number; x0: number; y0: number; x: number; y: number }
  | { kind: 'camera'; id: number; x: number; y: number; pan: boolean; right: boolean };

export type SceneViewInput = {
  /** The right button is held on the picture (fly keys). */
  readonly rmb: () => boolean;
  /** A gizmo drag is in progress. */
  readonly dragging: () => boolean;
  detach(): void;
};

export function attachSceneViewInput(d: SceneViewInputDeps): SceneViewInput {
  const { canvas, root } = d;
  let press: Press | null = null;
  /** RF04: the samples of the current press already used (raw updates + frame-aligned moves). */
  let gate: PressGate | null = null;
  let rmb = false;
  let hover: ToolHandle | null = null;

  const local = (e: { clientX: number; clientY: number }) => {
    const r = canvas.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };
  const snapOf = (e: { metaKey: boolean; ctrlKey: boolean }) =>
    e.metaKey || e.ctrlKey ? d.snap() : null;
  const setHover = (h: ToolHandle | null) => {
    if (h === hover) return;
    hover = h;
    canvas.style.cursor = h ? 'pointer' : '';
    d.setHandles(hover, press?.kind === 'move' ? press.move.handle : null);
  };
  const capture = (id: number) => {
    try {
      canvas.setPointerCapture(id);
    } catch {
      /* a synthetic / finished pointer */
    }
  };
  const release = (id: number) => {
    if (canvas.hasPointerCapture?.(id)) canvas.releasePointerCapture(id);
  };
  /** `lost`: the capture was taken away (a record drag cancels, a scene drag keeps, 0031 D6). */
  const finishMove = (how: 'end' | 'cancel' | 'lost') => {
    if (press?.kind !== 'move') return;
    const p = press;
    press = null;
    if (!p.cancelled) {
      if (how === 'cancel') p.move.cancel();
      else if (how === 'lost' && p.move.lost) p.move.lost();
      else p.move.end();
    }
    d.setHandles(hover, null);
  };

  const onDown = (e: PointerEvent) => {
    if (press) return; // a second button during a press: ignored
    gate = createPressGate(e.clientX, e.clientY);
    const at = local(e);
    if (e.button === 2) rmb = true;
    if (e.button === 0 && !e.shiftKey) {
      const h = d.hit(at);
      const ray = h ? d.ray(at.x, at.y) : null;
      const move = h && ray ? d.beginMove(h, ray, at) : null;
      if (move) {
        press = { kind: 'move', id: e.pointerId, move, cancelled: false };
        capture(e.pointerId);
        d.setHandles(hover, move.handle);
        e.preventDefault();
        return;
      }
      press = {
        kind: 'pending',
        id: e.pointerId,
        x0: e.clientX,
        y0: e.clientY,
        x: e.clientX,
        y: e.clientY,
      };
    } else {
      press = {
        kind: 'camera',
        id: e.pointerId,
        x: e.clientX,
        y: e.clientY,
        pan: e.button === 2 || e.shiftKey,
        right: e.button === 2,
      };
      d.navigate?.('press');
    }
    capture(e.pointerId);
  };

  const sendDrag = (dx: number, dy: number, pan: boolean, right: boolean) =>
    d.send({
      kind: 'drag',
      dx,
      dy,
      pan,
      viewHeight: canvas.clientHeight,
      ...(right ? { right: true as const } : {}),
    });

  const onMove = (e: PointerEvent) => {
    const p = press;
    if (!p) {
      if (e.type === 'pointermove') setHover(d.hit(local(e)));
      return;
    }
    if (e.pointerId !== p.id) return;
    if (
      gate &&
      !admitPressGate(gate, e.type === 'pointerrawupdate', e.clientX, e.clientY, e.timeStamp)
    )
      return;
    if (p.kind === 'move') {
      if (p.cancelled) return;
      const at = local(e);
      const ray = d.ray(at.x, at.y);
      if (ray) p.move.update(ray, snapOf(e), at);
      return;
    }
    if (p.kind === 'pending') {
      if (Math.hypot(e.clientX - p.x0, e.clientY - p.y0) <= CLICK_SLOP_PX) return;
      // a drag on empty space: orbit, from where it was pressed
      press = { kind: 'camera', id: p.id, x: e.clientX, y: e.clientY, pan: false, right: false };
      d.navigate?.('press');
      sendDrag(e.clientX - p.x, e.clientY - p.y, false, false);
      return;
    }
    const dx = e.clientX - p.x;
    const dy = e.clientY - p.y;
    p.x = e.clientX;
    p.y = e.clientY;
    sendDrag(dx, dy, p.pan, p.right);
  };

  const onUp = (e: PointerEvent) => {
    if (e.button === 2) rmb = false;
    const p = press;
    if (!p || e.pointerId !== p.id) return;
    if (p.kind === 'move') finishMove('end');
    else {
      press = null;
      if (p.kind === 'pending') {
        const at = local(e);
        d.click(at, d.ray(at.x, at.y));
      } else d.navigate?.('release');
    }
    release(e.pointerId);
  };

  // the pointer was taken away (window lost focus, capture released): a scene drag keeps what was
  // done (R412), a record drag is cancelled (0031 D6: `GizmoMove.lost`)
  const endCamera = () => {
    if (press?.kind === 'camera') d.navigate?.('release');
    press = null;
  };
  const onLost = (e: PointerEvent) => {
    if (press && e.pointerId === press.id) {
      if (press.kind === 'move') finishMove('lost');
      else endCamera();
    }
    rmb = false;
  };
  const onCancel = (e: PointerEvent) => {
    if (press && e.pointerId === press.id) {
      if (press.kind === 'move') finishMove('cancel');
      else endCamera();
    }
    rmb = false;
  };
  const onLeave = () => {
    if (!press) setHover(null);
  };
  const onWheel = (e: WheelEvent) => {
    e.preventDefault();
    d.navigate?.('wheel');
    d.send({ kind: 'wheel', deltaY: e.deltaY });
  };
  const onContext = (e: MouseEvent) => e.preventDefault();

  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'Escape' && press?.kind === 'move' && !press.cancelled) {
      press.move.cancel();
      press.cancelled = true;
      d.setHandles(hover, null);
      e.preventDefault();
      return;
    }
    if (e.key === 'Escape' && !isEditableTarget(e.target) && d.escape?.()) {
      e.preventDefault();
      return;
    }
    const a = sceneViewKey(e, isEditableTarget(e.target), rmb);
    if (!a) return;
    e.preventDefault();
    if (a.kind === 'input') d.send(a.input);
    else if (a.kind === 'command') execCommand(getWindowCommands(), a.command);
    else if (a.kind === 'toggleSpace') d.toggleSpace();
    // 'swallow': nothing
  };
  const onBlur = () => {
    rmb = false;
  };

  canvas.addEventListener('pointerdown', onDown);
  canvas.addEventListener('pointermove', onMove);
  // RF04: not frame-aligned (see RAW_MIN_INTERVAL_MS); absent outside secure contexts / old engines
  canvas.addEventListener('pointerrawupdate', onMove as EventListener);
  canvas.addEventListener('pointerup', onUp);
  canvas.addEventListener('pointercancel', onCancel);
  canvas.addEventListener('lostpointercapture', onLost);
  canvas.addEventListener('pointerleave', onLeave);
  canvas.addEventListener('wheel', onWheel, { passive: false });
  canvas.addEventListener('contextmenu', onContext);
  root.addEventListener('keydown', onKey);
  window.addEventListener('blur', onBlur);
  return {
    rmb: () => rmb,
    dragging: () => press?.kind === 'move',
    detach: () => {
      if (press?.kind === 'move') finishMove('lost');
      else endCamera();
      press = null;
      canvas.removeEventListener('pointerdown', onDown);
      canvas.removeEventListener('pointermove', onMove);
      canvas.removeEventListener('pointerrawupdate', onMove as EventListener);
      canvas.removeEventListener('pointerup', onUp);
      canvas.removeEventListener('pointercancel', onCancel);
      canvas.removeEventListener('lostpointercapture', onLost);
      canvas.removeEventListener('pointerleave', onLeave);
      canvas.removeEventListener('wheel', onWheel);
      canvas.removeEventListener('contextmenu', onContext);
      root.removeEventListener('keydown', onKey);
      window.removeEventListener('blur', onBlur);
    },
  };
}
