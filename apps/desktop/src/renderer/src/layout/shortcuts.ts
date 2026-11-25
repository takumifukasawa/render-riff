export type LayoutMode = 'overlay' | 'split';

const mod = (e: KeyboardEvent): boolean => Boolean(e.metaKey || e.ctrlKey);

export function isLayoutToggle(e: KeyboardEvent): boolean {
  return mod(e) && Boolean(e.shiftKey) && e.key.toLowerCase() === 'l';
}

export function nextLayout(m: LayoutMode): LayoutMode {
  return m === 'overlay' ? 'split' : 'overlay';
}

/** Cmd/Ctrl+1..9 -> 0..8, otherwise null. */
export function presetIndexFromEvent(e: KeyboardEvent): number | null {
  if (!mod(e) || e.shiftKey || e.altKey) return null;
  return /^[1-9]$/.test(e.key) ? Number(e.key) - 1 : null;
}
