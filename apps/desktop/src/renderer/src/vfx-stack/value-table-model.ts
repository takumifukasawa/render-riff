/**
 * VX3b2: what the value table shows (ValueTable.tsx): the columns, a number's text and the line
 * that says how current the rows are, or why there are none. No React, no store.
 */
import type {
  VfxSampleNumber,
  VfxSampleResult,
  VfxSampleRow,
} from '../../../shared/api/methods-vfx';
import type { VfxLiveTarget } from './live';
import { STAGE3_CLOSED_WHY } from './not-running';
import { sameTarget, type ValueTableState } from './value-table';

/** The longest text `cellText` gives (`-1.23e-12`, `-Infinity`): every number box is this wide. */
export const CELL_CHARS = 9;

/** A number in at most `CELL_CHARS` characters; null = no value. */
export function cellText(v: VfxSampleNumber | null): string {
  if (v === null) return '—';
  if (typeof v === 'string') return v;
  if (v === 0) return '0.000';
  const a = Math.abs(v);
  if (a < 0.001 || a >= 100_000) return v.toExponential(2);
  return v.toFixed(a >= 1000 ? 1 : 3);
}

/** NaN / Infinity: an error of the maths, not a value. */
export const isBadNumber = (v: VfxSampleNumber | null): boolean => typeof v === 'string';

export type ValueColumn = {
  key: string;
  label: string;
  /** The unit, the components, or the stage of a `Value`. */
  sub: string;
  tip: string;
  /** Numbers in a cell. */
  size: number;
  read: (r: VfxSampleRow) => readonly (VfxSampleNumber | null)[];
};

const PARTICLE: readonly ValueColumn[] = [
  {
    key: 'position',
    label: 'position',
    sub: 'x y z, m',
    tip: "In the entity's local space",
    size: 3,
    read: (r) => r.position,
  },
  {
    key: 'velocity',
    label: 'velocity',
    sub: 'x y z, m/s',
    tip: "In the entity's local space",
    size: 3,
    read: (r) => r.velocity,
  },
  {
    key: 'age',
    label: 'age',
    sub: 's',
    tip: 'Seconds since the spawn',
    size: 1,
    read: (r) => [r.age],
  },
  {
    key: 'lifetime',
    label: 'lifetime',
    sub: 's',
    tip: 'The particle dies at this age',
    size: 1,
    read: (r) => [r.lifetime],
  },
  {
    key: 'color',
    label: 'color',
    sub: 'r g b a',
    tip: 'Linear RGBA',
    size: 4,
    read: (r) => r.color,
  },
  { key: 'size', label: 'size', sub: '', tip: 'particle.size', size: 1, read: (r) => [r.size] },
  {
    key: 'random',
    label: 'random',
    sub: '0..1',
    tip: "The particle's random number",
    size: 1,
    read: (r) => [r.random],
  },
  {
    key: 'user',
    label: 'user',
    sub: 'x y z w',
    tip: 'particle.user, free for custom modules',
    size: 4,
    read: (r) => r.user,
  },
];

/** The columns after the slot: the particle's own, then one per enabled `Value`. */
export function valueColumns(
  values: VfxSampleResult['columns'],
  onlyValues: boolean,
): ValueColumn[] {
  const own = values.map((c, i): ValueColumn => ({
    key: `${c.stage}.${c.id}`,
    label: `local.${c.id}`,
    sub: c.stage,
    tip: `The result of the Value ${c.id} (${c.stage}). — = this particle has not run that stage since the table opened`,
    size: 1,
    read: (r) => [r.values[i] ?? null],
  }));
  return onlyValues && own.length > 0 ? own : [...PARTICLE, ...own];
}

export type ValueTableStatus = {
  text: string;
  /** The rows are not current, or there are none, for a reason the user can act on. */
  tone: 'normal' | 'warn' | 'error';
};

/** An API error's first clause: what is wrong, without the hint for API clients after it. */
const firstClause = (message: string): string => message.split(/: |; /, 1)[0]!;

const rowsText = (t: VfxSampleResult): string =>
  `Step ${t.frame ?? '—'}, ${t.alive ?? '—'} of ${t.capacity} alive, every ${t.stride ?? '—'}. slot`;

/** The table's one line. `target` = the selected entity now; `users` = how many run the effect. */
export function valueTableStatus(
  st: ValueTableState,
  effect: string | null,
  users: number,
): ValueTableStatus {
  const { note, table, target } = st;
  const warn = (text: string): ValueTableStatus => ({ text, tone: 'warn' });
  const linkDown = 'Output not running';
  if (st.frozen && table)
    return st.linked
      ? { text: rowsText(table), tone: 'normal' }
      : warn(`${linkDown}. ${rowsText(table)}`);
  if (!st.linked) return warn(`${linkDown}: there are no particles to read`);
  if (!target)
    return {
      text:
        users === 0
          ? `No entity runs ${effect ?? 'the effect'}: give a particles entity this effect`
          : `Select one entity that runs ${effect ?? 'the effect'} (×${users} above lists them)`,
      tone: 'normal',
    };
  switch (note.kind) {
    case 'none':
      return { text: 'Reading…', tone: 'normal' };
    case 'lost':
      return warn(`No answer from the output: ${note.message}`);
    case 'refused':
      return warn(note.stage3Closed ? STAGE3_CLOSED_WHY : firstClause(note.message));
    case 'answer':
      break;
  }
  if (note.status === 'unsupported')
    return warn(`This effect cannot be read: ${note.reason ?? 'no reason given'}`);
  if (note.status === 'failed')
    return {
      text: `The table could not be built: ${note.reason ?? 'no reason given'}`,
      tone: 'error',
    };
  if (!note.running) return warn('Not running: the Throttle is 0, or the output draws no frames');
  if (note.status === 'preparing') return { text: 'Preparing the table…', tone: 'normal' };
  if (note.status === 'waiting' || !table) return { text: 'Waiting for rows…', tone: 'normal' };
  return { text: rowsText(table), tone: 'normal' };
}

/** The state as it is for the entity selected now: no rows of another one, not even for a frame. */
export function stateForTarget(st: ValueTableState, target: VfxLiveTarget | null): ValueTableState {
  if (sameTarget(st.target, target)) return st;
  return { ...st, target, table: null, frozen: false, note: { kind: 'none' } };
}
