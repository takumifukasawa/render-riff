/** M4R: one material for several meshes of the open scene, as one undo step. */
import { primaryData, primaryDataPath, primaryType } from '@render-riff/scene';
import { applyEntityOps } from './scene-edits';
import type { EditorScene } from './scene-store';

/** The authored meshes among `ids`; false = none of them, or the scene refused the edit (reported). */
export function assignMaterial(s: EditorScene, ids: readonly string[], material: string): boolean {
  const meshes = s.doc.scene.entities.filter(
    (e) => ids.includes(e.id) && primaryType(e) === 'mesh' && primaryData(e) !== undefined,
  );
  return applyEntityOps(
    s,
    'Set Material',
    meshes.map((e) => ({
      op: 'set',
      id: e.id,
      path: primaryDataPath(e, 'material'),
      value: material,
    })),
  );
}
