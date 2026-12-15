// Output placement controls (T412, decision 0011 #5; inspector Output section since U03): send the
// output window to a display (picked by a human-readable label and size), optionally always on
// top, and the manual borderless fullscreen toggle. Main applies it; in background mode (agent
// runs) the choice is accepted but the window stays off-screen.
import { useEffect, useState, useSyncExternalStore } from 'react';
import type { PlacementSettings, PlacementState } from '../../../shared/output-placement';
import { FULLSCREEN_LABEL } from '../../../shared/fullscreen-key';
import { MAX_AV_OFFSET_MS, MIN_AV_OFFSET_MS } from '../../../shared/play-settings';
import { Toggle } from '../inspector/controls';
import { Checkbox, NumberField, Select, Tooltip } from '../kit';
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
    <Select
      testId={`${T}-select`}
      aria-label="Output display"
      tip="Where the output window goes"
      value={choiceToValue(state.settings.choice)}
      options={placementOptions(state.displays)}
      onChange={(v) => set({ ...state.settings, choice: valueToChoice(v) })}
    />
  );
}

export function PlacementOnTopControl() {
  const state = usePlacement();
  if (!state) return null;
  return (
    <Tooltip text="Keep the output above other windows">
      <Checkbox
        data-testid={`${T}-on-top`}
        checked={state.settings.alwaysOnTop}
        onChange={(alwaysOnTop) => set({ ...state.settings, alwaysOnTop })}
      >
        on top
      </Checkbox>
    </Tooltip>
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
    <Tooltip text="At the next start: play at once with the output window shown on its display">
      <Checkbox
        data-testid="play-start-standalone"
        checked={on}
        onChange={(startStandalone) =>
          void api.set({ startStandalone }).then((s) => setOn(s.startStandalone))
        }
      >
        at start
      </Checkbox>
    </Tooltip>
  );
}

/**
 * CA4 (decision 0037 §3.10, U7): the A/V sync offset (ms, Play settings): a projector or capture
 * chain that shows the picture late is matched by a positive value (the audio clock runs that
 * much behind the heard sound). Saved by main; the output follows at once.
 */
export function AvOffsetControl() {
  const api = window.api?.playSettings;
  const [ms, setMs] = useState<number | null>(null);
  useEffect(() => {
    void api?.get().then(
      (s) => setMs(s.avOffsetMs),
      () => {},
    );
  }, [api]);
  if (!api || ms === null) return null;
  const clamp = (v: number) =>
    Math.min(MAX_AV_OFFSET_MS, Math.max(MIN_AV_OFFSET_MS, Math.round(Number.isFinite(v) ? v : 0)));
  const save = (v: number) =>
    void api.set({ avOffsetMs: clamp(v) }).then(
      (s) => setMs(s.avOffsetMs),
      () => {},
    );
  return (
    <NumberField
      testId="play-av-offset"
      label="A/V offset (ms)"
      tip="A/V offset (ms): positive when the projector or capture shows the picture late; drag or click to type"
      value={ms}
      step={1}
      precision={0}
      onDragStart={() => {}}
      onDrag={(v) => setMs(clamp(v))}
      onDragEnd={() => save(ms)}
      onDragCancel={() =>
        void api.get().then(
          (s) => setMs(s.avOffsetMs),
          () => {},
        )
      }
      onSubmit={save}
    />
  );
}
