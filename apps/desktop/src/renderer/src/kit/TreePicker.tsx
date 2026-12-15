/**
 * TreePicker (AT3, decision 0036 §5): a popup with a search field on top and a collapsible tree of
 * groups and leaves. Generic data in (`TreeNode`), no timeline knowledge.
 * - ARIA combobox: focus stays in the search field; the active row is `aria-activedescendant`.
 *   Up / Down / Home / End move it, Enter runs a leaf or toggles a group, Left / Right expand /
 *   collapse only while the query is empty, Escape clears a query and then closes. Keys are
 *   ignored while an IME composes (tree-picker-model.ts).
 * - A query turns the tree into a flat list of leaves with their path and the match marked.
 * - The popup has a fixed size (filtering never resizes it) and scrolls; rows are windowed when
 *   there are many; the active row is kept in view. A disabled leaf keeps its place and says why
 *   (tooltip + status line at the bottom).
 * `TreePickerPanel` is the body without the portal (gallery / stability blocks);
 * `TreePicker` = the panel in a portal next to an anchor, closing on an outside press.
 */
import {
  Fragment,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type RefObject,
} from 'react';
import { createPortal } from 'react-dom';
import {
  initialActive,
  matchRanges,
  pickerKey,
  pickerRows,
  queryWords,
  scrollTopFor,
  windowRange,
  type TreeNode,
  type TreeRow,
} from './tree-picker-model';
import type { Rect } from './position';
import { useOutsidePress, usePopupPosition } from './use-popup';
import { TextField } from './TextField';
import { Tooltip } from './Tooltip';

export type { TreeNode } from './tree-picker-model';

/** The part of the picker the owner keeps for the session (query and open groups). */
export type TreePickerState = { query: string; expanded: readonly string[] };

export type TreePickerPanelProps = {
  nodes: readonly TreeNode[];
  'aria-label': string;
  /** Placeholder / accessible name of the search field. */
  searchLabel?: string;
  /** The leaf that is active on open while the query is empty (it must be visible and enabled). */
  preferredId?: string | null;
  /** Shown when no row matches. */
  emptyText?: string;
  /** Start state (a kept session state). */
  initial?: Partial<TreePickerState>;
  onStateChange?: (s: TreePickerState) => void;
  /** Focus the search field on mount (default true; false for a static card). */
  autoFocus?: boolean;
  testId?: string;
  onPick: (id: string) => void;
  /** `refocus` = a keyboard close. */
  onClose: (refocus: boolean) => void;
};

/** Windowing starts above this many rows; below it every row is rendered. */
const WINDOW_MIN = 80;
const OVERSCAN = 6;
const FALLBACK_ROW_H = 24;
const FALLBACK_VIEW_H = 288;

const safeId = (s: string) => s.replace(/\s/g, '_');

function Marked({ text, words }: { text: string; words: readonly string[] }) {
  const ranges = matchRanges(text, words);
  if (ranges.length === 0) return <>{text}</>;
  const parts: React.ReactNode[] = [];
  let at = 0;
  ranges.forEach(([a, b], i) => {
    if (a > at) parts.push(text.slice(at, a));
    parts.push(
      <mark key={i} className="rr-tpick-hit">
        {text.slice(a, b)}
      </mark>,
    );
    at = b;
  });
  if (at < text.length) parts.push(text.slice(at));
  return <Fragment>{parts}</Fragment>;
}

