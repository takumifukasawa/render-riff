// App-wide MidiInput singleton (outside React, like the Engine singleton). The slots go to the
// engine side as `midi.slots` messages (T403): the Engine's `midi[16]` uniform, the lanes / field
// and the slot -> param bindings read the engine side's mirror (host/engine-service.ts).
import { ControlBindings, type ControlTargets, type ParamRegistry } from '@render-riff/params';
import { getEngineClient } from '../host/engine-client';
import { MidiInput } from './midi-input';
import { DEFAULT_MIDI_TARGETS } from './targets';

export { MidiInput } from './midi-input';
export type { MidiState, MidiDevice } from './midi-input';
export { DEFAULT_MIDI_TARGETS } from './targets';

let midi: MidiInput | null = null;

export function getMidi(): MidiInput {
  if (!midi) {
    midi = new MidiInput();
    const m = midi;
    const post = () => getEngineClient().send({ type: 'midi.slots', slots: Array.from(m.slots) });
    m.onMidiSlots(post);
    post();
    void m.init();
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
  const bindings = new ControlBindings(registry, targets, m.slots);
  for (const e of bindings.check()) console.warn(`[midi] ${e}`);
  return m.onMidiSlots((slots) => bindings.apply(slots));
}
