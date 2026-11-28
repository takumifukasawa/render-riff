/**
 * V01: keeps the focus and the scroll offsets of a kept-alive panel host (shell/DockShell.tsx)
 * across a reparent. Moving the host (F5 rebuilding the dock, crossing the narrow breakpoint, or a
 * tab switch, where dockview takes the hidden tab's content out of the document) keeps its React
 * tree, but the browser drops the focus of an element that leaves the document and the scroll
 * offset of every scroll container whose layout box is destroyed; CodeMirror does not restore its
 * scroller by itself. So the keeper records, while the host is shown, the last focused element in
 * it and each scrolled element's offset, and puts both back when the host is shown again.
 *
 * Focus is given back only when nothing else has it (the document body) and the user did not move
 * focus out of the host since (a focus outside clears the record). Plain data + functions.
 */

type Offset = { top: number; left: number };

export type ViewKeeper = {
  host: HTMLElement;
  scroll: Map<Element, Offset>;
  focused: HTMLElement | null;
  /** The host was seen without a layout box (detached / hidden) since it was last restored. */
  hidden: boolean;
  dispose: () => void;
};

const shownNow = (el: HTMLElement): boolean => el.isConnected && el.getClientRects().length > 0;

export function createViewKeeper(host: HTMLElement): ViewKeeper {
  const self: ViewKeeper = {
    host,
    scroll: new Map(),
    focused: null,
    hidden: !shownNow(host),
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
  host.addEventListener('scroll', onScroll, { capture: true, passive: true });
  document.addEventListener('focusin', onFocusIn, true);
  let ro: ResizeObserver | null = null;
  if (typeof ResizeObserver !== 'undefined') {
    ro = new ResizeObserver(() => {
      if (!shownNow(host)) self.hidden = true;
      else restoreViewKeeper(self);
    });
    ro.observe(host);
  }
  self.dispose = () => {
    host.removeEventListener('scroll', onScroll, true);
    document.removeEventListener('focusin', onFocusIn, true);
    ro?.disconnect();
  };
  return self;
}

/** The host is about to leave its place (the dock panel showing it unmounts). */
export function hideViewKeeper(self: ViewKeeper): void {
  self.hidden = true;
}

/**
 * Puts the recorded scroll offsets back (when they differ) and, after the host was hidden, the
 * focus. A no-op while the host has no layout box (it runs again when it gets one).
 */
export function restoreViewKeeper(self: ViewKeeper): void {
  const { host } = self;
  if (!shownNow(host)) {
    self.hidden = true;
    return;
  }
  for (const [el, o] of self.scroll) {
    if (!host.contains(el)) {
      self.scroll.delete(el);
      continue;
    }
    if (el.scrollTop !== o.top) el.scrollTop = o.top;
    if (el.scrollLeft !== o.left) el.scrollLeft = o.left;
  }
  if (!self.hidden) return;
  self.hidden = false;
  const f = self.focused;
  const nobody = document.activeElement === null || document.activeElement === document.body;
  if (f && nobody && f.isConnected && host.contains(f)) f.focus({ preventScroll: true });
}
