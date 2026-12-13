/**
 * EDITOR window, Scene view tab (decision 0031, task TBR3b): the gizmo as a record source.
 *
 * - `beginGizmoField`: the field drag a gizmo tool holds (`transform.t|r|s`): through the router
 *   (edit/field-edit.ts), so it is a record drag while Record is active on a recordable field and
 *   the scene's coalescing drag otherwise. A record drag starts only from the STAMPED frame (the
 *   `{director: tick}` stamp of the frame on screen equals the key tick the press pinned, so the
 *   start values are the pose the picture shows at that tick; D14 unwrap, U4 start value); a frame
 *   at another tick is "stale": the press is cancelled again (its seek stays) and `stale` is told.
 * - `deferGizmoMove`: a press on a stale frame waits up to `GIZMO_WAIT_FRAMES` frames for the
 *   stamped one (the pointer may move meanwhile: the latest ray is applied once it starts), else
 *   refuses with "waiting for the picture".
 *
 * Plain data + functions.
 */
import type { Entity, Scene, ScenePath } from '@render-riff/scene';
import { stampTickOf, type StampDirector } from '../host/effective-values';
import type { EffectiveStamp } from '../host/protocol';
import { beginFieldDrag, type FieldDrag } from '../edit/field-edit';
import type { Recorder } from '../timeline/record-session';
import type { EditorScene } from '../scene/scene-store';
import type { Ray, Snap, V2 } from './gizmo-math';
import type { GizmoMove } from './gizmo-scene';

/** Frames (Scene view frames that arrive after the press) a press waits for the stamped one. */
export const GIZMO_WAIT_FRAMES = 2;

/** The reason a press that never got a stamped frame is refused. */
export const GIZMO_STALE_REASON = 'waiting for the picture (the frame shown is at another tick)';

/** U4 change tolerance of the gizmo's tuples (half of the step): ~float noise, not a real move. */
export const GIZMO_STEP = { t: 0.001, r: 0.1, s: 0.001 } as const;

export type GizmoRecordOpts = {
  /** The entity as the frame on screen shows it (start values: move / unwrap / change test). */
  shown?: Entity;
  /** Does the frame on screen carry the stamp for `tick`, the key tick a record press pinned? */
  fresh?: (tick: number) => boolean;
  /** Told when a record press was cancelled for a stale frame (the move is then null). */
  stale?: () => void;
  /** The recorder (default the page's); tests pass their own. */
  recorder?: Recorder | null;
};

const recordTickOf = (d: FieldDrag): number | null => {
  const t = (d as { target?: { tick?: unknown } }).target?.tick;
  return typeof t === 'number' ? t : null;
};

/**
 * The drag of `path` (one of the transform tuples) on entity `id`; null when refused (reported by
 * the session) or stale (`opts.stale` is called, nothing is held).
 */
export function beginGizmoField(
  store: EditorScene,
  id: string,
  path: ScenePath,
  label: string,
  step: number,
  opts: GizmoRecordOpts,
): FieldDrag | null {
  const drag = beginFieldDrag(store, id, path, label, {
    step,
    ...(opts.shown ? { shown: opts.shown } : {}),
    ...(opts.recorder !== undefined ? { recorder: opts.recorder } : {}),
  });
  if (!drag || !opts.fresh) return drag;
  const tick = recordTickOf(drag);
  if (tick === null || opts.fresh(tick)) return drag; // a scene drag, or the stamped frame
  drag.cancel();
  opts.stale?.();
  return null;
}

/** An attempt to begin a move: the move, null (refused / missed: reported) or a stale frame. */
export const STALE_FRAME = Symbol('stale frame');
export type MoveAttempt = GizmoMove | null | typeof STALE_FRAME;

export type DeferredGizmoMove = {
  /** What the input controller holds in place of the move until the stamped frame arrives. */
  move: GizmoMove;
  /** A Scene view frame arrived: try again (call once per frame). */
  frame(): void;
};

/**
 * `handle`'s move, started later: `attempt` re-begins it from the then-current frame; the pointer
 * movement meanwhile is kept (latest wins) and applied when it starts. After `GIZMO_WAIT_FRAMES`
 * stale frames `giveUp` is called and the move stays inert.
 */
export function deferGizmoMove(
  handle: GizmoMove['handle'],
  attempt: () => MoveAttempt,
  giveUp: () => void,
  maxFrames: number = GIZMO_WAIT_FRAMES,
): DeferredGizmoMove {
  let inner: GizmoMove | null = null;
  let over = false;
  let frames = 0;
  let last: { ray: Ray; snap: Snap | null; at: V2 | undefined } | null = null;
  return {
    move: {
      handle,
      update: (ray, snap, at) => {
        if (inner) inner.update(ray, snap, at);
        else last = { ray, snap, at };
      },
      end: () => {
        if (inner) inner.end();
        over = true;
      },
      cancel: () => {
        if (inner) inner.cancel();
        over = true;
      },
    },
    frame: () => {
      if (inner || over) return;
      frames++;
      const r = attempt();
      if (r === STALE_FRAME) {
        if (frames >= maxFrames) {
          over = true;
          giveUp();
        }
        return;
      }
      if (r === null) {
        over = true;
        return;
      }
      inner = r;
      if (last) r.update(last.ray, last.snap, last.at);
    },
  };
}

/**
 * What a gizmo record press needs of the frame on screen: the entity `id` as the frame shows it
 * (`scene`: the shown document, the frame's held values laid on) and whether the frame's `stamp`
 * carries the pinned `director`'s tick `tick` (a frame without a stamp is never fresh).
 */
export function recordOptsOf(
  scene: Scene,
  id: string | null,
  director: StampDirector | null,
  stamp: EffectiveStamp | null | undefined,
  onStale: () => void,
): GizmoRecordOpts {
  const e = id === null ? undefined : scene.entities.find((x) => x.id === id);
  return {
    ...(e ? { shown: e } : {}),
    fresh: (tick) => director !== null && stampTickOf(stamp, director) === tick,
    stale: onStale,
  };
}
