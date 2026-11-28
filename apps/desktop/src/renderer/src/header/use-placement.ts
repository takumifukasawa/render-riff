// The output window's placement state as main pushes it (U04; also read by the show deck, U06).
import { useEffect, useState } from 'react';
import type { PlacementState } from '../../../shared/output-placement';

/** Null until main answers (or without the preload API). */
export function usePlacement(): PlacementState | null {
  const [s, set] = useState<PlacementState | null>(null);
  useEffect(() => {
    const api = window.api?.placement;
    if (!api) return;
    let live = true;
    void api.get().then(
      (v) => live && set(v),
      () => {},
    );
    const off = api.onChange((v) => live && set(v));
    return () => {
      live = false;
      off();
    };
  }, []);
  return s;
}
