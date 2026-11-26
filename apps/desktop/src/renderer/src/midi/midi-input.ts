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
  /** 'idle' before init, 'ready', or 'unavailable' (no Web MIDI / permission denied). */
  status: 'idle' | 'ready' | 'unavailable';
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

function defaultStorage(): MidiStorage | null {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

export class MidiInput {
  /** Live slot values (shared array; do not mutate). */
  readonly slots = new Float32Array(MIDI_SLOTS);

  private readonly requestAccess: () => Promise<MIDIAccess>;
  private readonly storage: MidiStorage | null;
  private access: MIDIAccess | null = null;
  private initPromise: Promise<void> | null = null;
  private state: MidiState;
  private readonly slotListeners = new Set<SlotsListener>();
  private readonly stateListeners = new Set<(s: MidiState) => void>();

  constructor(opts: MidiInputOptions = {}) {
    this.requestAccess =
      opts.requestAccess ??
      (() =>
        typeof navigator !== 'undefined' && navigator.requestMIDIAccess
          ? navigator.requestMIDIAccess({ sysex: false })
          : Promise.reject(new Error('Web MIDI unavailable')));
    this.storage = opts.storage === undefined ? defaultStorage() : opts.storage;
    this.state = {
      status: 'idle',
      devices: [],
      mapping: this.loadMapping(),
      learning: null,
    };
  }

  /** Idempotent (StrictMode-safe). Never rejects: failure becomes status 'unavailable'. */
  init(): Promise<void> {
    this.initPromise ??= this.requestAccess().then(
      (access) => {
        this.access = access;
        access.onstatechange = () => this.scan();
        this.scan();
        this.setState({ status: 'ready' });
      },
      () => this.setState({ status: 'unavailable' }),
    );
    return this.initPromise;
  }

  getState(): MidiState {
    return this.state;
  }

  subscribe(cb: (s: MidiState) => void): () => void {
    this.stateListeners.add(cb);
    return () => this.stateListeners.delete(cb);
  }

  /** Subscribe to slot changes (stage-3 lanes). Returns unsubscribe. */
  onMidiSlots(cb: SlotsListener): () => void {
    this.slotListeners.add(cb);
    return () => this.slotListeners.delete(cb);
  }

  startLearn(slot: number): void {
    if (!Number.isInteger(slot) || slot < 0 || slot >= MIDI_SLOTS) return;
    this.setState({ learning: slot });
  }

  cancelLearn(): void {
    this.setState({ learning: null });
  }

  resetMapping(): void {
    this.setMapping(defaultNanoKontrol2Mapping());
    this.setState({ learning: null });
  }

  dispose(): void {
    if (this.access) this.access.onstatechange = null;
    this.detachAll();
    this.slotListeners.clear();
    this.stateListeners.clear();
  }

  // --- internals ---

  private loadMapping(): (MidiBinding | null)[] {
    let text: string | null = null;
    try {
      text = this.storage?.getItem(STORAGE_KEY) ?? null;
    } catch {
      /* storage blocked: default */
    }
    return parseMapping(text) ?? defaultNanoKontrol2Mapping();
  }

  private setMapping(mapping: (MidiBinding | null)[]): void {
    try {
      this.storage?.setItem(STORAGE_KEY, serializeMapping(mapping));
    } catch {
      /* not persisted; still applied for this session */
    }
    this.setState({ mapping });
  }

  private setState(patch: Partial<MidiState>): void {
    this.state = { ...this.state, ...patch };
    for (const cb of this.stateListeners) cb(this.state);
  }

  private detachAll(): void {
    if (!this.access) return;
    for (const input of this.access.inputs.values()) input.onmidimessage = null;
  }

  /** (Re)scan inputs: attach handlers to connected ones, refresh the device list. */
  private scan(): void {
    if (!this.access) return;
    const devices: MidiDevice[] = [];
    for (const input of this.access.inputs.values()) {
      if (input.state === 'connected') {
        input.onmidimessage = (e) => this.onMessage(e);
        devices.push({ id: input.id, name: input.name ?? input.id });
      } else {
        input.onmidimessage = null;
      }
    }
    this.setState({ devices });
  }

  private onMessage(e: MIDIMessageEvent): void {
    const d = e.data;
    if (!d || d.length < 3) return;
    const status = d[0]!;
    if ((status & 0xf0) !== 0xb0) return; // control change only
    const channel = status & 0x0f;
    const cc = d[1]! & 0x7f;
    const value = (d[2]! & 0x7f) / 127;

    const learning = this.state.learning;
    if (learning !== null) {
      this.setMapping(bindSlot(this.state.mapping, learning, { channel, cc }));
      this.setState({ learning: null });
      this.slots[learning] = value;
      this.emitSlots();
      return;
    }
    const slot = findSlot(this.state.mapping, channel, cc);
    if (slot < 0) return;
    this.slots[slot] = value;
    this.emitSlots();
  }

  private emitSlots(): void {
    for (const cb of this.slotListeners) cb(this.slots);
  }
}
