/** M4R: one material for several meshes / SDF objects (M4S) of the open scene, as one undo step. */
import {
  primaryDataPath,
  primaryType,
  takesMaterial,
  withMaterialColors,
  type SceneOp,
} from '@render-riff/scene';
import { applyEntityOps } from './scene-edits';
import type { EditorScene } from './scene-store';

/** The authored meshes and SDF objects among `ids`; false = none of them, or the scene refused the edit (reported). */
export function assignMaterial(s: EditorScene, ids: readonly string[], material: string): boolean {
  const { scene } = s.doc;
  const ops = scene.entities
    .filter((e) => ids.includes(e.id) && takesMaterial(primaryType(e) ?? ''))
    .map((e): SceneOp => ({
      op: 'set',
      id: e.id,
      path: primaryDataPath(e, 'material'),
      value: material,
    }));
  return applyEntityOps(s, 'Set Material', [...withMaterialColors(scene, ops)]);
}
