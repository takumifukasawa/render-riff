/**
 * EDITOR window: autosave of the authored scene (SC01, decision 0014 Q19). A change to the scene
 * layer arms a short debounce; while a transaction is open (a drag) nothing is saved until it is
 * committed. Every save sends the latest scene at once (the IPC message leaves synchronously, so
 * a pagehide flush reaches main even while an earlier save is still waiting for its answer, R412);
 * main serialises the writes per file in arrival order (main/scene-ipc.ts), so the last one sent
 * wins. `chain` settles when every save sent so far has. Runtime-layer changes never save, nor
 * do Play-time edits (P404: the authored scene is saved, a pending Edit-time change included).
 */
import type { Scene } from '@render-riff/scene';
import {
  authoredEditorScene,
  playingEditorScene,
  subscribeEditorScene,
  type EditorScene,
} from './scene-store';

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
  /**
   * PF02 C2: the newest save that failed / succeeded (by `saves` number). `pending` alone cannot
   * tell a failed write from an edit made while the write was in flight.
   */
  failedSave: number;
  okSave: number;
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
    failedSave: 0,
    okSave: 0,
    unsubscribe: () => {},
  };
  a.unsubscribe = subscribeEditorScene(store, (c) => {
    // P404: a Play-time edit is a temporary override, never saved
    if (c.kind === 'ops' && c.layer === 'scene' && !playingEditorScene(store)) a.pending = true;
    if (c.kind === 'reset') {
      a.pending = false; // a scene that was just loaded is what the file holds
      cancelTimer(a);
    }
    if (!a.pending) return;
    if (store.doc.open && !playingEditorScene(store))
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
  const scene = authoredEditorScene(a.store); // P404: never the Play override
  const seq = ++a.saves;
  let sent: Promise<void>;
  try {
    sent = a.deps.save(name, scene); // now, not after the previous save answered
  } catch (e) {
    sent = Promise.reject(e);
  }
  const settled = sent.then(
    () => {
      a.okSave = Math.max(a.okSave, seq);
    },
    (e: unknown) => {
      a.failedSave = Math.max(a.failedSave, seq);
      a.pending = true; // try again with the next change / flush
      (a.deps.onError ?? ((x) => console.warn('[scene] autosave failed', x)))(e);
    },
  );
  a.chain = Promise.all([a.chain, settled]).then(() => {});
  return a.chain;
}

/**
 * PF02 C2: the last write failed (a newer save has not succeeded since). Read it after the
 * flush's promise settled; an edit made meanwhile only sets `pending` again.
 */
export const sceneAutosaveFailed = (a: SceneAutosave): boolean => a.failedSave > a.okSave;

export function disposeSceneAutosave(a: SceneAutosave): void {
  cancelTimer(a);
  a.unsubscribe();
}
