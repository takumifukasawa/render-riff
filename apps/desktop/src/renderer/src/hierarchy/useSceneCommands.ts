/**
 * EDITOR window (SC03): the scene commands (decision 0013 "bones" #4; keys in commands/keymap.ts).
 *
 * - `scene.undo` / `scene.redo` (Mod+Z / Mod+Shift+Z): the scene history, while the focus is
 *   outside the code editor and outside text fields. In CodeMirror (its own undo) and in a text
 *   field (native undo) the command is disabled, so the key is left to them.
 * - `scene.delete` (Delete / Backspace), `scene.duplicate` (Mod+D), `scene.rename` (F2): on the
 *   selected authored entities, while the focus is in a scene edit scope (the Hierarchy panel or
 *   the scene view, `sceneEditScopes` in hierarchy-state.ts; not in a text field, the inspector or
 *   a menu). Elsewhere the keys keep their meaning (Mod+D in the code editor, Backspace in a field).
 *   The Hierarchy's row menu runs them after moving the focus back to the tree.
 * - `scene.addCube` (no key; the Hierarchy's Add > Cube): a cube at the root (decision 0014
 *   addendum, as Unity); selects it.
 * - `scene.addCubeChild` (no key; the row menu's "Add Cube as child"): a cube as the last child of
 *   the selected authored entity; selects it.
 * - `scene.addSdf` (no key; the Hierarchy's Add > SDF Object, T416): an SDF object (the default
 *   sphere map `sketches/sdf/sphere.glsl`) at the root; selects it.
 *
 * Mounted once by App (the commands live as long as the page).
 */
import { useCommand } from '../commands/window-commands';
import { getEditorScene } from '../scene/scene-boot';
import {
  addCube,
  addSdfObject,
  deleteEntities,
  duplicateEntities,
  isAuthored,
} from '../scene/scene-edits';
import {
  canRedoEditorScene,
  canUndoEditorScene,
  redoEditorScene,
  undoEditorScene,
} from '../scene/scene-store';
import { getAppSelection, getSelection, setSelection } from '../selection/selection';
import {
  entityItems,
  entityKeysEnabled,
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

const inSceneEditWithSelection = () =>
  entityKeysEnabled(
    typeof document === 'undefined' ? null : document.activeElement,
    selectedAuthored().length > 0,
  );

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
    inSceneEditWithSelection,
  );
  useCommand(
    'scene.duplicate',
    'Duplicate entity',
    () => {
      const s = store();
      const ids = s ? duplicateEntities(s, selectedAuthored()) : null;
      if (ids && ids.length > 0) setSelection(getAppSelection(), entityItems(ids));
    },
    inSceneEditWithSelection,
  );
  useCommand(
    'scene.rename',
    'Rename entity',
    () => {
      const id = selectedAuthored()[0];
      if (id) setRenaming(getHierarchyState(), id);
    },
    inSceneEditWithSelection,
  );
  useCommand(
    'scene.addCube',
    'Add cube',
    () => {
      const s = store();
      if (!s) return;
      const id = addCube(s, null);
      if (id) setSelection(getAppSelection(), entityItems([id]));
    },
    () => store() !== null,
  );
  useCommand(
    'scene.addSdf',
    'Add SDF object',
    () => {
      const s = store();
      if (!s) return;
      const id = addSdfObject(s, null);
      if (id) setSelection(getAppSelection(), entityItems([id]));
    },
    () => store() !== null,
  );
  useCommand(
    'scene.addCubeChild',
    'Add cube as child',
    () => {
      const s = store();
      const parent = selectedAuthored()[0];
      if (!s || !parent) return;
      const id = addCube(s, parent);
      if (id) setSelection(getAppSelection(), entityItems([id]));
    },
    () => selectedAuthored().length > 0,
  );
}
