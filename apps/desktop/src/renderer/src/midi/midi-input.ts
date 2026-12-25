// Web MIDI input -> 16 normalized slots (0..1).
// Testable: MIDIAccess is injected (`requestAccess`), storage is injected (`storage`).
// Persistence: localStorage key STORAGE_KEY holds the mapping JSON (no preload API needed;
// the renderer origin is stable per app, and the mapping is tiny).

import {
  MIDI_SLOTS,
  bindSlot,
  defaultNanoKontrol2Mapping,
  findSlot,
  parseMapping,
  serializeMapping,
  type MidiBinding,
} from './mapping';

export const STORAGE_KEY = 'render-riff.midi.mapping.v1';

export interface MidiStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export interface MidiDevice {
  id: string;
  name: string;
}

export interface MidiState {
  /**
   * 'idle' before init, 'ready', 'unavailable' (no Web MIDI / permission denied) or 'disabled'
   * (decision 0042 §4: the `render-riff/midi` module is off; no device is read).
   */
  status: 'idle' | 'ready' | 'unavailable' | 'disabled';
  devices: readonly MidiDevice[];
  mapping: readonly (MidiBinding | null)[];
  /** Slot waiting for the next CC, or null. */
  learning: number | null;
}

export interface MidiInputOptions {
  requestAccess?: () => Promise<MIDIAccess>;
  storage?: MidiStorage | null;
}

type SlotsListener = (slots: Readonly<Float32Array>) => void;
/** SC02: every raw message (status + data bytes) any connected input sends, before slot mapping. */
type MessageListener = (data: Readonly<ArrayLike<number>>) => void;

function defaultStorage(): MidiStorage | null {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}
export type MidiInput = {
  /** Live slot values (shared array; do not mutate). */
  readonly slots: Float32Array<ArrayBuffer>;
  readonly requestAccess: () => Promise<MIDIAccess>;
  readonly storage: MidiStorage | null;
  access: MIDIAccess | null;
  initPromise: Promise<void> | null;
  state: MidiState;
  readonly slotListeners: Set<SlotsListener>;
  readonly resetListeners: Set<SlotsListener>;
  readonly stateListeners: Set<(s: MidiState) => void>;
  readonly messageListeners: Set<MessageListener>;
  onMidiSlots(cb: SlotsListener): () => void;
  /**
   * CF1: the slots went back to 0 because the module was turned off, not because a knob moved
   * (`onMidiSlots` is not called): the listener takes them as they are and moves no param.
   */
  onSlotsReset(cb: SlotsListener): () => void;
  getState(): MidiState;
  subscribe(cb: (s: MidiState) => void): () => void;
  startLearn(slot: number): void;
  cancelLearn(): void;
  resetMapping(): void;
  /** SC03: one raw message from a virtual device (`receiveMidiMessage`). */
  receive(d: Readonly<ArrayLike<number>>): void;
  /** Decision 0042 §4: false while the `render-riff/midi` module is off. */
  enabled: boolean;
  setEnabled(on: boolean): void;
};

export function createMidiInput(opts: MidiInputOptions = {}): MidiInput {
  const self = {
    slots: new Float32Array(MIDI_SLOTS),
    requestAccess:
      opts.requestAccess ??
      (() =>
        typeof navigator !== 'undefined' && navigator.requestMIDIAccess
          ? navigator.requestMIDIAccess({ sysex: false })
          : Promise.reject(new Error('Web MIDI unavailable'))),
    storage: opts.storage === undefined ? defaultStorage() : opts.storage,
    access: null,
    initPromise: null,
    slotListeners: new Set<SlotsListener>(),
    resetListeners: new Set<SlotsListener>(),
    stateListeners: new Set<(s: MidiState) => void>(),
    messageListeners: new Set<MessageListener>(),
    onMidiSlots: (cb) => onMidiSlotsMidiInput(self, cb),
    onSlotsReset: (cb) => {
      self.resetListeners.add(cb);
      return () => void self.resetListeners.delete(cb);
    },
    getState: () => getStateMidiInput(self),
    subscribe: (cb) => subscribeMidiInput(self, cb),
    startLearn: (slot) => startLearnMidiInput(self, slot),
    cancelLearn: () => cancelLearnMidiInput(self),
    resetMapping: () => resetMappingMidiInput(self),
    receive: (d) => receiveMidiMessage(self, d),
    enabled: true,
    setEnabled: (on) => setEnabledMidiInput(self, on),
  } as MidiInput;
  self.state = {
    status: 'idle',
    devices: [],
    mapping: loadMappingMidiInput(self),
    learning: null,
  };
  return self;
}

/** Idempotent (StrictMode-safe). Never rejects: failure becomes status 'unavailable'. */
export function initMidiInput(self: MidiInput): Promise<void> {
  self.initPromise ??= self.requestAccess().then(
    (access) => {
      if (!self.enabled) return; // turned off while the permission was pending
      self.access = access;
      access.onstatechange = () => scanMidiInput(self);
      scanMidiInput(self);
      setStateMidiInput(self, { status: 'ready' });
    },
    () => setStateMidiInput(self, { status: 'unavailable' }),
  );
  return self.initPromise;
}

export function getStateMidiInput(self: MidiInput): MidiState {
  return self.state;
}

export function subscribeMidiInput(self: MidiInput, cb: (s: MidiState) => void): () => void {
  self.stateListeners.add(cb);
  return () => self.stateListeners.delete(cb);
}

/** Subscribe to slot changes (stage-3 lanes). Returns unsubscribe. */
export function onMidiSlotsMidiInput(self: MidiInput, cb: SlotsListener): () => void {
  self.slotListeners.add(cb);
  return () => self.slotListeners.delete(cb);
}

