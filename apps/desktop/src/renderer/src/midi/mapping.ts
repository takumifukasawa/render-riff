// MIDI knob mapping: 16 slots (uniform `midi[16]`), each bound to one (channel, cc) or unbound.
// Persisted in localStorage (see MidiInput); this module is pure.

export const MIDI_SLOTS = 16;

export interface MidiBinding {
  /** 0..15 (MIDI channel 1..16). */
  channel: number;
  /** Control change number 0..127. */
  cc: number;
}

export type MidiMapping = readonly (MidiBinding | null)[];

/**
 * KORG nanoKONTROL2, factory scene 1 (channel 1): faders CC 0..7, knobs CC 16..23.
 * Slots 0..7 = knobs, 8..15 = faders (knob k above fader k).
 */
export function defaultNanoKontrol2Mapping(): MidiBinding[] {
  const m: MidiBinding[] = [];
  for (let i = 0; i < 8; i++) m.push({ channel: 0, cc: 16 + i });
  for (let i = 0; i < 8; i++) m.push({ channel: 0, cc: i });
  return m;
}

export function findSlot(mapping: MidiMapping, channel: number, cc: number): number {
  return mapping.findIndex((b) => b !== null && b.channel === channel && b.cc === cc);
}

/** Bind `slot` to (channel, cc); any other slot holding the same binding is unbound. */
export function bindSlot(
  mapping: MidiMapping,
  slot: number,
  b: MidiBinding,
): (MidiBinding | null)[] {
  return mapping.map((cur, i) =>
    i === slot ? { ...b } : cur && cur.channel === b.channel && cur.cc === b.cc ? null : cur,
  ) as (MidiBinding | null)[];
}

export function serializeMapping(mapping: MidiMapping): string {
  return JSON.stringify({ version: 1, slots: mapping });
}

function validBinding(v: unknown): v is MidiBinding {
  if (typeof v !== 'object' || v === null) return false;
  const { channel, cc } = v as Record<string, unknown>;
  return (
    Number.isInteger(channel) &&
    (channel as number) >= 0 &&
    (channel as number) <= 15 &&
    Number.isInteger(cc) &&
    (cc as number) >= 0 &&
    (cc as number) <= 127
  );
}

/** Parse persisted text; null when missing or malformed (caller falls back to the default). */
export function parseMapping(text: string | null | undefined): (MidiBinding | null)[] | null {
  if (!text) return null;
  try {
    const o = JSON.parse(text) as { version?: unknown; slots?: unknown };
    if (o.version !== 1 || !Array.isArray(o.slots) || o.slots.length !== MIDI_SLOTS) return null;
    const out: (MidiBinding | null)[] = [];
    for (const s of o.slots) {
      if (s === null) out.push(null);
      else if (validBinding(s)) out.push({ channel: s.channel, cc: s.cc });
      else return null;
    }
    return out;
  } catch {
    return null;
  }
}
