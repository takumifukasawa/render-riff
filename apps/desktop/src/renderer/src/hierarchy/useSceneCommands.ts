/**
 * EDITOR window (SC03): the scene commands (decision 0013 "bones" #4; keys in commands/keymap.ts).
 *
 * - `scene.undo` / `scene.redo` (Mod+Z / Mod+Shift+Z): the scene history, while the focus is
 *   outside the code editor and outside text fields. In CodeMirror (its own undo) and in a text
 *   field (native undo) the command is disabled, so the key is left to them.
 * - `scene.delete` (Delete / Backspace), `scene.duplicate` (Mod+D), `scene.rename` (F2): on the
 *   selected authored entities, while the focus is in the Hierarchy panel (not in its rename
 *   field). Elsewhere the keys keep their meaning (Mod+D in the code editor, Backspace in a field).
 * - `scene.addCube` (no key; the Hierarchy's Add > Cube): a cube under the selected authored
 *   entity, else at the root; selects it.
 *
 * Mounted once by App (the commands live as long as the page).
 */
import { useCommand } from '../commands/window-commands';
import { getEditorScene } from '../scene/scene-boot';
import { addCube, deleteEntities, duplicateEntities, isAuthored } from '../scene/scene-edits';
import {
  canRedoEditorScene,
  canUndoEditorScene,
  redoEditorScene,
  undoEditorScene,
} from '../scene/scene-store';
import { getAppSelection, getSelection, setSelection } from '../selection/selection';
import {
  entityItems,
  focusScope,
  getHierarchyState,
  selectedEntityIds,
  setRenaming,
} from './hierarchy-state';

const store = () => getEditorScene()?.store ?? null;
const scope = () => focusScope(typeof document === 'undefined' ? null : document.activeElement);
const outsideText = () => {
  const s = scope();
  return s !== 'code' && s !== 'text';
};

/** The selected entities that are authored (runtime-layer ones are not edited). */
function selectedAuthored(): string[] {
  const s = store();
  if (!s) return [];
  return selectedEntityIds(getSelection(getAppSelection())).filter((id) =>
    isAuthored(s.doc.scene, id),
  );
}

const inHierarchyWithSelection = () => scope() === 'hierarchy' && selectedAuthored().length > 0;

export function useSceneCommands(): void {
  useCommand(
    'scene.undo',
    'Undo (scene)',
    () => {
      const s = store();
      if (s) undoEditorScene(s);
    },
    () => {
      const s = store();
      return !!s && outsideText() && canUndoEditorScene(s);
    },
  );
  useCommand(
    'scene.redo',
    'Redo (scene)',
    () => {
      const s = store();
      if (s) redoEditorScene(s);
    },
    () => {
      const s = store();
      return !!s && outsideText() && canRedoEditorScene(s);
    },
  );
  useCommand(
    'scene.delete',
    'Delete entity',
    () => {
      const s = store();
      if (s && deleteEntities(s, selectedAuthored())) setSelection(getAppSelection(), []);
    },
    inHierarchyWithSelection,
  );
  useCommand(
    'scene.duplicate',
    'Duplicate entity',
    () => {
      const s = store();
      const ids = s ? duplicateEntities(s, selectedAuthored()) : null;
      if (ids && ids.length > 0) setSelection(getAppSelection(), entityItems(ids));
    },
    inHierarchyWithSelection,
  );
  useCommand(
    'scene.rename',
    'Rename entity',
    () => {
      const id = selectedAuthored()[0];
      if (id) setRenaming(getHierarchyState(), id);
    },
    inHierarchyWithSelection,
  );
  useCommand(
    'scene.addCube',
    'Add cube',
    () => {
      const s = store();
      if (!s) return;
      const id = addCube(s, selectedAuthored()[0] ?? null);
      if (id) setSelection(getAppSelection(), entityItems([id]));
    },
    () => store() !== null,
  );
}
