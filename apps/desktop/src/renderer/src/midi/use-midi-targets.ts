/**
 * VM1: what each MIDI slot drives, for the editor's panels: this page's store
 * (targets-store.ts), rewritten for the stage-3 lanes of the HUD tick as the output binds it
 * (lane-targets.ts).
 */
import { useMemo, useSyncExternalStore } from 'react';
import { useEngineEvent } from '../host/engine-client';
import { shownMidiTargets, type MidiLane } from './lane-targets';
import { getMidiTargetsStore, subscribeMidiTargets, type MidiTargetsView } from './targets-store';

/** The defaults with the project's assignments, before the lanes. */
export function useMidiTargetsView(): MidiTargetsView {
  const s = getMidiTargetsStore();
  return useSyncExternalStore(
    (cb) => subscribeMidiTargets(s, cb),
    () => s.view,
  );
}

export function useMidiTargets(): MidiTargetsView & {
  /** `targets` for the running lanes: what the slot moves. */
  shown: readonly (string | null)[];
  lanesRunning: boolean;
} {
  const view = useMidiTargetsView();
  const lanes = useEngineEvent('hud.tick')?.stage3?.lanes;
  // the tick comes several times a second: rewrite only when the lanes change
  const key = lanes ? JSON.stringify(lanes.map((l) => [l.id, l.effect])) : null;
  return useMemo(() => {
    const parsed: MidiLane[] | null =
      key === null
        ? null
        : (JSON.parse(key) as [string, string][]).map(([id, effect]) => ({ id, effect }));
    return {
      ...view,
      shown: shownMidiTargets(view.targets, parsed, view.custom),
      lanesRunning: parsed !== null,
    };
  }, [key, view]);
}
