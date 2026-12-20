// SC06: the Hierarchy row menu's items, their enabled state and key hints (the keyboard model moved to kit/menu-model, UI01).
import { describe, expect, it } from 'vitest';
import { commandShortcut, ROW_MENU_ITEMS, rowMenuItems } from './row-menu';

describe('row menu', () => {
  it('items run the scene commands; runtime rows get none enabled', () => {
    expect(ROW_MENU_ITEMS.map((i) => [i.label, i.command])).toEqual([
      ['Add Cube as child', 'scene.addCubeChild'],
      ['Rename', 'scene.rename'],
      ['Duplicate', 'scene.duplicate'],
      ['Delete', 'scene.delete'],
    ]);
    expect(rowMenuItems(true).every((i) => i.enabled)).toBe(true);
    expect(rowMenuItems(false).some((i) => i.enabled)).toBe(false);
  });

  it('shows the keymap keys', () => {
    expect(commandShortcut('scene.rename', 'mac')).toBe('F2');
    expect(commandShortcut('scene.duplicate', 'other')).toMatch(/D/);
    expect(commandShortcut('scene.addCubeChild', 'mac')).toBe('');
  });
});
