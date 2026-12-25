/**
 * SC03 (decision 0022 D): the MIDI debug keymap, a virtual MIDI device fed from the keyboard while
 * the editor's Game view has focus, so MIDI-driven work (slots / learn / param bindings /
 * `render-riff/midi` scripts, the e2e) needs no hardware. Its messages go to the output window's
 * MIDI input through `receiveMidiMessage` (protocol `midi.virtual`), exactly like a real device's.
 *
 * The keymap is JSON (shipped default: keymap.default.json; a custom one is an editor preference,
 * keymap-prefs.ts):
 *
 *   { "version": 1, "keys": { "<KeyboardEvent.key, lower-cased>": entry } }
 *   entry = { "type": "cc", "channel": 1..16, "number": 0..127, "value": 0..127,
 *             "mode": "set" (default: value on press) | "momentary" (value on press, 0 on release)
 *                   | "toggle" (value / 0 on alternate presses) }
 *         | { "type": "note", "channel": 1..16, "number": 0..127, "velocity": 1..127 (default 100),
 *             "mode": "momentary" (default: on while held) | "toggle" (on / off on alternate presses) }
 *
 * Off by default (the MIDI section's toggle); while off, and while typing in a text field / the
 * code editor, no key reaches the device. Modified chords (Cmd / Ctrl / Alt) stay app shortcuts.
 * Plain data + functions; the DOM part is keymap-attach.ts.
 */
import defaultJson from './keymap.default.json';
import { isImeKey } from '../kit/ime-key';

export type MidiKeymapCc = {
  type: 'cc';
  /** 1..16 (as the MIDI panel shows it). */
  channel: number;
  number: number;
  value: number;
  mode: 'set' | 'momentary' | 'toggle';
};

export type MidiKeymapNote = {
  type: 'note';
  channel: number;
  number: number;
  velocity: number;
  mode: 'momentary' | 'toggle';
};

export type MidiKeymapEntry = MidiKeymapCc | MidiKeymapNote;

export type MidiKeymap = { version: 1; keys: Readonly<Record<string, MidiKeymapEntry>> };

export type KeymapParse = { ok: true; keymap: MidiKeymap } | { ok: false; error: string };

export const MIDI_KEYMAP_VERSION = 1;

const isInt = (v: unknown, lo: number, hi: number): v is number =>
  typeof v === 'number' && Number.isInteger(v) && v >= lo && v <= hi;

function parseEntry(key: string, raw: unknown): MidiKeymapEntry | string {
  const at = `key "${key}"`;
  if (!raw || typeof raw !== 'object') return `${at}: not an object`;
  const r = raw as Record<string, unknown>;
  if (r.type !== 'cc' && r.type !== 'note') return `${at}: type must be "cc" or "note"`;
  if (!isInt(r.channel, 1, 16)) return `${at}: channel must be an integer 1..16`;
  if (!isInt(r.number, 0, 127)) return `${at}: number must be an integer 0..127`;
  if (r.type === 'cc') {
    if (!isInt(r.value, 0, 127)) return `${at}: value must be an integer 0..127`;
    const mode = r.mode ?? 'set';
    if (mode !== 'set' && mode !== 'momentary' && mode !== 'toggle')
      return `${at}: mode must be "set", "momentary" or "toggle"`;
    return { type: 'cc', channel: r.channel, number: r.number, value: r.value, mode };
  }
  const velocity = r.velocity ?? 100;
  if (!isInt(velocity, 1, 127)) return `${at}: velocity must be an integer 1..127`;
  const mode = r.mode ?? 'momentary';
  if (mode !== 'momentary' && mode !== 'toggle')
    return `${at}: mode must be "momentary" or "toggle"`;
  return { type: 'note', channel: r.channel, number: r.number, velocity, mode };
}

/** Validates a keymap (parsed JSON); the error names the first bad key and field. */
export function parseMidiKeymap(raw: unknown): KeymapParse {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw))
    return { ok: false, error: 'the keymap must be an object' };
  const r = raw as Record<string, unknown>;
  if (r.version !== MIDI_KEYMAP_VERSION)
    return { ok: false, error: `version must be ${MIDI_KEYMAP_VERSION}` };
  if (!r.keys || typeof r.keys !== 'object' || Array.isArray(r.keys))
    return { ok: false, error: 'keys must be an object (key -> entry)' };
  // null prototype: a "__proto__" key stays an own key, and a lookup never reaches Object.prototype
  const keys: Record<string, MidiKeymapEntry> = Object.create(null);
  for (const [k, v] of Object.entries(r.keys as Record<string, unknown>)) {
    if (k.length === 0) return { ok: false, error: 'a key name is empty' };
    const e = parseEntry(k, v);
    if (typeof e === 'string') return { ok: false, error: e };
    keys[k.toLowerCase()] = e;
  }
  return { ok: true, keymap: { version: MIDI_KEYMAP_VERSION, keys } };
}

