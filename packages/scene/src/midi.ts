/**
 * SC02 (decision 0022 D): the `render-riff/midi` plugin module. Scripts read the CC values (by
 * channel and controller number: normalised 0..1 and raw 0..127) and the note events of the
 * current frame:
 *
 *   import { cc, ccRaw, notes } from 'render-riff/midi';
 *   const v = cc(1, 16);                     // channel 1..16 (as the MIDI panel shows it), cc 0..127
 *   for (const n of notes()) if (n.type === 'on') ...
 *
 * Input: a `MidiFeed` receives raw MIDI messages from any source (`pushMidiMessage`): the output
 * window's Web MIDI input (renderer/src/midi), a virtual device (SC03's debug keymap) or a test.
 * CC values are kept as they arrive (the device's knob positions); note events queue up.
 *
 * Frame consistency (0022 B frame order): the module's system at `update` / `before` (the first
 * stage of a frame) latches the feed: the CC values as they are now and the note events received
 * since the previous latch. Every hook and system of that frame (every fixedUpdate step, update,
 * lateUpdate) reads the same values; the next frame sees the next batch. The lifecycle hooks of a
 * frame (onEnable / start) run before its systems: they see the previous frame's values (on the
 * first frame of a Play: the CC values at Play, no notes; `resetMidiFeed`).
 *
 * Plain data + functions, no imports (modules.ts builds the module: `createMidiModule`); the
 * app-wide feed is `midiFeed` (like `moduleRegistry`).
 */
export const MIDI_MODULE = 'render-riff/midi';

/** One note event of the current frame. */
export type MidiNoteEvent = {
  /** `off` also for a note on with velocity 0 (the running-status way to release a note). */
  readonly type: 'on' | 'off';
  /** 1..16. */
  readonly channel: number;
  /** 0..127 (60 = middle C). */
  readonly note: number;
  /** 0..1 (raw / 127). */
  readonly velocity: number;
  /** 0..127. */
  readonly velocityRaw: number;
};

/** What a script imports from `render-riff/midi`. */
export type MidiScriptApi = {
  /** The latest value of control change `controller` (0..127) on `channel` (1..16): 0..1. 0 until it moves. */
  readonly cc: (channel: number, controller: number) => number;
  /** Same as `cc`, raw: an integer 0..127. */
  readonly ccRaw: (channel: number, controller: number) => number;
  /** The note on / off events of this frame, in arrival order (empty when none came). */
  readonly notes: () => readonly MidiNoteEvent[];
};

const CHANNELS = 16;
const CONTROLLERS = 128;
/** Note events kept while nothing latches (Edit, a stalled output): the oldest go first. */
export const MIDI_PENDING_LIMIT = 4096;

export type MidiFeed = {
  /** Raw CC values as they arrived (`channel0 * 128 + controller`). */
  readonly live: Uint8Array;
  /** The CC values of the current frame. */
  readonly frame: Uint8Array;
  /** Note events since the last latch. */
  pending: MidiNoteEvent[];
  /** Note events of the current frame (frozen). */
  notes: readonly MidiNoteEvent[];
  /**
   * RC01 (C4): the notes (`channel0 * 128 + note`) whose note-on this run saw (`resetMidiFeed`
   * starts a run): a note-off without one is dropped, so a key held across Play / Restart never
   * reaches a script as an off without its on.
   */
  readonly held: Set<number>;
};

export function createMidiFeed(): MidiFeed {
  return {
    live: new Uint8Array(CHANNELS * CONTROLLERS),
    frame: new Uint8Array(CHANNELS * CONTROLLERS),
    pending: [],
    notes: Object.freeze([]),
    held: new Set(),
  };
}

/**
 * One raw MIDI message (status byte + data bytes, as Web MIDI's `MIDIMessageEvent.data`). Control
 * change, note on and note off are read; anything else (and a short message) is ignored.
 */
export function pushMidiMessage(feed: MidiFeed, data: ArrayLike<number>): void {
  if (data.length < 3) return;
  const status = data[0]! & 0xff;
  const kind = status & 0xf0;
  const channel0 = status & 0x0f;
  const a = data[1]! & 0x7f;
  const b = data[2]! & 0x7f;
  if (kind === 0xb0) {
    feed.live[channel0 * CONTROLLERS + a] = b;
    return;
  }
  if (kind !== 0x90 && kind !== 0x80) return;
  const type = kind === 0x90 && b > 0 ? 'on' : 'off';
  const key = channel0 * CONTROLLERS + a;
  if (type === 'on') feed.held.add(key);
  else if (!feed.held.delete(key)) return; // RC01: its note-on belongs to an earlier run
  feed.pending.push(
    Object.freeze({ type, channel: channel0 + 1, note: a, velocity: b / 127, velocityRaw: b }),
  );
  if (feed.pending.length > MIDI_PENDING_LIMIT)
    feed.pending.splice(0, feed.pending.length - MIDI_PENDING_LIMIT);
}

/** Start of a frame: the CC values as they are now and the notes since the last latch. */
export function latchMidiFeed(feed: MidiFeed): void {
  feed.frame.set(feed.live);
  feed.notes = Object.freeze(feed.pending);
  feed.pending = [];
}

/**
 * Play / Restart: notes that came before it are dropped (they belong to no frame of this run);
 * the frame gets the CC values as they are now (so `start` reads the knobs' positions).
 */
export function resetMidiFeed(feed: MidiFeed): void {
  feed.pending = [];
  feed.notes = Object.freeze([]);
  feed.held.clear();
  feed.frame.set(feed.live);
}

function ccIndex(channel: number, controller: number): number {
  if (!Number.isInteger(channel) || channel < 1 || channel > CHANNELS)
    throw new RangeError(`render-riff/midi: channel must be an integer 1..16 (got ${channel})`);
  if (!Number.isInteger(controller) || controller < 0 || controller >= CONTROLLERS)
    throw new RangeError(
      `render-riff/midi: controller must be an integer 0..127 (got ${controller})`,
    );
  return (channel - 1) * CONTROLLERS + controller;
}

/** The script API over `feed` (what `render-riff/midi` exports). */
export function midiScriptApi(feed: MidiFeed): MidiScriptApi {
  return {
    cc: (channel, controller) => feed.frame[ccIndex(channel, controller)]! / 127,
    ccRaw: (channel, controller) => feed.frame[ccIndex(channel, controller)]!,
    notes: () => feed.notes,
  };
}

/** The app-wide feed the output window's MIDI input writes into (`midiModule` reads it). */
export const midiFeed: MidiFeed = createMidiFeed();
