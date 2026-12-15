/**
 * Popover (CA6, decision 0037 §4.1): a small anchored panel for a few fields (the Timeline's Tempo
 * popover). Opens under `anchor`, kept inside the window; a press outside (except on `ignoreRef`,
 * the button that opened it) or Escape closes it (`refocus`: the keyboard close returns the focus
 * to the opener). The size is fixed by the content's own fixed-width fields, so nothing inside
 * moves while a value changes.
 */
import { useRef, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { useOutsidePress, usePopupPosition } from './use-popup';
import type { Rect } from './position';

export type PopoverProps = {
  anchor: Rect;
  'aria-label': string;
  testId?: string;
  /** A press on this element (the opening button) does not count as outside. */
  ignoreRef?: RefObject<Element | null>;
  onClose: (refocus: boolean) => void;
  children: ReactNode;
};

export function Popover(p: PopoverProps) {
  const ref = useRef<HTMLDivElement>(null);
  const pos = usePopupPosition(ref, p.anchor, { gap: 2 });
  useOutsidePress(p.ignoreRef ? [ref, p.ignoreRef] : [ref], () => p.onClose(false));
  return createPortal(
    <div
      ref={ref}
      role="dialog"
      aria-label={p['aria-label']}
      data-testid={p.testId}
      className="rr-popup rr-popover"
      style={{ left: pos.left, top: pos.top }}
      onKeyDown={(e) => {
        if (e.key !== 'Escape' || e.defaultPrevented) return;
        e.preventDefault();
        e.stopPropagation();
        p.onClose(true);
      }}
    >
      {p.children}
    </div>,
    document.body,
  );
}
