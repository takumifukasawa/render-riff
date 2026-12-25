/**
 * M4R: a post pass file (`post/<id>.post.json`) in the window's selection, as a material file is
 * (material-selection.ts): the Inspector shows the file; no entity is selected.
 */
import { POST_DIR, postIdOfFile } from '@render-riff/features';
import { renamedPath, type RenamedItem } from '../../../shared/project-rename-refs';
import { getSelection, setSelection, type Selection, type SelectionItem } from './selection';

export const POST_FILE_KIND = 'post-file';

/** The selected post pass file's id: the first item when it is one. */
export function selectedPostId(items: readonly SelectionItem[]): string | null {
  const first = items[0];
  return first?.kind === POST_FILE_KIND ? first.id : null;
}

export const postFilePath = (id: string): string => `${POST_DIR}/${id}.post.json`;

/** The post pass a project path is the file of (null: another file). */
export function postIdOfPath(path: string): string | null {
  const [folder, file, ...deeper] = path.split('/');
  return folder === POST_DIR && file !== undefined && deeper.length === 0
    ? postIdOfFile(file)
    : null;
}

export const selectPostFile = (s: Selection, id: string): void =>
  setSelection(s, [{ kind: POST_FILE_KIND, id }]);

/** A file or folder was renamed: the selected file stays selected under its new name. */
export function followRenamedPostFile(s: Selection, item: RenamedItem): void {
  const id = selectedPostId(getSelection(s));
  const to = id === null ? null : renamedPath(postFilePath(id), item);
  if (to === null) return;
  const next = postIdOfPath(to);
  if (next === null) setSelection(s, []);
  else selectPostFile(s, next);
}

/** A file or folder was deleted. */
export function dropDeletedPostFile(s: Selection, path: string): void {
  const id = selectedPostId(getSelection(s));
  if (id !== null && renamedPath(postFilePath(id), { from: path, to: '' }) !== null)
    setSelection(s, []);
}
