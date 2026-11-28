// SC06: the Hierarchy row menu's items, their enabled state, keyboard movement and opening keys.
import { describe, expect, it } from 'vitest';
import {
  commandShortcut,
  isContextMenuKey,
  menuFocusIndex,
  ROW_MENU_ITEMS,
  rowMenuItems,
} from './row-menu';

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

  it('Up / Down wrap over enabled items, Home / End, nothing enabled', () => {
    const en = [true, false, true, true];
    expect(menuFocusIndex(en, -1, 'ArrowDown')).toBe(0);
    expect(menuFocusIndex(en, -1, 'ArrowUp')).toBe(3);
    expect(menuFocusIndex(en, 0, 'ArrowDown')).toBe(2); // skips the disabled one
    expect(menuFocusIndex(en, 3, 'ArrowDown')).toBe(0);
    expect(menuFocusIndex(en, 0, 'ArrowUp')).toBe(3);
    expect(menuFocusIndex(en, 2, 'Home')).toBe(0);
    expect(menuFocusIndex(en, 0, 'End')).toBe(3);
    expect(menuFocusIndex(en, 0, 'a')).toBeNull();
    expect(menuFocusIndex([false, false], -1, 'ArrowDown')).toBeNull();
  });

  it('the context-menu key and Shift+F10 open it; F10 alone or with Mod does not', () => {
    const k = (
      key: string,
      m: Partial<Record<'shiftKey' | 'ctrlKey' | 'metaKey' | 'altKey', boolean>> = {},
    ) => ({
      key,
      shiftKey: false,
      ctrlKey: false,
      metaKey: false,
      altKey: false,
      ...m,
    });
    expect(isContextMenuKey(k('ContextMenu'))).toBe(true);
    expect(isContextMenuKey(k('F10', { shiftKey: true }))).toBe(true);
    expect(isContextMenuKey(k('F10'))).toBe(false);
    expect(isContextMenuKey(k('F10', { shiftKey: true, metaKey: true }))).toBe(false);
    expect(isContextMenuKey(k('Enter'))).toBe(false);
  });
});
