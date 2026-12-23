/**
 * VM1: which param each MIDI slot drives now, in this window: the built-in defaults
 * (midi/targets.ts) with the project's own assignments over them (project.json
 * `settings.midi.targets`, read and written by main, shared/project-midi.ts). One store per page;
 * the output binds its params to it, the editor shows it (use-midi-targets.ts). The defaults until
 * main answers, and without main. Plain data + functions.
 */
import {
  NO_MIDI_TARGETS,
  effectiveMidiTargets,
  type EffectiveMidiTargets,
  type MidiTargetChange,
  type ProjectMidiTargets,
} from '../../../shared/project-midi';
import type { MidiTargetsApi } from '../../../shared/preload-api';
import { DEFAULT_MIDI_TARGETS } from './targets';

export type MidiTargetsView = EffectiveMidiTargets & {
  /** The last change that could not be saved (it is not in effect): its slot and why. */
  saveProblem: { slot: number; reason: string } | null;
};

export type MidiTargetsStore = {
  readonly api: MidiTargetsApi | undefined;
  readonly defaults: readonly (string | null)[];
  /** A new object on every change. */
  view: MidiTargetsView;
  readonly listeners: Set<() => void>;
};

export function createMidiTargetsStore(
  api: MidiTargetsApi | undefined,
  defaults: readonly (string | null)[] = DEFAULT_MIDI_TARGETS,
): MidiTargetsStore {
  const s: MidiTargetsStore = {
    api,
    defaults,
    view: { ...effectiveMidiTargets(defaults, NO_MIDI_TARGETS), saveProblem: null },
    listeners: new Set(),
  };
  let heard = false; // a push is newer than the answer of the first read
  const take = (t: ProjectMidiTargets) =>
    update(s, { ...effectiveMidiTargets(defaults, t), saveProblem: null });
  api?.onChanged((t) => {
    heard = true;
    take(t);
  });
  void api?.get().then(
    (t) => {
      if (!heard) take(t);
    },
    () => {}, // main could not say: the defaults stay
  );
  return s;
}

function update(s: MidiTargetsStore, view: MidiTargetsView): void {
  s.view = view;
  for (const cb of [...s.listeners]) cb();
}

export function subscribeMidiTargets(s: MidiTargetsStore, cb: () => void): () => void {
  s.listeners.add(cb);
  return () => void s.listeners.delete(cb);
}

/** Change what one slot drives (editor): main saves it, and both windows hear the new state. */
export async function setMidiTarget(
  s: MidiTargetsStore,
  slot: number,
  change: MidiTargetChange,
): Promise<void> {
  const failed = (reason: string) => update(s, { ...s.view, saveProblem: { slot, reason } });
  if (!s.api?.set) return failed('this window cannot change it');
  try {
    const { problem } = await s.api.set(slot, change);
    if (problem !== null) failed(problem);
    else if (s.view.saveProblem) update(s, { ...s.view, saveProblem: null });
  } catch (e) {
    failed(e instanceof Error ? e.message : String(e));
  }
}

let page: MidiTargetsStore | null = null;

/** This page's store. */
export const getMidiTargetsStore = (): MidiTargetsStore =>
  (page ??= createMidiTargetsStore(window.api?.midiTargets));
