/**
 * V01: keeps the focus and the scroll offsets of a kept-alive panel host (shell/DockShell.tsx)
 * across a reparent. Moving the host (F5 rebuilding the dock, crossing the narrow breakpoint, or a
 * tab switch, where dockview takes the hidden tab's content out of the document) keeps its React
 * tree, but the browser drops the focus of an element that leaves the document and the scroll
 * offset of every scroll container whose layout box is destroyed; CodeMirror does not restore its
 * scroller by itself. So the keeper records, while the host is shown, the last focused element in
 * it and each scrolled element's offset, and puts both back when the host is shown again.
 *
 * SH2: a scroller marked `data-follow-end` (a log that stands at its newest line) goes to its end
 * instead: its content may have grown while the host was hidden.
 *
 * Focus is given back only when nothing else has it (the document body) and the user did not move
 * it away since: a focus outside the host clears the record, and so does a blur to the body while
 * the host and the element stay in the document (a click on empty space). A blur caused by the move
 * (the element left the document) or by the window losing focus keeps it. Plain data + functions.
 */

type Offset = { top: number; left: number };

export type ViewKeeper = {
  host: HTMLElement;
  scroll: Map<Element, Offset>;
  focused: HTMLElement | null;
  dispose: () => void;
};

/** On a scroll container while it follows its end. */
export const FOLLOW_END = 'data-follow-end';

const shownNow = (el: HTMLElement): boolean => el.isConnected && el.getClientRects().length > 0;

export function createViewKeeper(host: HTMLElement): ViewKeeper {
  const self: ViewKeeper = {
    host,
    scroll: new Map(),
    focused: null,
    dispose: () => {},
  };
  const onScroll = (e: Event) => {
    const t = e.target;
    if (!(t instanceof Element) || !shownNow(host)) return;
    self.scroll.set(t, { top: t.scrollTop, left: t.scrollLeft });
  };
  const onFocusIn = (e: FocusEvent) => {
    const t = e.target;
    if (t instanceof HTMLElement && host.contains(t)) self.focused = t;
    else self.focused = null;
  };
  const onFocusOut = (e: FocusEvent) => {
    const t = e.target;
    if (e.relatedTarget !== null || !(t instanceof HTMLElement) || t !== self.focused) return;
    queueMicrotask(() => {
      const leftByUser =
        document.hasFocus() &&
        (document.activeElement === null || document.activeElement === document.body) &&
        host.isConnected &&
        t.isConnected;
      if (leftByUser && self.focused === t) self.focused = null;
    });
  };
  host.addEventListener('scroll', onScroll, { capture: true, passive: true });
  host.addEventListener('focusout', onFocusOut);
  document.addEventListener('focusin', onFocusIn, true);
  let ro: ResizeObserver | null = null;
  if (typeof ResizeObserver !== 'undefined') {
    ro = new ResizeObserver(() => restoreViewKeeper(self));
    ro.observe(host);
  }
  self.dispose = () => {
    host.removeEventListener('scroll', onScroll, true);
    host.removeEventListener('focusout', onFocusOut);
    document.removeEventListener('focusin', onFocusIn, true);
    ro?.disconnect();
  };
  return self;
}

/**
 * Puts the recorded scroll offsets back (when they differ) and the focus (when the body has it). A
 * no-op while the host has no layout box (it runs again when it gets one).
 */
export function restoreViewKeeper(self: ViewKeeper): void {
  const { host } = self;
  if (!shownNow(host)) return;
  for (const [el, o] of self.scroll) {
    if (!host.contains(el)) {
      self.scroll.delete(el);
      continue;
    }
    if (el.hasAttribute(FOLLOW_END)) continue;
    if (el.scrollTop !== o.top) el.scrollTop = o.top;
    if (el.scrollLeft !== o.left) el.scrollLeft = o.left;
  }
  for (const el of host.querySelectorAll(`[${FOLLOW_END}]`)) el.scrollTop = el.scrollHeight;
  const f = self.focused;
  const nobody = document.activeElement === null || document.activeElement === document.body;
  if (f && nobody && f.isConnected && host.contains(f)) f.focus({ preventScroll: true });
}
