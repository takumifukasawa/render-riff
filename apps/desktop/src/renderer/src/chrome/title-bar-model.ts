/**
 * The designed title bar's logic (UI04, decision 0017): the kind of window chrome, which top-level
 * menu opens next, and the kit Menu items of the menu level the user is in. Plain functions.
 */
import { TITLE_BAR_KINDS, type TitleBarKind } from '../../../shared/title-bar';
import type { AppMenuEntry } from '../../../shared/app-menu';
import type { MenuItem } from '../kit';

/** `<html data-titlebar>` as a kind (anything unknown = none). */
export function kindFromDataset(value: string | undefined): TitleBarKind {
  return (TITLE_BAR_KINDS as readonly (string | undefined)[]).includes(value)
    ? (value as TitleBarKind)
    : 'none';
}

/** Left / Right while a top-level menu is open: the neighbouring menu (wrapping). Null = other key. */
export function neighbourMenu(open: number, count: number, key: string): number | null {
  if (count <= 0) return null;
  if (key === 'ArrowRight') return (open + 1) % count;
  if (key === 'ArrowLeft') return (open - 1 + count) % count;
  return null;
}

export const BACK_ID = 'back';

/**
 * The kit Menu items for one menu level. An entry with a sub-menu shows a chevron and opens that
 * level; below the top level the first item goes back one level.
 */
export function menuItemsFor(entries: readonly AppMenuEntry[], depth: number): MenuItem[] {
  const items: MenuItem[] = entries.map((e, i): MenuItem => {
    if (e.kind === 'separator') return { id: `sep-${i}`, label: '', separator: true };
    return {
      id: String(i),
      label: e.label,
      enabled: e.enabled,
      shortcut: e.submenu ? '›' : e.shortcut,
      testId: `titlebar-item-${e.label}`,
    };
  });
  return depth > 0
    ? [{ id: BACK_ID, label: '‹ Back', testId: 'titlebar-item-back' }, ...items]
    : items;
}

/** What choosing menu item `id` does: go back, open a sub-menu, or run the entry at `path`. */
export type MenuChoice =
  | { type: 'back' }
  | { type: 'drill'; index: number }
  | { type: 'run'; index: number }
  | { type: 'none' };

export function chooseMenuItem(entries: readonly AppMenuEntry[], id: string): MenuChoice {
  if (id === BACK_ID) return { type: 'back' };
  const index = Number(id);
  const e = entries[index];
  if (!e || e.kind !== 'item' || !e.enabled) return { type: 'none' };
  return e.submenu ? { type: 'drill', index } : { type: 'run', index };
}
