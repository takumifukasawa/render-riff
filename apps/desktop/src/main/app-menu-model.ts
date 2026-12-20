/**
 * The installed application menu as `AppMenuModel`, and running one of its items by path (UI04).
 * Works on a minimal view of Electron's `Menu` / `MenuItem` so it is testable without Electron.
 * Hidden items are left out; the path indices count the VISIBLE entries (what the page shows).
 */
import {
  displayAccelerator,
  isMenuPath,
  type AppMenuEntry,
  type AppMenuModel,
} from '../shared/app-menu';

export type MenuItemLike = {
  label: string;
  type: string;
  enabled: boolean;
  visible: boolean;
  accelerator?: string | null;
  submenu?: { items: MenuItemLike[] } | null;
  click: (event: unknown, window: unknown, webContents: unknown) => void;
};

const visibleItems = (items: readonly MenuItemLike[]): MenuItemLike[] =>
  items.filter((i) => i.visible);

const cleanLabel = (label: string): string => label.replace(/&(?!&)/g, '').replace(/&&/g, '&');

function entry(item: MenuItemLike, platform: string): AppMenuEntry {
  if (item.type === 'separator') return { kind: 'separator' };
  const sub = item.submenu ? visibleItems(item.submenu.items) : null;
  return {
    kind: 'item',
    // "&File" mnemonics (Windows) are not shown
    label: cleanLabel(item.label),
    enabled: item.enabled && (sub === null || sub.length > 0),
    ...(item.accelerator ? { shortcut: displayAccelerator(item.accelerator, platform) } : {}),
    ...(sub ? { submenu: sub.map((i) => entry(i, platform)) } : {}),
  };
}

export function menuModelOf(
  menu: { items: MenuItemLike[] } | null,
  platform: string,
): AppMenuModel {
  if (!menu) return [];
  return visibleItems(menu.items)
    .filter((top) => top.submenu)
    .map((top) => ({
      label: cleanLabel(top.label),
      entries: visibleItems(top.submenu!.items).map((i) => entry(i, platform)),
    }));
}

/** The item a menu path names (top-level menu, then visible entries), or null. */
export function itemAtPath(
  menu: { items: MenuItemLike[] } | null,
  path: unknown,
): MenuItemLike | null {
  if (!menu || !isMenuPath(path)) return null;
  const tops = visibleItems(menu.items).filter((t) => t.submenu);
  let item: MenuItemLike | undefined = tops[path[0]!];
  for (const i of path.slice(1)) {
    if (!item?.submenu) return null;
    item = visibleItems(item.submenu.items)[i];
  }
  return item ?? null;
}

/** Run the item at `path` (an enabled, non-separator, non-submenu item). Returns whether it ran. */
export function runMenuPath(
  menu: { items: MenuItemLike[] } | null,
  path: unknown,
  window: unknown,
  webContents: unknown,
): boolean {
  const item = itemAtPath(menu, path);
  if (!item || !item.enabled || item.type === 'separator' || item.submenu) return false;
  item.click(undefined, window, webContents);
  return true;
}
