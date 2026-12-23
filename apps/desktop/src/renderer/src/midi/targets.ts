// MIDI slot -> param targets (pure): which param (global id `<namespace>.<param>`, see
// @render-riff/params ParamRegistry) each of the 16 slots drives. The CC -> slot mapping
// (mapping.ts, learn + localStorage) is separate: a knob feeds a slot, a slot feeds a param.
//
// Defaults (targets.config.json; nanoKONTROL2 scene 1 = knobs 1..8, then the next row):
//   slot 0 -> vfx.pointcloud.throttle        (lane 0 Throttle, as before T312)
//   slot 1 -> background.frontFill           (person opacity)
//   slot 2 -> background.backFill            (background opacity)
//   slot 3 -> vfx.voxels.throttle
//   slot 4 -> vfx.trails.throttle
//   slot 5 -> vfx.pointcloudAvoid.throttle
//   slot 6 -> vfx.free-particles.throttle    (stage 1's 1M particles drawn in the stage-3 view)
//   slot 7 -> field.enabled                  (the field has no Throttle: on / off)
//   slot 8 -> camera.cropOffset              (4:3 -> 16:9 crop position)
//   slot 9 -> camera.fitMode                 (crop / letterbox)
//   slot 10 -> camera.orientationMode        (landscape / lock / 4-way; the knob picks its third)
//   slot 11 -> panic.mode                    (T410: off / bypass / blackout in thirds; host-side)
//   slots 12..15 unbound
// VM1: a project puts slots on other params (project.json `settings.midi.targets`, picked in the MIDI
// panel): what a slot drives now is targets-store.ts, not these defaults.
// `bindable` (targets.config.json, R404): params the panel offers that are on no slot by default: the post params (bloom / tonemap / grade / full-pass `rrParam`
// knobs; they resolve in the stage-3 view's registry, which registers the host post sets) and
// R416's `particles.reset` (a trigger: off -> on re-seeds every particle system; bound by the
// engine service like `panic.mode`, host/particles-reset.ts) and C403's `scene.restart` (a
// trigger: off -> on restarts the output from the app-start state, host/scene-restart.ts).
// The same params are driven by the VFX HUD sliders / toggles (last writer wins).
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

/** Params that are MIDI-bindable but on no slot by default (see the header). */
export const MIDI_BINDABLE_TARGETS: readonly string[] = Object.freeze(
  (targetsJson as { bindable?: string[] }).bindable ?? [],
);
