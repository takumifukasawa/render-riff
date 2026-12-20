// The output window's placement state as main pushes it (U04; also read by the show deck, U06).
import { useEffect, useState } from 'react';
import type { PlacementState } from '../../../shared/output-placement';

type PlacementSource = {
  get(): Promise<PlacementState>;
  onChange(cb: (s: PlacementState) => void): () => void;
};

/**
 * Reads the placement once and follows main's pushes. V02: `get()` and the subscription start
 * together; a push that arrives before the `get()` reply is newer than it, so the reply is then
 * dropped (it would put the stale placement back until the next change). Returns the detach.
 */
export function watchPlacement(api: PlacementSource, cb: (s: PlacementState) => void): () => void {
  let live = true;
  let pushed = false;
  void api.get().then(
    (s) => live && !pushed && cb(s),
    () => {},
  );
  const off = api.onChange((s) => {
    if (!live) return;
    pushed = true;
    cb(s);
  });
  return () => {
    live = false;
    off();
  };
}

/** Null until main answers (or without the preload API). */
export function usePlacement(): PlacementState | null {
  const [s, set] = useState<PlacementState | null>(null);
  useEffect(() => {
    const api = window.api?.placement;
    return api ? watchPlacement(api, set) : undefined;
  }, []);
  return s;
}
