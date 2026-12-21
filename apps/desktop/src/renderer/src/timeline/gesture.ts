/**
 * Timeline panel drag gestures (decision 0029 §1, §7): a small state machine that turns pointer
 * ticks into the ops of one replace transaction. Plain data + functions, no React / DOM.
 *
 * Use:
 *   const g = beginGesture(doc, spec, pointer, selectedKeys);  // + beginDocTx(h, 'replace')
 *   on move:   const s = moveGesture(g, pointer); if (s && s.docChanged) replaceDocTx(h, s.ops);
 *   on a modifier change: remodGesture(g, mods) (re-runs the last pointer with the new modifiers)
 *   on up:     endGesture(g) -> commitDocTx(h); selection = result.selection
 *   on Escape: cancelGesture(g) -> cancelDocTx(h) (the start document); selection restored
 *
 * Every move is computed from the drag-start document (`g.start`) and the pointer's tick delta
 * since pointerdown, never from the previous move. `moveGesture` returns null when the snapped
 * position did not change (0029 §7 "a move whose snapped tick did not change does nothing").
 * An invalid position (a key landing on another) keeps the last valid ops: `docChanged` false,
 * `invalid` true (the panel marks the dragged item). The pointer is a `GestureInput`
 * `{tick, value, mods}` (0033 D8; `tick` = `xToTick` of the pointer) or, for the Dope sheet, the
 * tick alone (value 0, no modifiers: Dope gestures ignore both).
 */
import type { DocOp, TimelineAsset } from '@render-riff/timeline';
import {
  clipMoveOps,
  clipResizeOps,
  durationOps,
  easeHandleOps,
  shiftKeyRefs,
} from './gesture-clips';
import { keyMoveOps } from './gesture-keys';
import { findMarker } from './marker-edit';
import {
  curveKeyMoveOps,
  handleDragOps,
  tickInput,
  type CurveHandleSpec,
  type CurveKeyMoveSpec,
  type GestureInput,
  type GestureMods,
} from './gesture-curves';
import {
  assetTicksPerFrame,
  findClip,
  resolveKeyRef,
  sameKeyRef,
  type ClipRef,
  type KeyRef,
} from './gesture-refs';

export * from './gesture-refs';
export * from './gesture-keys';
export * from './gesture-clips';
export * from './gesture-curves';

export type GestureSpec =
  /** Drag the selected keys; `anchor` is the key under the pointer. */
  | { kind: 'key-move'; anchor: KeyRef }
  | { kind: 'clip-move'; clip: ClipRef }
  | { kind: 'clip-resize'; clip: ClipRef; side: 'start' | 'end' }
  | { kind: 'ease'; clip: ClipRef; side: 'in' | 'out' }
  | { kind: 'duration' }
  /** Curves view: drag the selected keys in time and value (0033 D8). */
  | CurveKeyMoveSpec
  /** Curves view: drag a tangent handle of a key (0033 D4). */
  | CurveHandleSpec;

export type GestureStep = {
  /** The ops from the start document to this position (pass to `replaceDocTx`). */
  ops: DocOp[];
  /** False when the ops are the previous step's (nothing to apply). */
  docChanged: boolean;
  /** The key selection in the resulting document. */
  selection: KeyRef[];
  /** The pointer position cannot be applied as such (kept the last valid one, or a bound stopped it). */
  invalid: boolean;
  /** Why the position is invalid, when the gesture knows (the panel shows it while invalid). */
  message?: string;
};

export type Gesture = {
  readonly spec: GestureSpec;
  /** The drag-start document. */
  readonly start: TimelineAsset;
  readonly tpf: number;
  /** The pointer tick at pointerdown. */
  readonly originTick: number;
  /** The pointer at pointerdown. */
  readonly origin: GestureInput;
  /** The last pointer (a modifier change re-runs it). */
  lastInput: GestureInput;
  /** The key selection at pointerdown (restored on cancel). */
  readonly startSelection: readonly KeyRef[];
  /** The key selection the gesture moves (key-move: the selection, holding the anchor). */
  readonly moving: readonly KeyRef[];
  last: GestureStep;
  /** The last computed position (snapped), to skip moves that change nothing. */
  lastPos: string;
};

/**
 * Start a drag. Null when the target is gone or the time model is invalid. A key-move whose
 * anchor is not selected moves the anchor alone (the click selects it).
 */
