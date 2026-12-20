/**
 * TreePicker model (AT3, decision 0036 §5): the pure part of the search + tree popup. Generic data
 * in (`TreeNode`), rows out. The keyboard is the ARIA combobox: focus stays in the search field,
 * the active row is `aria-activedescendant`; Left / Right are the tree's only while the query is
 * empty (nothing for the caret to cross).
 */
import { menuFocusIndex } from './menu-model';

export type TreeNode = {
  /** Unique over the whole tree (a group's id is its expanded-state key). */
  id: string;
  label: string;
  /** A raw id the search also matches (`vfx.free-particles.opacity`). */
  rawId?: string;
  /** A group has `children` (even an empty list). */
  children?: readonly TreeNode[];
  /** A disabled leaf stays in place; `reason` is shown for it (tooltip + status line). */
  disabled?: boolean;
  reason?: string;
  /** Tooltip text of an enabled item. */
  tip?: string;
  /**
   * Left out of the search: a group's label is not matched (a top-level header such as "Entities"),
   * a leaf is never a result (a status line such as "Asking the output…").
   */
  unsearched?: boolean;
  /** Extra indent steps in the tree view (a flat list that mirrors a hierarchy); none in results. */
  indent?: number;
};

export type TreeRow = {
  id: string;
  node: TreeNode;
  depth: number;
  group: boolean;
  expanded: boolean;
  /** Labels of the ancestors (the leaf's path in a search result). */
  path: string[];
  parentId: string | null;
};

const SEP = ' › ';

export function flattenTree(nodes: readonly TreeNode[], expanded: ReadonlySet<string>): TreeRow[] {
  const out: TreeRow[] = [];
  const walk = (
    list: readonly TreeNode[],
    depth: number,
    path: string[],
    parentId: string | null,
  ) => {
    for (const node of list) {
      const group = node.children !== undefined;
      const open = group && expanded.has(node.id);
      out.push({ id: node.id, node, depth, group, expanded: open, path, parentId });
      if (open) walk(node.children!, depth + 1, [...path, node.label], node.id);
    }
  };
  walk(nodes, 0, [], null);
  return out;
}

export const queryWords = (query: string): string[] =>
  query.toLowerCase().split(/\s+/).filter(Boolean);

/**
 * Leaves whose path (labels, joined) or raw id contains every word (any order), flat. `unsearched`
 * group labels stay in the shown path but are not matched; `unsearched` leaves are left out.
 */
export function filterTree(nodes: readonly TreeNode[], query: string): TreeRow[] {
  const words = queryWords(query);
  const out: TreeRow[] = [];
  const walk = (
    list: readonly TreeNode[],
    path: string[],
    matched: string[],
    parentId: string | null,
  ) => {
    for (const node of list) {
      if (node.children) {
        const m = node.unsearched ? matched : [...matched, node.label];
        walk(node.children, [...path, node.label], m, node.id);
        continue;
      }
      if (node.unsearched) continue;
      const shown = [...matched, node.label].join(SEP).toLowerCase();
      const raw = node.rawId?.toLowerCase() ?? '';
      if (words.every((w) => shown.includes(w) || raw.includes(w)))
        out.push({ id: node.id, node, depth: 0, group: false, expanded: false, path, parentId });
    }
  };
  walk(nodes, [], [], null);
  return out;
}

/** The rows to draw: the tree for an empty query, else the flat result list. */
export function pickerRows(
  nodes: readonly TreeNode[],
  expanded: ReadonlySet<string>,
  query: string,
): TreeRow[] {
  return queryWords(query).length === 0 ? flattenTree(nodes, expanded) : filterTree(nodes, query);
}

/** `[start, end)` ranges of `text` that contain any word, merged. */
export function matchRanges(text: string, words: readonly string[]): [number, number][] {
  const low = text.toLowerCase();
  const found: [number, number][] = [];
  for (const w of words) {
    for (let at = low.indexOf(w); w && at >= 0; at = low.indexOf(w, at + w.length))
      found.push([at, at + w.length]);
  }
  found.sort((a, b) => a[0] - b[0]);
  const merged: [number, number][] = [];
  for (const r of found) {
    const last = merged[merged.length - 1];
    if (last && r[0] <= last[1]) last[1] = Math.max(last[1], r[1]);
    else merged.push([r[0], r[1]]);
  }
  return merged;
}

const isEnabled = (r: TreeRow) => r.group || r.node.disabled !== true;
/** A keyboard stop: an enabled row, or a disabled one that says why (it shows its reason). */
export const rowStops = (rows: readonly TreeRow[]): boolean[] =>
  rows.map((r) => isEnabled(r) || !!r.node.reason);

/** The row that is active on open / after a filter change: `preferred` if enabled, else the first enabled one. */
export function initialActive(rows: readonly TreeRow[], preferred: string | null): string | null {
  const pick =
    preferred === null ? undefined : rows.find((r) => r.id === preferred && isEnabled(r));
  return (pick ?? rows.find(isEnabled))?.id ?? null;
}

export type PickerKeyResult = {
  /** The new active row. */
  active?: string;
  /** Run this leaf. */
  run?: string;
  /** Expand / collapse this group. */
  toggle?: { id: string; expand: boolean };
};

/**
 * What a key does to the picker; null = not ours (the field keeps it: caret, typing). An empty
 * object = ours but nothing to do. `queryEmpty`: Left / Right belong to the caret otherwise.
 */
export function pickerKey(
  rows: readonly TreeRow[],
  activeId: string | null,
  key: string,
  queryEmpty: boolean,
): PickerKeyResult | null {
  const from = rows.findIndex((r) => r.id === activeId);
  const row = from >= 0 ? rows[from]! : undefined;
  switch (key) {
    case 'ArrowDown':
    case 'ArrowUp':
    case 'Home':
    case 'End': {
      const next = menuFocusIndex(rowStops(rows), from, key);
      return next === null ? {} : { active: rows[next]!.id };
    }
    case 'Enter':
      if (!row) return {};
      if (row.group) return { toggle: { id: row.id, expand: !row.expanded } };
      return isEnabled(row) ? { run: row.id } : {};
    case 'ArrowRight':
      if (!queryEmpty) return null;
      if (!row?.group) return {};
      if (!row.expanded) return { toggle: { id: row.id, expand: true } };
      return rows[from + 1]?.parentId === row.id ? { active: rows[from + 1]!.id } : {};
    case 'ArrowLeft':
      if (!queryEmpty) return null;
      if (!row) return {};
      if (row.group && row.expanded) return { toggle: { id: row.id, expand: false } };
      return row.parentId !== null ? { active: row.parentId } : {};
    default:
      return null;
  }
}

/** Rows `[start, end)` to render for a scrolled list of fixed-height rows (with overscan). */
export function windowRange(
  count: number,
  scrollTop: number,
  viewH: number,
  rowH: number,
  overscan: number,
): { start: number; end: number } {
  const start = Math.max(0, Math.floor(scrollTop / rowH) - overscan);
  const end = Math.min(count, Math.ceil((scrollTop + viewH) / rowH) + overscan);
  return { start, end };
}

/** The scrollTop that brings row `index` into view with the least movement. */
export function scrollTopFor(
  index: number,
  rowH: number,
  scrollTop: number,
  viewH: number,
): number {
  const top = index * rowH;
  const bottom = top + rowH;
  if (top < scrollTop) return top;
  if (bottom > scrollTop + viewH) return bottom - viewH;
  return scrollTop;
}
