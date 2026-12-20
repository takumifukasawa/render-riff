/**
 * CE5c (decision 0033 D11): the key menu of the Timeline panel (right-click on a key in either
 * view, and `T`): the tangent modes and the interpolations. Every item is one of the CE6 commands
 * (`timeline.setTangentMode` / `timeline.setInterpolation`) with fixed args, run on the panel's key
 * selection, so the menu, the palette and `commands.run` do the same edit. Plain data + functions.
 */
import type { MenuItem } from '../kit';
import { DEFAULT_EASE } from './edit-detail';

export type KeyMenuAction = {
  id: string;
  label: string;
  command: 'timeline.setTangentMode' | 'timeline.setInterpolation';
  args: Record<string, unknown>;
};

const tangent = (mode: string, label: string): KeyMenuAction => ({
  id: mode,
  label,
  command: 'timeline.setTangentMode',
  args: { mode },
});
const interpolation = (i: string, label: string, ease?: string): KeyMenuAction => ({
  id: i,
  label,
  command: 'timeline.setInterpolation',
  args: ease === undefined ? { interpolation: i } : { interpolation: i, ease },
});

/** The tangent group, then the interpolation group (`ease` takes the default easing). */
export const KEY_MENU_GROUPS: readonly (readonly KeyMenuAction[])[] = [
  [
    tangent('auto', 'Auto'),
    tangent('user', 'User'),
    tangent('break', 'Break'),
    tangent('flat', 'Flat'),
  ],
  [
    interpolation('linear', 'Linear'),
    interpolation('constant', 'Constant'),
    interpolation('cubic', 'Cubic'),
    interpolation('ease', 'Ease', DEFAULT_EASE),
  ],
];

/** The menu action with this item id. */
export const keyMenuAction = (id: string): KeyMenuAction | undefined =>
  KEY_MENU_GROUPS.flat().find((a) => a.id === id);

/** UX3: the item that deletes the selected keys (runs `timeline.deleteSelection`). */
export const KEY_MENU_DELETE = 'delete';

/** The kit menu's items (test ids `timeline-key-menu-<id>`). */
export function keyMenuItems(): MenuItem[] {
  const out: MenuItem[] = [];
  KEY_MENU_GROUPS.forEach((g, i) => {
    if (i > 0) out.push({ id: `sep${i}`, label: '', separator: true });
    for (const a of g) out.push({ id: a.id, label: a.label, testId: `timeline-key-menu-${a.id}` });
  });
  out.push({ id: 'sepDelete', label: '', separator: true });
  out.push({
    id: KEY_MENU_DELETE,
    label: 'Delete key',
    testId: `timeline-key-menu-${KEY_MENU_DELETE}`,
  });
  return out;
}
