import { useCallback } from 'react';
import { useCommand } from '../../commands/window-commands';
import { getEngineClient, useEngineEvent } from '../../host/engine-client';

/** Dev: VITE_CAPTURE_DEBUG_AUTOSHOW=1 opens the view at startup (and connects, see CaptureDebugView). */
export const AUTOSHOW = import.meta.env['VITE_CAPTURE_DEBUG_AUTOSHOW'] === '1';

/**
 * Debug view visibility (engine-side truth, `captureDebug.open`: the view is drawn in the output
 * window, T411) + the command that toggles it (`captureDebug.toggle`, Cmd/Ctrl+Shift+D in
 * commands/keymap.ts), in either window.
 */
export function useDebugViewToggle(): [boolean, () => void] {
  const open = useEngineEvent('captureDebug.open')?.open ?? AUTOSHOW;
  const toggle = useCallback(() => getEngineClient().send({ type: 'captureDebug.toggle' }), []);
  // AI02: drawn over the output window's picture: effect `output` (refused from the external API)
  useCommand('captureDebug.toggle', 'Capture debug view', toggle, undefined, {
    effects: ['output'],
  });
  return [open, toggle];
}
