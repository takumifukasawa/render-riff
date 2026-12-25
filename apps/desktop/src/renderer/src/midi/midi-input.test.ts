import { describe, expect, it, vi } from 'vitest';
import {
  STORAGE_KEY,
  type MidiStorage,
  createMidiInput,
  initMidiInput,
  onMidiMessageMidiInput,
  receiveMidiMessage,
  setEnabledMidiInput,
} from './midi-input';
import { defaultNanoKontrol2Mapping } from './mapping';
type FakeInput = {
  onmidimessage: ((e: { data: Uint8Array }) => void) | null;
  id: string;
  name: string;
  state: 'connected' | 'disconnected';
};

function createFakeInput(
  id: string,
  name: string,
  state: 'connected' | 'disconnected' = 'connected',
): FakeInput {
  const self: FakeInput = {
    onmidimessage: null,
    id,
    name,
    state,
  };
  return self;
}

function sendFakeInput(self: FakeInput, ...data: number[]) {
  self.onmidimessage?.({ data: new Uint8Array(data) });
}
type FakeAccess = {
  inputs: Map<string, FakeInput>;
  onstatechange: (() => void) | null;
};

function createFakeAccess(): FakeAccess {
  const self: FakeAccess = {
    inputs: new Map<string, FakeInput>(),
    onstatechange: null,
  };
  return self;
}

function plugFakeAccess(self: FakeAccess, i: FakeInput) {
  self.inputs.set(i.id, i);
  self.onstatechange?.();
}

function unplugFakeAccess(self: FakeAccess, id: string) {
  self.inputs.get(id)!.state = 'disconnected';
  self.onstatechange?.();
}

function memStorage(): MidiStorage & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return { data, getItem: (k) => data.get(k) ?? null, setItem: (k, v) => void data.set(k, v) };
}

async function setup(storage: MidiStorage | null = memStorage()) {
  const access = createFakeAccess();
  const midi = createMidiInput({
    requestAccess: async () => access as unknown as MIDIAccess,
    storage,
  });
  await initMidiInput(midi);
  return { access, midi, storage };
}

