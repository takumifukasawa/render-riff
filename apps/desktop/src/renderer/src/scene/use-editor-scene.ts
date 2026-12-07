/**
 * React hook for the editor's scene document (SC03), built on `subscribeEditorScene`: re-renders
 * on every change of either layer (`doc.revision`), on a commit / cancel (undo availability) and
 * once the page's scene has loaded (scene-boot.ts). The returned view is a snapshot: edit through
 * the scene store functions (scene-edits.ts / scene-store.ts), never by mutating it.
 */
import { useCallback, useMemo, useRef, useSyncExternalStore } from 'react';
import { changePanelThrottle, createPanelThrottle, disposePanelThrottle } from './panel-throttle';
import type { KeepMark, Scene } from '@render-riff/scene';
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
  /** SA07: the values marked "Keep after Stop" (Play only). */
  keeps: readonly KeepMark[];
};

/** A snapshot key that changes whenever anything the view shows changes. */
export function editorSceneKey(store: EditorScene | null): string {
  if (!store) return 'none';
  const d = store.doc;
  return `${d.revision}:${d.open ? 1 : 0}:${d.undo.length}:${d.redo.length}:${store.keepRev}`;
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
  // RF04: during a drag the panels follow at most every PANEL_DRAG_MS (panel-throttle.ts); the
  // snapshot is the key as of the last notification, so a render for another reason (selection)
  // does not pick up a newer document between two
  const snap = useRef<string | null>(null);
  const subscribe = useCallback((cb: () => void) => {
    const t = createPanelThrottle({
      notify: () => {
        snap.current = editorSceneKey(get());
        cb();
      },
    });
    const off = subscribeEditorSceneView(get, onEditorSceneReady, () =>
      changePanelThrottle(t, get()?.doc.open?.coalesce === true),
    );
    // a change between the first render and this subscription
    if (snap.current !== null && snap.current !== editorSceneKey(get())) t.notify();
    return () => {
      off();
      disposePanelThrottle(t);
    };
  }, []);
  const key = useSyncExternalStore(subscribe, () => (snap.current ??= editorSceneKey(get())));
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
      keeps: store.keeps,
    };
    // `key` is the snapshot: the view is rebuilt whenever it changes
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
}

/**
 * RF04: the page's scene store alone (null until loaded): re-renders only when the store appears
 * or is replaced, not on every edit. For components that only act on the store (drop handlers):
 * `useEditorScene` re-rendered them on every gizmo drag step.
 */
export function useEditorSceneStore(): EditorScene | null {
  const get = () => getEditorScene()?.store ?? null;
  return useSyncExternalStore((cb) => subscribeEditorSceneView(get, onEditorSceneReady, cb), get);
}

/**
 * RF04: the open scene's name alone (null: none / not loaded). The header and the App-level scene
 * file commands used `useEditorScene` for the name, so the WHOLE editor (App) re-rendered on every
 * edit: ~1000 fibers + a relayout of the editor per gizmo drag step.
 */
export function useEditorSceneName(): string | null {
  const get = () => getEditorScene()?.store ?? null;
  return useSyncExternalStore(
    (cb) => subscribeEditorSceneView(get, onEditorSceneReady, cb),
    () => get()?.name ?? null,
  );
}
