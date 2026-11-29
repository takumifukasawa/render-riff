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
 * - `scene.add` (no key; args `{ kind }` = an Add preset id, R412 / A401: every item of the
 *   Hierarchy's Add menu, the registry's presets: lights, grid, particles, iPhone source too): at
 *   the root; selects it. A deleted default entity comes back with its own id.
 *
 * R412: all of them are disabled while a drag is open (`editorSceneBusy`: the gizmo or an
 * inspector field scrub holds its transaction; Cmd is also the gizmo's snap key, so Cmd+Z mid-drag
 * is a real case): the drag stays one undo step and its Escape still restores.
 *
 * C401: also the camera commands (`useCameraCommands`: camera.next / previous / live).
 *
 * Mounted once by App (the commands live as long as the page).
 */
import { useCommand } from '../commands/window-commands';
import { useCameraCommands } from './useCameraCommands';
import { getEditorScene } from '../scene/scene-boot';
import { isAddPreset } from '../scene/scene-tree';
import {
  addCube,
  addEntity,
  addSdfObject,
  deleteEntities,
  duplicateEntities,
  isAuthored,
} from '../scene/scene-edits';
import {
  canRedoEditorScene,
  canUndoEditorScene,
  editorSceneBusy,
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
/** The store, when no drag holds it (R412). */
const idle = () => {
  const s = store();
  return s && !editorSceneBusy(s) ? s : null;
};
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
  idle() !== null &&
  entityKeysEnabled(
    typeof document === 'undefined' ? null : document.activeElement,
    selectedAuthored().length > 0,
  );

export function useSceneCommands(): void {
  // C401: camera.next / camera.previous / camera.live (the Main Camera's Live)
  useCameraCommands();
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

    { disabledReason: 'Nothing to undo here; focus outside text fields' },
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

    { disabledReason: 'Nothing to redo here; focus outside text fields' },
  );
  useCommand(
    'scene.delete',
    'Delete entity',
    () => {
      const s = store();
      if (s && deleteEntities(s, selectedAuthored())) setSelection(getAppSelection(), []);
    },
    inSceneEditWithSelection,
    {
      disabledReason:
        'Focus the Hierarchy panel or scene view and select an entity (not while a drag is open)',
    },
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
    {
      disabledReason:
        'Focus the Hierarchy panel or scene view and select an entity (not while a drag is open)',
    },
  );
  useCommand(
    'scene.rename',
    'Rename entity',
    () => {
      const id = selectedAuthored()[0];
      if (id) setRenaming(getHierarchyState(), id);
    },
    inSceneEditWithSelection,
    {
      disabledReason:
        'Focus the Hierarchy panel or scene view and select an entity (not while a drag is open)',
    },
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
    () => idle() !== null,
    { disabledReason: 'Not while a drag or another scene edit is open' },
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
    () => idle() !== null,
    { disabledReason: 'Not while a drag or another scene edit is open' },
  );
  useCommand(
    'scene.add',
    'Add entity',
    (args) => {
      const s = idle();
      const kind = (args as { kind?: unknown } | undefined)?.kind;
      if (!s || !isAddPreset(kind)) return;
      const id = addEntity(s, kind, null);
      if (id) setSelection(getAppSelection(), entityItems([id]));
    },
    (args) => idle() !== null && isAddPreset((args as { kind?: unknown } | undefined)?.kind),

    { disabledReason: 'Not while a drag or another scene edit is open' },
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
    () => idle() !== null && selectedAuthored().length > 0,

    { disabledReason: 'Select a parent entity (not while a drag or another scene edit is open)' },
  );
}
