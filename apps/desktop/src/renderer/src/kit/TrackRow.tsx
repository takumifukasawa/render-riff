/**
 * TrackRow (TB7a, decision 0029 §7): one line of the Timeline track list. A ListRow (tree look,
 * the one selection look) with an indent per `depth`, an expand toggle, a kind mark and a
 * truncating label. A `problem` row is red and carries the reason as its tooltip. The row height is
 * `--vj-size-timeline-row` for every row, so the list lines up with the lanes drawn next to it.
 * AT4 (decision 0036 §3): `end` is a fixed-size slot at the right end (a row's `+`), dim until the
 * row is hovered or selected; reserved whenever given, so the label width never jumps (0017).
 */
import type { MouseEvent, ReactNode } from 'react';
import { ListRow } from './ListRow';

export type TrackRowKind =
  'binding' | 'group' | 'property' | 'channel' | 'param' | 'activation' | 'event';

export type TrackRowProps = {
  label: string;
  depth: number;
  kind: TrackRowKind;
  /** Has children: shows the toggle. */
  expandable?: boolean;
  expanded?: boolean;
  onToggle?: () => void;
  /** The reason a row is red (unresolved binding, unsupported param); null = fine. */
  problem?: string | null;
  /** CE5b: the reason a row is dimmed (nothing of it is drawn in the current view); null = not dimmed. */
  dimmed?: string | null;
  selected?: boolean;
  /** TB7b: a press on the row selects it (the panel's track actions act on it). */
  onSelect?: () => void;
  /** Line number from the top of the list: the panel windows its rows, the row sits at index x row height. */
  index?: number;
  testId?: string;
  /** The right-end slot (the row's `+`); its presses do not select the row. */
  end?: ReactNode;
  /** A right-click on the row (the panel's row menu). */
  onContextMenu?: (e: MouseEvent) => void;
};

export function TrackRow({
  label,
  depth,
  kind,
  expandable,
  expanded,
  onToggle,
  problem,
  dimmed,
  selected,
  onSelect,
  index,
  testId,
  end,
  onContextMenu,
}: TrackRowProps) {
  return (
    <ListRow
      variant="tree"
      role="treeitem"
      aria-level={depth + 1}
      aria-expanded={expandable ? !!expanded : undefined}
      selected={selected}
      tone={problem ? 'error' : undefined}
      tip={problem ?? dimmed ?? undefined}
      className="rr-track-row"
      data-kind={kind}
      data-problem={problem ? '' : undefined}
      data-dimmed={dimmed ? '' : undefined}
      data-testid={testId}
      style={{ ['--rr-i' as string]: index ?? 0, ['--rr-depth' as string]: depth }}
      onClick={onSelect}
      onContextMenu={onContextMenu}
    >
      <ListRow
        as="button"
        variant="tree"
        className="rr-lrow-sub rr-tree-toggle rr-track-toggle"
        aria-label={expandable ? `${expanded ? 'Collapse' : 'Expand'} ${label}` : undefined}
        aria-hidden={expandable ? undefined : true}
        tabIndex={-1}
        disabled={!expandable}
        onClick={(e) => {
          e.stopPropagation(); // the toggle does not select the row
          onToggle?.();
        }}
      >
        {expandable ? (expanded ? '▾' : '▸') : ''}
      </ListRow>
      <span className="rr-track-mark" aria-hidden />
      <span className="rr-truncate rr-track-label">{label}</span>
      {end !== undefined && (
        <span className="rr-track-end" onClick={(e) => e.stopPropagation()}>
          {end}
        </span>
      )}
    </ListRow>
  );
}
