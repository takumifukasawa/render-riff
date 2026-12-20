/** Dialog focus trap (UI04): which element Tab goes to inside a modal. Plain function, no DOM. */

/** The index to focus after Tab / Shift+Tab among `count` focusables, `from` = current (-1 = none/outside). */
export function trapIndex(count: number, from: number, shift: boolean): number | null {
  if (count <= 0) return null;
  if (from < 0) return shift ? count - 1 : 0;
  if (shift) return from === 0 ? count - 1 : null; // null = let the browser move normally
  return from === count - 1 ? 0 : null;
}
