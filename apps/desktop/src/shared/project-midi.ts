/**
 * VM1: which param each MIDI slot drives, per project: `project.json` `settings.midi.targets`
 * (optional) = `{ "<slot 0..15>": "<param id>" | null }`, only the slots that differ from the
 * built-in defaults (`midi/targets.config.json`; null = the slot drives nothing). The CC -> slot
 * mapping is the machine's (localStorage, midi/mapping.ts), not the project's.
 *
 * A malformed slot falls back to its default with a reason; the others still work. A change edits
 * its own slot only: every other key (another setting of `midi`, a slot this build cannot read)
 * stays as it is. Plain data + functions; no fs (main/project-midi.ts reads and writes the file).
 */

export const MIDI_KEY = 'midi';
export const MIDI_TARGET_SLOTS = 16;
/** Longer is no param id (they are `<namespace>.<param>`, entity ids included). */
export const MAX_MIDI_TARGET_LENGTH = 256;

/** Why a part of the setting is not used. `slot` null: the whole setting, or a key that is no slot. */
export type MidiTargetProblem = { slot: number | null; reason: string };

/** The project's own assignments: slot -> param id, or null (drives nothing). */
export type MidiTargetOverrides = Readonly<Record<number, string | null>>;

export type ProjectMidiTargets = {
  overrides: MidiTargetOverrides;
  problems: MidiTargetProblem[];
};

/** What the editor asks for: a param, nothing, or the slot's default again. */
export type MidiTargetChange = { id: string | null } | 'default';

export type EffectiveMidiTargets = {
  /** One per slot: the project's assignment, else the default. */
  targets: readonly (string | null)[];
  /** The slot has an assignment of the project's own. */
  custom: readonly boolean[];
  problems: readonly MidiTargetProblem[];
};

export const NO_MIDI_TARGETS: ProjectMidiTargets = { overrides: {}, problems: [] };

const isPlainObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

const SLOT_RE = /^(0|[1-9]\d?)$/;
// eslint-disable-next-line no-control-regex
const CONTROL_RE = /[\u0000-\u001f\u007f]/;

export const isMidiTargetSlot = (v: unknown): v is number =>
  typeof v === 'number' && Number.isInteger(v) && v >= 0 && v < MIDI_TARGET_SLOTS;

/** Why `v` cannot be a slot's target (null: it can). Whether the param exists is judged later. */
export function midiTargetProblem(v: unknown): string | null {
  if (v === null) return null;
  if (typeof v !== 'string') return 'expected a param id or null';
  if (v.length > MAX_MIDI_TARGET_LENGTH)
    return `param id longer than ${MAX_MIDI_TARGET_LENGTH} characters`;
  if (CONTROL_RE.test(v) || !/^[^.]+\../.test(v))
    return `${JSON.stringify(v)} is not a param id (<namespace>.<param>)`;
  return null;
}

/** A change as it arrives over IPC, or null. */
export function parseMidiTargetChange(v: unknown): MidiTargetChange | null {
  if (v === 'default') return v;
  if (!isPlainObject(v) || !('id' in v) || midiTargetProblem(v['id']) !== null) return null;
  return { id: v['id'] as string | null };
}

/** The assignments of a project's settings (none when the setting is absent). */
export function midiTargetsOf(settings: Record<string, unknown>): ProjectMidiTargets {
  const midi = settings[MIDI_KEY];
  if (midi === undefined) return NO_MIDI_TARGETS;
  const all = (reason: string): ProjectMidiTargets => ({
    overrides: {},
    problems: [{ slot: null, reason }],
  });
  if (!isPlainObject(midi)) return all('settings.midi is not an object');
  const targets = midi['targets'];
  if (targets === undefined) return NO_MIDI_TARGETS;
  if (!isPlainObject(targets)) return all('settings.midi.targets is not an object');
  const overrides: Record<number, string | null> = {};
  const problems: MidiTargetProblem[] = [];
  for (const [key, v] of Object.entries(targets)) {
    const slot = SLOT_RE.test(key) ? Number(key) : -1;
    if (!isMidiTargetSlot(slot)) {
      problems.push({
        slot: null,
        reason: `settings.midi.targets ${JSON.stringify(key.slice(0, 32))}: slots are "0" to "${MIDI_TARGET_SLOTS - 1}"`,
      });
      continue;
    }
    const reason = midiTargetProblem(v);
    if (reason === null) overrides[slot] = v as string | null;
    else problems.push({ slot, reason });
  }
  return { overrides, problems };
}

/**
 * `settings` with one slot changed; the same object when nothing changes. The slot's default is
 * stored as no entry, and an empty `targets` / `midi` is left out.
 */
export function withMidiTarget(
  settings: Record<string, unknown>,
  slot: number,
  change: MidiTargetChange,
  defaults: readonly (string | null)[],
): Record<string, unknown> {
  const midi = isPlainObject(settings[MIDI_KEY]) ? settings[MIDI_KEY] : {};
  const before = isPlainObject(midi['targets']) ? midi['targets'] : {};
  const key = String(slot);
  const isDefault = change === 'default' || change.id === (defaults[slot] ?? null);
  if (isDefault ? !(key in before) : before[key] === change.id) return settings;
  const targets = { ...before };
  if (isDefault) delete targets[key];
  else targets[key] = change.id;
  const nextMidi: Record<string, unknown> = { ...midi, targets };
  if (Object.keys(targets).length === 0) delete nextMidi['targets'];
  const next: Record<string, unknown> = { ...settings, [MIDI_KEY]: nextMidi };
  if (Object.keys(nextMidi).length === 0) delete next[MIDI_KEY];
  return next;
}

/** `settings` with every slot on a param `<from>...` moved to `<to>...`; the same object when none. */
export function withRenamedMidiParams(
  settings: Record<string, unknown>,
  p: { from: string; to: string },
): { settings: Record<string, unknown>; slots: number[] } {
  let next = settings;
  const slots: number[] = [];
  for (const [key, id] of Object.entries(midiTargetsOf(settings).overrides)) {
    if (id === null || !id.startsWith(p.from)) continue;
    const slot = Number(key);
    // no default can be a file's param, so none of these becomes "no entry"
    next = withMidiTarget(next, slot, { id: p.to + id.slice(p.from.length) }, []);
    slots.push(slot);
  }
  return { settings: next, slots };
}

/** What every slot drives: the project's assignment, else the default. */
export function effectiveMidiTargets(
  defaults: readonly (string | null)[],
  project: ProjectMidiTargets,
): EffectiveMidiTargets {
  const own = (slot: number) => project.overrides[slot];
  return {
    targets: defaults.map((d, slot) => {
      const o = own(slot);
      return o === undefined ? d : o;
    }),
    custom: defaults.map((_, slot) => own(slot) !== undefined),
    problems: project.problems,
  };
}
