/**
 * The Project panel's context menu (PB02, decision 0016 Q124; entries in file-ops-model.ts): opened
 * by a right-click on an item, a tree folder or the empty contents area, or by the context-menu
 * key / Shift+F10 on the focused item / folder. Like the Hierarchy's row menu (RowMenu.tsx): the
 * first enabled entry is focused, Up / Down / Home / End move, Enter / Space run it, Escape / Tab
 * close it and return the focus, a pointer press elsewhere closes it. An entry that does not apply
 * is disabled (its tooltip says why), never hidden. Drawn in a portal at a fixed position kept
 * inside the window. Alt+click on Copy Path copies the absolute path.
 *
 * PF03 (review completeness F6): a disabled entry stays reachable by the keyboard (aria-disabled,
 * not `disabled`: Up / Down stop on it) and carries its reason as its accessible description;
 * while one has the focus (or is clicked / Enter), the reason is shown in a status line at the
 * bottom of the menu. The focus still starts on the first enabled entry.
 */
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { menuFocusIndex, pointRect, Tooltip, useOutsidePress, usePopupPosition } from '../kit';
import type { FileMenuAction, FileMenuEntry } from './file-ops-model';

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
  /** PF03 F6: every entry is a keyboard stop (a disabled one says why). */
  const stops = p.entries.map(() => true);
  const [reasonOf, setReasonOf] = useState<number | null>(null);
  const shownReason = reasonOf === null ? undefined : p.entries[reasonOf]?.reason;
  const ref = useRef<HTMLDivElement>(null);
  const buttons = useRef<(HTMLButtonElement | null)[]>([]);
  // UI03: the kit's popup placement and outside-press (kept inside the window), and its menu look
  const pos = usePopupPosition(ref, pointRect(p.x, p.y));
  useOutsidePress([ref], () => p.onClose(false));

  useEffect(() => {
    const first = menuFocusIndex(enabled, -1, 'ArrowDown');
    (first === null ? ref.current : buttons.current[first])?.focus({ preventScroll: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per opening (keyed by target)
  }, []);

  return createPortal(
    <div
      ref={ref}
      role="menu"
      tabIndex={-1}
      aria-label="File actions"
      data-testid="project-menu"
      data-menu-for={p.forPath}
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
        const next = menuFocusIndex(stops, from, e.key);
        if (next === null) return;
        e.preventDefault();
        e.stopPropagation();
        buttons.current[next]?.focus({ preventScroll: true });
      }}
    >
      {p.entries.map((entry, i) => {
        const item = (
          <button
            ref={(el) => {
              buttons.current[i] = el;
            }}
            type="button"
            role="menuitem"
            tabIndex={-1}
            aria-disabled={!entry.enabled || undefined}
            aria-description={entry.reason}
            data-testid={`project-menu-${entry.action}`}
            className="rr-menu-item"
            data-inert={!entry.enabled || undefined}
            onFocus={() => setReasonOf(entry.enabled ? null : i)}
            onClick={(e) => {
              if (entry.enabled) p.onRun(entry.action, e.altKey);
              else setReasonOf(i);
            }}
          >
            <span className="rr-menu-label">{entry.label}</span>
            {entry.shortcut && <span className="rr-menu-key">{entry.shortcut}</span>}
          </button>
        );
        return (
          <div key={entry.action}>
            {entry.separated && <div role="separator" className="rr-menu-sep" />}
            {entry.reason ? <Tooltip text={entry.reason}>{item}</Tooltip> : item}
          </div>
        );
      })}
      {shownReason && (
        <p role="status" data-testid="project-menu-reason" className="rr-menu-reason">
          {shownReason}
        </p>
      )}
    </div>,
    document.body,
  );
}
