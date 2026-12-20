/**
 * ListRow / ListBox (UI10): the one part for every selectable row, tile and status line of a
 * panel (Hierarchy-like trees, Project tiles / list rows / folder rows, Console status line,
 * palette items, folder picker entries, Frame Debugger pass rows). It owns the semantics
 * (`role`, `aria-selected`, `aria-current`), the selection / current / hover / inert / drop look (role tokens `--vj-state-*`, drawn in kit.css; no screen restyles them) and the
 * focus ring (inset: a row inside a scroller would clip the global ring). Keyboard models stay with
 * the list that owns them (the arrows move a roving tabindex, or an `aria-activedescendant`
 * on the list's own focus): the row only reports `onClick` / `onFocus`.
 *
 * `as="div"` (default) can hold anything (a rename field, marks); `as="button"` is a real button
 * (status line, tree toggle, a row that is only pressed). A text that may be cut off is wrapped in
 * `rr-truncate` by the caller and gets its full text through `tip` (Tooltip, only when cut with
 * `tipIfTruncated`).
 */
import { forwardRef, type HTMLAttributes, type ReactNode } from 'react';
import { Tooltip } from './Tooltip';

export type ListRowProps = Omit<HTMLAttributes<HTMLElement>, 'title' | 'role'> & {
  as?: 'div' | 'button';
  role?: 'option' | 'row' | 'treeitem' | 'listitem' | 'button';
  /** `row` / `tile` = Project items, `tree` = a folder-tree row, `status` = the one-line status
   * button (Console line under the dock). Every variant shares the one selection look. */
  variant?: 'row' | 'tile' | 'tree' | 'status';
  /** aria-selected (role option / row / treeitem): the accent fill (the one selection look). */
  selected?: boolean;
  /** aria-current: the open / active item (a tint and a bar, not the selection). */
  current?: boolean;
  /** Greyed (an item the app shows but cannot act on). */
  inert?: boolean;
  /** Tone of a status row (the worst level shown). */
  tone?: 'none' | 'info' | 'warn' | 'error';
  disabled?: boolean;
  /** Tooltip text (carries the full text of a truncated slot). */
  tip?: string;
  tipIfTruncated?: boolean;
  draggable?: boolean;
  children?: ReactNode;
};

export const ListRow = forwardRef<HTMLDivElement, ListRowProps>(function ListRow(
  {
    as = 'div',
    variant = 'row',
    selected,
    current,
    inert,
    tone,
    tip,
    tipIfTruncated,
    disabled,
    role,
    className,
    children,
    ...rest
  },
  ref,
) {
  const common = {
    role,
    'aria-selected':
      role === 'option' || role === 'row' || role === 'treeitem' ? !!selected : undefined,
    'aria-current': current ? ('true' as const) : undefined,
    'aria-disabled': disabled || undefined,
    'data-variant': variant,
    'data-selected': selected || undefined,
    'data-inert': inert || undefined,
    'data-tone': tone,
    className: `rr-lrow${className ? ` ${className}` : ''}`,
    ...rest,
  };
  const el =
    as === 'button' ? (
      <button
        ref={ref as never}
        type="button"
        disabled={disabled}
        {...(common as HTMLAttributes<HTMLButtonElement>)}
      >
        {children}
      </button>
    ) : (
      <div ref={ref} {...common}>
        {children}
      </div>
    );
  return tip ? (
    <Tooltip text={tip} ifTruncated={tipIfTruncated}>
      {el}
    </Tooltip>
  ) : (
    el
  );
});

export type ListBoxProps = Omit<HTMLAttributes<HTMLElement>, 'role'> & {
  'aria-label': string;
  /** `listbox` (options) or `tree` (tree items). */
  role?: 'listbox' | 'tree';
  children?: ReactNode;
};

/**
 * The container of ListRows (role listbox / tree). Focus and keys are the caller's: the list
 * takes the focus and points at the active row (`aria-activedescendant`), or the rows are a
 * roving tabindex.
 */
export const ListBox = forwardRef<HTMLDivElement, ListBoxProps>(function ListBox(
  { role = 'listbox', className, children, ...rest },
  ref,
) {
  return (
    <div
      ref={ref}
      role={role}
      className={`rr-listbox${className ? ` ${className}` : ''}`}
      {...rest}
    >
      {children}
    </div>
  );
});
