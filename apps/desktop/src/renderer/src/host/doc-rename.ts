/**
 * M4R: OUTPUT window: a material or post file was renamed in the Project panel (`doc.rename`). What
 * this window alone knows of it goes on under the new name: the undo steps of the document
 * (api/output/folder-docs.ts) and the live values that are not the file's. The file itself, its
 * `id`, the MIDI slots and remote.json are main's (main/project-files.ts). M4U: an image of `textures/`:
 * the undo steps of the materials name it by its new name. Plain function.
 */
import { postIdOfFile, POST_DIR } from '@render-riff/features';
import { materialIdOfFile, MATERIALS_DIR } from '@render-riff/scene';
import type { RenamedItem } from '../../../shared/project-rename-refs';
import {
  renamedTexture,
  renameTextureInDoc,
  renameTextureInOp,
} from '../../../shared/project-texture-refs';
import { renameFolderDoc, renameInFolderDocs, type FolderDocs } from '../api/output/folder-docs';
import type { MaterialDocs } from '../api/output/material';
import type { PostDocs } from '../api/output/post';
import type { Materials } from './material-files';
import { renameMaterialLive } from './material-live';
import { renamePostPassLive, type PostPasses } from './post-passes';

/** What the window has (null: not available). */
export type DocRenameTargets = {
  readonly material: MaterialDocs | null;
  readonly post: PostDocs | null;
  readonly materials: () => Materials | null;
  readonly passes: () => PostPasses | null;
};

const idIn = (folder: string, idOf: (file: string) => string | null, path: string) =>
  path.startsWith(`${folder}/`) ? idOf(path.slice(folder.length + 1)) : null;

/** `steps`: the document had undo steps or was read before, and keeps them. */
export async function renameProjectDoc(
  t: DocRenameTargets,
  item: RenamedItem,
): Promise<{ steps: boolean }> {
  const { from, to } = item;
  const image = renamedTexture(item);
  if (image) {
    const steps =
      t.material !== null &&
      (await renameInFolderDocs(t.material, {
        doc: (d) => renameTextureInDoc(d, image),
        op: (op) => renameTextureInOp(op, image),
      }));
    return { steps };
  }
  const follow = async <T>(
    folder: string,
    idOf: (file: string) => string | null,
    docs: FolderDocs<T> | null,
    live: (was: string, now: string) => void,
  ): Promise<boolean> => {
    const [was, now] = [idIn(folder, idOf, from), idIn(folder, idOf, to)];
    if (was === null || now === null) return false;
    live(was, now); // at once: before the scene names the new file
    return docs !== null && (await renameFolderDoc(docs, was, now));
  };
  const material = await follow(MATERIALS_DIR, materialIdOfFile, t.material, (was, now) => {
    const m = t.materials();
    if (m) renameMaterialLive(m, was, now);
  });
  const post = await follow(POST_DIR, postIdOfFile, t.post, (was, now) => {
    const p = t.passes();
    if (p) renamePostPassLive(p, was, now);
  });
  return { steps: material || post };
}
