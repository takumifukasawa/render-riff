import { describe, expect, it } from 'vitest';
import defaultJson from './keymap.default.json';
import {
  DEFAULT_MIDI_KEYMAP,
  createKeymapDevice,
  keyDownKeymap,
  keyUpKeymap,
  keymapKeyOf,
  summarizeMidiKeymap,
  parseMidiKeymap,
  parseMidiKeymapText,
  releaseAllKeymap,
  type MidiKeymap,
} from './keymap';
import { attachMidiKeymap } from './keymap-attach';
import {
  KEYMAP_PREFS_KEY,
  createKeymapPrefsStore,
  setKeymapPrefs,
  type KeymapPrefsStore,
} from './keymap-prefs';

const map = (keys: MidiKeymap['keys']): MidiKeymap => ({ version: 1, keys });

const memStorage = (init: Record<string, string> = {}) => {
  const m = new Map(Object.entries(init));
  return {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, v),
    map: m,
  };
};

describe('SC03 keymap parse / validation', () => {
  it('the shipped default parses and is the default keymap', () => {
    const r = parseMidiKeymap(defaultJson);
    expect(r.ok).toBe(true);
    expect(DEFAULT_MIDI_KEYMAP.keys['1']).toEqual({
      type: 'cc',
      channel: 1,
      number: 16,
      value: 0,
      mode: 'set',
    });
    expect(DEFAULT_MIDI_KEYMAP.keys['0']).toMatchObject({ type: 'cc', value: 127 });
    expect(DEFAULT_MIDI_KEYMAP.keys['j']).toMatchObject({ type: 'note', number: 60 });
  });

  it('the default leaves the Game view keys free', () => {
    for (const k of ['w', 'a', 's', 'd', 'q', 'e', 'f', 'v', 'c', 'b', 'o', 'g', 'h'])
      expect(DEFAULT_MIDI_KEYMAP.keys[k], k).toBeUndefined();
  });

  it('fills defaults (mode set / momentary, velocity 100) and lower-cases keys', () => {
    const r = parseMidiKeymap({
      version: 1,
      keys: {
        A: { type: 'cc', channel: 2, number: 7, value: 64 },
        x: { type: 'note', channel: 16, number: 60 },
      },
    });
    expect(r).toEqual({
      ok: true,
      keymap: map({
        a: { type: 'cc', channel: 2, number: 7, value: 64, mode: 'set' },
        x: { type: 'note', channel: 16, number: 60, velocity: 100, mode: 'momentary' },
      }),
    });
  });

  it.each([
    ['not an object', 3, /object/],
    ['wrong version', { version: 2, keys: {} }, /version/],
    ['no keys', { version: 1 }, /keys/],
    ['bad type', { version: 1, keys: { a: { type: 'pc', channel: 1, number: 1 } } }, /"a".*type/],
    [
      'channel 0',
      { version: 1, keys: { a: { type: 'cc', channel: 0, number: 1, value: 1 } } },
      /channel/,
    ],
    [
      'channel 17',
      { version: 1, keys: { a: { type: 'note', channel: 17, number: 1 } } },
      /channel/,
    ],
    [
      'number 128',
      { version: 1, keys: { a: { type: 'cc', channel: 1, number: 128, value: 1 } } },
      /number/,
    ],
    [
      'value 200',
      { version: 1, keys: { a: { type: 'cc', channel: 1, number: 1, value: 200 } } },
      /value/,
    ],
    ['no value', { version: 1, keys: { a: { type: 'cc', channel: 1, number: 1 } } }, /value/],
    [
      'velocity 0',
      { version: 1, keys: { a: { type: 'note', channel: 1, number: 1, velocity: 0 } } },
      /velocity/,
    ],
    [
      'note mode set',
      { version: 1, keys: { a: { type: 'note', channel: 1, number: 1, mode: 'set' } } },
      /mode/,
    ],
    [
      'fraction',
      { version: 1, keys: { a: { type: 'cc', channel: 1, number: 1.5, value: 1 } } },
      /number/,
    ],
    ['empty key', { version: 1, keys: { '': { type: 'note', channel: 1, number: 1 } } }, /key/],
  ])('rejects %s with a message', (_name, raw, msg) => {
    const r = parseMidiKeymap(raw);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatch(msg);
  });

  it('text: bad JSON is an error, not a throw', () => {
    const r = parseMidiKeymapText('{nope');
    expect(r.ok).toBe(false);
    expect(parseMidiKeymapText(JSON.stringify(defaultJson)).ok).toBe(true);
  });
});

