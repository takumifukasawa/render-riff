// Output placement control (T412, decision 0011 #5): send the output window to a display (picked by
// a human-readable label and size), optionally always on top. Main applies it; in background mode
// (agent runs) the choice is accepted but the window stays off-screen.
import { useEffect, useState } from 'react';
import type { PlacementSettings, PlacementState } from '../../../shared/output-placement';
import { FULLSCREEN_LABEL } from '../../../shared/fullscreen-key';
import {
  choiceToValue,
  fullscreenButtonLabel,
  placementOptions,
  placementStatus,
  valueToChoice,
} from './output-placement-model';

export function OutputPlacementControl({ testId = 'placement' }: { testId?: string }) {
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
  if (!state) return null;
  const set = (next: PlacementSettings) =>
    void window.api?.placement.set(next).then(setState, () => {});
  return (
    <div className="flex items-center gap-1" data-testid={testId}>
      <span className="text-neutral-400">output</span>
      <select
        className="rounded bg-neutral-800 px-1 py-0.5"
        data-testid={`${testId}-select`}
        value={choiceToValue(state.settings.choice)}
        title="Where the output window goes"
        onChange={(e) => set({ ...state.settings, choice: valueToChoice(e.target.value) })}
      >
        {placementOptions(state.displays).map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
      <label className="flex items-center gap-1" title="Keep the output above other windows">
        <input
          type="checkbox"
          data-testid={`${testId}-on-top`}
          checked={state.settings.alwaysOnTop}
          onChange={(e) => set({ ...state.settings, alwaysOnTop: e.target.checked })}
        />
        on top
      </label>
      <button
        type="button"
        className="rounded bg-neutral-700 px-1 text-neutral-300"
        data-testid={`${testId}-fullscreen`}
        aria-pressed={state.fullscreen}
        title={`Borderless fullscreen on the display the output window is on, and back to the windowed bounds (${FULLSCREEN_LABEL} on the output window). Never macOS native fullscreen.`}
        onClick={() => void window.api?.placement.toggleFullscreen().then(setState, () => {})}
      >
        {fullscreenButtonLabel(state)}
      </button>
      <span className="opacity-60" data-testid={`${testId}-status`}>
        {placementStatus(state)}
      </span>
    </div>
  );
}
