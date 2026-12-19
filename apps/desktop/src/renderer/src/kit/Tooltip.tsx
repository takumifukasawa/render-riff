/**
 * Tooltip (UI01): replaces `title=`. Wraps ONE element (a DOM element or a kit part that passes
 * its props on): it shows after a hover / keyboard-focus delay (tooltip-model.ts), is linked by
 * aria-describedby while it shows, hides on leave / blur / press / Escape, and is drawn in a portal
 * so no panel clips it.
 */
import {
  cloneElement,
  useCallback,
  useEffect,
  useRef,
  useId,
  useState,
  type FocusEvent,
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent,
  type ReactElement,
} from 'react';
import { createPortal } from 'react-dom';
import { usePopupPosition, rectOf, useTimer } from './use-popup';
import type { Rect } from './position';
import { tooltipDelay } from './tooltip-model';

type AnchorProps = {
  onMouseEnter?: (e: MouseEvent<HTMLElement>) => void;
  onMouseLeave?: (e: MouseEvent<HTMLElement>) => void;
  onFocus?: (e: FocusEvent<HTMLElement>) => void;
  onBlur?: (e: FocusEvent<HTMLElement>) => void;
  onKeyDown?: (e: KeyboardEvent<HTMLElement>) => void;
  onPointerDown?: (e: PointerEvent<HTMLElement>) => void;
  'aria-describedby'?: string;
  'data-tip'?: string;
};

export type TooltipProps = {
  text: string;
  side?: 'bottom' | 'top';
  /**
   * Show only when the anchor's text is cut off (an ellipsis): the tooltip that carries the full
   * text of a truncated slot (layout stability rule, decision 0017). The anchor is the truncated
   * element (`.rr-truncate`) or contains one.
   */
  ifTruncated?: boolean;
  children: ReactElement<AnchorProps>;
};

/** True when the element (or its `.rr-truncate` child) shows an ellipsis. */
export function isCutOff(el: HTMLElement): boolean {
  const t = el.matches('.rr-truncate') ? el : el.querySelector<HTMLElement>('.rr-truncate');
  return !!t && t.scrollWidth > t.clientWidth;
}

export function Tooltip({ text, side = 'bottom', ifTruncated, children }: TooltipProps) {
  const id = useId();
  const [anchor, setAnchor] = useState<Rect | null>(null);
  const timer = useTimer();
  const tipRef = useRef<HTMLDivElement>(null);
  const [anchorEl, setAnchorEl] = useState<HTMLElement | null>(null);
  const hide = useCallback(() => {
    timer.cancel();
    setAnchor(null);
    setAnchorEl(null);
  }, [timer]);
  const show = useCallback(
    (el: HTMLElement, trigger: 'hover' | 'focus') => {
      if (ifTruncated && !isCutOff(el)) return;
      timer.after(tooltipDelay(trigger), () => {
        setAnchor(rectOf(el));
        setAnchorEl(el);
      });
    },
    [timer, ifTruncated],
  );
  const pos = usePopupPosition(tipRef, anchor, { side });
  // AR2: a popover opened over the anchor is a portal: React raises no mouseleave for it, so the
  // tip would stay. While it shows, a pointer over anything outside the anchor hides it.
  useEffect(() => {
    if (!anchorEl) return;
    const onMove = (e: Event) => {
      if (e.target instanceof Node && !anchorEl.contains(e.target)) hide();
    };
    document.addEventListener('pointermove', onMove, true);
    return () => document.removeEventListener('pointermove', onMove, true);
  }, [anchorEl, hide]);

  const c = children.props;
  const child = cloneElement(children, {
    onMouseEnter: (e) => {
      c.onMouseEnter?.(e);
      show(e.currentTarget, 'hover');
    },
    onMouseLeave: (e) => {
      c.onMouseLeave?.(e);
      hide();
    },
    onFocus: (e) => {
      c.onFocus?.(e);
      // only a keyboard focus shows it (a click focuses too, and that press hides it)
      if (e.currentTarget.matches(':focus-visible')) show(e.currentTarget, 'focus');
    },
    onBlur: (e) => {
      c.onBlur?.(e);
      hide();
    },
    onPointerDown: (e) => {
      c.onPointerDown?.(e);
      hide();
    },
    onKeyDown: (e) => {
      c.onKeyDown?.(e);
      if (e.key === 'Escape' && anchor) {
        // dismiss the tip only; the Escape is not for the page then
        e.stopPropagation();
        hide();
      }
    },
    'aria-describedby': anchor ? id : c['aria-describedby'],
    // the tooltip text, always readable (tests, inspection); the visible tip is the portal below
    'data-tip': text,
  });
  return (
    <>
      {child}
      {anchor &&
        createPortal(
          <div
            ref={tipRef}
            id={id}
            role="tooltip"
            data-testid="kit-tooltip"
            className="rr-popup rr-tooltip"
            style={{ left: pos.left, top: pos.top }}
          >
            {text}
          </div>,
          document.body,
        )}
    </>
  );
}
