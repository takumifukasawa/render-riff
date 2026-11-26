// App-wide MidiInput singleton (outside React, like the Engine singleton).
import { ControlBindings, type ControlTargets, type ParamRegistry } from '@render-riff/params';
import { getEngine } from '../engine';
import { MidiInput } from './midi-input';
import { DEFAULT_MIDI_TARGETS } from './targets';

export { MidiInput } from './midi-input';
export type { MidiState, MidiDevice } from './midi-input';
export { DEFAULT_MIDI_TARGETS } from './targets';

let midi: MidiInput | null = null;

export function getMidi(): MidiInput {
  if (!midi) {
    midi = new MidiInput();
    // Engine reads the live slots every frame.
    getEngine().setMidiSource(() => midi!.slots);
    void midi.init();
  }
  return midi;
}

/** Stage-3 lane hook: called on every slot change with the 16 normalized values. */
export function onMidiSlots(cb: (slots: Readonly<Float32Array>) => void): () => void {
  return getMidi().onMidiSlots(cb);
}

/**
 * Drive the registry's params from the MIDI slots (slot -> param id, `targets`). Only slots that
 * change after this call move their param. Returns unsubscribe.
 */
export function bindMidiToParams(
  registry: ParamRegistry,
  targets: ControlTargets = DEFAULT_MIDI_TARGETS,
): () => void {
  const m = getMidi();
  const bindings = new ControlBindings(registry, targets, m.slots);
  for (const e of bindings.check()) console.warn(`[midi] ${e}`);
  return m.onMidiSlots((slots) => bindings.apply(slots));
}
