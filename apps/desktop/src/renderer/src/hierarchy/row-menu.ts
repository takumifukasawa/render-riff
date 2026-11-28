/**
 * The Hierarchy row's context menu (SC06, decision 0014 addendum), the pure part: its items (each
 * runs an existing scene command), which are enabled for a row, the keyboard focus movement inside
 * the open menu, and which keys open it from the tree (the context-menu key, Shift+F10).
 */
import { formatChord, parseChord, type Platform } from '../commands/chord';
import { keymapFor } from '../commands/keymap';

export type RowMenuItem = {
  /** Test id suffix (`hierarchy-menu-<action>`). */
  action: 'add-child' | 'rename' | 'duplicate' | 'delete';
  label: string;
  command: string;
};

export const ROW_MENU_ITEMS: readonly RowMenuItem[] = [
  { action: 'add-child', label: 'Add Cube as child', command: 'scene.addCubeChild' },
  { action: 'rename', label: 'Rename', command: 'scene.rename' },
  { action: 'duplicate', label: 'Duplicate', command: 'scene.duplicate' },
  { action: 'delete', label: 'Delete', command: 'scene.delete' },
];

/** The items for a row: all enabled on an authored row, none on a runtime one (read-only). */
export function rowMenuItems(authored: boolean): { item: RowMenuItem; enabled: boolean }[] {
  return ROW_MENU_ITEMS.map((item) => ({ item, enabled: authored }));
}

/** The editor keymap's first key of `command`, as shown to the user ('' if none). */
export function commandShortcut(command: string, platform: Platform): string {
  const e = keymapFor('editor').find((k) => k.command === command);
  return e ? formatChord(parseChord(e.key), platform) : '';
}

/**
 * The item index to focus after `key` in a menu whose items are `enabled` and whose focused item
 * is `from` (-1 = none): Down / Up = next / previous enabled one (wrapping), Home / End = first /
 * last enabled one. Null = not a movement key, or no enabled item.
 */
export function menuFocusIndex(
  enabled: readonly boolean[],
  from: number,
  key: string,
): number | null {
  const n = enabled.length;
  const live = enabled.map((on, i) => (on ? i : -1)).filter((i) => i >= 0);
  if (live.length === 0) return null;
  switch (key) {
    case 'Home':
      return live[0]!;
    case 'End':
      return live[live.length - 1]!;
    case 'ArrowDown':
    case 'ArrowUp': {
      const d = key === 'ArrowDown' ? 1 : -1;
      let i = from < 0 ? (d > 0 ? -1 : n) : from;
      for (let k = 0; k < n; k++) {
        i = (i + d + n) % n;
        if (enabled[i]) return i;
      }
      return null;
    }
    default:
      return null;
  }
}

/** Whether a key opens the context menu of the focused row (the menu key, Shift+F10). */
export function isContextMenuKey(e: {
  key: string;
  shiftKey: boolean;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
}): boolean {
  if (e.ctrlKey || e.metaKey || e.altKey) return false;
  return e.key === 'ContextMenu' || (e.key === 'F10' && e.shiftKey);
}
