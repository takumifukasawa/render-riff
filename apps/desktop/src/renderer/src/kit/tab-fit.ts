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

/**
 * UI12: the same idea for the header's status chips, in three steps. Everything fits in its full
 * text: show it. Else every chip shortens to its label (state colour + tooltip carry the rest).
 * Else the chips with the lowest `rank` go into the More menu (button width `moreWidth`) until the
 * rest, shortened, fits; a high rank (a fault) stays visible longest, ties hide the later chip first.
 * `gap` is the space between two neighbours (it is part of the row's width).
 */
export type ChipFit = { short: boolean; hidden: number[] };

export function fitChips(
  full: readonly number[],
  short: readonly number[],
  available: number,
  moreWidth: number,
  rank: readonly number[],
  gap: number,
): ChipFit {
  const width = (ws: readonly number[], shown: readonly number[], more: boolean) => {
    const n = shown.length + (more ? 1 : 0);
    const sum = shown.reduce((a, i) => a + ws[i]!, 0) + (more ? moreWidth : 0);
    return n === 0 ? 0 : sum + gap * (n - 1);
  };
  const all = full.map((_, i) => i);
  if (width(full, all, false) <= available) return { short: false, hidden: [] };
  if (width(short, all, false) <= available) return { short: true, hidden: [] };
  // hide order: lowest rank first, the later chip first on a tie
  const order = [...all].sort((a, b) => rank[a]! - rank[b]! || b - a);
  const hidden: number[] = [];
  let shown = all;
  for (const i of order) {
    if (width(short, shown, true) <= available) break;
    hidden.push(i);
    shown = shown.filter((s) => s !== i);
  }
  return { short: true, hidden: hidden.sort((a, b) => a - b) };
}
