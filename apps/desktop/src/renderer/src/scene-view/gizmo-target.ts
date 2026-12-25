/**
 * Scene view (SC04, SV02a): what the transform gizmo is on and what a click can pick, from a scene
 * document alone (no editor stores): the world matrices of both layers, an entity's bounds box,
 * the gizmo target (the first selected AUTHORED entity) and the selection box. Pure; shared by the
 * editor's overlay / input (gizmo-scene.ts re-exports it) and the output, which computes the same
 * part lists from its scene mirror (scene-view-parts.ts).
 */
import {
  buildIndex,
  componentEnabled,
  primaryData,
  primaryType,
  worldMatrices,
  type Entity,
  type Mat4,
  type Scene,
} from '@render-riff/scene';
import {
  gizmoBasis,
  translationOf,
  type Basis,
  type GizmoSpace,
  type Pickable,
  type V3,
} from './gizmo-math';

/** The id is an entity of the authored layer (scene-edits.ts `isAuthored`, kept pure here). */
const isAuthored = (scene: Scene, id: string): boolean => scene.entities.some((e) => e.id === id);

/** World matrices of both layers (runtime entities may hang under authored ones). */
export function sceneWorlds(scene: Scene, runtime: Scene): Map<string, Mat4> {
  const all: Scene = { version: scene.version, entities: [...scene.entities, ...runtime.entities] };
  return worldMatrices(all, buildIndex(all));
}

/**
 * M1a: a plane mesh's box thickness, as a part of its local unit cube (a flat box has no inverse to
 * pick with). Thin, so that a low object standing on a floor plane is hit before the floor.
 */
export const PLANE_BOX_THICKNESS = 1e-3;

/**
 * The shape (kind) of a mesh entity, null: not a mesh. Read as a plain string: the editor window must
 * not import the renderer's shape table (gpu-pass `mesh-shapes.ts`).
 */
const meshShape = (e: Entity): string | null =>
  primaryType(e) === 'mesh' ? (primaryData(e, 'mesh')?.kind ?? 'cube') : null;

/**
 * The box an entity is drawn in, as unit cube (-0.5..0.5) x matrix: a mesh = its world matrix
 * (as the mesh pass draws it; a plane = a thin box around it); an SDF object (R412) = its proxy box, world x scale(2 x half
 * extents) (as the SDF pass marches it). Switched off (`enabled: false`) = not drawn = null (SC1: a
 * mesh too, so a click goes through it). Else null.
 */
export function boundsOf(e: Entity, world: Mat4): Mat4 | null {
  const data = primaryData(e);
  if (!data || !componentEnabled(data)) return null;
  const shape = meshShape(e);
  if (shape === 'plane') {
    const thin: Mat4 = new Float32Array(world);
    for (let r = 4; r < 8; r++) thin[r] = world[r]! * PLANE_BOX_THICKNESS;
    return thin;
  }
  if (shape) return world;
  const sdf = primaryData(e, 'sdf');
  if (!sdf) return null;
  const out: Mat4 = new Float32Array(world);
  for (let c = 0; c < 3; c++)
    for (let r = 0; r < 4; r++) out[c * 4 + r] = world[c * 4 + r]! * 2 * sdf.size[c]!;
  return out;
}

/**
 * What a click in the picture can select: meshes and SDF objects (both layers), by their box (a
 * sphere mesh by its sphere).
 */
export function pickablesOf(scene: Scene, runtime: Scene, worlds: Map<string, Mat4>): Pickable[] {
  const out: Pickable[] = [];
  for (const e of [...scene.entities, ...runtime.entities]) {
    const world = worlds.get(e.id);
    const box = world && boundsOf(e, world);
    if (box) out.push({ id: e.id, world: box, ...(meshShape(e) === 'sphere' && { round: true }) });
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
