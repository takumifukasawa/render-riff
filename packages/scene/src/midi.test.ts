/**
 * SC02 (decision 0022 D): `render-riff/midi` with a fake MIDI source (raw messages pushed into a
 * feed): CC values, note on / off within and across frames, several events in one frame, and the
 * runner's frame order (every stage of a frame reads the same batch).
 */
import { describe, expect, it } from 'vitest';
import {
  CORE_MODULE,
  coreModule,
  createMidiFeed,
  createMidiModule,
  createModuleRegistry,
  createScriptRunner,
  defineComponent,
  defineModule,
  execScriptRunner,
  latchMidiFeed,
  MIDI_MODULE,
  MIDI_PENDING_LIMIT,
  midiModule,
  midiScriptApi,
  moduleRegistry,
  pushMidiMessage,
  registerModules,
  resetMidiFeed,
  setPlayingScriptRunner,
  type MidiFeed,
  type MidiNoteEvent,
  type RunnerFrame,
  type Scene,
} from './index';
import { rot, testEntity } from './test-builders';

const ccMsg = (channel: number, cc: number, v: number) => [0xb0 | (channel - 1), cc, v];
const on = (channel: number, note: number, v: number) => [0x90 | (channel - 1), note, v];
const off = (channel: number, note: number, v = 0) => [0x80 | (channel - 1), note, v];

function fake(): { feed: MidiFeed; send: (...msgs: number[][]) => void } {
  const feed = createMidiFeed();
  return { feed, send: (...msgs) => msgs.forEach((m) => pushMidiMessage(feed, m)) };
}

describe('render-riff/midi: CC values', () => {
  it('reads the value latched at the frame start, normalised and raw, by channel 1..16', () => {
    const { feed, send } = fake();
    const api = midiScriptApi(feed);
    expect(api.cc(1, 16)).toBe(0);
    send(ccMsg(1, 16, 127), ccMsg(16, 0, 64));
    expect(api.cc(1, 16)).toBe(0); // not this frame yet
    latchMidiFeed(feed);
    expect(api.cc(1, 16)).toBe(1);
    expect(api.ccRaw(1, 16)).toBe(127);
    expect(api.cc(16, 0)).toBeCloseTo(64 / 127, 10);
    expect(api.ccRaw(16, 0)).toBe(64);
    expect(api.ccRaw(2, 16)).toBe(0); // another channel
  });

  it('several changes in one frame: the last one; values stay until the next change', () => {
    const { feed, send } = fake();
    const api = midiScriptApi(feed);
    send(ccMsg(1, 7, 10), ccMsg(1, 7, 20), ccMsg(1, 7, 30));
    latchMidiFeed(feed);
    expect(api.ccRaw(1, 7)).toBe(30);
    latchMidiFeed(feed);
    expect(api.ccRaw(1, 7)).toBe(30);
    send(ccMsg(1, 7, 0));
    latchMidiFeed(feed);
    expect(api.ccRaw(1, 7)).toBe(0);
  });

  it('refuses a channel outside 1..16 or a controller outside 0..127', () => {
    const api = midiScriptApi(createMidiFeed());
    expect(() => api.cc(0, 1)).toThrow(/channel must be an integer 1\.\.16 \(got 0\)/);
    expect(() => api.ccRaw(17, 1)).toThrow(/channel/);
    expect(() => api.cc(1, 128)).toThrow(/controller must be an integer 0\.\.127/);
    expect(() => api.cc(1, 1.5)).toThrow(/controller/);
  });

  it('ignores other messages and short ones; masks data bytes to 7 bits', () => {
    const { feed, send } = fake();
    const api = midiScriptApi(feed);
    send([0xe0, 0, 64], [0xb0, 1], [0xc0, 5, 0], [0xb0, 1 | 0x80, 200]);
    latchMidiFeed(feed);
    expect(api.notes()).toEqual([]);
    expect(api.ccRaw(1, 1)).toBe(200 & 0x7f);
  });
});

