/**
 * The Project panel's context menu (PB02, decision 0016 Q124; entries in file-ops-model.ts): opened
 * by a right-click on an item, a tree folder or the empty contents area, or by the context-menu
 * key / Shift+F10 on the focused item / folder. Like the Hierarchy's row menu (RowMenu.tsx): the
 * first enabled entry is focused, Up / Down / Home / End move, Enter / Space run it, Escape / Tab
 * close it and return the focus, a pointer press elsewhere closes it. An entry that does not apply
 * is disabled (its tooltip says why), never hidden. Alt+click on Copy Path copies the absolute path.
 *
 * UI10: this is the kit Menu (keyboard model, popup placement, outside press); an entry's reason
 * is the kit item `reason` (PF03 F6: aria-disabled but still a keyboard stop, the reason as its
 * accessible description, tooltip and a status line while it has the focus).
 */
import { useMemo } from 'react';
import { Menu, type MenuItem } from '../kit';
import type { FileMenuAction, FileMenuEntry } from './file-ops-model';

export type ProjectFileMenuProps = {
  entries: readonly FileMenuEntry[];
  x: number;
  y: number;
  /** What the menu is for (`data-menu-for`: an item / folder path). */
  forPath: string;
  onRun: (action: FileMenuAction, alt: boolean) => void;
  /** `refocus` = a keyboard close: return the focus to where the menu was opened. */
  onClose: (refocus: boolean) => void;
};

export function ProjectFileMenu(p: ProjectFileMenuProps) {
  const items = useMemo(
    () =>
      p.entries.flatMap<MenuItem>((e) => [
        ...(e.separated ? [{ id: `sep-${e.action}`, label: '', separator: true }] : []),
        {
          id: e.action,
          label: e.label,
          enabled: e.enabled,
          reason: e.reason,
          shortcut: e.shortcut,
        },
      ]),
    [p.entries],
  );
  return (
    <Menu
      items={items}
      x={p.x}
      y={p.y}
      aria-label="File actions"
      testId="project-menu"
      data={{ 'data-menu-for': p.forPath }}
      onRun={(id, mods) => p.onRun(id as FileMenuAction, mods?.alt ?? false)}
      onClose={p.onClose}
    />
  );
}
