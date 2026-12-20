/**
 * The one selection shared by the hierarchy, the scene view and the inspector (U03, decision 0013
 * "bones" #2). Plain data + functions. SC03: the Hierarchy panel selects scene entities (kind `entity`);
 * the inspector shows the selection's sections first when it is not empty, then the global ones.
 */
import { useSyncExternalStore } from 'react';

/** One selected thing: its kind (`light`, `sdf`, ...: what the inspector shows for it) + id. */
export type SelectionItem = { kind: string; id: string };

export type Selection = {
  items: readonly SelectionItem[];
  listeners: Set<() => void>;
};

export function createSelection(): Selection {
  return { items: [], listeners: new Set() };
}

export function getSelection(s: Selection): readonly SelectionItem[] {
  return s.items;
}

const same = (a: readonly SelectionItem[], b: readonly SelectionItem[]) =>
  a.length === b.length && a.every((x, i) => x.kind === b[i]!.kind && x.id === b[i]!.id);

/** Replaces the selection; subscribers run only on an actual change. */
export function setSelection(s: Selection, items: readonly SelectionItem[]): void {
  if (same(s.items, items)) return;
  s.items = Object.freeze(items.map((x) => ({ kind: x.kind, id: x.id })));
  for (const cb of [...s.listeners]) cb();
}

/** Returns the unsubscribe function. */
export function subscribeSelection(s: Selection, cb: () => void): () => void {
  s.listeners.add(cb);
  return () => {
    s.listeners.delete(cb);
  };
}

let appSelection: Selection | null = null;

/** The editor window's selection (one per page). */
export function getAppSelection(): Selection {
  appSelection ??= createSelection();
  return appSelection;
}

/** The current items of `s` (re-renders on change). */
export function useSelection(s: Selection = getAppSelection()): readonly SelectionItem[] {
  return useSyncExternalStore(
    (cb) => subscribeSelection(s, cb),
    () => getSelection(s),
  );
}
