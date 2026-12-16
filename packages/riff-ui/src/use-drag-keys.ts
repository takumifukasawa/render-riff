/**
 * The keys held during a drag (drag-modifiers.ts), read mid-drag. `begin` at the press seeds them
 * from the press's modifier flags and listens on window until `end`; the listeners are removed at
 * the end of the drag and on unmount. `held` re-renders the owner so the visible cues (speed gauge,
 * ticks, snap mark, channel indicator) follow the keys without a pointer move.
 */
import { useEffect, useRef, useState } from 'react';
import { attachDragKeys, heldAtPress, type HeldKeys, type ModifierState } from './drag-modifiers';

export type DragKeys = {
  /** the held keys (state: re-renders on change) */
  held: HeldKeys;
  /** the held keys now (for event handlers) */
  current: () => HeldKeys;
  begin: (e: ModifierState, seed?: HeldKeys) => void;
  end: () => void;
};

export function useDragKeys(onChange?: (held: HeldKeys) => void): DragKeys {
  const ref = useRef<HeldKeys>([]);
  const [held, setHeld] = useState<HeldKeys>([]);
  const detach = useRef<(() => void) | null>(null);
  const changed = useRef(onChange);
  useEffect(() => {
    changed.current = onChange;
  });
  useEffect(() => () => detach.current?.(), []);

  const set = (h: HeldKeys) => {
    ref.current = h;
    setHeld(h);
  };
  const end = () => {
    detach.current?.();
    detach.current = null;
    if (ref.current.length) set([]);
  };
  const begin = (e: ModifierState, seed: HeldKeys = []) => {
    end();
    const start = [...new Set([...seed, ...heldAtPress(e)])];
    set(start);
    detach.current = attachDragKeys(window, start, (h) => {
      set(h);
      changed.current?.(h);
    });
  };
  return { held, current: () => ref.current, begin, end };
}
