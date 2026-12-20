/**
 * The command palette's logic as plain data + functions (K401, decision 0015 Q66; UI in
 * palette/CommandPalette.tsx). Pure and tested: matching, query parsing, argument parsing, the
 * choices after the first space, recents.
 *
 * A query is `<head> [<arg>]`. The head fuzzy-matches an entry (command: title + id; param: id +
 * label). After the first space the arg belongs to the entry that was on top for the head: it is
 * the value of a param (`bloom.intensity 1.5`) or the word of a command that takes one
 * (`panic.set safe`).
 */
import { coerce, type ParamDecl, type ParamValue } from '@render-riff/params';
import type { PaletteArg } from '../commands/args-schema';

export type CommandEntry = {
  kind: 'command';
  /** Unique key of the entry (recents). */
  key: string;
  id: string;
  title: string;
  /** Derived from the command's args schema (commands/args-schema.ts `paletteArgOf`). */
  arg?: PaletteArg;
  /** Null = enabled now; else the text for the greyed row. */
  disabled: string | null;
  /** D14: a toggle's state (null = not a toggle). */
  checked: boolean | null;
};

export type ParamEntry = {
  kind: 'param';
  key: string;
  id: string;
  label: string;
  decl: ParamDecl;
  /** The engine's current value (HUD), undefined while unknown. */
  current: ParamValue | undefined;
  disabled: string | null;
};

export type Entry = CommandEntry | ParamEntry;

export const commandKey = (id: string) => `cmd:${id}`;
export const paramKey = (id: string) => `param:${id}`;

/** `bloom.intensity 1.5` -> head `bloom.intensity`, arg `1.5`; no space -> arg null. */
export function parseQuery(text: string): { head: string; arg: string | null } {
  const t = text.replace(/^\s+/, '');
  const m = /\s/.exec(t);
  if (!m) return { head: t, arg: null };
  return { head: t.slice(0, m.index), arg: t.slice(m.index).trim() };
}

/**
 * Fuzzy score of `query` in `text` (case-insensitive subsequence); null = no match. Higher is
 * better: a prefix, word starts (after `.`, space, `-`, `_` or a camelCase hump) and consecutive
 * letters score more, gaps cost.
 */
export function fuzzyScore(query: string, text: string): number | null {
  const q = query.toLowerCase();
  if (q === '') return 0;
  const lower = text.toLowerCase();
  // best[i] = best score with the current query letter placed at text index i (null = impossible)
  let best: (number | null)[] = [];
  for (let qi = 0; qi < q.length; qi++) {
    const next: (number | null)[] = new Array<number | null>(lower.length).fill(null);
    for (let i = 0; i < lower.length; i++) {
      if (lower[i] !== q[qi]) continue;
      let gain = 1;
      if (isWordStart(text, i)) gain += 3;
      if (i === 0) gain += 3;
      if (qi === 0) {
        next[i] = gain - Math.min(i, 6) * 0.25;
        continue;
      }
      let top: number | null = null;
      for (let p = 0; p < i; p++) {
        const prev = best[p];
        if (prev == null) continue;
        const s = prev + gain + (p === i - 1 ? 4 : 0) - Math.min(i - p - 1, 6) * 0.25;
        if (top === null || s > top) top = s;
      }
      next[i] = top;
    }
    best = next;
  }
  let score: number | null = null;
  for (const v of best) if (v != null && (score === null || v > score)) score = v;
  if (score === null) return null;
  if (lower.startsWith(q)) score += 6;
  if (lower === q) score += 10;
  // shorter haystacks first among equal matches
  return score - lower.length * 0.01;
}

function isWordStart(text: string, i: number): boolean {
  if (i === 0) return true;
  const p = text[i - 1]!;
  if (p === '.' || p === ' ' || p === '-' || p === '_' || p === ':' || p === '(') return true;
  const c = text[i]!;
  return p === p.toLowerCase() && p !== p.toUpperCase() && c !== c.toLowerCase();
}

const haystacks = (e: Entry): string[] =>
  e.kind === 'command' ? [e.title, e.id] : [e.id, e.label];

