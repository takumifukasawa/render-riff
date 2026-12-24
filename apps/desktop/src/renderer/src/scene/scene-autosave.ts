/**
 * EDITOR window: autosave of the authored scene (SC01, decision 0014 Q19). A change to the scene
 * layer arms a short debounce; while a transaction is open (a drag) nothing is saved until it is
 * committed. Every save sends the latest scene at once (the IPC message leaves synchronously, so
 * a pagehide flush reaches main even while an earlier save is still waiting for its answer, R412);
 * main serialises the writes per file in arrival order (main/scene-ipc.ts), so the last one sent
 * wins. `chain` settles when every save sent so far has. Runtime-layer changes never save, nor
 * do Play-time edits (P404: the authored scene is saved, a pending Edit-time change included).
 *
 * SV1: a failed save is retried with the timelines' backoff. A save main refused because the file
 * was changed outside the app sets `conflict`: nothing is sent until it is resolved
 * (scene-conflict.ts), except when the page lets go of the scene (`leaveSceneAutosave`).
 */
import type { Scene } from '@render-riff/scene';
import type { SceneConflict, SceneSaveAnswer, SceneSaveMode } from '../../../shared/scene-save';
import { timelineSaveRetryMs } from '../timeline/docs';
import {
  authoredEditorScene,
  playingEditorScene,
  subscribeEditorScene,
  type EditorScene,
} from './scene-store';

export const SCENE_AUTOSAVE_MS = 400;

export interface SceneAutosaveDeps {
  save(name: string, scene: Scene, mode: SceneSaveMode): Promise<SceneSaveAnswer | void>;
  debounceMs?: number;
  setTimer?: (cb: () => void, ms: number) => unknown;
  clearTimer?: (t: unknown) => void;
  /** `retryMs`: when it is tried again without a new edit (null: with the next save). */
  onError?: (e: unknown, retryMs: number | null) => void;
  /** The file was changed outside the app (once per conflict). */
  onConflict?: (c: SceneConflict) => void;
  /** Main made a copy next to the file (project-relative path). */
  onKept?: (path: string, mode: SceneSaveMode) => void;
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
  /** Saves main has not answered yet. */
  inFlight: number;
  /** Failures in a row (the backoff's step). */
  failures: number;
  /** The outside change the user is asked about; nothing is saved meanwhile. */
  conflict: SceneConflict | null;
  /** Takes the open question away. */
  withdraw: (() => void) | null;
  disposed: boolean;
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
    inFlight: 0,
    failures: 0,
    conflict: null,
    withdraw: null,
    disposed: false,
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

function schedule(a: SceneAutosave, ms = a.deps.debounceMs ?? SCENE_AUTOSAVE_MS): void {
  cancelTimer(a);
  if (a.conflict || a.disposed) return;
  const set = a.deps.setTimer ?? ((cb, ms) => setTimeout(cb, ms));
  a.timer = set(() => {
    a.timer = null;
    void flushSceneAutosave(a);
  }, ms);
}

/** Save now if anything is pending (also mid-transaction: the page is going away). */
export function flushSceneAutosave(a: SceneAutosave): Promise<void> {
  cancelTimer(a);
  if (a.pending && !a.conflict) void send(a, 'save');
  return a.chain;
}

/** "Keep mine": write the scene over the outside version that was asked about. */
export function overwriteSceneAutosave(a: SceneAutosave): Promise<void> {
  cancelTimer(a);
  a.conflict = null;
  void send(a, 'overwrite');
  return a.chain;
}

/**
 * The page lets go of the scene (quit, another scene or project, a reload of the window): the last
 * save, sent at once. An outside change stays in the file and main keeps this scene in a copy next
 * to it; so a save on its way is sent again, its answer may be a conflict nobody hears. True when
 * the scene is on disk, in the file or in the copy.
 */
export async function leaveSceneAutosave(a: SceneAutosave): Promise<boolean> {
  cancelTimer(a);
  if (a.pending || a.conflict || a.inFlight > 0) return send(a, 'leave');
  await a.chain;
  return !sceneAutosaveFailed(a);
}

/** Send the scene to main now; true when it was written (or kept in a copy). */
function send(a: SceneAutosave, mode: SceneSaveMode): Promise<boolean> {
  a.pending = false;
  a.inFlight++;
  const seq = ++a.saves;
  let sent: Promise<SceneSaveAnswer | void>;
  try {
    // now, not after the previous save answered; P404: never the Play override
    sent = a.deps.save(a.store.name, authoredEditorScene(a.store), mode);
  } catch (e) {
    sent = Promise.reject(e);
  }
  const settled = sent.then(
    (r) => {
      a.inFlight--;
      a.okSave = Math.max(a.okSave, seq);
      a.failures = 0;
      if (r?.kept !== undefined) a.deps.onKept?.(r.kept, mode);
      if (r?.conflict) conflicted(a, r.conflict);
      return !r?.conflict || r.kept !== undefined;
    },
    (e: unknown) => {
      a.inFlight--;
      a.failedSave = Math.max(a.failedSave, seq);
      a.failures++;
      a.pending = true;
      // a newer save on its way, an armed one or the end of a drag tries it anyway
      const idle = a.inFlight === 0 && a.timer === null && !a.conflict && !a.disposed;
      const dragging = a.store.doc.open !== null && !playingEditorScene(a.store);
      const retryMs = idle && !dragging ? timelineSaveRetryMs(a.failures) : null;
      if (retryMs !== null) schedule(a, retryMs);
      (a.deps.onError ?? ((x) => console.warn('[scene] autosave failed', x)))(e, retryMs);
      return false;
    },
  );
  a.chain = Promise.all([a.chain, settled]).then(() => {});
  return settled;
}

function conflicted(a: SceneAutosave, c: SceneConflict): void {
  a.pending = true;
  cancelTimer(a);
  if (a.conflict || a.disposed) return;
  a.conflict = c;
  a.deps.onConflict?.(c);
}

/** The conflict is over and the store still has something to save. */
export function releaseSceneAutosave(a: SceneAutosave): void {
  a.conflict = null;
  a.pending = true;
}

/** The store now holds what is in the file. */
export function settleSceneAutosave(a: SceneAutosave): void {
  a.conflict = null;
  a.pending = false;
  a.failures = 0;
  a.okSave = a.saves;
  cancelTimer(a);
}

/**
 * PF02 C2: the last write failed (a newer save has not succeeded since). Read it after the
 * flush's promise settled; an edit made meanwhile only sets `pending` again.
 */
export const sceneAutosaveFailed = (a: SceneAutosave): boolean => a.failedSave > a.okSave;

export function disposeSceneAutosave(a: SceneAutosave): void {
  cancelTimer(a);
  a.disposed = true;
  a.withdraw?.();
  a.unsubscribe();
}
