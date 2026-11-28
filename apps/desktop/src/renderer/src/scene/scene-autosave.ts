/**
 * EDITOR window: autosave of the authored scene (SC01, decision 0014 Q19). A change to the scene
 * layer arms a short debounce; while a transaction is open (a drag) nothing is saved until it is
 * committed. Saves are serialized and always write the latest scene. `flushSceneAutosave` saves at
 * once (pagehide: the IPC message leaves before the page goes). Runtime-layer changes never save.
 */
import type { Scene } from '@render-riff/scene';
import { subscribeEditorScene, type EditorScene } from './scene-store';

export const SCENE_AUTOSAVE_MS = 400;

export interface SceneAutosaveDeps {
  save(name: string, scene: Scene): Promise<void>;
  debounceMs?: number;
  setTimer?: (cb: () => void, ms: number) => unknown;
  clearTimer?: (t: unknown) => void;
  onError?: (e: unknown) => void;
}

export type SceneAutosave = {
  readonly store: EditorScene;
  readonly deps: SceneAutosaveDeps;
  /** The scene layer changed since the last save started. */
  pending: boolean;
  timer: unknown;
  chain: Promise<void>;
  /** Saves started (tests). */
  saves: number;
  unsubscribe: () => void;
};

export function createSceneAutosave(store: EditorScene, deps: SceneAutosaveDeps): SceneAutosave {
  const a: SceneAutosave = {
    store,
    deps,
    pending: false,
    timer: null,
    chain: Promise.resolve(),
    saves: 0,
    unsubscribe: () => {},
  };
  a.unsubscribe = subscribeEditorScene(store, (c) => {
    if (c.kind === 'ops' && c.layer === 'scene') a.pending = true;
    if (c.kind === 'reset') {
      a.pending = false; // a scene that was just loaded is what the file holds
      cancelTimer(a);
    }
    if (!a.pending) return;
    if (store.doc.open)
      cancelTimer(a); // a drag: saved once it is committed
    else schedule(a);
  });
  return a;
}

function cancelTimer(a: SceneAutosave): void {
  if (a.timer === null) return;
  (a.deps.clearTimer ?? ((t) => clearTimeout(t as ReturnType<typeof setTimeout>)))(a.timer);
  a.timer = null;
}

function schedule(a: SceneAutosave): void {
  cancelTimer(a);
  const set = a.deps.setTimer ?? ((cb, ms) => setTimeout(cb, ms));
  a.timer = set(() => {
    a.timer = null;
    void flushSceneAutosave(a);
  }, a.deps.debounceMs ?? SCENE_AUTOSAVE_MS);
}

/** Save now if anything is pending (also mid-transaction: the page is going away). */
export function flushSceneAutosave(a: SceneAutosave): Promise<void> {
  cancelTimer(a);
  if (!a.pending) return a.chain;
  a.pending = false;
  const name = a.store.name;
  const scene = a.store.doc.scene;
  a.saves++;
  a.chain = a.chain
    .then(() => a.deps.save(name, scene))
    .catch((e: unknown) => {
      a.pending = true; // try again with the next change / flush
      (a.deps.onError ?? ((x) => console.warn('[scene] autosave failed', x)))(e);
    });
  return a.chain;
}

export function disposeSceneAutosave(a: SceneAutosave): void {
  cancelTimer(a);
  a.unsubscribe();
}
