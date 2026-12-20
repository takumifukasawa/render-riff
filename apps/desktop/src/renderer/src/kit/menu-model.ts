/**
 * The keyboard model shared by every list-like kit part (Menu, Select, Tabs): which item gets the
 * focus after a key, and which keys open a context menu. Moved here from hierarchy/row-menu.ts
 * (SC06) in UI01; plain functions, no React.
 */

/**
 * The item index to focus after `key` in a list whose items are `enabled` and whose focused item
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

/** How long a type-ahead buffer lives after the last key (ms). */
export const TYPE_AHEAD_MS = 700;

export type TypeAhead = { buffer: string; at: number };
export const TYPE_AHEAD_EMPTY: TypeAhead = { buffer: '', at: 0 };

/** A key that feeds type-ahead: one printable character, no Ctrl / Meta / Alt. */
export function isTypeAheadKey(e: {
  key: string;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
}): boolean {
  return e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey;
}

/**
 * Type-ahead: the item to focus after the character `char` at time `now`. The buffer collects
 * characters typed within TYPE_AHEAD_MS and matches label prefixes (case-insensitive), searching
 * from the focused item `from` (a longer buffer may stay on it); the same character repeated
 * cycles through the items that start with it. Null index = no match.
 */
export function typeAheadStep(
  state: TypeAhead,
  char: string,
  now: number,
  labels: readonly string[],
  enabled: readonly boolean[],
  from: number,
): { state: TypeAhead; index: number | null } {
  const fresh = now - state.at > TYPE_AHEAD_MS ? '' : state.buffer;
  const buffer = fresh + char.toLowerCase();
  const next: TypeAhead = { buffer, at: now };
  const n = labels.length;
  const cycle = buffer.length > 1 && [...buffer].every((c) => c === buffer[0]);
  const needle = cycle ? buffer[0]! : buffer;
  // a growing prefix may stay on the focused item; repeating one character moves on
  const start = cycle || fresh === '' ? from + 1 : Math.max(from, 0);
  for (let k = 0; k < n; k++) {
    const i = (((start + k) % n) + n) % n;
    if (enabled[i] && labels[i]!.toLowerCase().startsWith(needle)) return { state: next, index: i };
  }
  return { state: next, index: null };
}
