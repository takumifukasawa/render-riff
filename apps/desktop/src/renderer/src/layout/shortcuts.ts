export type LayoutMode = 'overlay' | 'split';

const mod = (e: KeyboardEvent): boolean => Boolean(e.metaKey || e.ctrlKey);

/** Cmd/Ctrl+Shift+M (L is the stage-3 view toggle since 2026-11-26). */
export function isLayoutToggle(e: KeyboardEvent): boolean {
  return mod(e) && Boolean(e.shiftKey) && e.key.toLowerCase() === 'm';
}

export function nextLayout(m: LayoutMode): LayoutMode {
  return m === 'overlay' ? 'split' : 'overlay';
}

/** Cmd/Ctrl+1..9 -> 0..8, otherwise null. */
export function presetIndexFromEvent(e: KeyboardEvent): number | null {
  if (!mod(e) || e.shiftKey || e.altKey) return null;
  return /^[1-9]$/.test(e.key) ? Number(e.key) - 1 : null;
}
