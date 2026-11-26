import { describe, expect, it, vi } from 'vitest';
import { MidiInput, STORAGE_KEY, type MidiStorage } from './midi-input';
import { defaultNanoKontrol2Mapping } from './mapping';

class FakeInput {
  onmidimessage: ((e: { data: Uint8Array }) => void) | null = null;
  constructor(
    public id: string,
    public name: string,
    public state: 'connected' | 'disconnected' = 'connected',
  ) {}
  send(...data: number[]) {
    this.onmidimessage?.({ data: new Uint8Array(data) });
  }
}

class FakeAccess {
  inputs = new Map<string, FakeInput>();
  onstatechange: (() => void) | null = null;
  plug(i: FakeInput) {
    this.inputs.set(i.id, i);
    this.onstatechange?.();
  }
  unplug(id: string) {
    this.inputs.get(id)!.state = 'disconnected';
    this.onstatechange?.();
  }
}

function memStorage(): MidiStorage & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return { data, getItem: (k) => data.get(k) ?? null, setItem: (k, v) => void data.set(k, v) };
}

async function setup(storage: MidiStorage | null = memStorage()) {
  const access = new FakeAccess();
  const midi = new MidiInput({
    requestAccess: async () => access as unknown as MIDIAccess,
    storage,
  });
  await midi.init();
  return { access, midi, storage };
}

describe('MidiInput', () => {
  it('maps default nanoKONTROL2 CCs to normalized slots', async () => {
    const { access, midi } = await setup();
    const k = new FakeInput('a', 'nanoKONTROL2');
    access.plug(k);
    k.send(0xb0, 16, 127); // knob 1 -> slot 0
    k.send(0xb0, 3, 64); // fader 4 -> slot 11
    expect(midi.slots[0]).toBe(1);
    expect(midi.slots[11]).toBeCloseTo(64 / 127);
    k.send(0xb1, 16, 0); // other channel: ignored
    k.send(0x90, 16, 0); // note on: ignored
    expect(midi.slots[0]).toBe(1);
  });

  it('notifies onMidiSlots subscribers until unsubscribed', async () => {
    const { access, midi } = await setup();
    const k = new FakeInput('a', 'x');
    access.plug(k);
    const cb = vi.fn();
    const off = midi.onMidiSlots(cb);
    k.send(0xb0, 17, 127);
    expect(cb).toHaveBeenCalledTimes(1);
    expect(cb.mock.calls[0]![0][1]).toBe(1);
    off();
    k.send(0xb0, 17, 0);
    expect(cb).toHaveBeenCalledTimes(1);
  });

  it('learn binds the next CC to the chosen slot, steals duplicates, and persists', async () => {
    const { access, midi, storage } = await setup();
    const k = new FakeInput('a', 'x');
    access.plug(k);
    midi.startLearn(5);
    expect(midi.getState().learning).toBe(5);
    k.send(0xb2, 40, 127);
    expect(midi.getState().learning).toBeNull();
    expect(midi.getState().mapping[5]).toEqual({ channel: 2, cc: 40 });
    expect(midi.slots[5]).toBe(1);
    k.send(0xb2, 40, 0);
    expect(midi.slots[5]).toBe(0);
    // rebinding an existing CC moves it
    midi.startLearn(9);
    k.send(0xb2, 40, 127);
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
    first.access.plug(new FakeInput('a', 'x'));
    first.midi.startLearn(0);
    first.access.inputs.get('a')!.send(0xb3, 99, 1);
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
    const k = new FakeInput('a', 'nanoKONTROL2');
    access.plug(k);
    expect(midi.getState().devices).toEqual([{ id: 'a', name: 'nanoKONTROL2' }]);
    k.send(0xb0, 16, 127);
    expect(midi.slots[0]).toBe(1);
    access.unplug('a');
    expect(midi.getState().devices).toEqual([]);
    k.send(0xb0, 16, 0); // handler detached
    expect(midi.slots[0]).toBe(1);
    k.state = 'connected'; // replug
    access.onstatechange?.();
    k.send(0xb0, 16, 0);
    expect(midi.slots[0]).toBe(0);
  });

  it('reports unavailable when access is denied', async () => {
    const midi = new MidiInput({
      requestAccess: () => Promise.reject(new Error('denied')),
      storage: null,
    });
    await midi.init();
    expect(midi.getState().status).toBe('unavailable');
  });
});
