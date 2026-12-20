/**
 * The Hierarchy row's context menu (SC06, decision 0014 addendum), the pure part: its items (each
 * runs an existing scene command) and which are enabled for a row. The keyboard focus movement
 * inside the open menu and the opening keys live in kit/menu-model.ts (UI01).
 */
import { formatChord, parseChord, type Platform } from '../commands/chord';
import { keymapFor } from '../commands/keymap';

// Moved to the kit in UI01; re-exported because the Project panel's menu still imports them from
// here (UI03 moves that import, then this line goes).
export { isContextMenuKey, menuFocusIndex } from '../kit/menu-model';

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
