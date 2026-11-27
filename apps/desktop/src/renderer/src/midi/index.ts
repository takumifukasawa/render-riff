// Output-window MidiInput singleton (T411: Web MIDI is read where the frame loop runs, so a busy
// or reloading editor never delays a knob). The engine service mirrors its slots into the
// Engine's `midi[16]` uniform, the lanes / field and the slot -> param bindings, and sends its
// state to the editor's MIDI panel as `midi.state` (host/engine-service.ts).
import {
  type ControlTargets,
  type ParamRegistry,
  createControlBindings,
  checkControlBindings,
  applyControlSlots,
} from '@render-riff/params';
import { type MidiInput, createMidiInput, initMidiInput } from './midi-input';
import { DEFAULT_MIDI_TARGETS } from './targets';

export { createMidiInput, type MidiInput } from './midi-input';
export type { MidiState, MidiDevice } from './midi-input';
export { DEFAULT_MIDI_TARGETS } from './targets';

let midi: MidiInput | null = null;

export function getMidi(): MidiInput {
  if (!midi) {
    midi = createMidiInput();
    void initMidiInput(midi);
  }
  return midi;
}

/** Stage-3 lane hook: called on every slot change with the 16 normalized values. */
export function onMidiSlots(cb: (slots: Readonly<Float32Array>) => void): () => void {
  return getMidi().onMidiSlots(cb);
}

/**
 * Drive the registry's params from this page's MIDI slots (slot -> param id, `targets`). Only
 * slots that change after this call move their param. Returns unsubscribe. (The app binds on the
 * engine side instead, stage3/stage3-runtime.ts; kept for same-page users.)
 */
export function bindMidiToParams(
  registry: ParamRegistry,
  targets: ControlTargets = DEFAULT_MIDI_TARGETS,
): () => void {
  const m = getMidi();
  const bindings = createControlBindings(registry, targets, m.slots);
  for (const e of checkControlBindings(bindings)) console.warn(`[midi] ${e}`);
  return m.onMidiSlots((slots) => applyControlSlots(bindings, slots));
}
