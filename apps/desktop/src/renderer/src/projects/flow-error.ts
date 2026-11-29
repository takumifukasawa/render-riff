/**
 * RV01 (review try-out F2): the last project-switch error of this page, for the first-start
 * picker (it sits over the Console panel, which may not even be in the layout). A failed flow sets
 * it (and still writes a Console line), the next flow clears it. Plain data + functions.
 */
import { useSyncExternalStore } from 'react';

export type FlowErrorStore = { error: string | null; listeners: Set<() => void> };

export function createFlowErrorStore(): FlowErrorStore {
  return { error: null, listeners: new Set() };
}

export function setFlowError(store: FlowErrorStore, error: string | null): void {
  if (store.error === error) return;
  store.error = error;
  for (const cb of [...store.listeners]) cb();
}

export function subscribeFlowError(store: FlowErrorStore, cb: () => void): () => void {
  store.listeners.add(cb);
  return () => void store.listeners.delete(cb);
}

/** This page's store (module level: one page = one window). */
export const pageFlowErrors = createFlowErrorStore();

export function useFlowError(store: FlowErrorStore = pageFlowErrors): string | null {
  return useSyncExternalStore(
    (cb) => subscribeFlowError(store, cb),
    () => store.error,
  );
}
