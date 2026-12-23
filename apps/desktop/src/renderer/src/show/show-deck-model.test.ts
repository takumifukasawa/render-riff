import { describe, expect, it } from 'vitest';
import type { MidiStateEvent } from '../host/protocol';
import { MIDI_SLOTS, defaultNanoKontrol2Mapping } from '../midi/mapping';
import { DEFAULT_MIDI_TARGETS } from '../midi/targets';
import type { TimelineDirectorState, TimelineStateEvent } from '../host/protocol';
import {
  BANK_SIZE,
  DECK_BANKS,
  ELAPSED_PLACEHOLDER,
  RESERVED_DECK_ITEMS,
  elapsedReadout,
  faderBank,
  formatElapsed,
  mainDirectorView,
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

  it("VM1: a slot's own target is named by its entity; a default keeps its label", () => {
    const names = new Map([
      ['e-dust', 'Dust'],
      ['pointcloud', 'Point Cloud'],
    ]);
    const targets = ['vfx.pointcloud.throttle', 'vfx.e-dust.throttle', 'vfx.e-dust.out.opacity'];
    expect(faderBank('A', state(), targets, names).slice(0, 4)).toMatchObject([
      { label: 'pointcloud Throttle' },
      { label: 'Dust Throttle', param: 'vfx.e-dust.throttle' },
      { label: 'Dust out.opacity' },
      { label: 'unbound', param: null },
    ]);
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

describe('show deck reserved places', () => {
  it('reserved: set list + Go, BPM / Tap, audio level, each labelled (Elapsed is live, 0037 §7)', () => {
    expect(RESERVED_DECK_ITEMS.map((r) => r.id)).toEqual(['setlist', 'bpm', 'audio']);
    for (const r of RESERVED_DECK_ITEMS) {
      expect(r.label.length).toBeGreaterThan(0);
      expect(r.title).toMatch(/later|not built/i);
    }
    expect(RESERVED_DECK_ITEMS[0]!.title).toMatch(/Option\+1\.\.9/);
  });
});

const RES = 24000;
const director = (over: Partial<TimelineDirectorState> = {}): TimelineDirectorState => ({
  entity: 'e1',
  component: 'director',
  timeline: 'show',
  tick: 0,
  playing: false,
  wrap: 'loop',
  duration: 120 * RES,
  tickResolution: RES,
  ...over,
});
const event = (directors: TimelineDirectorState[], at = 1000): TimelineStateEvent => ({
  previewing: false,
  playing: directors.some((d) => d.playing),
  seq: 1,
  at,
  directors,
});

describe('show deck Elapsed (0037 §7, U8: the main director time, bar.beat with a tempo)', () => {
  it('mm:ss.ff: minutes, seconds and hundredths, floored; never negative; fits 12:34.56', () => {
    expect(formatElapsed(0)).toBe('00:00.00');
    expect(formatElapsed(754.569)).toBe('12:34.56');
    expect(formatElapsed(59.999)).toBe('00:59.99');
    expect(formatElapsed(60)).toBe('01:00.00');
    expect(formatElapsed(6000.5)).toBe('100:00.50');
    expect(formatElapsed(-3)).toBe('00:00.00');
    expect(formatElapsed(Number.NaN)).toBe('00:00.00');
    // a float just below a hundredth boundary still shows the boundary it is meant to be
    expect(formatElapsed(1.13)).toBe('00:01.13');
  });

  it('the main director is directors[0]; no event / no director / unknown timeline: placeholder', () => {
    expect(mainDirectorView(null)).toBeNull();
    expect(mainDirectorView(event([]))).toBeNull();
    const two = event([director({ entity: 'a' }), director({ entity: 'b' })]);
    expect(mainDirectorView(two)!.director.entity).toBe('a');
    expect(elapsedReadout(null, undefined, 0)).toMatchObject({
      text: ELAPSED_PLACEHOLDER,
      clock: 'none',
    });
    expect(ELAPSED_PLACEHOLDER).toBe('--:--.--');
    const unknown = mainDirectorView(event([director({ tickResolution: 0, duration: 0 })]));
    expect(elapsedReadout(unknown, undefined, 0).text).toBe(ELAPSED_PLACEHOLDER);
    const unbound = mainDirectorView(event([director({ timeline: '' })]));
    expect(elapsedReadout(unbound, undefined, 0).text).toBe(ELAPSED_PLACEHOLDER);
    const never = mainDirectorView(event([director({ evalAt: 0 })]));
    expect(elapsedReadout(never, undefined, 0).text).toBe(ELAPSED_PLACEHOLDER);
  });

  it('paused: the director tick; playing: interpolated from the evaluation time (evalAt)', () => {
    const paused = mainDirectorView(event([director({ tick: 90.5 * RES })]));
    expect(elapsedReadout(paused, undefined, 5000).text).toBe('01:30.50');
    const playing = mainDirectorView(
      event([director({ tick: 10 * RES, playing: true, evalAt: 2000 })], 1500),
    );
    expect(elapsedReadout(playing, undefined, 3250).text).toBe('00:11.25');
    // during the audio hold evalAt lies ahead: the time waits (does not run back)
    expect(elapsedReadout(playing, undefined, 1800).text).toBe('00:10.00');
  });

  it('with a tempo: `mm:ss.ff · bar.beat` (fits 12:34.56 · 123.4)', () => {
    const tempo = { bpm: 120, beatsPerBar: 4 };
    // 120 BPM: a beat is 0.5 s, a bar 2 s; 3.6 s = bar 2 beat 4
    const v = mainDirectorView(event([director({ tick: 3.6 * RES })]));
    expect(elapsedReadout(v, tempo, 0).text).toBe('00:03.60 · 2.4');
    const long = mainDirectorView(event([director({ tick: 754.56 * RES, duration: 900 * RES })]));
    const text = elapsedReadout(long, { bpm: 39.15 }, 0).text;
    expect(text).toMatch(/^12:34\.56 · \d+\.\d$/);
    expect(text.length).toBeLessThanOrEqual('12:34.56 · 123.4'.length);
  });

  it('the clock dot: audio / accumulated / fallback (warning) with the reason in the tooltip', () => {
    const audio = mainDirectorView(
      event([director({ clock: 'audio', audio: { state: 'ready' } })]),
    );
    expect(elapsedReadout(audio, undefined, 0)).toMatchObject({ clock: 'audio' });
    expect(elapsedReadout(audio, undefined, 0).title).toMatch(/audio/i);
    const silent = mainDirectorView(
      event([director({ clock: 'audio', audio: { state: 'silent', reason: 'background mode' } })]),
    );
    expect(elapsedReadout(silent, undefined, 0)).toMatchObject({ clock: 'audio' });
    expect(elapsedReadout(silent, undefined, 0).title).toMatch(/background mode/);
    const acc = mainDirectorView(event([director({ clock: 'accumulated' })]));
    expect(elapsedReadout(acc, undefined, 0)).toMatchObject({ clock: 'accumulated' });
    // an output from before slice C (no clock field) counts as accumulated
    expect(elapsedReadout(mainDirectorView(event([director()])), undefined, 0).clock).toBe(
      'accumulated',
    );
    const fb = mainDirectorView(
      event([
        director({
          clock: 'accumulated',
          audio: { state: 'fallback', reason: 'file missing: audio/a.wav' },
        }),
      ]),
    );
    expect(elapsedReadout(fb, undefined, 0)).toMatchObject({ clock: 'fallback' });
    expect(elapsedReadout(fb, undefined, 0).title).toMatch(/file missing: audio\/a\.wav/);
  });
});
