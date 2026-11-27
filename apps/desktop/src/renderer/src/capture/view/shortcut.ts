import { useCallback, useEffect } from 'react';
import { getEngineClient, useEngineEvent } from '../../host/engine-client';

/** Dev: VITE_CAPTURE_DEBUG_AUTOSHOW=1 opens the view at startup (and connects, see CaptureDebugView). */
export const AUTOSHOW = import.meta.env['VITE_CAPTURE_DEBUG_AUTOSHOW'] === '1';

/** Cmd/Ctrl+Shift+D */
export function isDebugViewToggle(e: KeyboardEvent): boolean {
  return Boolean(e.metaKey || e.ctrlKey) && Boolean(e.shiftKey) && e.key.toLowerCase() === 'd';
}

/**
 * Debug view visibility (engine-side truth, `captureDebug.open`: the view is drawn in the output
 * window, T411) + the shortcut that toggles it (`captureDebug.toggle`), in either window.
 */
export function useDebugViewToggle(): [boolean, () => void] {
  const open = useEngineEvent('captureDebug.open')?.open ?? AUTOSHOW;
  const toggle = useCallback(() => getEngineClient().send({ type: 'captureDebug.toggle' }), []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!isDebugViewToggle(e)) return;
      e.preventDefault();
      toggle();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [toggle]);
  return [open, toggle];
}
