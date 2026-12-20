import { describe, expect, it } from 'vitest';
import type { AppMenuEntry } from '../../../shared/app-menu';
import { entriesAt } from '../../../shared/app-menu';
import {
  BACK_ID,
  chooseMenuItem,
  kindFromDataset,
  menuItemsFor,
  neighbourMenu,
} from './title-bar-model';

const entries: AppMenuEntry[] = [
  { kind: 'item', label: 'New Project...', enabled: true, shortcut: 'Ctrl+Shift+N' },
  { kind: 'separator' },
  {
    kind: 'item',
    label: 'Open Recent',
    enabled: true,
    submenu: [{ kind: 'item', label: 'proj', enabled: true }],
  },
  { kind: 'item', label: 'Greyed', enabled: false },
];

describe('title bar model (UI04)', () => {
  it('reads the kind from the dataset', () => {
    expect(kindFromDataset('win')).toBe('win');
    expect(kindFromDataset('linux')).toBe('linux');
    expect(kindFromDataset('mac')).toBe('mac');
    expect(kindFromDataset(undefined)).toBe('none');
    expect(kindFromDataset('x')).toBe('none');
  });
  it('Left / Right move to the neighbouring menu, wrapping', () => {
    expect(neighbourMenu(0, 4, 'ArrowRight')).toBe(1);
    expect(neighbourMenu(3, 4, 'ArrowRight')).toBe(0);
    expect(neighbourMenu(0, 4, 'ArrowLeft')).toBe(3);
    expect(neighbourMenu(1, 4, 'ArrowDown')).toBeNull();
    expect(neighbourMenu(0, 0, 'ArrowRight')).toBeNull();
  });
  it('turns entries into kit menu items: shortcut, separator, chevron for a sub-menu', () => {
    const items = menuItemsFor(entries, 0);
    expect(items[0]).toMatchObject({ id: '0', label: 'New Project...', shortcut: 'Ctrl+Shift+N' });
    expect(items[1]).toMatchObject({ separator: true });
    expect(items[2]).toMatchObject({ id: '2', shortcut: '›' });
    expect(items[3]).toMatchObject({ enabled: false });
    expect(menuItemsFor(entries, 1)[0]).toMatchObject({ id: BACK_ID });
  });
  it('choosing: run a leaf, drill into a sub-menu, back, ignore disabled / separators', () => {
    expect(chooseMenuItem(entries, '0')).toEqual({ type: 'run', index: 0 });
    expect(chooseMenuItem(entries, '2')).toEqual({ type: 'drill', index: 2 });
    expect(chooseMenuItem(entries, BACK_ID)).toEqual({ type: 'back' });
    expect(chooseMenuItem(entries, '3')).toEqual({ type: 'none' });
    expect(chooseMenuItem(entries, '1')).toEqual({ type: 'none' });
    expect(chooseMenuItem(entries, '99')).toEqual({ type: 'none' });
  });
  it('a drilled trail shows the sub-menu entries (the index path main runs follows the same trail)', () => {
    expect(entriesAt(entries, [2])).toEqual([{ kind: 'item', label: 'proj', enabled: true }]);
    expect(entriesAt(entries, [0])).toBe(entries); // a leaf: stays
  });
});