export function entryScore(head: string, e: Entry): number | null {
  let best: number | null = null;
  for (const h of haystacks(e)) {
    const s = fuzzyScore(head, h);
    if (s !== null && (best === null || s > best)) best = s;
  }
  return best;
}

/**
 * The entries for `head`, best first. Empty head: recents first (most recent first), then
 * commands, then params, each by id. Equal scores keep the entry order given.
 */
export function rankEntries(
  entries: readonly Entry[],
  head: string,
  recents: readonly string[] = [],
): Entry[] {
  if (head === '') {
    const byKey = new Map(entries.map((e) => [e.key, e]));
    const recent = recents.flatMap((k) => byKey.get(k) ?? []);
    const seen = new Set(recent.map((e) => e.key));
    const rest = entries
      .filter((e) => !seen.has(e.key))
      .sort((a, b) =>
        a.kind !== b.kind ? (a.kind === 'command' ? -1 : 1) : a.id.localeCompare(b.id),
      );
    return [...recent, ...rest];
  }
  const scored = entries.flatMap((e, i) => {
    const s = entryScore(head, e);
    // a recent entry wins ties and near-ties a little
    const r = recents.indexOf(e.key);
    return s === null ? [] : [{ e, i, s: s + (r < 0 ? 0 : 0.5 - r * 0.01) }];
  });
  scored.sort((a, b) => b.s - a.s || a.i - b.i);
  return scored.map((x) => x.e);
}

// ---------------------------------------------------------------- param values

const TRUE_WORDS = ['true', 'on', '1', 'yes'];
const FALSE_WORDS = ['false', 'off', '0', 'no'];

export type ParsedValue =
  { ok: true; value: ParamValue; text: string; note: string | null } | { ok: false; error: string };

/** Short display of a value (`1.5`, `on`, `aces`, `1 0.5 0.2`). */
export function formatParamValue(v: ParamValue): string {
  if (typeof v === 'boolean') return v ? 'on' : 'off';
  if (typeof v === 'number') return String(Number(v.toPrecision(6)));
  if (typeof v === 'string') return v;
  return v.map((x) => String(Number(x.toPrecision(4)))).join(' ');
}

/** The valid range of a numeric decl as text (`0..10`), or null. */
export function rangeText(d: ParamDecl): string | null {
  if (d.type === 'float' || d.type === 'int' || d.type === 'vec2' || d.type === 'vec3') {
    if (d.min === undefined && d.max === undefined) return null;
    return `${d.min ?? '-inf'}..${d.max ?? 'inf'}`;
  }
  if (d.type === 'color') return `0..${d.max ?? 1}`;
  return null;
}

/**
 * Parses the text typed after a param id into a value through the declaration's own `coerce`
 * (the validation the inspector / MIDI / `param.set` use: clamped to the range, snapped to the
 * step, an int rounded). `note` says when the value was changed on the way.
 */
export function parseParamValue(decl: ParamDecl, text: string): ParsedValue {
  const t = text.trim();
  if (t === '') return { ok: false, error: 'type a value' };
  let raw: unknown;
  switch (decl.type) {
    case 'float':
    case 'int': {
      const n = Number(t);
      if (!Number.isFinite(n)) return { ok: false, error: 'expected a number' };
      raw = n;
      break;
    }
    case 'bool': {
      const w = t.toLowerCase();
      if (TRUE_WORDS.includes(w)) raw = true;
      else if (FALSE_WORDS.includes(w)) raw = false;
      else return { ok: false, error: 'expected on | off' };
      break;
    }
    case 'enum': {
      const w = t.toLowerCase();
      const exact = decl.options.find((o) => o.toLowerCase() === w);
      const pre = decl.options.filter((o) => o.toLowerCase().startsWith(w));
      const hit = exact ?? (pre.length === 1 ? pre[0] : undefined);
      if (hit === undefined) return { ok: false, error: `expected ${decl.options.join(' | ')}` };
      raw = hit;
      break;
    }
    case 'color':
    case 'vec2':
    case 'vec3': {
      const n = decl.type === 'vec2' ? 2 : 3;
      const parts = t
        .split(/[\s,]+/)
        .filter(Boolean)
        .map(Number);
      if (parts.length !== n || !parts.every(Number.isFinite))
        return { ok: false, error: `expected ${n} numbers` };
      raw = parts;
      break;
    }
  }
  const r = coerce(decl, raw);
  if (!r.ok) return { ok: false, error: r.error };
  const changed =
    typeof raw === 'number' ? r.value !== raw : Array.isArray(raw) && !sameArray(raw, r.value);
  return {
    ok: true,
    value: r.value,
    text: formatParamValue(r.value),
    note: changed ? `adjusted to ${rangeText(decl) ?? 'the allowed values'}` : null,
  };
}

