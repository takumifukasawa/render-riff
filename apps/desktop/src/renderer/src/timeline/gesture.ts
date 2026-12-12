/**
 * Timeline panel drag gestures (decision 0029 §1, §7): a small state machine that turns pointer
 * ticks into the ops of one replace transaction. Plain data + functions, no React / DOM.
 *
 * Use:
 *   const g = beginGesture(doc, spec, pointerTick, selectedKeys);  // + beginDocTx(h, 'replace')
 *   on move:   const s = moveGesture(g, tick); if (s && s.docChanged) replaceDocTx(h, s.ops);
 *   on up:     endGesture(g) -> commitDocTx(h); selection = result.selection
 *   on Escape: cancelGesture(g) -> cancelDocTx(h) (the start document); selection restored
 *
 * Every move is computed from the drag-start document (`g.start`) and the pointer's tick delta
 * since pointerdown, never from the previous move. `moveGesture` returns null when the snapped
 * position did not change (0029 §7 "a move whose snapped tick did not change does nothing").
 * An invalid position (a key landing on another) keeps the last valid ops: `docChanged` false,
 * `invalid` true (the panel marks the dragged item). `pointerTick` is `xToTick` of the pointer.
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

export type GestureSpec =
  /** Drag the selected keys; `anchor` is the key under the pointer. */
  | { kind: 'key-move'; anchor: KeyRef }
  | { kind: 'clip-move'; clip: ClipRef }
  | { kind: 'clip-resize'; clip: ClipRef; side: 'start' | 'end' }
  | { kind: 'ease'; clip: ClipRef; side: 'in' | 'out' }
  | { kind: 'duration' };

export type GestureStep = {
  /** The ops from the start document to this position (pass to `replaceDocTx`). */
  ops: DocOp[];
  /** False when the ops are the previous step's (nothing to apply). */
  docChanged: boolean;
  /** The key selection in the resulting document. */
  selection: KeyRef[];
  /** The pointer position cannot be applied as such (kept the last valid one, or a bound stopped it). */
  invalid: boolean;
};

export type Gesture = {
  readonly spec: GestureSpec;
  /** The drag-start document. */
  readonly start: TimelineAsset;
  readonly tpf: number;
  /** The pointer tick at pointerdown. */
  readonly originTick: number;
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
  pointerTick: number,
  selection: readonly KeyRef[],
): Gesture | null {
  const tpf = assetTicksPerFrame(start);
  if (tpf === undefined) return null;
  let moving: readonly KeyRef[] = selection;
  if (spec.kind === 'key-move') {
    if (!resolveKeyRef(start, spec.anchor)) return null;
    if (!selection.some((r) => sameKeyRef(r, spec.anchor))) moving = [spec.anchor];
  } else if (spec.kind !== 'duration' && !findClip(start, spec.clip)) return null;
  const g: Gesture = {
    spec,
    start,
    tpf,
    originTick: pointerTick,
    startSelection: [...selection],
    moving,
    last: { ops: [], docChanged: false, selection: [...moving], invalid: false },
    lastPos: '',
  };
  g.lastPos = compute(g, 0)?.pos ?? '';
  return g;
}

type Computed = { ops: DocOp[]; selection: KeyRef[]; invalid: boolean; pos: string } | null;

function compute(g: Gesture, delta: number): Computed {
  const { spec, start, tpf } = g;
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
  }
}

/**
 * The pointer moved to `pointerTick`. Returns the step to apply, or null when nothing changed
 * (same snapped position, same validity).
 */
export function moveGesture(g: Gesture, pointerTick: number): GestureStep | null {
  const c = compute(g, pointerTick - g.originTick);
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
  };
  return g.last;
}

/** Pointerup: the last valid step (commit the transaction; empty ops = nothing changed). */
export function endGesture(g: Gesture): { ops: DocOp[]; selection: KeyRef[] } {
  return { ops: g.last.ops, selection: g.last.selection };
}

/** Escape: the caller restores the start document (`cancelDocTx`); this is the selection to restore. */
export function cancelGesture(g: Gesture): { doc: TimelineAsset; selection: KeyRef[] } {
  return { doc: g.start, selection: [...g.startSelection] };
}
