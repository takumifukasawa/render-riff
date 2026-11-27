// Output-window MidiInput singleton (T411: Web MIDI is read where the frame loop runs, so a busy
// or reloading editor never delays a knob). The engine service mirrors its slots into the
// Engine's `midi[16]` uniform, the lanes / field and the slot -> param bindings, and sends its
// state to the editor's MIDI panel as `midi.state` (host/engine-service.ts).
import { type MidiInput, createMidiInput, initMidiInput } from './midi-input';

export { createMidiInput, type MidiInput } from './midi-input';
export type { MidiState, MidiDevice } from './midi-input';

let midi: MidiInput | null = null;

export function getMidi(): MidiInput {
  if (!midi) {
    midi = createMidiInput();
    void initMidiInput(midi);
  }
  return midi;
}
