/**
 * EDITOR window: the scene notice (PF02, decision 0016 "Review fixes PF02"). What the scene open
 * flow has to tell or ask the user is said INSIDE the editor, under the header in every layout
 * (header/SceneNoticeStrip.tsx), not only as a Console line and never as a native dialog (nothing
 * may come to the front in background mode; the same rule as the Project panel's confirm strip,
 * PB02). One notice at a time: an error (dismissed by the user or replaced by the next one) or a
 * question with a yes action and Cancel. Plain data + functions; the page has one.
 */
import { useSyncExternalStore } from 'react';

export type SceneNotice =
  | { kind: 'error'; message: string }
  | { kind: 'ask'; message: string; ok: string; answer: (yes: boolean) => void };

export type SceneNotices = {
  current: SceneNotice | null;
  listeners: Set<() => void>;
};

export function createSceneNotices(): SceneNotices {
  return { current: null, listeners: new Set() };
}

function set(n: SceneNotices, next: SceneNotice | null): void {
  n.current = next;
  for (const cb of [...n.listeners]) cb();
}

export function subscribeSceneNotices(n: SceneNotices, cb: () => void): () => void {
  n.listeners.add(cb);
  return () => void n.listeners.delete(cb);
}

/** Show an error. A question being asked stays (the error is in the Console as well). */
export function showSceneErrorIn(n: SceneNotices, message: string): void {
  if (n.current?.kind === 'ask') return;
  set(n, { kind: 'error', message });
}

/** Ask; resolves with the answer. An older question still open is answered no. */
export function askSceneIn(n: SceneNotices, message: string, ok: string): Promise<boolean> {
  if (n.current?.kind === 'ask') n.current.answer(false);
  return new Promise<boolean>((resolve) => {
    const notice: SceneNotice = {
      kind: 'ask',
      message,
      ok,
      answer: (yes) => {
        if (n.current === notice) set(n, null);
        resolve(yes);
      },
    };
    set(n, notice);
  });
}

/** Close the notice (an open question is answered no). */
export function dismissSceneNotice(n: SceneNotices): void {
  const c = n.current;
  if (c?.kind === 'ask') c.answer(false);
  else if (c) set(n, null);
}

/** A successful open clears an old error (it was about the scene that is gone). */
export function clearSceneError(n: SceneNotices): void {
  if (n.current?.kind === 'error') set(n, null);
}

const page = createSceneNotices();

export const getSceneNotices = (): SceneNotices => page;
export const showSceneError = (message: string): void => showSceneErrorIn(page, message);
export const askScene = (message: string, ok: string): Promise<boolean> =>
  askSceneIn(page, message, ok);

/** The page's notice (re-renders on change). */
export function useSceneNotice(n: SceneNotices = page): SceneNotice | null {
  return useSyncExternalStore(
    (cb) => subscribeSceneNotices(n, cb),
    () => n.current,
  );
}
