/**
 * EDITOR window, Scene view tab (SC04): the move gizmo against the editor's own scene document.
 * What the gizmo is on (the first selected AUTHORED entity: runtime-layer entities are not
 * movable), what a click can pick (meshes, both layers: the bounds = unit cube x world matrix, as
 * the mesh pass draws them; R412: SDF objects too, by their proxy box), and a move = one coalescing transaction through
 * the field router on `transform.t` (live `set` ops while dragging, one undo step on release,
 * Escape restores; TBR3b: while Record is active on a recordable field the same drag keys the
 * timeline instead, from the pose of the stamped frame: `GizmoRecordOpts`, gizmo-record.ts). The parent's world matrix is taken at the start, so a child moved in world
 * space gets the matching LOCAL position.
 *
 * Plain data + functions.
 */
import { rotationFromQuat, rotationQuat, type Mat4 } from '@render-riff/scene';
import type { EditorScene } from '../scene/scene-store';
import { beginGizmoField, GIZMO_STEP, lostGizmoField, type GizmoRecordOpts } from './gizmo-record';
import {
  beginGizmoDrag,
  dragGizmo,
  inv4,
  type Handle,
  type Ray,
  type Snap,
  type V2,
  type V3,
  type ViewCamera,
  xform4,
} from './gizmo-math';
import {
  beginRotateDrag,
  dragRotate,
  quatAxisAngle,
  rotateLocal,
  type RingHandle,
  type RingLayout,
} from './rotate-math';

import {
  beginFreeRotate,
  dragFreeRotate,
  type FreeHandle,
  type FreeSphere,
} from './free-rotate-math';
import { beginScaleDrag, dragScale, type ScaleHandle, type ScaleLayout } from './scale-math';

export {
  boundsOf,
  gizmoTargetOf,
  highlightOf,
  pickablesOf,
  sceneWorlds,
  type GizmoTarget,
} from './gizmo-target';
import type { GizmoTarget } from './gizmo-target';

/**
 * The local translation that puts the entity at `world`: a root = `world` itself; a child = its
 * start translation + the inverse parent (linear part) x the world move, so a coordinate the
 * move does not change in the parent's space stays exactly as it was.
 */
export function localMove(
  parentWorld: Mat4 | null,
  startLocal: V3,
  startWorld: V3,
  world: V3,
): V3 | null {
  if (!parentWorld) return [world[0], world[1], world[2]];
  const inv = inv4(parentWorld);
  if (!inv) return null;
  const [dx, dy, dz] = xform4(
    inv,
    world[0] - startWorld[0],
    world[1] - startWorld[1],
    world[2] - startWorld[2],
    0,
  );
  return [startLocal[0] + dx, startLocal[1] + dy, startLocal[2] + dz];
}

export type GizmoMove = {
  readonly handle: Handle | RingHandle | FreeHandle | ScaleHandle;
  /**
   * A new pointer ray (+ its screen point): moves / rotates the entity live (no-op when the ray
   * misses the axis / plane / ring plane). `snap` non-null = Cmd held.
   */
  update(ray: Ray, snap: Snap | null, at?: V2): void;
  /** Release: one undo step (nothing when nothing moved). */
  end(): void;
  /** Escape: back to where it was, no undo step. */
  cancel(): void;
  /**
   * The pointer capture was lost (window blur, the view detached): a record drag is cancelled
   * (0031 D6), a scene drag keeps what was done (R412). Absent: `end`.
   */
  lost?(): void;
};

/**
 * Start moving `target` with `handle` (null: the ray misses the handle's axis / plane, or the
 * entity is not authored).
 */
export function beginGizmoMove(
  store: EditorScene,
  target: GizmoTarget,
  handle: Handle,
  ray: Ray,
  worlds: Map<string, Mat4>,
  opts: GizmoRecordOpts = {},
): GizmoMove | null {
  const authored = store.doc.scene.entities.find((x) => x.id === target.id);
  if (!authored) return null;
  const e = opts.shown?.id === target.id ? opts.shown : authored; // TBR3b: the pose on screen
  const drag = beginGizmoDrag(handle, target.position, target.basis, ray);
  if (!drag) return null;
  const parentWorld = e.parent === null ? null : (worlds.get(e.parent) ?? null);
  const startLocal: V3 = [...e.transform.t];
  const vd = beginGizmoField(store, target.id, ['transform', 't'], 'Move', GIZMO_STEP.t, {
    ...opts,
    shown: e,
  });
  if (!vd) return null;
  let moved = false;
  return {
    handle,
    update: (r, snap) => {
      const world = dragGizmo(drag, r, snap);
      const local = world && localMove(parentWorld, startLocal, target.position, world);
      if (!local || local.some((v) => !Number.isFinite(v))) return;
      if (!moved && local.every((v, i) => Math.abs(v - startLocal[i]!) < 1e-12)) return;
      moved = true;
      vd.update(local);
    },
    end: () => (moved ? vd.end() : vd.cancel()),
    cancel: () => vd.cancel(),
    lost: () => lostGizmoField(vd, moved),
  };
}

/**
 * G401: start rotating `target` with ring `ring` (null: the ray misses it, or the entity is not
 * authored). One coalescing transaction on `transform.r` (live `set` ops while dragging, one undo
 * step on release, Escape restores); the rotation is about the ring's world axis through the
 * entity's origin (its position does not change).
 */
