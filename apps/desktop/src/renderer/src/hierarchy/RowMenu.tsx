/**
 * The Hierarchy row's context menu (SC06; items in row-menu.ts): opened by a right-click on a row
 * or, on the focused tree, by the context-menu key / Shift+F10. UI01: drawn by the kit Menu (the
 * first enabled item is focused, Up / Down / Home / End move, Enter / Space run the item, Escape
 * and Tab close it and return the focus to the tree, a press elsewhere closes it; portal, kept
 * inside the window).
 */
import { Menu, type MenuItem } from '../kit';
import { currentPlatform } from '../commands/window-commands';
import { commandShortcut, rowMenuItems } from './row-menu';

export type RowMenuProps = {
  /** The row's entity id (`data-menu-for`). */
  id: string;
  x: number;
  y: number;
  /** Authored row (a runtime row's items are all disabled). */
  authored: boolean;
  /** Run the item's command (the owner closes the menu and focuses the tree first). */
  onRun: (command: string) => void;
  /** Close; `refocus` = return the focus to the tree (keyboard close). */
  onClose: (refocus: boolean) => void;
};

export function RowMenu(p: RowMenuProps) {
  const platform = currentPlatform();
  const rows = rowMenuItems(p.authored);
  const items: MenuItem[] = rows.map(({ item, enabled }) => ({
    id: item.action,
    label: item.label,
    enabled,
    shortcut: commandShortcut(item.command, platform) || undefined,
    testId: `hierarchy-menu-${item.action}`,
  }));
  return (
    <Menu
      items={items}
      x={p.x}
      y={p.y}
      aria-label="Entity actions"
      testId="hierarchy-menu"
      data={{ 'data-menu-for': p.id }}
      onRun={(id) => {
        const row = rows.find((r) => r.item.action === id);
        if (row) p.onRun(row.item.command);
      }}
      onClose={p.onClose}
    />
  );
}
