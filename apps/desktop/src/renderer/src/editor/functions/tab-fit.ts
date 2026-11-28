/**
 * Which function tabs fit in the tab strip (U05): pure layout arithmetic over measured widths.
 * When not every tab fits, a "More" button (width `moreWidth`) takes the end of the strip and the
 * tabs that do not fit go into its menu. The active tab is always visible (it replaces the last
 * fitting tabs), so the strip always says which function is shown.
 */
export type TabFit = { visible: number[]; hidden: number[] };

export function fitTabs(
  widths: readonly number[],
  available: number,
  moreWidth: number,
  active: number,
): TabFit {
  const all = widths.map((_, i) => i);
  const total = widths.reduce((a, w) => a + w, 0);
  if (total <= available) return { visible: all, hidden: [] };
  const budget = available - moreWidth;
  const visible: number[] = [];
  let used = 0;
  for (const i of all) {
    if (used + widths[i]! > budget) break;
    visible.push(i);
    used += widths[i]!;
  }
  if (active >= 0 && active < widths.length && !visible.includes(active)) {
    while (visible.length > 0 && used + widths[active]! > budget) used -= widths[visible.pop()!]!;
    visible.push(active);
    visible.sort((a, b) => a - b);
  }
  if (visible.length === 0 && widths.length > 0) visible.push(0);
  return { visible, hidden: all.filter((i) => !visible.includes(i)) };
}