export function beginGesture(
  start: TimelineAsset,
  spec: GestureSpec,
  pointer: number | GestureInput,
  selection: readonly KeyRef[],
): Gesture | null {
  const tpf = assetTicksPerFrame(start);
  if (tpf === undefined) return null;
  const origin = typeof pointer === 'number' ? tickInput(pointer) : pointer;
  let moving: readonly KeyRef[] = selection;
  if (spec.kind === 'key-move' || spec.kind === 'curve-key-move') {
    if (!resolveKeyRef(start, spec.anchor) && !findMarker(start, spec.anchor)) return null;
    if (!selection.some((r) => sameKeyRef(r, spec.anchor))) moving = [spec.anchor];
  } else if (spec.kind === 'curve-handle') {
    if (!handleDragOps(start, spec, origin)) return null;
  } else if (spec.kind !== 'duration' && !findClip(start, spec.clip)) return null;
  const g: Gesture = {
    spec,
    start,
    tpf,
    originTick: origin.tick,
    origin,
    lastInput: origin,
    startSelection: [...selection],
    moving,
    last: { ops: [], docChanged: false, selection: [...moving], invalid: false },
    lastPos: '',
  };
  g.lastPos = compute(g, origin)?.pos ?? '';
  return g;
}

type Computed = {
  ops: DocOp[];
  selection: KeyRef[];
  invalid: boolean;
  pos: string;
  message?: string;
} | null;

function compute(g: Gesture, input: GestureInput): Computed {
  const { spec, start, tpf } = g;
  const delta = input.tick - g.originTick;
  switch (spec.kind) {
    case 'key-move': {
      const r = keyMoveOps(start, tpf, g.moving, spec.anchor, delta);
      if (!r.valid) return null;
      return { ops: r.ops, selection: r.selection, invalid: false, pos: String(r.delta) };
    }
    case 'clip-move': {
      const r = clipMoveOps(start, tpf, spec.clip, delta);
      return r && { ops: r.ops, selection: [...g.moving], invalid: r.blocked, pos: `${r.value}` };
    }
    case 'clip-resize': {
      const r = clipResizeOps(start, tpf, spec.clip, spec.side, delta);
      return (
        r && {
          ops: r.ops,
          selection: shiftKeyRefs(g.moving, spec.clip, r.shift),
          invalid: r.blocked,
          pos: `${r.value}`,
          message: r.message,
        }
      );
    }
    case 'ease': {
      const r = easeHandleOps(start, tpf, spec.clip, spec.side, delta);
      return r && { ops: r.ops, selection: [...g.moving], invalid: r.blocked, pos: `${r.value}` };
    }
    case 'duration': {
      const r = durationOps(start, tpf, delta);
      return { ops: r.ops, selection: [...g.moving], invalid: r.blocked, pos: `${r.value}` };
    }
    case 'curve-key-move': {
      const r = curveKeyMoveOps(start, tpf, g.moving, spec, g.origin, input);
      if (!r.valid) return null;
      return {
        ops: r.ops,
        selection: r.selection,
        invalid: false,
        pos: `${r.delta}|${r.valueDelta}`,
      };
    }
    case 'curve-handle': {
      // Pointerdown on the handle changes nothing until the pointer moves (by position: a
      // modifier change re-runs the press point as a new input, RC1)
      if (input.tick === g.origin.tick && input.value === g.origin.value)
        return { ops: [], selection: [...g.startSelection], invalid: false, pos: '' };
      const r = handleDragOps(start, spec, input);
      return (
        r && {
          ops: r.ops,
          selection: [...g.startSelection],
          invalid: r.clamped,
          pos: `${r.slope}|${input.mods.alt}`,
        }
      );
    }
  }
}

/**
 * The pointer moved. Returns the step to apply, or null when nothing changed (same snapped
 * position, same validity).
 */
export function moveGesture(g: Gesture, pointer: number | GestureInput): GestureStep | null {
  const input = typeof pointer === 'number' ? tickInput(pointer) : pointer;
  g.lastInput = input;
  const c = compute(g, input);
  if (!c) {
    // Invalid: keep the last valid ops.
    if (g.last.invalid) return null;
    g.last = { ...g.last, docChanged: false, invalid: true };
    return g.last;
  }
  if (c.pos === g.lastPos && c.invalid === g.last.invalid) return null;
  const docChanged = c.pos !== g.lastPos;
  g.lastPos = c.pos;
  g.last = {
    ops: docChanged ? c.ops : g.last.ops,
    docChanged,
    selection: c.selection,
    invalid: c.invalid,
    message: c.message,
  };
  return g.last;
}

/** A modifier was pressed or released mid-drag: re-run the last pointer with `mods` (0033 D8). */
export function remodGesture(g: Gesture, mods: GestureMods): GestureStep | null {
  return moveGesture(g, { ...g.lastInput, mods });
}

/** Pointerup: the last valid step (commit the transaction; empty ops = nothing changed). */
export function endGesture(g: Gesture): { ops: DocOp[]; selection: KeyRef[] } {
  return { ops: g.last.ops, selection: g.last.selection };
}

/** Escape: the caller restores the start document (`cancelDocTx`); this is the selection to restore. */
export function cancelGesture(g: Gesture): { doc: TimelineAsset; selection: KeyRef[] } {
  return { doc: g.start, selection: [...g.startSelection] };
}
