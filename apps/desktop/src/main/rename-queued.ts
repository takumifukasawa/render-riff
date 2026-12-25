/**
 * RQ1: a save that waited for a Rename (write-gate.ts) was made before it, so its text still has the
 * old names. It gets the same edits the rename made to the files on disk (project-files-rename.ts):
 * without them the save would put the old references back. A reference that could not follow
 * refuses the save, as it refuses a rename. Plain functions.
 */
import { applySceneOps, type Scene } from '@render-riff/scene';
import { DOC_FOLDERS, renameInDoc, touchesDocFolder } from '../shared/project-doc-folders';
import { EFFECT_SUFFIX, VFX_FOLDER } from '../shared/project-effect-refs';
import {
  renameInEffect,
  renameRefChanges,
  renameRefOps,
  type RenamedItem,
} from '../shared/project-rename-refs';

/** How the rename writes a JSON document it changed. */
export const renamedDocText = (doc: unknown): string => `${JSON.stringify(doc, null, 2)}\n`;

const refuse = (path: string, item: RenamedItem, why: string) =>
  new Error(`${path} was not saved: ${item.from} was renamed to ${item.to} meanwhile (${why})`);

/** The text of `path` (its name before the rename) after `item` was renamed. */
export function textAfterRename(path: string, text: string, item: RenamedItem): string {
  const folder = DOC_FOLDERS.find(
    (f) => path.startsWith(`${f.folder}/`) && path.endsWith(f.suffix) && touchesDocFolder(f, item),
  );
  const effect = path.startsWith(`${VFX_FOLDER}/`) && path.endsWith(EFFECT_SUFFIX);
  if (!folder && !effect) return text;
  let doc: unknown;
  try {
    doc = JSON.parse(text);
  } catch {
    return text; // not a document yet: saved as it is
  }
  const r = folder
    ? renameInDoc(folder, path.slice(folder.folder.length + 1), doc, item)
    : renameInEffect(path, doc, item);
  if ('problem' in r && r.problem !== null) throw refuse(path, item, r.problem);
  return 'count' in r && r.count > 0 ? renamedDocText(r.doc) : text;
}

/** Scene `path` after `item` was renamed. */
export function sceneAfterRename(path: string, scene: Scene, item: RenamedItem): Scene {
  const { changes, problem } = renameRefChanges(scene, item);
  if (problem !== null) throw refuse(path, item, problem);
  return changes.length === 0 ? scene : applySceneOps(scene, renameRefOps(changes)).scene;
}
