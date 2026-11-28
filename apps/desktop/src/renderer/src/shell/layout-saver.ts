/**
 * V01: the debounced layout save (shell/useUiLayout.ts), with a flush for when the page goes away
 * (pagehide: quit, reload), so the last change inside the debounce is not lost. Plain data +
 * functions.
 */

export type LayoutSaver<S> = {
  save: (state: S) => void;
  ms: number;
  pending: { state: S } | null;
  timer: ReturnType<typeof setTimeout> | null;
};

export function createLayoutSaver<S>(save: (state: S) => void, ms: number): LayoutSaver<S> {
  return { save, ms, pending: null, timer: null };
}

/** Saves `state` after the delay, unless a newer state comes first. */
export function scheduleLayoutSaver<S>(self: LayoutSaver<S>, state: S): void {
  self.pending = { state };
  if (self.timer !== null) clearTimeout(self.timer);
  self.timer = setTimeout(() => flushLayoutSaver(self), self.ms);
}

/** Saves the pending state now (no-op when nothing is pending). */
export function flushLayoutSaver<S>(self: LayoutSaver<S>): void {
  if (self.timer !== null) clearTimeout(self.timer);
  self.timer = null;
  const p = self.pending;
  self.pending = null;
  if (p) self.save(p.state);
}