/**
 * SC02: subscribe to every raw MIDI message (the `render-riff/midi` script module's feed reads
 * CC and note messages from here). Returns unsubscribe.
 */
export function onMidiMessageMidiInput(self: MidiInput, cb: MessageListener): () => void {
  self.messageListeners.add(cb);
  return () => self.messageListeners.delete(cb);
}

export function startLearnMidiInput(self: MidiInput, slot: number): void {
  if (!Number.isInteger(slot) || slot < 0 || slot >= MIDI_SLOTS) return;
  setStateMidiInput(self, { learning: slot });
}

export function cancelLearnMidiInput(self: MidiInput): void {
  setStateMidiInput(self, { learning: null });
}

export function resetMappingMidiInput(self: MidiInput): void {
  setMappingMidiInput(self, defaultNanoKontrol2Mapping());
  setStateMidiInput(self, { learning: null });
}

export function disposeMidiInput(self: MidiInput): void {
  if (self.access) self.access.onstatechange = null;
  detachAllMidiInput(self);
  self.slotListeners.clear();
  self.resetListeners.clear();
  self.stateListeners.clear();
  self.messageListeners.clear();
}

// --- internals ---

function loadMappingMidiInput(self: MidiInput): (MidiBinding | null)[] {
  let text: string | null = null;
  try {
    text = self.storage?.getItem(STORAGE_KEY) ?? null;
  } catch {
    /* storage blocked: default */
  }
  return parseMapping(text) ?? defaultNanoKontrol2Mapping();
}

function setMappingMidiInput(self: MidiInput, mapping: (MidiBinding | null)[]): void {
  try {
    self.storage?.setItem(STORAGE_KEY, serializeMapping(mapping));
  } catch {
    /* not persisted; still applied for this session */
  }
  setStateMidiInput(self, { mapping });
}

function setStateMidiInput(self: MidiInput, patch: Partial<MidiState>): void {
  self.state = { ...self.state, ...patch };
  for (const cb of self.stateListeners) cb(self.state);
}

/**
 * Decision 0042 §4: the `render-riff/midi` module off closes the input (no device is read, a
 * virtual message is dropped, the slots go back to 0 without moving a param (`onSlotsReset`),
 * status 'disabled'); on opens it again.
 */
export function setEnabledMidiInput(self: MidiInput, on: boolean): void {
  if (on === self.enabled) return;
  self.enabled = on;
  if (on) {
    setStateMidiInput(self, { status: 'idle' });
    void initMidiInput(self);
    return;
  }
  detachAllMidiInput(self);
  if (self.access) self.access.onstatechange = null;
  self.access = null;
  self.initPromise = null;
  self.slots.fill(0);
  for (const cb of self.resetListeners) cb(self.slots);
  setStateMidiInput(self, { status: 'disabled', devices: [], learning: null });
}

function detachAllMidiInput(self: MidiInput): void {
  if (!self.access) return;
  for (const input of self.access.inputs.values()) input.onmidimessage = null;
}

/** (Re)scan inputs: attach handlers to connected ones, refresh the device list. */
function scanMidiInput(self: MidiInput): void {
  if (!self.access) return;
  const devices: MidiDevice[] = [];
  for (const input of self.access.inputs.values()) {
    if (input.state === 'connected') {
      input.onmidimessage = (e) => {
        if (e.data) receiveMidiMessage(self, e.data);
      };
      devices.push({ id: input.id, name: input.name ?? input.id });
    } else {
      input.onmidimessage = null;
    }
  }
  setStateMidiInput(self, { devices });
}

/**
 * One raw MIDI message, as a device sends it (Web MIDI's `MIDIMessageEvent.data`). SC02: also the
 * entry point of a virtual device (SC03's debug keymap): it goes to the message listeners (the
 * script module) and, for a control change, to the slots / learn like a real knob.
 */
/**
 * RC01 (C-AZ-3): a raw MIDI message from outside this module (the editor's virtual keyboard over
 * the protocol is typed only): an array of finite numbers, at most `MIDI_MESSAGE_MAX_LENGTH` long.
 */
export const MIDI_MESSAGE_MAX_LENGTH = 16;
export function isMidiMessage(d: unknown): d is number[] {
  return (
    Array.isArray(d) &&
    d.length <= MIDI_MESSAGE_MAX_LENGTH &&
    d.every((x) => typeof x === 'number' && Number.isFinite(x))
  );
}

export function receiveMidiMessage(self: MidiInput, d: Readonly<ArrayLike<number>>): void {
  if (!self.enabled) return; // decision 0042 §4
  for (const cb of self.messageListeners) cb(d);
  if (d.length < 3) return;
  const status = d[0]!;
  if ((status & 0xf0) !== 0xb0) return; // control change only
  const channel = status & 0x0f;
  const cc = d[1]! & 0x7f;
  const value = (d[2]! & 0x7f) / 127;

  const learning = self.state.learning;
  if (learning !== null) {
    setMappingMidiInput(self, bindSlot(self.state.mapping, learning, { channel, cc }));
    setStateMidiInput(self, { learning: null });
    self.slots[learning] = value;
    emitSlotsMidiInput(self);
    return;
  }
  const slot = findSlot(self.state.mapping, channel, cc);
  if (slot < 0) return;
  self.slots[slot] = value;
  emitSlotsMidiInput(self);
}

function emitSlotsMidiInput(self: MidiInput): void {
  for (const cb of self.slotListeners) cb(self.slots);
}