const sameArray = (a: readonly number[], b: ParamValue) =>
  Array.isArray(b) && a.length === b.length && a.every((x, i) => x === b[i]);

// ---------------------------------------------------------------- argument choices

/** What Enter would do after the first space: one row per candidate. */
export type Choice = {
  /** What the arg text becomes when completed (Tab). */
  completion: string;
  /** Shown after the entry id. */
  label: string;
  /** Extra text (clamp note, error). */
  note: string | null;
  /** Null = Enter runs it; else why not. */
  blocked: string | null;
  /** Command: `args` for run; param: the value. */
  payload: unknown;
};

/** Values a param offers by name (bool / enum), else none. */
export function paramValueWords(decl: ParamDecl): readonly string[] {
  if (decl.type === 'bool') return ['on', 'off'];
  if (decl.type === 'enum') return decl.options;
  return [];
}

/**
 * The choices for the arg typed after `entry`. enum / bool / command words: the matching values
 * (all of them for an empty arg); a typed value that is not a word still gets its row (it may be
 * valid). Numbers: one row, the parsed value or the error.
 */
export function argChoices(
  entry: Entry,
  arg: string,
  isEnabled: (args: unknown) => boolean = () => true,
): Choice[] {
  if (entry.kind === 'param') {
    const words = paramValueWords(entry.decl);
    if (words.length > 0) {
      const matching = words.filter((w) => fuzzyScore(arg, w) !== null);
      return (arg === '' ? words : matching).map((w) => {
        const p = parseParamValue(entry.decl, w);
        return {
          completion: w,
          label: w,
          note: null,
          blocked: entry.disabled ?? (p.ok ? null : p.error),
          payload: p.ok ? p.value : null,
        };
      });
    }
    const p = parseParamValue(entry.decl, arg);
    if (!p.ok)
      return [
        {
          completion: arg,
          label: arg === '' ? '' : arg,
          note: p.error,
          blocked: arg === '' ? 'type a value' : p.error,
          payload: null,
        },
      ];
    return [
      {
        completion: p.text,
        label: p.text,
        note: p.note,
        blocked: entry.disabled,
        payload: p.value,
      },
    ];
  }
  const spec = entry.arg;
  if (!spec) {
    return [
      {
        completion: '',
        label: arg,
        note: 'takes no argument',
        blocked: 'takes no argument',
        payload: undefined,
      },
    ];
  }
  const words =
    arg === '' ? [...spec.values] : spec.values.filter((w) => fuzzyScore(arg, w) !== null);
  words.sort((a, b) => (fuzzyScore(arg, b) ?? 0) - (fuzzyScore(arg, a) ?? 0));
  if (arg === '') words.sort((a, b) => spec.values.indexOf(a) - spec.values.indexOf(b));
  const rows = words.map((w): Choice => {
    const args = spec.toArgs(w);
    return {
      completion: w,
      label: w,
      note: null,
      blocked: entry.disabled ?? (isEnabled(args) ? null : 'not available now'),
      payload: args,
    };
  });
  // PB03: free text: the typed word itself (or the hint for an empty one) is a row too
  if (spec.free && !words.includes(arg))
    rows.push({
      completion: arg,
      label: arg,
      note: null,
      blocked: entry.disabled ?? spec.free(arg),
      payload: spec.toArgs(arg),
    });
  return rows;
}

// ---------------------------------------------------------------- recents

export const RECENT_MAX = 8;

/** `key` moved to the front; the list capped. */
export function pushRecent(recents: readonly string[], key: string): string[] {
  return [key, ...recents.filter((k) => k !== key)].slice(0, RECENT_MAX);
}
