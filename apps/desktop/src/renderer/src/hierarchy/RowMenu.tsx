/**
 * The Hierarchy row's context menu (SC06; items in row-menu.ts): opened by a right-click on a row
 * or, on the focused tree, by the context-menu key / Shift+F10. Keyboard: the first enabled item is
 * focused, Up / Down / Home / End move, Enter / Space run the item, Escape (and Tab) close it and
 * return the focus to the tree; a pointer press elsewhere closes it. Drawn in a portal at a fixed
 * position (kept inside the window), so the panel's scroll area does not clip it.
 */
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { currentPlatform } from '../commands/window-commands';
import { commandShortcut, menuFocusIndex, rowMenuItems } from './row-menu';

const EDGE_PX = 4;

export type RowMenuProps = {
  /** The row's entity id (`data-menu-for`). */
  id: string;
  x: number;
  y: number;
  /** Authored row (a runtime row's items are all disabled). */
  authored: boolean;
  /** Run the item's command (the owner closes the menu and focuses the tree first). */
  onRun: (command: string) => void;
  /** Close; `refocus` = return the focus to the tree (keyboard close). */
  onClose: (refocus: boolean) => void;
};

export function RowMenu(p: RowMenuProps) {
  const items = rowMenuItems(p.authored);
  const enabled = items.map((i) => i.enabled);
  const ref = useRef<HTMLDivElement>(null);
  const buttons = useRef<(HTMLButtonElement | null)[]>([]);
  const [pos, setPos] = useState({ left: p.x, top: p.y });
  const latest = useRef(p);
  useEffect(() => {
    latest.current = p;
  });

  // keep the menu inside the window
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    setPos({
      left: Math.max(EDGE_PX, Math.min(p.x, window.innerWidth - r.width - EDGE_PX)),
      top: Math.max(EDGE_PX, Math.min(p.y, window.innerHeight - r.height - EDGE_PX)),
    });
  }, [p.x, p.y]);

  // focus the first enabled item (or the menu itself, so Escape still works)
  useEffect(() => {
    const first = menuFocusIndex(enabled, -1, 'ArrowDown');
    (first === null ? ref.current : buttons.current[first])?.focus({ preventScroll: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per opening (keyed by row)
  }, []);

  // a pointer press outside closes it (capture: before the press does anything else)
  useEffect(() => {
    const onDown = (e: PointerEvent) => {
      if (e.target instanceof Node && ref.current?.contains(e.target)) return;
      latest.current.onClose(false);
    };
    window.addEventListener('pointerdown', onDown, true);
    return () => window.removeEventListener('pointerdown', onDown, true);
  }, []);

  const platform = currentPlatform();
  return createPortal(
    <div
      ref={ref}
      role="menu"
      tabIndex={-1}
      aria-label="Entity actions"
      data-testid="hierarchy-menu"
      data-menu-for={p.id}
      className="bg-vj-control-bg border-vj-control-border fixed z-50 min-w-44 rounded border py-1 text-xs shadow-lg outline-none"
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
        const next = menuFocusIndex(enabled, from, e.key);
        if (next === null) return;
        e.preventDefault();
        e.stopPropagation();
        buttons.current[next]?.focus({ preventScroll: true });
      }}
    >
      {items.map(({ item, enabled: on }, i) => {
        const key = commandShortcut(item.command, platform);
        return (
          <button
            key={item.action}
            ref={(el) => {
              buttons.current[i] = el;
            }}
            type="button"
            role="menuitem"
            tabIndex={-1}
            disabled={!on}
            aria-disabled={!on || undefined}
            data-testid={`hierarchy-menu-${item.action}`}
            className={`flex h-7 w-full items-center gap-4 px-2 text-left text-xs outline-none ${
              on
                ? 'text-vj-control-fg hover:bg-vj-panel-header focus:bg-vj-panel-header'
                : 'text-vj-panel-fg-muted cursor-not-allowed'
            }`}
            onClick={() => p.onRun(item.command)}
          >
            <span className="flex-1">{item.label}</span>
            {key && <span className="text-vj-panel-fg-muted">{key}</span>}
          </button>
        );
      })}
    </div>,
    document.body,
  );
}
