/**
 * Menu (UI01): the context menu / dropdown popup, generalised from the Hierarchy RowMenu (SC06).
 * Keyboard: the first enabled item is focused, Up / Down / Home / End move (menu-model.ts), type-
 * ahead, Enter / Space run the item, Escape and Tab close it (the owner returns the focus); a
 * pointer press elsewhere closes it. A menu taller than the window scrolls (max-height in kit.css;
 * the keys scroll the focused item into view). Drawn in a portal at a fixed position kept inside the window.
 * `DropdownMenu` = a button that opens it below itself.
 */
import { useEffect, useId, useRef, useState, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import {
  isTypeAheadKey,
  menuFocusIndex,
  TYPE_AHEAD_EMPTY,
  typeAheadStep,
  type TypeAhead,
} from './menu-model';
import { pointRect, type Rect } from './position';
import { rectOf, useOutsidePress, usePopupPosition } from './use-popup';
import { Button, type ButtonProps } from './Button';
import { Tooltip } from './Tooltip';

export type MenuItem = {
  /** Stable id (passed to onRun; the default test id suffix). */
  id: string;
  label: string;
  /** Default true. A disabled item is skipped by the arrows. */
  enabled?: boolean;
  /** Key hint at the right ("F2"). */
  shortcut?: string;
  testId?: string;
  /** A divider line (not an item: skipped by the keys, no label). */
  separator?: boolean;
  /** A leading icon (decorative). */
  icon?: ReactNode;
  /** A group caption (not an item: skipped by the keys; `label` is its text). */
  heading?: boolean;
  /** The accessible name when it is more than the label. */
  ariaLabel?: string;
  /** Tooltip text of the item. */
  tip?: string;
  /** Marks after the label (decorative). */
  marks?: ReactNode;
  /** Extra data attributes on the item (`data-function-id`). */
  data?: Record<string, string | undefined>;
  /**
   * Why the item does not apply (PF03). Such an item is aria-disabled, not `disabled`: it stays a
   * keyboard stop, carries the reason as its accessible description and tooltip, and while it has
   * the focus (or is clicked) the reason shows in a status line at the bottom of the menu. Set
   * `enabled: false` with it; the first focus still goes to the first enabled item.
   */
  reason?: string;
};

export type MenuProps = {
  items: readonly MenuItem[];
  /** Fixed position of the menu's corner (a context menu: the pointer; a dropdown: the anchor). */
  x: number;
  y: number;
  /** An anchor to open below instead of the point (a dropdown). */
  anchor?: Rect;
  'aria-label': string;
  testId?: string;
  id?: string;
  /** A press on this element (the dropdown's own button) does not count as outside. */
  ignoreRef?: RefObject<Element | null>;
  /** Extra data attributes on the menu element (`data-menu-for`). */
  data?: Record<string, string>;
  /** `alt` = Alt was held on the click (Copy Path -> absolute path). */
  onRun: (id: string, mods?: { alt: boolean }) => void;
  /** `refocus` = return the focus to where it was (a keyboard close). */
  onClose: (refocus: boolean) => void;
};

export function Menu(p: MenuProps) {
  const enabled = p.items.map((i) => i.enabled !== false && !i.separator && !i.heading);
  /** Keyboard stops: the enabled items and those that say why they are not (PF03). */
  const stops = p.items.map((i, k) => enabled[k]! || (!i.separator && !i.heading && !!i.reason));
  const [reasonOf, setReasonOf] = useState<number | null>(null);
  const shownReason = reasonOf === null ? undefined : p.items[reasonOf]?.reason;
  const ref = useRef<HTMLDivElement>(null);
  const buttons = useRef<(HTMLButtonElement | null)[]>([]);
  const typing = useRef<TypeAhead>(TYPE_AHEAD_EMPTY);
  const anchor = p.anchor ?? pointRect(p.x, p.y);
  const pos = usePopupPosition(ref, anchor, { gap: p.anchor ? 2 : 0 });

  // focus the first enabled item (or the menu itself, so Escape still works)
  useEffect(() => {
    const first = menuFocusIndex(enabled, -1, 'ArrowDown');
    (first === null ? ref.current : buttons.current[first])?.focus({ preventScroll: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per opening
  }, []);
  useOutsidePress(p.ignoreRef ? [ref, p.ignoreRef] : [ref], () => p.onClose(false));

  return createPortal(
    <div
      ref={ref}
      role="menu"
      tabIndex={-1}
      id={p.id}
      aria-label={p['aria-label']}
      data-testid={p.testId}
      {...p.data}
      className="rr-popup rr-menu"
      style={{ left: pos.left, top: pos.top }}
      onContextMenu={(e) => e.preventDefault()}
      onKeyDown={(e) => {
        if (e.key === 'Escape' || e.key === 'Tab') {
          e.preventDefault();
          e.stopPropagation();
          p.onClose(true);
          return;
        }
        const from = buttons.current.findIndex((b) => b === document.activeElement);
        let next = menuFocusIndex(stops, from, e.key);
        if (next === null && isTypeAheadKey(e)) {
          const t = typeAheadStep(
            typing.current,
            e.key,
            performance.now(),
            p.items.map((i) => i.label),
            stops,
            from,
          );
          typing.current = t.state;
          next = t.index;
          if (next === null) return;
        }
        if (next === null) return;
        e.preventDefault();
        e.stopPropagation();
        const b = buttons.current[next];
        b?.focus({ preventScroll: true });
        // a long menu scrolls (kit.css): keep the focused item visible
        b?.scrollIntoView?.({ block: 'nearest' });
      }}
    >
      {p.items.map((item, i) => {
        if (item.separator) return <div key={item.id} role="separator" className="rr-menu-sep" />;
        if (item.heading)
          return (
            <div
              key={item.id}
              role="presentation"
              aria-hidden="true"
              className="rr-menu-heading"
              data-testid={item.testId}
            >
              {item.label}
            </div>
          );
        const on = item.enabled !== false;
        const btn = (
          <button
            key={item.id}
            ref={(el) => {
              buttons.current[i] = el;
            }}
            type="button"
            role="menuitem"
            tabIndex={-1}
            // a reason keeps the item a keyboard stop: aria-disabled, never `disabled`
            disabled={!on && !item.reason}
            aria-disabled={!on || undefined}
            aria-label={item.ariaLabel}
            aria-description={item.reason}
            data-inert={!on && item.reason ? true : undefined}
            data-testid={item.testId ?? `${p.testId ?? 'menu'}-${item.id}`}
            {...item.data}
            className="rr-menu-item"
            onFocus={() => setReasonOf(!on && item.reason ? i : null)}
            onClick={(e) => {
              if (on) p.onRun(item.id, { alt: e.altKey });
              else if (item.reason) setReasonOf(i);
            }}
          >
            {item.icon}
            <span className="rr-menu-label">{item.label}</span>
            {item.marks}
            {item.shortcut && <span className="rr-menu-key">{item.shortcut}</span>}
          </button>
        );
        const tip = item.reason ?? item.tip;
        return tip ? (
          <Tooltip key={item.id} text={tip}>
            {btn}
          </Tooltip>
        ) : (
          btn
        );
      })}
      {shownReason && (
        <p role="status" data-testid={`${p.testId ?? 'menu'}-reason`} className="rr-menu-reason">
          {shownReason}
        </p>
      )}
    </div>,
    document.body,
  );
}

export type DropdownMenuProps = Omit<ButtonProps, 'onClick' | 'children'> & {
  /** The button's content. */
  children: ReactNode;
  items: readonly MenuItem[];
  menuLabel: string;
  menuTestId?: string;
  onRun: (id: string) => void;
};

/** A button that opens a Menu below it (click, Enter, Space, Down); closing returns the focus. */
export function DropdownMenu({
  items,
  menuLabel,
  menuTestId,
  onRun,
  children,
  ...button
}: DropdownMenuProps) {
  const [anchor, setAnchor] = useState<Rect | null>(null);
  const btn = useRef<HTMLButtonElement>(null);
  const menuId = useId();
  const openMenu = () => btn.current && setAnchor(rectOf(btn.current));
  return (
    <>
      <Button
        ref={btn}
        aria-haspopup="menu"
        aria-expanded={anchor !== null}
        aria-controls={anchor ? menuId : undefined}
        onClick={() => (anchor ? setAnchor(null) : openMenu())}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown' && !anchor) {
            e.preventDefault();
            openMenu();
          }
        }}
        {...button}
      >
        {children}
      </Button>
      {anchor && (
        <Menu
          items={items}
          x={anchor.left}
          y={anchor.top + anchor.height}
          anchor={anchor}
          id={menuId}
          ignoreRef={btn}
          aria-label={menuLabel}
          testId={menuTestId}
          onRun={(id) => {
            setAnchor(null);
            btn.current?.focus({ preventScroll: true });
            onRun(id);
          }}
          onClose={(refocus) => {
            setAnchor(null);
            if (refocus) btn.current?.focus({ preventScroll: true });
          }}
        />
      )}
    </>
  );
}
