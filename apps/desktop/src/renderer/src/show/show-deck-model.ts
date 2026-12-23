/**
 * The Show layout's performance deck as plain data (U06, decision 0013 "Show"). Pure (tested);
 * show/ShowDeck.tsx renders it.
 *
 * - Faders: the 16 MIDI slots in two banks of 8 (A = slots 1-8, B = 9-16), GENERATED from the
 *   params MIDI bindings: the slot's target param (the defaults of midi/targets.config.json with the
 *   project's own assignments, midi/use-midi-targets.ts), that param's declared label, the slot's current value (`midi.state`) and the CC bound to it.
 * - Elapsed (0037 §7, U8): the main director's time `mm:ss.ff` (`ff` = hundredths of a second),
 *   plus `bar.beat` when its timeline has a tempo, and the clock source (audio / accumulated /
 *   fallback); `--:--.--` while no director evaluates.
 * - Reserved places (disabled, labelled) for what later stages add.
 */
import {
  BACKGROUND_PARAMS,
  CAMERA_PARAMS,
  FIELD_PARAMS,
  THROTTLE_PARAM,
} from '@render-riff/features';
import { fromNormalized, type ParamDecl, type ParamSchema } from '@render-riff/params';
import { formatBarBeat, type TimelineTempo } from '@render-riff/timeline';
import { panicName } from '../../../shared/panic-keys';
import { POST_PARAM_SOURCES } from '../inspector/inspector-model';
import type { MidiStateEvent, TimelineStateEvent } from '../host/protocol';
import { playheadTick, type TimelineDirectorView } from '../timeline/state';
import { PANIC_PARAMS } from '../host/panic';
import { MIDI_SLOTS } from '../midi/mapping';
import { midiTargetText } from '../midi/target-view';
import { DEFAULT_MIDI_TARGETS } from '../midi/targets';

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

/**
 * A fader's label: `midiParamLabel`; VM1: a VFX param by its entity's name, unless it is a default
 * target (`pointcloud Throttle`).
 */
function faderLabel(id: string, names: ReadonlyMap<string, string>): string {
  if (!id.startsWith('vfx.') || DEFAULT_MIDI_TARGETS.includes(id)) return midiParamLabel(id);
  const text = midiTargetText(id, names);
  return text === id ? midiParamLabel(id) : text;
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
  /** Particles entity id -> its name (vfx-stack/lane-names.ts). */
  names: ReadonlyMap<string, string> = new Map(),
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
      label: param ? faderLabel(param, names) : 'unbound',
      value,
      valueText: faderValueText(param, value),
      cc: b ? `ch${b.channel + 1} cc${b.cc}` : 'no CC',
      learning: midi?.learning === slot,
    };
  });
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
];

// ---- Elapsed (0037 §7) ---------------------------------------------------------------------------

/** Shown while no director evaluates (U8). */
export const ELAPSED_PLACEHOLDER = '--:--.--';

/**
 * `mm:ss.ff` (`ff` = hundredths, floored so the display never runs ahead; minutes grow past 99).
 * Negative / not finite: `00:00.00`.
 */
export function formatElapsed(seconds: number): string {
  // + 1e-6: a float such as 1.13 * 100 = 112.99999 still shows .13
  const cs = Number.isFinite(seconds) && seconds > 0 ? Math.floor(seconds * 100 + 1e-6) : 0;
  const m = Math.floor(cs / 6000);
  const s = Math.floor(cs / 100) % 60;
  const f = cs % 100;
  const two = (n: number) => String(n).padStart(2, '0');
  return `${two(m)}:${two(s)}.${two(f)}`;
}

/** The main director (directors[0], scene order) of a `timeline.state` event, or null. */
export function mainDirectorView(event: TimelineStateEvent | null): TimelineDirectorView | null {
  const director = event?.directors[0];
  if (!event || !director) return null;
  return { director, previewing: event.previewing, at: director.evalAt || event.at };
}

/** What drives the shown time: the dot of the Elapsed place. */
export type ElapsedClock = 'audio' | 'accumulated' | 'fallback' | 'none';

export type ElapsedReadout = { text: string; clock: ElapsedClock; title: string };

/**
 * The Elapsed place at wall time `now` (ms): the main director's playhead (interpolated from its
 * evaluation, like the panel's) as `mm:ss.ff`, ` · bar.beat` with `tempo`. No director, an unknown
 * or unbound timeline, or a director never evaluated (`evalAt` 0): the placeholder.
 */
export function elapsedReadout(
  view: TimelineDirectorView | null,
  tempo: TimelineTempo | undefined,
  now: number,
): ElapsedReadout {
  const d = view?.director;
  if (!view || !d || !d.timeline || d.tickResolution <= 0 || d.evalAt === 0)
    return { text: ELAPSED_PLACEHOLDER, clock: 'none', title: 'Elapsed: no timeline is running' };
  const tick = playheadTick(view, now);
  const time = formatElapsed(tick / d.tickResolution);
  const text = tempo ? `${time} · ${formatBarBeat(tempo, d.tickResolution, tick)}` : time;
  const head = `Elapsed: ${d.timeline}${tempo ? ' (time · bar.beat)' : ''}`;
  const reason = d.audio?.reason ? `: ${d.audio.reason}` : '';
  if (d.clock === 'audio') {
    const silent = d.audio?.state === 'silent' ? ` (silent${reason})` : '';
    return { text, clock: 'audio', title: `${head}. Clock: the timeline's audio${silent}` };
  }
  if (d.audio?.state === 'fallback')
    return {
      text,
      clock: 'fallback',
      title: `${head}. Clock: host time, the audio cannot play${reason}`,
    };
  return { text, clock: 'accumulated', title: `${head}. Clock: host time (no audio)` };
}