describe('render-riff/midi: note events of the current frame', () => {
  it('note on / off within one frame, in arrival order, several events', () => {
    const { feed, send } = fake();
    const api = midiScriptApi(feed);
    send(on(1, 62, 100), on(1, 60, 127), on(10, 36, 64), off(1, 60, 32), on(1, 62, 0));
    expect(api.notes()).toEqual([]); // not latched yet
    latchMidiFeed(feed);
    const want: MidiNoteEvent[] = [
      { type: 'on', channel: 1, note: 62, velocity: 100 / 127, velocityRaw: 100 },
      { type: 'on', channel: 1, note: 60, velocity: 1, velocityRaw: 127 },
      { type: 'on', channel: 10, note: 36, velocity: 64 / 127, velocityRaw: 64 },
      { type: 'off', channel: 1, note: 60, velocity: 32 / 127, velocityRaw: 32 },
      { type: 'off', channel: 1, note: 62, velocity: 0, velocityRaw: 0 }, // note on, velocity 0
    ];
    expect(api.notes()).toEqual(want);
    expect(Object.isFrozen(api.notes())).toBe(true);
    expect(Object.isFrozen(api.notes()[0])).toBe(true);
  });

  it('across frames: each frame sees only what came since the previous one', () => {
    const { feed, send } = fake();
    const api = midiScriptApi(feed);
    send(on(1, 60, 100));
    latchMidiFeed(feed);
    expect(api.notes().map((n) => `${n.type}${n.note}`)).toEqual(['on60']);
    latchMidiFeed(feed);
    expect(api.notes()).toEqual([]); // held note: no event this frame
    send(off(1, 60));
    latchMidiFeed(feed);
    expect(api.notes().map((n) => `${n.type}${n.note}`)).toEqual(['off60']);
  });

  it('RC01 (C4): a note-off whose note-on came before the reset is dropped (no stuck note)', () => {
    const { feed, send } = fake();
    const api = midiScriptApi(feed);
    send(on(1, 60, 100)); // held across Play
    resetMidiFeed(feed);
    send(off(1, 60), off(1, 61)); // orphans: no throw, no event
    latchMidiFeed(feed);
    expect(api.notes()).toEqual([]);
    send(on(1, 60, 90), off(1, 60)); // a pair of the new run passes
    latchMidiFeed(feed);
    expect(api.notes().map((n) => `${n.type}${n.note}`)).toEqual(['on60', 'off60']);
  });

  it('reset (Play / Restart) drops the queued notes and takes the CC values as they are', () => {
    const { feed, send } = fake();
    const api = midiScriptApi(feed);
    send(on(1, 60, 100), ccMsg(1, 3, 99));
    resetMidiFeed(feed);
    expect(api.notes()).toEqual([]);
    expect(api.ccRaw(1, 3)).toBe(99);
    latchMidiFeed(feed);
    expect(api.notes()).toEqual([]);
  });

  it('keeps at most MIDI_PENDING_LIMIT queued notes (the oldest go)', () => {
    const { feed, send } = fake();
    for (let i = 0; i < MIDI_PENDING_LIMIT + 3; i++) send(on(1, i % 128, 1 + (i % 127)));
    latchMidiFeed(feed);
    const notes = midiScriptApi(feed).notes();
    expect(notes).toHaveLength(MIDI_PENDING_LIMIT);
    expect(notes[0]!.note).toBe(3);
  });
});

describe('render-riff/midi: module', () => {
  it('is a built-in plugin: registered, on, can be disabled, depends on the core', () => {
    const e = moduleRegistry.modules.get(MIDI_MODULE)!;
    expect(e.module).toBe(midiModule);
    expect(e.alwaysOn).toBe(false);
    expect(e.enabled).toBe(true);
    expect(midiModule.dependencies).toEqual([CORE_MODULE]);
    expect(Object.keys(midiModule.exports).sort()).toEqual(['cc', 'ccRaw', 'notes']);
  });

  it('runner: every stage of a frame reads the batch latched at its start', () => {
    const { feed, send } = fake();
    const midi = createMidiModule(feed);
    const seen: string[] = [];
    const rec = (stage: string) => () => {
      const notes = midi.exports.notes().map((n) => `${n.type}${n.note}`);
      seen.push(`${stage} cc=${midi.exports.ccRaw(1, 1)} notes=${notes.join(',')}`);
    };
    const Reader = defineComponent({
      id: 'midiReader',
      start: rec('start'),
      fixedUpdate: rec('fixed'),
      update: rec('update'),
      lateUpdate: rec('late'),
    });
    const r = createModuleRegistry();
    registerModules(r, [coreModule], { builtin: true, alwaysOn: true });
    registerModules(r, [midi], { builtin: true });
    registerModules(r, [defineModule({ name: 'project', components: [Reader] })]);
    const runner = createScriptRunner({ registry: r });
    const scene: Scene = {
      version: 7,
      entities: [
        testEntity({
          id: 'a',
          name: 'a',
          parent: null,
          transform: { t: [0, 0, 0], r: rot(), s: [1, 1, 1] },
          role: 'empty',
          data: {},
          components: [{ id: 'c1', type: 'midiReader', data: {} }],
        }),
      ],
    };
    const frame = (steps: number): RunnerFrame => ({
      time: 0,
      dt: 1 / 60,
      steps,
      fixedDt: 1 / 120,
    });

    send(on(1, 50, 1), ccMsg(1, 1, 5)); // before Play: the notes are dropped, the CC stays
    resetMidiFeed(feed);
    setPlayingScriptRunner(runner, true);
    send(on(1, 60, 100), ccMsg(1, 1, 10));
    execScriptRunner(runner, scene, frame(2));
    // a message during the frame (after the latch) belongs to the next one
    send(off(1, 60), on(1, 61, 90), ccMsg(1, 1, 20));
    execScriptRunner(runner, scene, frame(1));
    execScriptRunner(runner, scene, frame(0));
    expect(seen).toEqual([
      'start cc=5 notes=',
      'fixed cc=10 notes=on60',
      'fixed cc=10 notes=on60',
      'update cc=10 notes=on60',
      'late cc=10 notes=on60',
      'fixed cc=20 notes=off60,on61',
      'update cc=20 notes=off60,on61',
      'late cc=20 notes=off60,on61',
      'update cc=20 notes=',
      'late cc=20 notes=',
    ]);
  });
});
