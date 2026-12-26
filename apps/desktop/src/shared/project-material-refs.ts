/**
 * M2d: the material files a scene's meshes and SDF objects (M4S) use, for the Project panel's
 * Rename and Delete. They name one (`data.material`), or a mesh uses `default` without naming it: such a use is `implicit`, so a
 * Rename cannot make it follow and says so first. Pure.
 */
import {
  DEFAULT_MATERIAL_ID,
  materialFileName,
  materialIdOfFile,
  MATERIALS_DIR,
  entitiesOfMaterial,
  materialRefOf,
  primaryType,
  type Entity,
  type Scene,
} from '@render-riff/scene';

export const materialPath = (id: string): string => `${MATERIALS_DIR}/${materialFileName(id)}`;
export const DEFAULT_MATERIAL_PATH = materialPath(DEFAULT_MATERIAL_ID);

/** `materials/<id>.material.json`; returns the id, or null. */
export function materialOfPath(path: string): string | null {
  const prefix = `${MATERIALS_DIR}/`;
  return path.startsWith(prefix) ? materialIdOfFile(path.slice(prefix.length)) : null;
}

const materialUserLabel = (e: Entity) => (primaryType(e) === 'sdf' ? 'SDF object' : 'mesh');

export type MaterialRef = { path: string; by: string; implicit?: true };

/** The material files the entities of `scene` use, whether the project has them or not. */
export function meshMaterialRefs(scene: Pick<Scene, 'entities'>): MaterialRef[] {
  const out: MaterialRef[] = scene.entities.flatMap((e) => {
    const id = materialRefOf(e);
    return id === undefined
      ? []
      : [{ path: materialPath(id), by: `${materialUserLabel(e)} "${e.name}"` }];
  });
  const plain = entitiesOfMaterial(scene.entities, DEFAULT_MATERIAL_ID).filter(
    (e) => materialRefOf(e) === undefined,
  ).length;
  if (plain > 0)
    out.push({
      path: DEFAULT_MATERIAL_PATH,
      by: `every mesh without a material of its own (${plain})`,
      implicit: true,
    });
  return out;
}
