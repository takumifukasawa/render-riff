/**
 * The Show layout's performance deck as plain data (U06, decision 0013 "Show"). Pure (tested);
 * show/ShowDeck.tsx renders it.
 *
 * - Faders: the 16 MIDI slots in two banks of 8 (A = slots 1-8, B = 9-16), GENERATED from the
 *   params MIDI bindings: the slot's target param (midi/targets.config.json), that param's declared
 *   label, the slot's current value (`midi.state`) and the CC bound to it.
 * - Editor looks: one button per look preset (command `look.preset`, Cmd/Ctrl+1..9).
 * - Reserved places (disabled, labelled) for what later stages add.
 */
import { FIELD_PARAMS } from '@render-riff/field';
import { THROTTLE_PARAM } from '@render-riff/vfx';
import { fromNormalized, type ParamDecl, type ParamSchema } from '@render-riff/params';
import { panicName } from '../../../shared/panic-keys';
import { POST_PARAM_SOURCES } from '../inspector/inspector-model';
import type { MidiStateEvent } from '../host/protocol';
import { PANIC_PARAMS } from '../host/panic';
import { PRESETS } from '../look/presets';
import { PROJECT_LOOK } from '../look/useLook';
import { MIDI_SLOTS } from '../midi/mapping';
import { DEFAULT_MIDI_TARGETS } from '../midi/targets';
import { BACKGROUND_PARAMS } from '../stage3/background/params';
import { CAMERA_PARAMS } from '../stage3/camera/camera-params';

export const BANK_SIZE = 8;
export const DECK_BANKS = ['A', 'B'] as const;
export type DeckBank = (typeof DECK_BANKS)[number];

/** Param sets a MIDI slot can name, by registry namespace (global id = `<namespace>.<param>`). */
const NAMESPACES: readonly (readonly [string, ParamSchema])[] = [
  ...[BACKGROUND_PARAMS, CAMERA_PARAMS, PANIC_PARAMS, FIELD_PARAMS].map((s) => [s.id, s] as const),
  ...POST_PARAM_SOURCES,
];

/**
 * The declared label of global param `id`. A VFX lane's Throttle (the lane schemas are generated
 * from the effect at run time) is `<lane> Throttle`. Unknown: the id itself.
 */
export function midiParamLabel(id: string): string {
  const decl = midiParamDecl(id);
  if (decl) return decl.label;
  const lane = /^vfx\.(.+)\.([^.]+)$/.exec(id);
  if (lane && lane[2] === THROTTLE_PARAM) return `${lane[1]} Throttle`;
  return id;
}

/** The declaration of global param `id` (a registered namespace), or undefined. */
function midiParamDecl(id: string): ParamDecl | undefined {
  for (const [ns, schema] of NAMESPACES) {
    if (!id.startsWith(`${ns}.`)) continue;
    const decl = schema.get(id.slice(ns.length + 1));
    if (decl) return decl;
  }
  return undefined;
}

/**
 * A fader's value text: the option an enum param is at (U08: the panic slot says "Off" / "Safe" /
 * "Blackout", the UI names of `off` / `bypass` / `blackout`), else the slot value in percent.
 */
export function faderValueText(param: string | null, value: number): string {
  const decl = param ? midiParamDecl(param) : undefined;
  if (decl?.type === 'enum') {
    const option = String(fromNormalized(decl, value));
    return param === 'panic.mode' ? panicName(option) : option;
  }
  return `${Math.round(value * 100)}%`;
}

export type FaderSpec = {
  /** 0-based slot. */
  slot: number;
  slotLabel: string;
  /** Global param id the slot drives, or null (unbound). */
  param: string | null;
  label: string;
  /** Slot value 0..1 (clamped). */
  value: number;
  valueText: string;
  /** `ch1 cc16` or `no CC`. */
  cc: string;
  learning: boolean;
};

const clamp01 = (v: number) => (Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 0);

export function faderBank(
  bank: DeckBank,
  midi: MidiStateEvent | null,
  targets: readonly (string | null)[] = DEFAULT_MIDI_TARGETS,
): FaderSpec[] {
  const first = DECK_BANKS.indexOf(bank) * BANK_SIZE;
  return Array.from({ length: Math.min(BANK_SIZE, MIDI_SLOTS - first) }, (_, k) => {
    const slot = first + k;
    const param = targets[slot] ?? null;
    const value = clamp01(midi?.slots[slot] ?? 0);
    const b = midi?.mapping[slot] ?? null;
    return {
      slot,
      slotLabel: `Slot ${slot + 1}`,
      param,
      label: param ? midiParamLabel(param) : 'unbound',
      value,
      valueText: faderValueText(param, value),
      cc: b ? `ch${b.channel + 1} cc${b.cc}` : 'no CC',
      learning: midi?.learning === slot,
    };
  });
}

export type DeckLook = { id: string; name: string; index: number; key: string | null };

/** The editor look buttons (same order and keys as Cmd/Ctrl+1..9). */
export function deckLooks(): DeckLook[] {
  return [
    ...PRESETS.map((p, index) => ({
      id: p.id,
      name: p.name,
      index,
      key: index < 9 ? `Cmd/Ctrl+${index + 1}` : null,
    })),
    // UI06: back to the project's own look (the presets are show cues on top of it); no key
    { id: PROJECT_LOOK, name: 'Project', index: -1, key: null },
  ];
}

export type ReservedDeckItem = { id: string; label: string; title: string };

/** Places the deck keeps for later stages (decision 0013 "Show"); no keys are bound yet. */
export const RESERVED_DECK_ITEMS: readonly ReservedDeckItem[] = [
  {
    id: 'setlist',
    label: 'Set list · Go',
    title:
      'Set list with Go: comes later (proposed keys Option+1..9 pick, Enter go; not bound yet)',
  },
  { id: 'bpm', label: 'BPM · Tap', title: 'BPM / tap tempo: comes later' },
  { id: 'audio', label: 'Audio level', title: 'Audio level: comes later (audio input not built)' },
  { id: 'elapsed', label: 'Elapsed', title: 'Elapsed show time: comes later' },
];
