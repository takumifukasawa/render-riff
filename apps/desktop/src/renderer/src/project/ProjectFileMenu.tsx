/**
 * The Project panel's context menu (PB02, decision 0016 Q124; entries in file-ops-model.ts): opened
 * by a right-click on an item, a tree folder or the empty contents area, or by the context-menu
 * key / Shift+F10 on the focused item / folder. Like the Hierarchy's row menu (RowMenu.tsx): the
 * first enabled entry is focused, Up / Down / Home / End move, Enter / Space run it, Escape / Tab
 * close it and return the focus, a pointer press elsewhere closes it. An entry that does not apply
 * is disabled (its tooltip says why), never hidden. Drawn in a portal at a fixed position kept
 * inside the window. Alt+click on Copy Path copies the absolute path.
 */
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { menuFocusIndex } from '../hierarchy/row-menu';
import type { FileMenuAction, FileMenuEntry } from './file-ops-model';

const EDGE_PX = 4;

export type ProjectFileMenuProps = {
  entries: readonly FileMenuEntry[];
  x: number;
  y: number;
  /** What the menu is for (`data-menu-for`: an item / folder path). */
  forPath: string;
  onRun: (action: FileMenuAction, alt: boolean) => void;
  /** `refocus` = a keyboard close: return the focus to where the menu was opened. */
  onClose: (refocus: boolean) => void;
};

export function ProjectFileMenu(p: ProjectFileMenuProps) {
  const enabled = p.entries.map((e) => e.enabled);
  const ref = useRef<HTMLDivElement>(null);
  const buttons = useRef<(HTMLButtonElement | null)[]>([]);
  const [pos, setPos] = useState({ left: p.x, top: p.y });
  const latest = useRef(p);
  useEffect(() => {
    latest.current = p;
  });

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    setPos({
      left: Math.max(EDGE_PX, Math.min(p.x, window.innerWidth - r.width - EDGE_PX)),
      top: Math.max(EDGE_PX, Math.min(p.y, window.innerHeight - r.height - EDGE_PX)),
    });
  }, [p.x, p.y]);

  useEffect(() => {
    const first = menuFocusIndex(enabled, -1, 'ArrowDown');
    (first === null ? ref.current : buttons.current[first])?.focus({ preventScroll: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per opening (keyed by target)
  }, []);

  useEffect(() => {
    const onDown = (e: PointerEvent) => {
      if (e.target instanceof Node && ref.current?.contains(e.target)) return;
      latest.current.onClose(false);
    };
    window.addEventListener('pointerdown', onDown, true);
    return () => window.removeEventListener('pointerdown', onDown, true);
  }, []);

  return createPortal(
    <div
      ref={ref}
      role="menu"
      tabIndex={-1}
      aria-label="File actions"
      data-testid="project-menu"
      data-menu-for={p.forPath}
      className="bg-vj-control-bg border-vj-control-border fixed z-50 min-w-48 rounded border py-1 text-xs shadow-lg outline-none"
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
      {p.entries.map((entry, i) => (
        <div key={entry.action}>
          {entry.separated && (
            <div role="separator" className="mx-1 my-1 border-t border-[var(--vj-panel-border)]" />
          )}
          <button
            ref={(el) => {
              buttons.current[i] = el;
            }}
            type="button"
            role="menuitem"
            tabIndex={-1}
            disabled={!entry.enabled}
            aria-disabled={!entry.enabled || undefined}
            title={entry.reason}
            data-testid={`project-menu-${entry.action}`}
            className={`flex h-7 w-full items-center gap-4 px-2 text-left text-xs outline-none ${
              entry.enabled
                ? 'text-vj-control-fg hover:bg-vj-panel-header focus:bg-vj-panel-header'
                : 'text-vj-panel-fg-muted cursor-not-allowed'
            }`}
            onClick={(e) => p.onRun(entry.action, e.altKey)}
          >
            <span className="flex-1">{entry.label}</span>
            {entry.shortcut && <span className="text-vj-panel-fg-muted">{entry.shortcut}</span>}
          </button>
        </div>
      ))}
    </div>,
    document.body,
  );
}
