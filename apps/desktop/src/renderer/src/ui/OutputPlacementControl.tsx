// Output placement controls (T412, decision 0011 #5; inspector Output section since U03): send the
// output window to a display (picked by a human-readable label and size), optionally always on
// top, and the manual borderless fullscreen toggle. Main applies it; in background mode (agent
// runs) the choice is accepted but the window stays off-screen.
import { useEffect, useState, useSyncExternalStore } from 'react';
import type { PlacementSettings, PlacementState } from '../../../shared/output-placement';
import { FULLSCREEN_LABEL } from '../../../shared/fullscreen-key';
import { FIELD_CLASS, Toggle } from '../inspector/controls';
import {
  choiceToValue,
  fullscreenButtonLabel,
  placementOptions,
  placementStatus,
  valueToChoice,
} from './output-placement-model';

// One copy of the state for every placement control of the page: read once, then what main
// pushes (`onChange`) and what `set` / `toggleFullscreen` return.
let shared: PlacementState | null = null;
let started = false;
const listeners = new Set<() => void>();
const publish = (s: PlacementState) => {
  shared = s;
  for (const cb of [...listeners]) cb();
};
function subscribePlacement(cb: () => void): () => void {
  listeners.add(cb);
  const api = window.api?.placement;
  if (api && !started) {
    started = true;
    void api.get().then(publish, () => {});
    api.onChange(publish);
  }
  return () => void listeners.delete(cb);
}

/** The placement state main pushes (null until read / without the preload API). */
export function usePlacement(): PlacementState | null {
  return useSyncExternalStore(subscribePlacement, () => shared);
}

const set = (next: PlacementSettings) =>
  void window.api?.placement.set(next).then(publish, () => {});

const T = 'placement';

export function PlacementDisplayControl() {
  const state = usePlacement();
  if (!state) return <span className="text-vj-panel-fg-muted text-xs">-</span>;
  return (
    <select
      className={`${FIELD_CLASS} w-full`}
      data-testid={`${T}-select`}
      aria-label="Output display"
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
  );
}

export function PlacementOnTopControl() {
  const state = usePlacement();
  if (!state) return null;
  return (
    <label
      className="text-vj-panel-fg flex h-7 items-center gap-1.5 text-xs"
      title="Keep the output above other windows"
    >
      <input
        type="checkbox"
        className="h-4 w-4 accent-emerald-500"
        data-testid={`${T}-on-top`}
        checked={state.settings.alwaysOnTop}
        onChange={(e) => set({ ...state.settings, alwaysOnTop: e.target.checked })}
      />
      on top
    </label>
  );
}

export function PlacementFullscreenControl() {
  const state = usePlacement();
  if (!state) return null;
  return (
    <>
      <Toggle
        on={state.fullscreen}
        testId={`${T}-fullscreen`}
        title={`Borderless fullscreen on the display the output window is on, and back to the windowed bounds (${FULLSCREEN_LABEL} on the output window). Never macOS native fullscreen.`}
        onClick={() => void window.api?.placement.toggleFullscreen().then(publish, () => {})}
      >
        {fullscreenButtonLabel(state)}
      </Toggle>
      <span className="text-vj-panel-fg-muted w-full text-xs" data-testid={`${T}-status`}>
        {placementStatus(state)}
      </span>
    </>
  );
}

/**
 * P404: the output window is hidden at start (it renders anyway and streams the Game view tab);
 * shown by Play Standalone, Window > Output Window or this toggle.
 */
export function OutputWindowControl() {
  const state = usePlacement();
  if (!state) return null;
  return (
    <Toggle
      on={state.visible}
      testId={`${T}-window`}
      title="Show or hide the output window (it keeps rendering while hidden; Play Standalone shows it)"
      onClick={() =>
        void (state.visible ? window.api?.placement.hide() : window.api?.placement.show())?.then(
          publish,
          () => {},
        )
      }
    >
      {state.visible ? 'Shown' : 'Hidden'}
    </Toggle>
  );
}

/** P404: a show machine starts in Play Standalone (play settings, persisted by main). */
export function StartStandaloneControl() {
  const api = window.api?.playSettings;
  const [on, setOn] = useState<boolean | null>(null);
  useEffect(() => {
    void api?.get().then(
      (s) => setOn(s.startStandalone),
      () => {},
    );
  }, [api]);
  if (!api || on === null) return null;
  return (
    <label
      className="text-vj-panel-fg flex h-7 items-center gap-1.5 text-xs"
      title="At the next start: play at once with the output window shown on its display"
    >
      <input
        type="checkbox"
        className="h-4 w-4 accent-emerald-500"
        data-testid="play-start-standalone"
        checked={on}
        onChange={(e) =>
          void api.set({ startStandalone: e.target.checked }).then((s) => setOn(s.startStandalone))
        }
      />
      at start
    </label>
  );
}
