/**
 * EDITOR window, Scene view tab (decision 0031, task TBR3b): the gizmo as a record source.
 *
 * - `beginGizmoField`: the field drag a gizmo tool holds (`transform.t|r|s`): through the router
 *   (edit/field-edit.ts), so it is a record drag while Record is active on a recordable field and
 *   the scene's coalescing drag otherwise. A record drag starts only from the STAMPED frame (the
 *   `{director: tick}` stamp of the frame on screen shows the key the press pinned, so the start
 *   values are the pose the picture shows there; D14 unwrap, U4 start value): in Edit Preview the
 *   key tick itself (the press seeks there), in paused Play any tick of the key's display frame
 *   (no seek; 0031 amendment, review spec M1). Another frame is "stale": the press is cancelled
 *   again (its seek stays) and `stale` is told.
 * - `deferGizmoMove`: a press on a stale frame waits up to `GIZMO_WAIT_FRAMES` frames for the
 *   stamped one (the pointer may move meanwhile: the latest ray is applied once it starts), else
 *   refuses ("the picture did not reach the key frame").
 * - Lost pointer capture: a record drag is cancelled (D6), a scene drag keeps what was done (R412)
 *   (`GizmoMove.lost`, `endGizmoField`).
 *
 * Plain data + functions.
 */
import type { Entity, Scene, ScenePath } from '@render-riff/scene';
import { stampTickOf, type StampDirector, type StampGuard } from '../host/effective-values';
import type { EffectiveStamp } from '../host/protocol';
import { beginFieldDrag, type FieldDrag } from '../edit/field-edit';
import type { RecordDrag, Recorder } from '../timeline/record-session';
import type { EditorScene } from '../scene/scene-store';
import type { Ray, Snap, V2 } from './gizmo-math';
import type { GizmoMove } from './gizmo-scene';

/** Frames (Scene view frames that arrive after the press) a press waits for the stamped one. */
export const GIZMO_WAIT_FRAMES = 2;

/** The reason a press that never got a stamped frame is refused. */
export const GIZMO_STALE_REASON =
  'the picture did not reach the key frame in time (press again once it shows)';

/** U4 change tolerance of the gizmo's tuples (half of the step): ~float noise, not a real move. */
export const GIZMO_STEP = { t: 0.001, r: 0.1, s: 0.001 } as const;

export type GizmoRecordOpts = {
  /** The entity as the frame on screen shows it (start values: move / unwrap / change test). */
  shown?: Entity;
  /**
   * Does the frame on screen show the key a record press pinned? `shows` is the drag's test of a
   * stamp tick (`RecordDrag.shows`: the key tick, or its frame in paused Play).
   */
  fresh?: (shows: (stampTick: number) => boolean) => boolean;
  /** Told when a record press was cancelled for a stale frame (the move is then null). */
  stale?: () => void;
  /** The recorder (default the page's); tests pass their own. */
  recorder?: Recorder | null;
};

/** The record drag's stamp test (null: a scene drag). */
const recordShowsOf = (d: FieldDrag): RecordDrag['shows'] | null => {
  const f = (d as Partial<RecordDrag>).shows;
  return typeof f === 'function' ? f : null;
};

/**
 * The pointer capture was lost: a record drag is cancelled (D6), a scene drag ends as on release
 * (R412 keeps what was done); `moved` false: nothing to keep either way.
 */
export function lostGizmoField(d: FieldDrag, moved: boolean): void {
  if (d.lost) d.lost();
  else if (moved) d.end();
  else d.cancel();
}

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
  const shows = recordShowsOf(drag);
  if (shows === null || opts.fresh(shows)) return drag; // a scene drag, or the stamped frame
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
      lost: () => {
        if (inner?.lost) inner.lost();
        else inner?.end();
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
 * tick of the pinned `director` shows the key (a frame without a stamp is never fresh). RR4: `guard`
 * (the editor's timeline version and primary selection): a frame older than either is not fresh.
 */
export function recordOptsOf(
  scene: Scene,
  id: string | null,
  director: StampDirector | null,
  stamp: EffectiveStamp | null | undefined,
  onStale: () => void,
  guard?: StampGuard,
): GizmoRecordOpts {
  const e = id === null ? undefined : scene.entities.find((x) => x.id === id);
  return {
    ...(e ? { shown: e } : {}),
    fresh: (shows) => {
      const at = director === null ? null : stampTickOf(stamp, director, guard);
      return at !== null && shows(at);
    },
    stale: onStale,
  };
}