export function beginGizmoRotate(
  store: EditorScene,
  target: GizmoTarget,
  ring: RingLayout,
  vc: ViewCamera,
  ray: Ray,
  at: V2,
  worlds: Map<string, Mat4>,
  opts: GizmoRecordOpts = {},
): GizmoMove | null {
  const authored = store.doc.scene.entities.find((x) => x.id === target.id);
  if (!authored) return null;
  const e = opts.shown?.id === target.id ? opts.shown : authored; // TBR3b: the pose on screen
  const drag = beginRotateDrag(vc, ring, target.position, ray, at);
  if (!drag) return null;
  const parentWorld = e.parent === null ? null : (worlds.get(e.parent) ?? null);
  const startLocal = rotationQuat(e.transform);
  let last = e.transform.r; // V605: each write is the triple nearest the one written before
  const vd = beginGizmoField(store, target.id, ['transform', 'r'], 'Rotate', GIZMO_STEP.r, {
    ...opts,
    shown: e,
  });
  if (!vd) return null;
  let moved = false;
  return {
    handle: ring.handle,
    update: (r, snap, p) => {
      const angle = dragRotate(drag, r, p ?? at, snap !== null);
      if (angle === null || !Number.isFinite(angle)) return;
      if (!moved && Math.abs(angle) < 1e-12) return;
      moved = true;
      const next = rotationFromQuat(
        rotateLocal(parentWorld, startLocal, quatAxisAngle(ring.axis, angle)),
        last,
      );
      // V6R01: `near` is the value written last, so a refused write does not move it
      if (vd.update(next)) last = next;
    },
    end: () => (moved ? vd.end() : vd.cancel()),
    cancel: () => vd.cancel(),
    lost: () => lostGizmoField(vd, moved),
  };
}

/**
 * SV02g: start scaling `target` with a Scale tool handle pressed at `at` (screen px of `layout`;
 * null: a hidden handle, or the entity is not authored). One coalescing transaction on
 * `transform.s` (live `set` ops while dragging, one undo step on release, Escape restores); the
 * scale is the entity's own (local) one, so its position and rotation do not change.
 */
export function beginGizmoScale(
  store: EditorScene,
  target: GizmoTarget,
  layout: ScaleLayout,
  handle: ScaleHandle,
  at: V2,
  opts: GizmoRecordOpts = {},
): GizmoMove | null {
  const authored = store.doc.scene.entities.find((x) => x.id === target.id);
  if (!authored) return null;
  const e = opts.shown?.id === target.id ? opts.shown : authored; // TBR3b: the pose on screen
  const drag = beginScaleDrag(layout, handle, e.transform.s, at);
  if (!drag) return null;
  const startLocal = drag.start;
  const vd = beginGizmoField(store, target.id, ['transform', 's'], 'Scale', GIZMO_STEP.s, {
    ...opts,
    shown: e,
  });
  if (!vd) return null;
  let moved = false;
  return {
    handle,
    update: (_r, snap, p) => {
      if (!p) return;
      const s = dragScale(drag, p, snap !== null);
      if (s.some((v) => !Number.isFinite(v))) return;
      if (!moved && s.every((v, i) => Math.abs(v - startLocal[i]!) < 1e-12)) return;
      moved = true;
      vd.update(s);
    },
    end: () => (moved ? vd.end() : vd.cancel()),
    cancel: () => vd.cancel(),
    lost: () => lostGizmoField(vd, moved),
  };
}

/**
 * SV02i: start a free (trackball) rotate of `target` from the sphere inside the axis rings (null:
 * degenerate ray, or the entity is not authored). Same transaction as a ring drag (`transform.r`,
 * one undo step on release, Escape restores); the rotation is about the entity's origin. No snap.
 */
export function beginGizmoFreeRotate(
  store: EditorScene,
  target: GizmoTarget,
  sphere: FreeSphere,
  ray: Ray,
  worlds: Map<string, Mat4>,
  opts: GizmoRecordOpts = {},
): GizmoMove | null {
  const authored = store.doc.scene.entities.find((x) => x.id === target.id);
  if (!authored) return null;
  const e = opts.shown?.id === target.id ? opts.shown : authored; // TBR3b: the pose on screen
  const drag = beginFreeRotate(target.position, sphere.radius, ray);
  if (!drag) return null;
  const parentWorld = e.parent === null ? null : (worlds.get(e.parent) ?? null);
  const startLocal = rotationQuat(e.transform);
  let last = e.transform.r; // V605: each write is the triple nearest the one written before
  const vd = beginGizmoField(store, target.id, ['transform', 'r'], 'Rotate', GIZMO_STEP.r, {
    ...opts,
    shown: e,
  });
  if (!vd) return null;
  let moved = false;
  return {
    handle: 'rf',
    update: (r) => {
      const q = dragFreeRotate(drag, r);
      if (!q || q.some((v) => !Number.isFinite(v))) return;
      if (!moved && Math.abs(q[3]) > 1 - 1e-15) return;
      moved = true;
      const next = rotationFromQuat(rotateLocal(parentWorld, startLocal, q), last);
      if (vd.update(next)) last = next; // V6R01: only a written value moves `near`
    },
    end: () => (moved ? vd.end() : vd.cancel()),
    cancel: () => vd.cancel(),
    lost: () => lostGizmoField(vd, moved),
  };
}
