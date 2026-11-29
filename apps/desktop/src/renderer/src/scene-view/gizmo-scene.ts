/**
 * EDITOR window, Scene view tab (SC04): the move gizmo against the editor's own scene document.
 * What the gizmo is on (the first selected AUTHORED entity: runtime-layer entities are not
 * movable), what a click can pick (meshes, both layers: the bounds = unit cube x world matrix, as
 * the mesh pass draws them; R412: SDF objects too, by their proxy box), and a move = one coalescing transaction through
 * `beginValueDrag` on `transform.t` (live `set` ops while dragging, one undo step on release,
 * Escape restores). The parent's world matrix is taken at the start, so a child moved in world
 * space gets the matching LOCAL position.
 *
 * Plain data + functions.
 */
import {
  actorData,
  buildIndex,
  componentEnabled,
  worldMatrices,
  type Entity,
  type Mat4,
  type Scene,
} from '@render-riff/scene';
import { beginValueDrag, isAuthored } from '../scene/scene-edits';
import type { EditorScene } from '../scene/scene-store';
import {
  beginGizmoDrag,
  dragGizmo,
  gizmoBasis,
  inv4,
  translationOf,
  type Basis,
  type GizmoSpace,
  type Handle,
  type Pickable,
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

/** World matrices of both layers (runtime entities may hang under authored ones). */
export function sceneWorlds(scene: Scene, runtime: Scene): Map<string, Mat4> {
  const all: Scene = { version: scene.version, entities: [...scene.entities, ...runtime.entities] };
  return worldMatrices(all, buildIndex(all));
}

/**
 * The box an entity is drawn in, as unit cube (-0.5..0.5) x matrix: a mesh = its world matrix
 * (as the mesh pass draws it); an SDF object (R412) = its proxy box, world x scale(2 x half
 * extents) (as the SDF pass marches it; not drawn when `enabled: false` = no box). Else null.
 */
export function boundsOf(e: Entity, world: Mat4): Mat4 | null {
  if (e.actor.type === 'mesh') return world;
  const sdf = actorData(e, 'sdf');
  if (!sdf || !componentEnabled(sdf)) return null;
  const out: Mat4 = new Float32Array(world);
  for (let c = 0; c < 3; c++)
    for (let r = 0; r < 4; r++) out[c * 4 + r] = world[c * 4 + r]! * 2 * sdf.size[c]!;
  return out;
}

/** What a click in the picture can select: meshes and SDF objects (both layers), by their box. */
export function pickablesOf(scene: Scene, runtime: Scene, worlds: Map<string, Mat4>): Pickable[] {
  const out: Pickable[] = [];
  for (const e of [...scene.entities, ...runtime.entities]) {
    const world = worlds.get(e.id);
    const box = world && boundsOf(e, world);
    if (box) out.push({ id: e.id, world: box });
  }
  return out;
}

export type GizmoTarget = {
  id: string;
  world: Mat4;
  /** Its world position (the gizmo's origin). */
  position: V3;
  basis: Basis;
  /** Show the bounds box (meshes, SDF objects). */
  box: boolean;
};

/** The gizmo's entity: the first selected id if it is authored, else none. */
export function gizmoTargetOf(
  scene: Scene,
  worlds: Map<string, Mat4>,
  selectedId: string | null,
  space: GizmoSpace,
): GizmoTarget | null {
  if (selectedId === null || !isAuthored(scene, selectedId)) return null;
  const world = worlds.get(selectedId);
  const e = scene.entities.find((x) => x.id === selectedId);
  if (!world || !e) return null;
  return {
    id: selectedId,
    world,
    // a root's world position is its own (float64) translation: the world matrices are float32,
    // and a drag along x must leave y / z exactly as they were
    position: e.parent === null ? [...e.transform.t] : translationOf(world),
    basis: gizmoBasis(world, space),
    box: boundsOf(e, world) !== null,
  };
}

/** A selected entity in either layer that gets the bounds box (no gizmo for runtime ones). */
export function highlightOf(
  scene: Scene,
  runtime: Scene,
  worlds: Map<string, Mat4>,
  selectedId: string | null,
): Mat4 | null {
  if (selectedId === null) return null;
  const e = [...scene.entities, ...runtime.entities].find((x) => x.id === selectedId);
  const w = worlds.get(selectedId);
  return (e && w && boundsOf(e, w)) || null;
}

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
  readonly handle: Handle | RingHandle;
  /**
   * A new pointer ray (+ its screen point): moves / rotates the entity live (no-op when the ray
   * misses the axis / plane / ring plane). `snap` non-null = Cmd held.
   */
  update(ray: Ray, snap: Snap | null, at?: V2): void;
  /** Release: one undo step (nothing when nothing moved). */
  end(): void;
  /** Escape: back to where it was, no undo step. */
  cancel(): void;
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
): GizmoMove | null {
  const e = store.doc.scene.entities.find((x) => x.id === target.id);
  if (!e) return null;
  const drag = beginGizmoDrag(handle, target.position, target.basis, ray);
  if (!drag) return null;
  const parentWorld = e.parent === null ? null : (worlds.get(e.parent) ?? null);
  const startLocal: V3 = [...e.transform.t];
  const vd = beginValueDrag(store, target.id, ['transform', 't'], 'Move');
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
): GizmoMove | null {
  const e = store.doc.scene.entities.find((x) => x.id === target.id);
  if (!e) return null;
  const drag = beginRotateDrag(vc, ring, target.position, ray, at);
  if (!drag) return null;
  const parentWorld = e.parent === null ? null : (worlds.get(e.parent) ?? null);
  const startLocal = [...e.transform.r];
  const vd = beginValueDrag(store, target.id, ['transform', 'r'], 'Rotate');
  if (!vd) return null;
  let moved = false;
  return {
    handle: ring.handle,
    update: (r, snap, p) => {
      const angle = dragRotate(drag, r, p ?? at, snap !== null);
      if (angle === null || !Number.isFinite(angle)) return;
      if (!moved && Math.abs(angle) < 1e-12) return;
      moved = true;
      vd.update(rotateLocal(parentWorld, startLocal, quatAxisAngle(ring.axis, angle)));
    },
    end: () => (moved ? vd.end() : vd.cancel()),
    cancel: () => vd.cancel(),
  };
}
