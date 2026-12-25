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
 *   The Hierarchy's row menu runs them after moving the focus back to the tree. SC1: rename brings
 *   the Hierarchy forward and opens the entity's collapsed ancestors (the name field is in its row).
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
 * TB5 (decision 0029 §7): `scene.undo|redo|delete|duplicate|rename` are also disabled while the
 * Timeline panel has the focus (timeline/commands-panel.ts); its own commands take the keys.
 *
 * R412: all of them are disabled while a drag is open (`editorSceneBusy`: the gizmo or an
 * inspector field scrub holds its transaction; Cmd is also the gizmo's snap key, so Cmd+Z mid-drag
 * is a real case): the drag stays one undo step and its Escape still restores.
 *
 * SA07: `scene.keepAfterStop` (args `{id, path, keep?}`): mark a value to be written to the authored
 * scene on Stop (Play only; scene-keep.ts).
 *
 * C401: also the camera commands (camera-commands.ts: camera.next / previous / live).
 *
 * AI02 (decision 0021 D): registered at window level by editor-main.tsx (`startSceneEditCommands`)
 * for the page's life, so the external API's `commands.list` does not depend on the open panels.
 */
import type { KeepMark, ScenePath } from '@render-riff/scene';
import { PANEL_IDS } from '../../../shared/panels';
import {
  execCommand,
  registerCommands,
  type CommandRegistry,
  type CommandSource,
} from '../commands/registry';
import { enumArgSchema, objectArgSchema } from '../commands/args-schema';
import { appSceneRegistry } from '../scene/app-registry';
import { startCameraCommands } from './camera-commands';
import { getEngineClient } from '../host/engine-client';
import { materialHasFocus } from '../material-editor/focus';
import { timelinePanelHasFocus } from '../timeline/commands-panel';
import { vfxPanelHasFocus } from '../vfx-stack/commands-panel';
import { getEditorScene } from '../scene/scene-boot';
import { keepProblem, setKeepAfterStop } from '../scene/scene-keep';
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
  playingEditorScene,
  redoEditorScene,
  undoEditorScene,
} from '../scene/scene-store';
import { getAppSelection, getSelection, setSelection } from '../selection/selection';
import {
  entityItems,
  entityKeysEnabled,
  escapeDeselectEnabled,
  focusScope,
  getHierarchyState,
  selectedEntityIds,
  setRenaming,
} from './hierarchy-state';
import { getTreeStore, revealTreeRow } from './tree-state';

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
  if (timelinePanelHasFocus()) return false; // TB5: the Timeline panel has its own undo / redo
  if (vfxPanelHasFocus()) return false; // G3-5: so does the VFX panel
  if (materialHasFocus()) return false; // M3c: so does a material shown in the Inspector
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
    : !timelinePanelHasFocus() && // TB5: Delete in the Timeline panel deletes keys / clips
      !vfxPanelHasFocus() && // G3-5: in the VFX panel it removes a module
      entityKeysEnabled(
        typeof document === 'undefined' ? null : document.activeElement,
        selectedAuthored().length > 0,
      ));

/** SA07: the `{id, path, keep?}` args of `scene.keepAfterStop` (shape checked by its schema). */
const keepArgs = (args: unknown): { mark: KeepMark; keep: boolean } => {
  const a = (args ?? {}) as { id?: string; path?: ScenePath; keep?: boolean };
  return { mark: { id: a.id ?? '', path: a.path ?? [] }, keep: a.keep !== false };
};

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
      id: 'scene.deselect',
      title: 'Deselect all',
      // selection is not an undo step
      run: () => setSelection(getAppSelection(), []),
      enabled: (_args, source) => {
        const has = getSelection(getAppSelection()).length > 0;
        if (source === 'api') return has;
        return (
          !timelinePanelHasFocus() &&
          !vfxPanelHasFocus() &&
          escapeDeselectEnabled(
            typeof document === 'undefined' ? null : document.activeElement,
            has,
          )
        );
      },
      disabledReason: 'Nothing selected, or Escape belongs to the focused control',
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
        const s = store();
        const id = selectedAuthored()[0];
        if (!s || !id) return;
        // the panel first: activating it can move the focus, and the field closes when it loses it
        execCommand(reg, 'panel.show', { id: PANEL_IDS.hierarchy });
        revealTreeRow(getTreeStore(), s.name, s.doc.scene, id);
        setRenaming(getHierarchyState(), id);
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
      // SA07 (decision 0022 C): the inspector's "Keep after Stop" on a value, as a command
      id: 'scene.keepAfterStop',
      title: 'Keep value after Stop',
      run: (args) => {
        const s = store();
        if (!s) return null;
        const { mark, keep } = keepArgs(args);
        return { keeps: setKeepAfterStop(s, mark, keep, (c) => void getEngineClient().send(c)) };
      },
      enabled: () => {
        const s = store();
        return !!s && playingEditorScene(s);
      },
      disabledReason: 'Keep after Stop works during Play only',
      args: {
        schema: {
          type: 'object',
          required: ['id', 'path'],
          properties: {
            id: { type: 'string', minLength: 1 },
            path: { type: 'array', minItems: 1, items: { type: ['string', 'integer'] } },
            keep: { type: 'boolean' },
          },
          additionalProperties: false,
        },
        check: (args) => {
          const s = store();
          const { mark, keep } = keepArgs(args);
          return s && keep ? keepProblem(s, mark) : null;
        },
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
