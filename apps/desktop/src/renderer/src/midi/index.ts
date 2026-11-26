// App-wide MidiInput singleton (outside React, like the Engine singleton).
import { getEngine } from '../engine';
import { MidiInput } from './midi-input';

export { MidiInput } from './midi-input';
export type { MidiState, MidiDevice } from './midi-input';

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