describe('SC03 key -> message', () => {
  const km = map({
    '1': { type: 'cc', channel: 1, number: 16, value: 0, mode: 'set' },
    '0': { type: 'cc', channel: 1, number: 16, value: 127, mode: 'set' },
    m: { type: 'cc', channel: 3, number: 20, value: 100, mode: 'momentary' },
    t: { type: 'cc', channel: 1, number: 17, value: 127, mode: 'toggle' },
    j: { type: 'note', channel: 1, number: 60, velocity: 100, mode: 'momentary' },
    n: { type: 'note', channel: 10, number: 36, velocity: 127, mode: 'toggle' },
  });

  it('cc set: the value on press, nothing on release', () => {
    const d = createKeymapDevice();
    expect(keyDownKeymap(d, km, '0')).toEqual([[0xb0, 16, 127]]);
    expect(keyUpKeymap(d, km, '0')).toEqual([]);
    expect(keyDownKeymap(d, km, '1')).toEqual([[0xb0, 16, 0]]);
  });

  it('cc momentary: value on press, 0 on release; held key repeats send nothing', () => {
    const d = createKeymapDevice();
    expect(keyDownKeymap(d, km, 'm')).toEqual([[0xb2, 20, 100]]);
    expect(keyDownKeymap(d, km, 'm')).toEqual([]);
    expect(keyUpKeymap(d, km, 'm')).toEqual([[0xb2, 20, 0]]);
  });

  it('cc toggle: value / 0 on alternate presses', () => {
    const d = createKeymapDevice();
    expect(keyDownKeymap(d, km, 't')).toEqual([[0xb0, 17, 127]]);
    expect(keyUpKeymap(d, km, 't')).toEqual([]);
    expect(keyDownKeymap(d, km, 't')).toEqual([[0xb0, 17, 0]]);
  });

  it('note momentary: on while held, off on release', () => {
    const d = createKeymapDevice();
    expect(keyDownKeymap(d, km, 'j')).toEqual([[0x90, 60, 100]]);
    expect(keyUpKeymap(d, km, 'j')).toEqual([[0x80, 60, 0]]);
  });

  it('note toggle: on, then off on the next press', () => {
    const d = createKeymapDevice();
    expect(keyDownKeymap(d, km, 'n')).toEqual([[0x99, 36, 127]]);
    keyUpKeymap(d, km, 'n');
    expect(keyDownKeymap(d, km, 'n')).toEqual([[0x89, 36, 0]]);
  });

  it('an unmapped key sends nothing', () => {
    const d = createKeymapDevice();
    expect(keyDownKeymap(d, km, 'w')).toEqual([]);
    expect(keyUpKeymap(d, km, 'w')).toEqual([]);
  });

  it('release all: held momentaries and toggled notes go off, state cleared', () => {
    const d = createKeymapDevice();
    keyDownKeymap(d, km, 'j');
    keyDownKeymap(d, km, 'm');
    keyDownKeymap(d, km, 'n');
    keyDownKeymap(d, km, 't');
    expect(releaseAllKeymap(d, km)).toEqual([
      [0x80, 60, 0],
      [0xb2, 20, 0],
      [0x89, 36, 0],
    ]);
    expect(releaseAllKeymap(d, km)).toEqual([]);
    expect(keyDownKeymap(d, km, 't')).toEqual([[0xb0, 17, 127]]);
  });
});

describe('SC03 which key events reach the device', () => {
  const ev = (o: Partial<Parameters<typeof keymapKeyOf>[0]> = {}) => ({
    key: '1',
    metaKey: false,
    ctrlKey: false,
    altKey: false,
    target: { tagName: 'DIV' },
    ...o,
  });

  it('off: no key reaches the device', () => {
    expect(keymapKeyOf(ev(), false)).toBeNull();
    expect(keymapKeyOf(ev(), true)).toBe('1');
  });

  it('typing in an input / textarea / select / code field is ignored', () => {
    for (const tagName of ['INPUT', 'TEXTAREA', 'SELECT'])
      expect(keymapKeyOf(ev({ target: { tagName } }), true), tagName).toBeNull();
    expect(
      keymapKeyOf(ev({ target: { tagName: 'DIV', isContentEditable: true } }), true),
    ).toBeNull();
  });

  it('modified chords (app shortcuts) are ignored; the key is lower-cased', () => {
    expect(keymapKeyOf(ev({ metaKey: true }), true)).toBeNull();
    expect(keymapKeyOf(ev({ ctrlKey: true }), true)).toBeNull();
    expect(keymapKeyOf(ev({ altKey: true }), true)).toBeNull();
    expect(keymapKeyOf(ev({ key: 'J' }), true)).toBe('j');
  });
});

describe('SC03 prefs (off by default, persisted)', () => {
  it('defaults to off with the shipped keymap', () => {
    const s = createKeymapPrefsStore(memStorage());
    expect(s.state.enabled).toBe(false);
    expect(s.state.keymap).toBeNull();
  });

  it('persists on / off and a custom keymap; a bad stored value falls back', () => {
    const st = memStorage();
    const s = createKeymapPrefsStore(st);
    setKeymapPrefs(s, {
      enabled: true,
      keymap: map({ z: { type: 'note', channel: 1, number: 1, velocity: 1, mode: 'momentary' } }),
    });
    const again = createKeymapPrefsStore(st);
    expect(again.state.enabled).toBe(true);
    expect(again.state.keymap?.keys['z']).toMatchObject({ number: 1 });
    expect(createKeymapPrefsStore(memStorage({ [KEYMAP_PREFS_KEY]: '{bad' })).state).toMatchObject({
      enabled: false,
      keymap: null,
    });
    const badMap = JSON.stringify({ version: 1, enabled: true, keymap: { version: 9 } });
    expect(createKeymapPrefsStore(memStorage({ [KEYMAP_PREFS_KEY]: badMap })).state).toMatchObject({
      enabled: true,
      keymap: null,
    });
  });
});

