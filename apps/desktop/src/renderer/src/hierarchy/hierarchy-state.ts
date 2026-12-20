/**
 * EDITOR window (SC03): small shared state of the Hierarchy panel that commands reach from
 * outside it: which entity is being renamed (command `scene.rename` / F2 starts it, the panel
 * shows the field). One per page; plain data + functions.
 */
import { escapeClaimed } from '../kit/escape-claims';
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

/**
 * Where the keyboard focus is, for the scene keys:
 * - code = CodeMirror (keeps its own undo); text = a text field (native undo, Backspace edits);
 * - scene-edit = inside one of the scene edit scopes (the Hierarchy panel, the scene view; see
 *   `sceneEditScopes`): delete / duplicate / rename run there;
 * - other = anywhere else: the inspector (incl. its number fields), menus, buttons, the body.
 */
export type FocusScope = 'code' | 'text' | 'scene-edit' | 'other';

/** A place where the entity keys (Delete / Backspace, Mod+D, F2) act on the selection. */
export type SceneEditScope = { name: string; selector: string };

/** The attribute that marks an element as a scene edit scope (`sceneEditScopeProps`). */
export const SCENE_EDIT_SCOPE_ATTR = 'data-scene-edit-scope';

/**
 * The scene edit scopes (decision 0014 addendum: the Hierarchy or the scene view). The Scene view
 * tab (SC08, scene-view/SceneViewPanel.tsx) marks its focusable root with
 * `sceneEditScopeProps('scene-view')`; other views can register a selector with `addSceneEditScope`.
 */
const scopes: SceneEditScope[] = [
  { name: 'hierarchy', selector: '[data-slot="hierarchy"]' },
  { name: 'scene-view', selector: `[${SCENE_EDIT_SCOPE_ATTR}="scene-view"]` },
];

export function sceneEditScopes(): readonly SceneEditScope[] {
  return scopes;
}

/** Add a scene edit scope; returns its removal. */
export function addSceneEditScope(scope: SceneEditScope): () => void {
  scopes.push(scope);
  return () => {
    const i = scopes.indexOf(scope);
    if (i >= 0) scopes.splice(i, 1);
  };
}

/** Props that make an element (and what is inside it) a scene edit scope named `name`. */
export function sceneEditScopeProps(name: string): Record<typeof SCENE_EDIT_SCOPE_ATTR, string> {
  return { [SCENE_EDIT_SCOPE_ATTR]: name };
}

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

/** Never a scene edit scope, even inside one: the inspector and open menus. */
const NOT_SCENE_EDIT = '[data-slot="inspector"], [role="menu"]';

/** The name of the scene edit scope `el` is in (null: none, or the inspector / a menu). */
export function sceneEditScopeOf(el: Element | null): string | null {
  if (!el || el.closest(NOT_SCENE_EDIT)) return null;
  for (const s of scopes) if (el.closest(s.selector)) return s.name;
  return null;
}

export function focusScope(el: Element | null): FocusScope {
  if (!el) return 'other';
  if (el.closest('.cm-editor')) return 'code';
  const tag = el.tagName;
  const textInput =
    tag === 'INPUT' && !NON_TEXT_INPUTS.has((el as HTMLInputElement).type?.toLowerCase());
  if (textInput || tag === 'TEXTAREA' || tag === 'SELECT' || (el as HTMLElement).isContentEditable)
    return 'text';
  return sceneEditScopeOf(el) !== null ? 'scene-edit' : 'other';
}

/** Whether the entity keys (delete / duplicate / rename) act with the focus on `el`. */
export function entityKeysEnabled(el: Element | null, hasSelection: boolean): boolean {
  return hasSelection && focusScope(el) === 'scene-edit';
}

/** Open menus, dialogs and the palette own Escape (they close themselves). */
const OVERLAYS = '[role="menu"], [role="dialog"], [role="listbox"], [role="tooltip"]';

/**
 * FX1 (decision 0034 §2): whether Escape clears the selection with the focus on `el`. In the
 * Hierarchy, the Scene view or the Inspector, outside text fields and the code editor, with no
 * overlay open and no Escape claim (a drag in progress); never with nothing selected. The
 * Timeline panel is none of those scopes, so its own Escape stays.
 */
export function escapeDeselectEnabled(el: Element | null, hasSelection: boolean): boolean {
  if (!hasSelection || !el) return false;
  const doc = el.ownerDocument;
  if (doc.querySelector(OVERLAYS)) return false;
  if (escapeClaimed()) return false;
  const scope = focusScope(el);
  if (scope === 'code' || scope === 'text') return false;
  return scope === 'scene-edit' || el.closest('[data-slot="inspector"]') !== null;
}
