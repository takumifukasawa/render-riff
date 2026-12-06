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
 * C401: also the camera commands (camera-commands.ts: camera.next / previous / live).
 *
 * AI02 (decision 0021 D): registered at window level by editor-main.tsx (`startSceneEditCommands`)
 * for the page's life, so the external API's `commands.list` does not depend on the open panels.
 */
import { registerCommands, type CommandRegistry, type CommandSource } from '../commands/registry';
import { enumArgSchema, objectArgSchema } from '../commands/args-schema';
import { appSceneRegistry } from '../scene/app-registry';
import { startCameraCommands } from './camera-commands';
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
/** Keys and buttons: not while a text field has the focus; the API has no focus (source `api`). */
const outsideText = (source?: CommandSource) => {
  if (source === 'api') return true;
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

const inSceneEditWithSelection = (_args?: unknown, source?: CommandSource) =>
  idle() !== null &&
  (source === 'api'
    ? selectedAuthored().length > 0
    : entityKeysEnabled(
        typeof document === 'undefined' ? null : document.activeElement,
        selectedAuthored().length > 0,
      ));

const DRAG_REASON = 'Not while a drag or another scene edit is open';
const SCOPE_REASON =
  'Focus the Hierarchy panel or scene view and select an entity (not while a drag is open)';

/** Registers the scene edit + camera commands in `reg`. Returns the unregister function. */
export function startSceneEditCommands(reg: CommandRegistry): () => void {
  // C401: camera.next / camera.previous / camera.live (the Main Camera's Live)
  const offCamera = startCameraCommands(reg);
  const offScene = registerCommands(reg, [
    {
      id: 'scene.undo',
      title: 'Undo (scene)',
      run: () => {
        const s = store();
        if (s) undoEditorScene(s);
      },
      enabled: (_args, source) => {
        const s = store();
        return !!s && outsideText(source) && canUndoEditorScene(s);
      },
      disabledReason: 'Nothing to undo here; focus outside text fields',
    },
    {
      id: 'scene.redo',
      title: 'Redo (scene)',
      run: () => {
        const s = store();
        if (s) redoEditorScene(s);
      },
      enabled: (_args, source) => {
        const s = store();
        return !!s && outsideText(source) && canRedoEditorScene(s);
      },
      disabledReason: 'Nothing to redo here; focus outside text fields',
    },
    {
      id: 'scene.delete',
      title: 'Delete entity',
      run: () => {
        const s = store();
        if (s && deleteEntities(s, selectedAuthored())) setSelection(getAppSelection(), []);
      },
      enabled: inSceneEditWithSelection,
      disabledReason: SCOPE_REASON,
      effects: ['destructive'],
    },
    {
      id: 'scene.duplicate',
      title: 'Duplicate entity',
      run: () => {
        const s = store();
        const ids = s ? duplicateEntities(s, selectedAuthored()) : null;
        if (ids && ids.length > 0) setSelection(getAppSelection(), entityItems(ids));
        return ids ? { ids } : null;
      },
      enabled: inSceneEditWithSelection,
      disabledReason: SCOPE_REASON,
    },
    {
      id: 'scene.rename',
      title: 'Rename entity',
      run: () => {
        const id = selectedAuthored()[0];
        if (id) setRenaming(getHierarchyState(), id);
      },
      enabled: inSceneEditWithSelection,
      disabledReason: SCOPE_REASON,
    },
    {
      id: 'scene.addCube',
      title: 'Add cube',
      run: () => {
        const s = store();
        if (!s) return null;
        const id = addCube(s, null);
        if (id) setSelection(getAppSelection(), entityItems([id]));
        return { id };
      },
      enabled: () => idle() !== null,
      disabledReason: DRAG_REASON,
    },
    {
      id: 'scene.addSdf',
      title: 'Add SDF object',
      run: () => {
        const s = store();
        if (!s) return null;
        const id = addSdfObject(s, null);
        if (id) setSelection(getAppSelection(), entityItems([id]));
        return { id };
      },
      enabled: () => idle() !== null,
      disabledReason: DRAG_REASON,
    },
    {
      id: 'scene.add',
      title: 'Add entity',
      run: (args) => {
        const s = idle();
        const kind = (args as { kind?: unknown } | undefined)?.kind;
        if (!s || !isAddPreset(kind)) return null;
        const id = addEntity(s, kind, null);
        if (id) setSelection(getAppSelection(), entityItems([id]));
        return { id };
      },
      enabled: (args) =>
        idle() !== null && isAddPreset((args as { kind?: unknown } | undefined)?.kind),
      disabledReason: DRAG_REASON,
      // the Hierarchy's Add menu: every preset of the app registry (core + extensions)
      args: {
        schema: objectArgSchema('kind', enumArgSchema(appSceneRegistry.presets.map((p) => p.id))),
      },
    },
    {
      id: 'scene.addCubeChild',
      title: 'Add cube as child',
      run: () => {
        const s = store();
        const parent = selectedAuthored()[0];
        if (!s || !parent) return null;
        const id = addCube(s, parent);
        if (id) setSelection(getAppSelection(), entityItems([id]));
        return { id };
      },
      enabled: () => idle() !== null && selectedAuthored().length > 0,
      disabledReason: 'Select a parent entity (not while a drag or another scene edit is open)',
    },
  ]);
  return () => {
    offScene();
    offCamera();
  };
}
