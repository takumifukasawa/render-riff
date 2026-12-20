// Field keys G / H (pure; the editor and the output window both read them, T411).
export type FieldAction = 'recenter' | 'cycleDebug';

type KeyLike = Pick<KeyboardEvent, 'key' | 'metaKey' | 'ctrlKey' | 'shiftKey' | 'altKey'>;

/** G / H without modifiers and outside text fields (same rule as C / B, view/input.ts). */
export function fieldActionKey(e: KeyLike, editable: boolean): FieldAction | null {
  if (editable || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return null;
  switch (e.key.toLowerCase()) {
    case 'g':
      return 'recenter';
    case 'h':
      return 'cycleDebug';
    default:
      return null;
  }
}
