/**
 * EDITOR window, Scene view tab (RF03): which document the overlay (gizmo handle, selection box,
 * icons, helpers) is drawn from. The picture on screen is the output's last frame, rendered from
 * the document as of the editor batch `docSeq` it carries; the editor's own document is newer by a
 * frame or two while editing. Drawing the overlay from the frame's document keeps the handle on
 * the object it is on. SA04b: in Play the frame also carries the scripts' override patch it was
 * rendered with; `playDocOf` applies it (the effective pose: gizmo, icons, picking).
 * Plain data + functions.
 */
import { effective, type OverridePatch, type Scene } from '@render-riff/scene';
import { docAtSeqSceneSync, type SceneSync } from '../scene/scene-sync';

export type DocPair = { scene: Scene; runtime: Scene };

const has = (d: DocPair, id: string) =>
  d.scene.entities.some((e) => e.id === id) || d.runtime.entities.some((e) => e.id === id);

/**
 * The document the frame with `docSeq` was rendered from, else `current`: no sync / no seq (an
 * older output, no frame yet), a batch no longer kept, or the selected entity `selected` does not
 * exist there yet (just added: its handle must not wait for the first frame that has it).
 */
export function shownDocOf(
  current: DocPair,
  sync: SceneSync | null | undefined,
  docSeq: number | null | undefined,
  selected: string | null,
): DocPair {
  const at = sync ? docAtSeqSceneSync(sync, docSeq) : null;
  if (!at) return current;
  if (selected !== null && !has(at, selected)) return current;
  return at;
}

/**
 * SA04b (decision 0023): `doc` as the picture shows it in Play: the frame's override patch applied
 * to the authored layer (`effective`). `doc` itself in Edit or without a (non-empty) patch.
 */
export function playDocOf(
  doc: DocPair,
  playing: boolean,
  overrides: OverridePatch | undefined,
): DocPair {
  if (!playing || !overrides) return doc;
  const scene = effective(doc.scene, overrides);
  return scene === doc.scene ? doc : { scene, runtime: doc.runtime };
}
