// MIDI slot -> param targets (pure): which param (global id `<namespace>.<param>`, see
// @render-riff/params ParamRegistry) each of the 16 slots drives. The CC -> slot mapping
// (mapping.ts, learn + localStorage) is separate: a knob feeds a slot, a slot feeds a param.
//
// Defaults (targets.config.json; nanoKONTROL2 scene 1 = knobs 1..3):
//   slot 0 -> vfx.pointcloud.throttle   (lane 0 Throttle, as before T312)
//   slot 1 -> background.frontFill      (person opacity)
//   slot 2 -> background.backFill       (background opacity)
//   slots 3..15 unbound
// A param follows its slot only when that slot's value changes (ControlBindings).
import { parseControlTargets, type ControlTargets } from '@render-riff/params';
import { MIDI_SLOTS } from './mapping';
import targetsJson from './targets.config.json';

export function parseMidiTargets(json: unknown): (string | null)[] {
  const r = parseControlTargets(json, MIDI_SLOTS);
  if (!r.ok) throw new Error(`midi/targets.config.json: ${r.errors.join('; ')}`);
  return r.targets;
}

export const DEFAULT_MIDI_TARGETS: ControlTargets = Object.freeze(parseMidiTargets(targetsJson));
