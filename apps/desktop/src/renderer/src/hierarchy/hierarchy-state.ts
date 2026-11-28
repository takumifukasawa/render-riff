/**
 * EDITOR window (SC03): small shared state of the Hierarchy panel that commands reach from
 * outside it: which entity is being renamed (command `scene.rename` / F2 starts it, the panel
 * shows the field). One per page; plain data + functions.
 */
import { useSyncExternalStore } from 'react';
import type { SelectionItem } from '../selection/selection';

export type HierarchyState = { renaming: string | null; listeners: Set<() => void> };

export function createHierarchyState(): HierarchyState {
  return { renaming: null, listeners: new Set() };
}

export function setRenaming(s: HierarchyState, id: string | null): void {
  if (s.renaming === id) return;
  s.renaming = id;
  for (const cb of [...s.listeners]) cb();
}

export function subscribeHierarchyState(s: HierarchyState, cb: () => void): () => void {
  s.listeners.add(cb);
  return () => void s.listeners.delete(cb);
}

let appState: HierarchyState | null = null;

export function getHierarchyState(): HierarchyState {
  appState ??= createHierarchyState();
  return appState;
}

export function useRenaming(s: HierarchyState = getHierarchyState()): string | null {
  return useSyncExternalStore(
    (cb) => subscribeHierarchyState(s, cb),
    () => s.renaming,
  );
}

/** The selection kind of a scene entity. */
export const ENTITY_KIND = 'entity';

/** The ids of the selected scene entities, in selection order. */
export function selectedEntityIds(items: readonly SelectionItem[]): string[] {
  return items.filter((i) => i.kind === ENTITY_KIND).map((i) => i.id);
}

export const entityItems = (ids: readonly string[]): SelectionItem[] =>
  ids.map((id) => ({ kind: ENTITY_KIND, id }));

/** Where the keyboard focus is, for the scene keys (undo / redo, delete, duplicate, rename). */
export type FocusScope = 'code' | 'text' | 'hierarchy' | 'other';

/** Inputs that have no text editing of their own (their keys are free for the scene keys). */
const NON_TEXT_INPUTS: ReadonlySet<string> = new Set([
  'range',
  'checkbox',
  'radio',
  'button',
  'submit',
  'reset',
  'color',
  'file',
]);

/**
 * Code = CodeMirror (keeps its own undo); text = a text field (native undo, Backspace edits);
 * hierarchy = inside the Hierarchy panel; other = anywhere else (inspector buttons, body).
 */
export function focusScope(el: Element | null): FocusScope {
  if (!el) return 'other';
  if (el.closest('.cm-editor')) return 'code';
  const tag = el.tagName;
  const textInput =
    tag === 'INPUT' && !NON_TEXT_INPUTS.has((el as HTMLInputElement).type?.toLowerCase());
  if (textInput || tag === 'TEXTAREA' || tag === 'SELECT' || (el as HTMLElement).isContentEditable)
    return 'text';
  if (el.closest('[data-slot="hierarchy"]')) return 'hierarchy';
  return 'other';
}
