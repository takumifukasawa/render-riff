/**
 * EDITOR window test hook for the scene document (SC01; installed as `__renderRiffTest.scene` by
 * the editor's test hooks, build flag only). Edits go through the same store functions the UI
 * uses, so they reach the output window and the autosave like a user's edit.
 */
import { entityItems } from '../hierarchy/hierarchy-state';
import { getAppSelection, setSelection } from '../selection/selection';
import type { SceneTestHook } from '../live/test-hooks';
import { flushSceneAutosave } from './scene-autosave';
import { getEditorScene } from './scene-boot';
import { openScene } from './scene-commands';
import {
  applyEditorScene,
  beginEditorScene,
  canRedoEditorScene,
  canUndoEditorScene,
  commitEditorScene,
  redoEditorScene,
  undoEditorScene,
} from './scene-store';

const need = () => {
  const s = getEditorScene();
  if (!s) throw new Error('scene not loaded yet');
  return s;
};

export function editorSceneTestHook(): SceneTestHook {
  return {
    state: () => {
      const s = getEditorScene();
      if (!s) return null;
      return {
        name: s.store.name,
        scene: structuredClone(s.store.doc.scene),
        runtime: structuredClone(s.store.doc.runtime),
        seq: s.sync.seq,
        origin: s.loaded.origin,
        canUndo: canUndoEditorScene(s.store),
        canRedo: canRedoEditorScene(s.store),
        undoDepth: s.store.doc.undo.length,
      };
    },
    apply: (ops, layer) => void applyEditorScene(need().store, ops, layer),
    begin: (label, coalesce) => beginEditorScene(need().store, label, { coalesce: !!coalesce }),
    commit: () => commitEditorScene(need().store),
    undo: () => undoEditorScene(need().store),
    redo: () => redoEditorScene(need().store),
    flush: async () => {
      const a = need().autosave;
      if (a) await flushSceneAutosave(a);
    },
    select: (ids) => setSelection(getAppSelection(), entityItems(ids)),
    open: (relPath) => openScene(relPath),
  };
}
