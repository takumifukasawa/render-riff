/**
 * Combobox (editable, CA7): the pure model. A text field whose popup lists suggestions; any text
 * may be committed (the suggestions are not a closed set).
 */

/** One suggestion: `value` is what a choice commits; `detail` is muted secondary text. */
export type ComboboxOption = { value: string; detail?: string };

/**
 * The suggestions for `text`: all of them while the text equals the committed value or is empty
 * (the list opens on what is there), else the ones containing the text (case-insensitive), the
 * ones starting with it first, each group in the given order.
 */
export function comboboxMatches(
  options: readonly ComboboxOption[],
  text: string,
  committed: string,
): ComboboxOption[] {
  const q = text.trim().toLowerCase();
  if (q === '' || text === committed) return [...options];
  const starts: ComboboxOption[] = [];
  const contains: ComboboxOption[] = [];
  for (const o of options) {
    const v = o.value.toLowerCase();
    if (v.startsWith(q)) starts.push(o);
    else if (v.includes(q)) contains.push(o);
  }
  return [...starts, ...contains];
}

export type ComboboxKeyAction =
  | { type: 'open'; index: number }
  | { type: 'move'; index: number }
  /** Commit the active option's value. */
  | { type: 'choose' }
  /** Commit the typed text. */
  | { type: 'commit' }
  | { type: 'close' }
  /** Escape with the list closed: put the committed value back. */
  | { type: 'revert' }
  | null;

/**
 * What a key does. Closed: Down / Up open the list (first / last option), Enter commits the text,
 * Escape reverts. Open: Down / Up move (wrapping), Enter chooses the active option (none active:
 * commits the text), Escape closes the list. `count` = the shown options.
 */
export function comboboxKeyAction(
  open: boolean,
  key: string,
  active: number,
  count: number,
): ComboboxKeyAction {
  if (!open) {
    switch (key) {
      case 'ArrowDown':
        return count > 0 ? { type: 'open', index: 0 } : null;
      case 'ArrowUp':
        return count > 0 ? { type: 'open', index: count - 1 } : null;
      case 'Enter':
        return { type: 'commit' };
      case 'Escape':
        return { type: 'revert' };
      default:
        return null;
    }
  }
  switch (key) {
    case 'ArrowDown':
      return count > 0 ? { type: 'move', index: active < 0 ? 0 : (active + 1) % count } : null;
    case 'ArrowUp':
      return count > 0 ? { type: 'move', index: active <= 0 ? count - 1 : active - 1 } : null;
    case 'Enter':
      return active >= 0 && active < count ? { type: 'choose' } : { type: 'commit' };
    case 'Escape':
      return { type: 'close' };
    default:
      return null;
  }
}