export function parseMidiKeymapText(text: string): KeymapParse {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (e) {
    return { ok: false, error: `not JSON: ${(e as Error).message}` };
  }
  return parseMidiKeymap(raw);
}

function loadDefault(): MidiKeymap {
  const r = parseMidiKeymap(defaultJson);
  if (!r.ok) throw new Error(`midi/keymap.default.json: ${r.error}`);
  return r.keymap;
}

/** The shipped keymap (midi/keymap.default.json). */
export const DEFAULT_MIDI_KEYMAP: MidiKeymap = loadDefault();

/** The keymap as JSON text (what the MIDI section's keymap field shows). */
export const serializeMidiKeymap = (k: MidiKeymap): string => JSON.stringify(k);

/**
 * One line of what the keys do ("0 cc1:16=127, j note1:60"), for the toggle's tooltip: derived from
 * the current keymap, so an edited keymap does not leave a stale hint.
 */
export function summarizeMidiKeymap(k: MidiKeymap): string {
  return Object.entries(k.keys)
    .map(([key, e]) =>
      e.type === 'cc'
        ? `${key} cc${e.channel}:${e.number}=${e.value}`
        : `${key} note${e.channel}:${e.number}`,
    )
    .join(', ');
}

// --- the virtual device ---------------------------------------------------------------------

export type KeymapDevice = {
  /** Keys held down (momentary entries), so auto-repeat and a lost keyup are handled. */
  held: Set<string>;
  /** Toggle entries that are on. */
  toggled: Set<string>;
};

export const createKeymapDevice = (): KeymapDevice => ({ held: new Set(), toggled: new Set() });

const cc = (e: MidiKeymapEntry, v: number): number[] => [0xb0 | (e.channel - 1), e.number, v];
const noteOn = (e: MidiKeymapNote): number[] => [0x90 | (e.channel - 1), e.number, e.velocity];
const noteOff = (e: MidiKeymapEntry): number[] => [0x80 | (e.channel - 1), e.number, 0];

/** A key went down: the MIDI messages to send (none for an unmapped or already-held key). */
export function keyDownKeymap(d: KeymapDevice, k: MidiKeymap, key: string): number[][] {
  const e = k.keys[key];
  if (!e) return [];
  if (e.mode === 'toggle') {
    if (d.held.has(key)) return [];
    d.held.add(key);
    const on = !d.toggled.has(key);
    if (on) d.toggled.add(key);
    else d.toggled.delete(key);
    if (e.type === 'cc') return [cc(e, on ? e.value : 0)];
    return [on ? noteOn(e) : noteOff(e)];
  }
  if (e.mode === 'set') return [cc(e, e.value)];
  if (d.held.has(key)) return [];
  d.held.add(key);
  return [e.type === 'cc' ? cc(e, e.value) : noteOn(e)];
}

/** A key went up. */
export function keyUpKeymap(d: KeymapDevice, k: MidiKeymap, key: string): number[][] {
  const e = k.keys[key];
  if (!d.held.delete(key) || !e || e.mode !== 'momentary') return [];
  return [e.type === 'cc' ? cc(e, 0) : noteOff(e)];
}

/**
 * Focus lost / turned off / keymap replaced: held momentary keys and toggled notes go off (no
 * stuck notes); toggled CCs keep their value (a knob stays where it is). The state is cleared.
 */
export function releaseAllKeymap(d: KeymapDevice, k: MidiKeymap): number[][] {
  const out: number[][] = [];
  for (const key of d.held) {
    const e = k.keys[key];
    if (e?.mode === 'momentary') out.push(e.type === 'cc' ? cc(e, 0) : noteOff(e));
  }
  for (const key of d.toggled) {
    const e = k.keys[key];
    if (e?.type === 'note') out.push(noteOff(e));
  }
  d.held.clear();
  d.toggled.clear();
  return out;
}

// --- which key events reach it ----------------------------------------------------------------

export type KeyEventLike = {
  key: string;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  target: unknown;
  /** An IME composition is in progress (a JP layout's letters belong to the IME). */
  isComposing?: boolean;
  keyCode?: number;
};

function isTextTarget(t: unknown): boolean {
  const el = t as { tagName?: unknown; isContentEditable?: boolean } | null;
  if (!el || typeof el.tagName !== 'string') return false;
  if (el.isContentEditable) return true;
  const tag = el.tagName.toLowerCase();
  return tag === 'input' || tag === 'textarea' || tag === 'select';
}

/** The keymap key of an event, or null when it must not reach the device. */
export function keymapKeyOf(e: KeyEventLike, enabled: boolean): string | null {
  if (!enabled || e.metaKey || e.ctrlKey || e.altKey || isImeKey(e) || isTextTarget(e.target))
    return null;
  return typeof e.key === 'string' && e.key.length > 0 ? e.key.toLowerCase() : null;
}
