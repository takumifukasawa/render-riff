/**
 * M3c (plan f4-m3-materials.md D9): a project material (`materials/<id>.material.json`) in the
 * window's selection. The Inspector then shows the file; no entity is selected. The Project panel
 * chooses one (a click or Enter; focus passing over a file does not), renames it and deletes it.
 */
import { materialIdOfFile, MATERIALS_DIR } from '@render-riff/scene';
import { renamedPath, type RenamedItem } from '../../../shared/project-rename-refs';
import { getSelection, setSelection, type Selection, type SelectionItem } from './selection';

/** The selection kind of a material file. */
export const MATERIAL_KIND = 'material';

export const materialItem = (id: string): SelectionItem => ({ kind: MATERIAL_KIND, id });

/** The selected material: the first item when it is one. */
export function selectedMaterialId(items: readonly SelectionItem[]): string | null {
  const first = items[0];
  return first?.kind === MATERIAL_KIND ? first.id : null;
}

const pathOf = (id: string): string => `${MATERIALS_DIR}/${id}.material.json`;

/** The material a project path is the file of (null: another file). */
export function materialIdOfPath(path: string): string | null {
  const [folder, file, ...deeper] = path.split('/');
  return folder === MATERIALS_DIR && file !== undefined && deeper.length === 0
    ? materialIdOfFile(file)
    : null;
}

/** Select material `id` alone. */
export const selectMaterial = (s: Selection, id: string): void =>
  setSelection(s, [materialItem(id)]);

/** A file or folder was renamed: the selected material keeps its file, or goes with its name. */
export function followRenamedMaterial(s: Selection, item: RenamedItem): void {
  const id = selectedMaterialId(getSelection(s));
  const to = id === null ? null : renamedPath(pathOf(id), item);
  if (to === null) return;
  const next = materialIdOfPath(to);
  setSelection(s, next === null ? [] : [materialItem(next)]);
}

/** A file or folder was deleted. */
export function dropDeletedMaterial(s: Selection, path: string): void {
  const id = selectedMaterialId(getSelection(s));
  if (id !== null && renamedPath(pathOf(id), { from: path, to: '' }) !== null) setSelection(s, []);
}
