/**
 * M2d: the material files a scene's meshes use, for the Project panel's Rename and Delete. A mesh
 * names one (`data.material`), or uses `default` without naming it: such a use is `implicit`, so a
 * Rename cannot make it follow and says so first. Pure.
 */
import {
  DEFAULT_MATERIAL_ID,
  materialFileName,
  materialIdOfFile,
  MATERIALS_DIR,
  meshesOfMaterial,
  meshMaterialRefOf,
  type Scene,
} from '@render-riff/scene';

export const materialPath = (id: string): string => `${MATERIALS_DIR}/${materialFileName(id)}`;
export const DEFAULT_MATERIAL_PATH = materialPath(DEFAULT_MATERIAL_ID);

/** `materials/<id>.material.json`; returns the id, or null. */
export function materialOfPath(path: string): string | null {
  const prefix = `${MATERIALS_DIR}/`;
  return path.startsWith(prefix) ? materialIdOfFile(path.slice(prefix.length)) : null;
}

export type MaterialRef = { path: string; by: string; implicit?: true };

/** The material files the meshes of `scene` use, whether the project has them or not. */
export function meshMaterialRefs(scene: Pick<Scene, 'entities'>): MaterialRef[] {
  const out: MaterialRef[] = scene.entities.flatMap((e) => {
    const id = meshMaterialRefOf(e);
    return id === undefined ? [] : [{ path: materialPath(id), by: `mesh "${e.name}"` }];
  });
  const plain = meshesOfMaterial(scene.entities, DEFAULT_MATERIAL_ID).filter(
    (e) => meshMaterialRefOf(e) === undefined,
  ).length;
  if (plain > 0)
    out.push({
      path: DEFAULT_MATERIAL_PATH,
      by: `every mesh without a material of its own (${plain})`,
      implicit: true,
    });
  return out;
}
