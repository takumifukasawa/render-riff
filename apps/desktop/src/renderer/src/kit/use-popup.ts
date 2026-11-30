import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { placePopup, type PlaceOptions, type Rect } from './position';

/** A pointer press outside every element of `refs` calls `onOutside` (capture phase). */
export function useOutsidePress(
  refs: readonly RefObject<Element | null>[],
  onOutside: () => void,
  active = true,
): void {
  const latest = useRef(onOutside);
  useEffect(() => {
    latest.current = onOutside;
  });
  useEffect(() => {
    if (!active) return;
    const onDown = (e: PointerEvent) => {
      if (e.target instanceof Node && refs.some((r) => r.current?.contains(e.target as Node)))
        return;
      latest.current();
    };
    window.addEventListener('pointerdown', onDown, true);
    return () => window.removeEventListener('pointerdown', onDown, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- refs are stable ref objects
  }, [active]);
}

/**
 * The fixed position of a popup next to `anchor`, measured after layout (so its size is known) and
 * kept inside the window. `elRef` is the popup element.
 */
export function usePopupPosition(
  elRef: RefObject<HTMLElement | null>,
  anchor: Rect | null,
  opts: PlaceOptions = {},
): { left: number; top: number; minWidth?: number } {
  const [pos, setPos] = useState<{ left: number; top: number; minWidth?: number }>({
    left: anchor?.left ?? 0,
    top: anchor?.top ?? 0,
  });
  const side = opts.side;
  const gap = opts.gap;
  const minW = opts.minWidthOfAnchor;
  useLayoutEffect(() => {
    const el = elRef.current;
    if (!el || !anchor) return;
    const r = el.getBoundingClientRect();
    const p = placePopup(
      anchor,
      { width: r.width, height: r.height },
      { width: window.innerWidth, height: window.innerHeight },
      { side, gap, minWidthOfAnchor: minW },
    );
    setPos({
      left: p.left,
      top: p.top,
      ...(p.minWidth !== undefined ? { minWidth: p.minWidth } : {}),
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- keyed by the anchor's numbers
  }, [elRef, anchor?.left, anchor?.top, anchor?.width, anchor?.height, side, gap, minW]);
  return pos;
}

export const rectOf = (el: Element): Rect => {
  const r = el.getBoundingClientRect();
  return { left: r.left, top: r.top, width: r.width, height: r.height };
};

export type Timer = { after: (ms: number, fn: () => void) => void; cancel: () => void };

/** One pending timeout (a new `after` replaces it). */
export function createTimer(): Timer {
  let id: number | undefined;
  return {
    cancel: () => window.clearTimeout(id),
    after: (ms, fn) => {
      window.clearTimeout(id);
      id = window.setTimeout(fn, ms);
    },
  };
}

/** A Timer with a stable identity, cancelled on unmount. */
export function useTimer(): Timer {
  const [timer] = useState(createTimer);
  useEffect(() => () => timer.cancel(), [timer]);
  return timer;
}
