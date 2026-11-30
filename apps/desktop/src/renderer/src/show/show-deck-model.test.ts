import { describe, expect, it } from 'vitest';
import type { MidiStateEvent } from '../host/protocol';
import { MIDI_SLOTS, defaultNanoKontrol2Mapping } from '../midi/mapping';
import { DEFAULT_MIDI_TARGETS } from '../midi/targets';
import { PRESETS } from '../look/presets';
import {
  BANK_SIZE,
  DECK_BANKS,
  RESERVED_DECK_ITEMS,
  deckLooks,
  faderBank,
  faderValueText,
  midiParamLabel,
} from './show-deck-model';

const state = (over: Partial<MidiStateEvent> = {}): MidiStateEvent => ({
  status: 'ready',
  devices: [],
  mapping: defaultNanoKontrol2Mapping(),
  learning: null,
  slots: Array.from({ length: MIDI_SLOTS }, () => 0),
  ...over,
});

describe('show deck faders (U06, decision 0013: generated from the params MIDI bindings)', () => {
  it('two banks of 8 cover the 16 slots: A = slots 1-8, B = 9-16', () => {
    expect(BANK_SIZE * DECK_BANKS.length).toBe(MIDI_SLOTS);
    expect(faderBank('A', state()).map((f) => f.slot)).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
    expect(faderBank('B', state()).map((f) => f.slotLabel)).toEqual(
      ['9', '10', '11', '12', '13', '14', '15', '16'].map((n) => `Slot ${n}`),
    );
  });

  it('each fader names its bound param (declared label + id), its value and its CC', () => {
    const slots = Array.from({ length: MIDI_SLOTS }, () => 0);
    slots[1] = 0.5;
    const [a0, a1] = faderBank('A', state({ slots }));
    expect(a0).toMatchObject({
      param: 'vfx.pointcloud.throttle',
      label: 'pointcloud Throttle',
      value: 0,
      valueText: '0%',
      cc: 'ch1 cc16',
      learning: false,
    });
    expect(a1).toMatchObject({
      param: 'background.frontFill',
      label: 'person opacity',
      value: 0.5,
      valueText: '50%',
    });
    const b = faderBank('B', state());
    expect(b[0]).toMatchObject({ param: 'camera.cropOffset', label: 'crop offset', cc: 'ch1 cc0' });
    expect(b[3]).toMatchObject({ param: 'panic.mode', label: 'panic' });
    expect(b[4]).toMatchObject({ param: null, label: 'unbound' });
  });

  it('U08: the panic fader says the mode by its UI name (Off / Safe / Blackout), in thirds', () => {
    const slot = DEFAULT_MIDI_TARGETS.indexOf('panic.mode');
    const at = (v: number) => {
      const slots = Array.from({ length: MIDI_SLOTS }, () => 0);
      slots[slot] = v;
      return faderBank('B', state({ slots })).find((f) => f.slot === slot)!.valueText;
    };
    expect([at(0), at(0.5), at(1)]).toEqual(['Off', 'Safe', 'Blackout']);
    expect(faderValueText('panic.mode', 0.4)).toBe('Safe');
    expect(faderValueText('background.frontFill', 0.25)).toBe('25%');
    expect(faderValueText(null, 0.25)).toBe('25%');
  });

  it('every default target has a declared label (no raw id fallback)', () => {
    for (const id of DEFAULT_MIDI_TARGETS) if (id) expect(midiParamLabel(id), id).not.toBe(id);
    expect(midiParamLabel('no.such.param')).toBe('no.such.param');
  });

  it('without MIDI state: no CC, value 0; a learning slot and an unbound CC show it', () => {
    expect(faderBank('A', null)[0]).toMatchObject({ value: 0, cc: 'no CC', learning: false });
    const mapping = defaultNanoKontrol2Mapping().map((m, i) => (i === 2 ? null : m));
    const f = faderBank('A', state({ learning: 2, mapping }))[2]!;
    expect(f).toMatchObject({ learning: true, cc: 'no CC' });
  });

  it('a value outside 0..1 is clamped for the bar', () => {
    const slots = Array.from({ length: MIDI_SLOTS }, () => 2);
    expect(faderBank('A', state({ slots }))[0]!.value).toBe(1);
  });
});

describe('show deck editor looks and reserved places', () => {
  it('one button per editor look, Cmd/Ctrl+1..9 by position (command look.preset)', () => {
    const looks = deckLooks();
    expect(looks.map((l) => l.id)).toEqual([...PRESETS.map((p) => p.id), 'project']);
    expect(looks.at(-1)).toMatchObject({ index: -1, key: null }); // the project's own look
    expect(looks[1]).toMatchObject({ index: 1, key: 'Cmd/Ctrl+2' });
  });

  it('reserved: set list + Go, BPM / Tap, audio level, elapsed time, each labelled', () => {
    expect(RESERVED_DECK_ITEMS.map((r) => r.id)).toEqual(['setlist', 'bpm', 'audio', 'elapsed']);
    for (const r of RESERVED_DECK_ITEMS) {
      expect(r.label.length).toBeGreaterThan(0);
      expect(r.title).toMatch(/later|not built/i);
    }
    expect(RESERVED_DECK_ITEMS[0]!.title).toMatch(/Option\+1\.\.9/);
  });
});
