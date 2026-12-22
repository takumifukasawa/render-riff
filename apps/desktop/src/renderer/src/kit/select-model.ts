/** Select (listbox popup): the pure keyboard model. */
import { menuFocusIndex } from './menu-model';

export type SelectOption = {
  value: string;
  label: string;
  disabled?: boolean;
  /** A rule above the option: it starts a group (UIF1: the ease Select's custom easings, actions). */
  separatorBefore?: boolean;
};

export const optionsEnabled = (options: readonly SelectOption[]): boolean[] =>
  options.map((o) => !o.disabled);

export const indexOfValue = (options: readonly SelectOption[], value: string | null): number =>
  value === null ? -1 : options.findIndex((o) => o.value === value);

export type SelectKeyAction =
  | { type: 'open'; index: number }
  | { type: 'move'; index: number }
  | { type: 'commit' }
  | { type: 'close' }
  | null;

/**
 * What a key does on the select. Closed: Down / Up / Home / End / Enter / Space open the list with
 * the selected option active (Home / End: the first / last one). Open: Down / Up / Home / End move
 * the active option (enabled ones only), Enter / Space choose it, Escape / Tab close.
 * `active` = the active (open) or selected (closed) option index, -1 = none.
 */
export function selectKeyAction(
  open: boolean,
  key: string,
  active: number,
  enabled: readonly boolean[],
): SelectKeyAction {
  const first = menuFocusIndex(enabled, -1, 'ArrowDown');
  if (!open) {
    switch (key) {
      case 'ArrowDown':
      case 'ArrowUp':
      case 'Enter':
      case ' ':
        if (first === null) return null;
        return { type: 'open', index: active >= 0 && enabled[active] ? active : (first as number) };
      case 'Home':
      case 'End': {
        const i = menuFocusIndex(enabled, -1, key);
        return i === null ? null : { type: 'open', index: i };
      }
      default:
        return null;
    }
  }
  switch (key) {
    case 'ArrowDown':
    case 'ArrowUp':
    case 'Home':
    case 'End': {
      const i = menuFocusIndex(enabled, active, key);
      return i === null ? null : { type: 'move', index: i };
    }
    case 'Enter':
    case ' ':
      return active >= 0 && enabled[active] ? { type: 'commit' } : null;
    case 'Escape':
    case 'Tab':
      return { type: 'close' };
    default:
      return null;
  }
}
