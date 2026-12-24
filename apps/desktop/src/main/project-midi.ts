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
  withRenamedMidiParams,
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

/** G5P4: the slots on params `<from>...` follow to `<to>...`; the file is written only when one does. */
export async function renameProjectMidiParams(
  root: string,
  p: { from: string; to: string },
): Promise<{ slots: number[]; targets: ProjectMidiTargets; problem: string | null }> {
  // no slot on it: a project without a (usable) project.json has nothing to report
  const now = Object.values((await readProjectMidiTargets(root)).overrides);
  if (!now.some((id) => id?.startsWith(p.from)))
    return { slots: [], targets: NO_MIDI_TARGETS, problem: null };
  let slots: number[] = [];
  const r = await updateProjectSettings(root, (s) => {
    const next = withRenamedMidiParams(s, p);
    slots = next.slots;
    return next.settings;
  });
  return { slots, targets: midiTargetsOf(r.settings), problem: r.problem };
}
