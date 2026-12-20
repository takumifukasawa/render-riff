// Output window chrome (T423, decision 0011 #5 amendment): the output window has a hidden title bar
// so the same window can be dragged (windowed, "beside the editor") and cover a display
// (borderless fullscreen, never native). While windowed a thin drag strip is overlaid on top of the
// canvas (DOM over the canvas: the canvas size / render resolution logic is untouched); it is not
// rendered at all in fullscreen / display placement or in background mode, so nothing but the image
// is ever on a projector (and a capturePage of a fullscreen output never shows it).
import { useEffect, useState } from 'react';
import { useCommand } from '../commands/window-commands';
import type { PlacementState } from '../../../shared/output-placement';
import { showsDragStrip } from './output-placement-model';

const toggleFullscreen = () => void window.api?.placement.toggleFullscreen().catch(() => {});

/**
 * `output.toggleFullscreen`: the manual borderless fullscreen (Cmd/Ctrl+Shift+F on the output
 * window, commands/keymap.ts).
 */
export function useFullscreenKey(): void {
  useCommand('output.toggleFullscreen', 'Output: toggle fullscreen', toggleFullscreen, undefined, {
    effects: ['output'],
  });
}

export function usePlacementState(): PlacementState | null {
  const [state, setState] = useState<PlacementState | null>(null);
  useEffect(() => {
    const api = window.api?.placement;
    if (!api) return;
    let live = true;
    void api.get().then(
      (s) => live && setState(s),
      () => {},
    );
    const off = api.onChange((s) => live && setState(s));
    return () => {
      live = false;
      off();
    };
  }, []);
  return state;
}

export function OutputDragStrip({ state }: { state: PlacementState | null }) {
  if (!showsDragStrip(state)) return null;
  return (
    <div
      data-testid="output-drag-strip"
      // the traffic lights (macOS) sit at the left of this strip
      className="absolute inset-x-0 top-0 z-40 h-6 bg-vj-surface-scrim"
      style={{ WebkitAppRegion: 'drag' } as React.CSSProperties}
    />
  );
}