describe('SC03 attach (Game view element)', () => {
  const key = (type: string, k: string, o: Record<string, unknown> = {}) =>
    Object.assign(new Event(type, { cancelable: true }), {
      key: k,
      repeat: false,
      metaKey: false,
      ctrlKey: false,
      altKey: false,
      ...o,
    });
  const setup = (enabled: boolean) => {
    const el = Object.assign(new EventTarget(), { tagName: 'DIV' });
    const store: KeymapPrefsStore = createKeymapPrefsStore(memStorage());
    if (enabled) setKeymapPrefs(store, { enabled: true });
    const sent: number[][] = [];
    const detach = attachMidiKeymap(el, store, (d) => sent.push([...d]));
    return { el, store, sent, detach };
  };

  it('off (the default): keys never reach the device', () => {
    const { el, sent } = setup(false);
    el.dispatchEvent(key('keydown', '0'));
    el.dispatchEvent(key('keyup', '0'));
    expect(sent).toEqual([]);
  });

  it('on: mapped keys send messages and are consumed; others pass', () => {
    const { el, sent } = setup(true);
    const down = key('keydown', '0');
    el.dispatchEvent(down);
    expect(sent).toEqual([[0xb0, 16, 127]]);
    expect(down.defaultPrevented).toBe(true);
    const w = key('keydown', 'w');
    el.dispatchEvent(w);
    expect(w.defaultPrevented).toBe(false);
    expect(sent).toHaveLength(1);
  });

  it('auto-repeat of a held key sends nothing more', () => {
    const { el, sent } = setup(true);
    el.dispatchEvent(key('keydown', 'j'));
    el.dispatchEvent(key('keydown', 'j', { repeat: true }));
    expect(sent).toEqual([[0x90, 60, 100]]);
  });

  it('turning it off or losing focus releases held keys; detach stops listening', () => {
    const { el, store, sent, detach } = setup(true);
    el.dispatchEvent(key('keydown', 'j'));
    el.dispatchEvent(new Event('focusout'));
    expect(sent).toEqual([
      [0x90, 60, 100],
      [0x80, 60, 0],
    ]);
    el.dispatchEvent(key('keydown', 'j'));
    setKeymapPrefs(store, { enabled: false });
    expect(sent.at(-1)).toEqual([0x80, 60, 0]);
    el.dispatchEvent(key('keydown', 'j'));
    expect(sent).toHaveLength(4);
    setKeymapPrefs(store, { enabled: true });
    detach();
    el.dispatchEvent(key('keydown', '0'));
    expect(sent).toHaveLength(4);
  });

  it('a custom keymap replaces the default', () => {
    const { el, store, sent } = setup(true);
    setKeymapPrefs(store, {
      keymap: map({
        '0': { type: 'note', channel: 2, number: 50, velocity: 90, mode: 'momentary' },
      }),
    });
    el.dispatchEvent(key('keydown', '0'));
    expect(sent).toEqual([[0x91, 50, 90]]);
  });

  it('RC02 C-AZ-5: a "__proto__" / "constructor" key is an own key, not the prototype', () => {
    const r = parseMidiKeymapText(
      '{"version":1,"keys":{"__proto__":{"type":"note","channel":1,"number":60},"a":{"type":"note","channel":1,"number":61}}}',
    );
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(Object.keys(r.keymap.keys).sort()).toEqual(['__proto__', 'a']);
    expect(Object.getPrototypeOf(r.keymap.keys)).toBeNull();
    expect(r.keymap.keys['constructor']).toBeUndefined();
  });

  it('RC02 CC5: key events during IME composition do not reach the device', () => {
    const e = { key: 'j', metaKey: false, ctrlKey: false, altKey: false, target: null };
    expect(keymapKeyOf(e, true)).toBe('j');
    expect(keymapKeyOf({ ...e, isComposing: true }, true)).toBeNull();
    expect(keymapKeyOf({ ...e, keyCode: 229 }, true)).toBeNull();
  });

  it('RC02 CC5: the summary follows the keymap', () => {
    const r = parseMidiKeymapText(
      '{"version":1,"keys":{"x":{"type":"cc","channel":2,"number":7,"value":9},"Y":{"type":"note","channel":1,"number":60}}}',
    );
    expect(r.ok && summarizeMidiKeymap(r.keymap)).toBe('x cc2:7=9, y note1:60');
  });
});
