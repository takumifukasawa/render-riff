/**
 * M3R1: a live value that is not the file's (a MIDI knob moved it), from the row's menu: save it, or
 * give the file's value back to the meshes. Plain functions.
 */
import { applyDocEdit, type DocDrag, type DocValue } from '../doc-edit/store';
import { MATERIAL_DOC } from './model';
import type { MaterialEditStore } from './page';

/** The file gets the live value `value`: one undo step. */
export const saveLiveValue = (s: MaterialEditStore, name: string, value: DocValue) =>
  applyDocEdit(s, MATERIAL_DOC.edit(name, value));

/** The meshes get the value `file` of the file back: a preview that stays, no edit. */
export function backToFileValue(s: MaterialEditStore, field: string, file: DocValue): void {
  const { name } = s.state;
  if (name === null) return;
  const d: DocDrag = { name, field, from: file, file, value: file };
  s.preview.begin(d);
  s.preview.move(d);
  s.preview.end(d);
}