export function TreePickerPanel(p: TreePickerPanelProps) {
  const uid = useId();
  const listId = `${uid}-list`;
  const [query, setQuery] = useState(p.initial?.query ?? '');
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(
    () => new Set(p.initial?.expanded ?? []),
  );
  const rows = pickerRows(p.nodes, expanded, query);
  const filtered = queryWords(query).length > 0;
  const [active, setActive] = useState<string | null>(() =>
    initialActive(rows, filtered ? null : (p.preferredId ?? null)),
  );
  const [scrollTop, setScrollTop] = useState(0);
  const [metrics, setMetrics] = useState({ rowH: FALLBACK_ROW_H, viewH: FALLBACK_VIEW_H });
  const listRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (p.autoFocus !== false) inputRef.current?.focus({ preventScroll: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per opening
  }, []);
  const stateKey = `${query}\u0000${[...expanded].join('\u0001')}`;
  const onStateChange = useRef(p.onStateChange);
  useEffect(() => {
    onStateChange.current = p.onStateChange;
  });
  useEffect(() => {
    onStateChange.current?.({ query, expanded: [...expanded] });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- keyed by the serialised state
  }, [stateKey]);

  // measure the real row / view height (tokens decide them), then keep the active row in view
  useLayoutEffect(() => {
    const list = listRef.current;
    if (!list) return;
    const row = list.querySelector<HTMLElement>('[data-row]');
    const rowH = row?.offsetHeight || FALLBACK_ROW_H;
    const viewH = list.clientHeight || FALLBACK_VIEW_H;
    setMetrics((m) => (m.rowH === rowH && m.viewH === viewH ? m : { rowH, viewH }));
  });
  const activeIndex = rows.findIndex((r) => r.id === active);
  useLayoutEffect(() => {
    const list = listRef.current;
    if (!list || activeIndex < 0 || list.clientHeight === 0) return;
    const top = scrollTopFor(activeIndex, metrics.rowH, list.scrollTop, list.clientHeight);
    if (top !== list.scrollTop) {
      list.scrollTop = top;
      setScrollTop(top);
    }
  }, [activeIndex, metrics.rowH, rows.length]);

  const windowed = rows.length > WINDOW_MIN;
  const { start, end } = windowed
    ? windowRange(rows.length, scrollTop, metrics.viewH, metrics.rowH, OVERSCAN)
    : { start: 0, end: rows.length };
  const words = queryWords(query);
  const activeRow = rows[activeIndex];
  const reason = activeRow && activeRow.node.disabled ? activeRow.node.reason : undefined;
  const rowDomId = (r: TreeRow) => `${uid}-${safeId(r.id)}`;
  const tid = p.testId ?? 'tree-picker';

  const setExpandedOf = (id: string, open: boolean) =>
    setExpanded((cur) => {
      const next = new Set(cur);
      if (open) next.add(id);
      else next.delete(id);
      return next;
    });
  const setQueryTo = (q: string) => {
    setQuery(q);
    const nextRows = pickerRows(p.nodes, expanded, q);
    setActive(initialActive(nextRows, queryWords(q).length > 0 ? null : (p.preferredId ?? null)));
    setScrollTop(0);
    if (listRef.current) listRef.current.scrollTop = 0;
  };

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    // an IME composition owns every key until it is committed (Enter commits it)
    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      if (query !== '') setQueryTo('');
      else p.onClose(true);
      return;
    }
    if (e.key === 'Tab') {
      e.preventDefault();
      e.stopPropagation();
      p.onClose(true);
      return;
    }
    const res = pickerKey(rows, active, e.key, query === '');
    if (!res) return;
    e.preventDefault();
    e.stopPropagation();
    if (res.run !== undefined) p.onPick(res.run);
    if (res.toggle) setExpandedOf(res.toggle.id, res.toggle.expand);
    if (res.active !== undefined) setActive(res.active);
  };

  return (
    <div
      className="rr-tpick"
      data-testid={tid}
      data-filtered={filtered || undefined}
      onContextMenu={(e) => e.preventDefault()}
    >
      <TextField
        ref={inputRef}
        role="combobox"
        aria-label={p.searchLabel ?? 'Search'}
        placeholder={p.searchLabel ?? 'Search'}
        aria-expanded="true"
        aria-haspopup={filtered ? 'listbox' : 'tree'}
        aria-controls={listId}
        aria-autocomplete="list"
        aria-activedescendant={activeRow ? rowDomId(activeRow) : undefined}
        data-testid={`${tid}-search`}
        value={query}
        onChange={(e) => setQueryTo(e.target.value)}
        onKeyDown={onKeyDown}
      />
      <div
        ref={listRef}
        id={listId}
        role={filtered ? 'listbox' : 'tree'}
        aria-label={p['aria-label']}
        className="rr-tpick-list"
        data-testid={`${tid}-list`}
        // the field keeps the focus: a press in the list never moves it
        onMouseDown={(e) => e.preventDefault()}
        onScroll={(e) => windowed && setScrollTop(e.currentTarget.scrollTop)}
      >
        <div
          className="rr-tpick-body"
          style={{
            paddingTop: start * metrics.rowH,
            paddingBottom: (rows.length - end) * metrics.rowH,
          }}
        >
          {rows.slice(start, end).map((r, k) => {
            const i = start + k;
            const on = !r.node.disabled;
            const tip = r.node.reason ?? r.node.tip;
            const full = [...r.path, r.node.label].join(' › ');
            const row = (
              <div
                key={r.id}
                id={rowDomId(r)}
                data-row
                role={filtered ? 'option' : 'treeitem'}
                aria-selected={r.id === active}
                aria-disabled={!on || undefined}
                aria-expanded={r.group && !filtered ? r.expanded : undefined}
                aria-level={filtered ? undefined : r.depth + 1}
                aria-setsize={windowed ? rows.length : undefined}
                aria-posinset={windowed ? i + 1 : undefined}
                aria-description={on ? undefined : r.node.reason}
                data-active={r.id === active || undefined}
                data-group={r.group || undefined}
                data-disabled={!on || undefined}
                data-testid={`${tid}-item-${r.id}`}
                className="rr-tpick-row"
                style={{
                  ['--rr-depth' as string]: r.depth + (filtered ? 0 : (r.node.indent ?? 0)),
                }}
                onClick={() => {
                  setActive(r.id);
                  if (r.group) setExpandedOf(r.id, !r.expanded);
                  else if (on) p.onPick(r.id);
                }}
              >
                {!filtered &&
                  (r.group ? (
                    <span
                      className="rr-chevron rr-tpick-twisty"
                      data-open={r.expanded || undefined}
                    />
                  ) : (
                    <span className="rr-tpick-twisty" />
                  ))}
                <span className="rr-tpick-label rr-truncate">
                  <Marked text={r.node.label} words={words} />
                </span>
                {filtered && r.path.length > 0 && (
                  <span className="rr-tpick-path rr-truncate">{r.path.join(' › ')}</span>
                )}
              </div>
            );
            return tip ? (
              <Tooltip key={r.id} text={tip}>
                {row}
              </Tooltip>
            ) : (
              <Tooltip key={r.id} text={full} ifTruncated>
                {row}
              </Tooltip>
            );
          })}
        </div>
        {rows.length === 0 && (
          <p className="rr-tpick-empty" role="status" data-testid={`${tid}-empty`}>
            {p.emptyText ?? 'No match'}
          </p>
        )}
      </div>
      <p role="status" className="rr-tpick-reason" data-testid={`${tid}-reason`}>
        {reason}
      </p>
    </div>
  );
}

export type TreePickerProps = TreePickerPanelProps & {
  /** The element the popup opens next to (a button). */
  anchor: Rect;
  /** A press on this element (the opener's own button) does not count as outside. */
  ignoreRef?: RefObject<Element | null>;
  id?: string;
};

/** The picker in a portal next to `anchor`: flips upward near the window bottom, closes on an outside press. */
export function TreePicker({ anchor, ignoreRef, id, ...panel }: TreePickerProps) {
  const ref = useRef<HTMLDivElement>(null);
  const pos = usePopupPosition(ref, anchor, { gap: 2 });
  useOutsidePress(ignoreRef ? [ref, ignoreRef] : [ref], () => panel.onClose(false));
  return createPortal(
    <div
      ref={ref}
      id={id}
      className="rr-popup rr-tpick-popup"
      style={{ left: pos.left, top: pos.top }}
    >
      <TreePickerPanel {...panel} />
    </div>,
    document.body,
  );
}
