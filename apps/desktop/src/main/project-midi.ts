/**
 * VM1: main reads and writes the project's MIDI slot assignments (`settings.midi.targets` of
 * `<project>/project.json`, shared/project-midi.ts). Read: fresh from the file; no file or an
 * unusable one = none (every slot has its default). Write: one slot, under the project file lock,
 * everything else in the file is kept (`updateProjectSettings`).
 */
import {
  NO_MIDI_TARGETS,
  midiTargetsOf,
  withMidiTarget,
  type MidiTargetChange,
  type ProjectMidiTargets,
} from '../shared/project-midi';
import { readProject, updateProjectSettings } from './project-function-files';

export async function readProjectMidiTargets(root: string): Promise<ProjectMidiTargets> {
  try {
    const r = await readProject(root);
    return r.ok ? midiTargetsOf(r.project.settings) : NO_MIDI_TARGETS;
  } catch {
    return NO_MIDI_TARGETS;
  }
}

/** Change one slot; `targets` = what the file has now, `problem` = why it was not written. */
export async function writeProjectMidiTarget(
  root: string,
  slot: number,
  change: MidiTargetChange,
  defaults: readonly (string | null)[],
): Promise<{ targets: ProjectMidiTargets; problem: string | null }> {
  const r = await updateProjectSettings(root, (s) => withMidiTarget(s, slot, change, defaults));
  return { targets: midiTargetsOf(r.settings), problem: r.problem };
}
