import { useCallback, useEffect, useState } from 'react';

/** Dev: VITE_CAPTURE_DEBUG_AUTOSHOW=1 opens the view at startup (and connects, see CaptureDebugView). */
export const AUTOSHOW = import.meta.env['VITE_CAPTURE_DEBUG_AUTOSHOW'] === '1';

/** Cmd/Ctrl+Shift+D */
export function isDebugViewToggle(e: KeyboardEvent): boolean {
  return Boolean(e.metaKey || e.ctrlKey) && Boolean(e.shiftKey) && e.key.toLowerCase() === 'd';
}

/** Debug view visibility + the shortcut that toggles it. */
export function useDebugViewToggle(): [boolean, () => void] {
  const [open, setOpen] = useState(AUTOSHOW);
  const toggle = useCallback(() => setOpen((v) => !v), []);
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
