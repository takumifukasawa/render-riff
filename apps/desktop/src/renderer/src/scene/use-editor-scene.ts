/**
 * React hook for the editor's scene document (SC03), built on `subscribeEditorScene`: re-renders
 * on every change of either layer (`doc.revision`), on a commit / cancel (undo availability) and
 * once the page's scene has loaded (scene-boot.ts). The returned view is a snapshot: edit through
 * the scene store functions (scene-edits.ts / scene-store.ts), never by mutating it.
 */
import { useMemo, useSyncExternalStore } from 'react';
import type { Scene } from '@render-riff/scene';
import { getEditorScene, onEditorSceneReady } from './scene-boot';
import {
  canRedoEditorScene,
  canUndoEditorScene,
  subscribeEditorScene,
  type EditorScene,
} from './scene-store';

export type EditorSceneView = {
  store: EditorScene;
  scene: Scene;
  runtime: Scene;
  revision: number;
  canUndo: boolean;
  canRedo: boolean;
};

/** A snapshot key that changes whenever anything the view shows changes. */
export function editorSceneKey(store: EditorScene | null): string {
  if (!store) return 'none';
  const d = store.doc;
  return `${d.revision}:${d.open ? 1 : 0}:${d.undo.length}:${d.redo.length}`;
}

export function subscribeEditorSceneView(
  get: () => EditorScene | null,
  onReady: (cb: () => void) => () => void,
  cb: () => void,
): () => void {
  let unsub: (() => void) | null = null;
  const attach = () => {
    const s = get();
    if (s && !unsub) unsub = subscribeEditorScene(s, cb);
  };
  const offReady = onReady(() => {
    attach();
    cb();
  });
  attach();
  return () => {
    offReady();
    unsub?.();
  };
}

/** The page's scene document (null until loaded). */
export function useEditorScene(): EditorSceneView | null {
  const get = () => getEditorScene()?.store ?? null;
  const key = useSyncExternalStore(
    (cb) => subscribeEditorSceneView(get, onEditorSceneReady, cb),
    () => editorSceneKey(get()),
  );
  return useMemo(() => {
    const store = get();
    if (!store) return null;
    return {
      store,
      scene: store.doc.scene,
      runtime: store.doc.runtime,
      revision: store.doc.revision,
      canUndo: canUndoEditorScene(store),
      canRedo: canRedoEditorScene(store),
    };
    // `key` is the snapshot: the view is rebuilt whenever it changes
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
}