describe('MidiInput', () => {
  it('maps default nanoKONTROL2 CCs to normalized slots', async () => {
    const { access, midi } = await setup();
    const k = createFakeInput('a', 'nanoKONTROL2');
    plugFakeAccess(access, k);
    sendFakeInput(k, 0xb0, 16, 127); // knob 1 -> slot 0
    sendFakeInput(k, 0xb0, 3, 64); // fader 4 -> slot 11
    expect(midi.slots[0]).toBe(1);
    expect(midi.slots[11]).toBeCloseTo(64 / 127);
    sendFakeInput(k, 0xb1, 16, 0); // other channel: ignored
    sendFakeInput(k, 0x90, 16, 0); // note on: ignored
    expect(midi.slots[0]).toBe(1);
  });

  it('notifies onMidiSlots subscribers until unsubscribed', async () => {
    const { access, midi } = await setup();
    const k = createFakeInput('a', 'x');
    plugFakeAccess(access, k);
    const cb = vi.fn();
    const off = midi.onMidiSlots(cb);
    sendFakeInput(k, 0xb0, 17, 127);
    expect(cb).toHaveBeenCalledTimes(1);
    expect(cb.mock.calls[0]![0][1]).toBe(1);
    off();
    sendFakeInput(k, 0xb0, 17, 0);
    expect(cb).toHaveBeenCalledTimes(1);
  });

  it('learn binds the next CC to the chosen slot, steals duplicates, and persists', async () => {
    const { access, midi, storage } = await setup();
    const k = createFakeInput('a', 'x');
    plugFakeAccess(access, k);
    midi.startLearn(5);
    expect(midi.getState().learning).toBe(5);
    sendFakeInput(k, 0xb2, 40, 127);
    expect(midi.getState().learning).toBeNull();
    expect(midi.getState().mapping[5]).toEqual({ channel: 2, cc: 40 });
    expect(midi.slots[5]).toBe(1);
    sendFakeInput(k, 0xb2, 40, 0);
    expect(midi.slots[5]).toBe(0);
    // rebinding an existing CC moves it
    midi.startLearn(9);
    sendFakeInput(k, 0xb2, 40, 127);
    expect(midi.getState().mapping[5]).toBeNull();
    expect(midi.getState().mapping[9]).toEqual({ channel: 2, cc: 40 });
    expect(
      JSON.parse((storage as ReturnType<typeof memStorage>).data.get(STORAGE_KEY)!),
    ).toMatchObject({
      version: 1,
    });
  });

  it('restores a persisted mapping, falls back to default on garbage, and resets', async () => {
    const s = memStorage();
    const first = await setup(s);
    plugFakeAccess(first.access, createFakeInput('a', 'x'));
    first.midi.startLearn(0);
    sendFakeInput(first.access.inputs.get('a')!, 0xb3, 99, 1);
    const second = await setup(s);
    expect(second.midi.getState().mapping[0]).toEqual({ channel: 3, cc: 99 });
    second.midi.resetMapping();
    expect(second.midi.getState().mapping).toEqual(defaultNanoKontrol2Mapping());

    const bad = memStorage();
    bad.setItem(STORAGE_KEY, '{nope');
    expect((await setup(bad)).midi.getState().mapping).toEqual(defaultNanoKontrol2Mapping());
  });

  it('handles hot-plug: device list, late attach, disconnect stops input', async () => {
    const { access, midi } = await setup();
    expect(midi.getState().devices).toEqual([]);
    const k = createFakeInput('a', 'nanoKONTROL2');
    plugFakeAccess(access, k);
    expect(midi.getState().devices).toEqual([{ id: 'a', name: 'nanoKONTROL2' }]);
    sendFakeInput(k, 0xb0, 16, 127);
    expect(midi.slots[0]).toBe(1);
    unplugFakeAccess(access, 'a');
    expect(midi.getState().devices).toEqual([]);
    sendFakeInput(k, 0xb0, 16, 0); // handler detached
    expect(midi.slots[0]).toBe(1);
    k.state = 'connected'; // replug
    access.onstatechange?.();
    sendFakeInput(k, 0xb0, 16, 0);
    expect(midi.slots[0]).toBe(0);
  });

  it('SC02: passes every raw message (notes too) to message listeners until unsubscribed', async () => {
    const { access, midi } = await setup();
    const k = createFakeInput('a', 'x');
    plugFakeAccess(access, k);
    const got: number[][] = [];
    const off = onMidiMessageMidiInput(midi, (d) => got.push(Array.from(d)));
    sendFakeInput(k, 0x90, 60, 100);
    sendFakeInput(k, 0xb0, 16, 127);
    expect(got).toEqual([
      [0x90, 60, 100],
      [0xb0, 16, 127],
    ]);
    expect(midi.slots[0]).toBe(1); // the slots still follow the CC
    off();
    sendFakeInput(k, 0x80, 60, 0);
    expect(got).toHaveLength(2);
  });

  it('SC02: receiveMidiMessage feeds a virtual device like a real one (slots, learn, listeners)', async () => {
    const { midi } = await setup();
    const got: number[][] = [];
    onMidiMessageMidiInput(midi, (d) => got.push(Array.from(d)));
    receiveMidiMessage(midi, [0xb0, 17, 127]);
    expect(midi.slots[1]).toBe(1);
    midi.startLearn(4);
    receiveMidiMessage(midi, [0xb5, 70, 127]);
    expect(midi.getState().mapping[4]).toEqual({ channel: 5, cc: 70 });
    expect(got).toEqual([
      [0xb0, 17, 127],
      [0xb5, 70, 127],
    ]);
  });

  it('SC03: receive (the editor keymap device) is receiveMidiMessage', async () => {
    const { midi } = await setup();
    const got: number[][] = [];
    onMidiMessageMidiInput(midi, (d) => got.push(Array.from(d)));
    midi.receive([0xb0, 16, 127]);
    midi.receive([0x90, 60, 100]);
    expect(midi.slots[0]).toBe(1);
    expect(got).toEqual([
      [0xb0, 16, 127],
      [0x90, 60, 100],
    ]);
  });

  it('reports unavailable when access is denied', async () => {
    const midi = createMidiInput({
      requestAccess: () => Promise.reject(new Error('denied')),
      storage: null,
    });
    await initMidiInput(midi);
    expect(midi.getState().status).toBe('unavailable');
  });
});

describe('MidiInput off with its module (decision 0042 §4)', () => {
  it('closes the devices, zeroes the slots and drops messages; on opens them again', async () => {
    const { access, midi } = await setup();
    const k = createFakeInput('a', 'nanoKONTROL2');
    plugFakeAccess(access, k);
    sendFakeInput(k, 0xb0, 16, 127);
    expect(midi.slots[0]).toBeCloseTo(1);

    const moved = vi.fn();
    const reset = vi.fn();
    midi.onMidiSlots(moved);
    midi.onSlotsReset(reset);
    setEnabledMidiInput(midi, false);
    expect(moved).not.toHaveBeenCalled(); // CF1: no knob moved
    expect(reset).toHaveBeenCalledTimes(1);
    expect(midi.getState()).toMatchObject({ status: 'disabled', devices: [] });
    expect(midi.slots[0]).toBe(0);
    expect(k.onmidimessage).toBeNull();
    receiveMidiMessage(midi, [0xb0, 16, 127]);
    expect(midi.slots[0]).toBe(0);

    setEnabledMidiInput(midi, true);
    await midi.initPromise;
    expect(midi.getState().status).toBe('ready');
    sendFakeInput(k, 0xb0, 16, 127);
    expect(midi.slots[0]).toBeCloseTo(1);
  });
});
