import { describe, expect, it } from 'vitest';
import type { ParamDecl } from '@render-riff/params';
import {
  argChoices,
  commandKey,
  fuzzyScore,
  paramKey,
  parseParamValue,
  parseQuery,
  pushRecent,
  rankEntries,
  RECENT_MAX,
  type CommandEntry,
  type Entry,
  type ParamEntry,
} from './palette-model';

const cmd = (id: string, title: string, extra: Partial<CommandEntry> = {}): CommandEntry => ({
  kind: 'command',
  key: commandKey(id),
  id,
  title,
  disabled: null,
  checked: null,
  ...extra,
});
const param = (id: string, label: string, decl: ParamDecl, current?: number): ParamEntry => ({
  kind: 'param',
  key: paramKey(id),
  id,
  label,
  decl,
  current,
  disabled: null,
});

const INTENSITY: ParamDecl = {
  id: 'intensity',
  label: 'intensity',
  type: 'float',
  default: 1,
  min: 0,
  max: 10,
};
const LEVELS: ParamDecl = {
  id: 'levels',
  label: 'levels',
  type: 'int',
  default: 7,
  min: 1,
  max: 9,
};
const ENABLED: ParamDecl = { id: 'enabled', label: 'bloom', type: 'bool', default: true };
const MODE: ParamDecl = {
  id: 'mode',
  label: 'tonemap',
  type: 'enum',
  default: 'aces',
  options: ['aces', 'narkowicz', 'neutral', 'none'],
};
const TINT: ParamDecl = { id: 'tint', label: 'tint', type: 'color', default: [1, 1, 1] };

describe('parseQuery', () => {
  it('splits the head from the argument at the first space', () => {
    expect(parseQuery('bloom.intensity 1.5')).toEqual({ head: 'bloom.intensity', arg: '1.5' });
    expect(parseQuery('panic.set  safe ')).toEqual({ head: 'panic.set', arg: 'safe' });
    expect(parseQuery('  bloom')).toEqual({ head: 'bloom', arg: null });
    expect(parseQuery('bloom ')).toEqual({ head: 'bloom', arg: '' });
    expect(parseQuery('')).toEqual({ head: '', arg: null });
    expect(parseQuery('tint 1 0.5 0')).toEqual({ head: 'tint', arg: '1 0.5 0' });
  });
});

describe('fuzzyScore', () => {
  it('matches subsequences case-insensitively, null otherwise', () => {
    expect(fuzzyScore('bi', 'bloom.intensity')).not.toBeNull();
    expect(fuzzyScore('BLOOM', 'bloom.intensity')).not.toBeNull();
    expect(fuzzyScore('xyz', 'bloom.intensity')).toBeNull();
    expect(fuzzyScore('', 'anything')).toBe(0);
    // a later word start of the same letter must not hide an earlier usable one
    expect(fuzzyScore('tonemap.mode', 'tonemap.mode')).not.toBeNull();
    expect(fuzzyScore('bloom.int', 'bloom.intensity')).not.toBeNull();
    expect(fuzzyScore('tm', 'tonemap.mode')).not.toBeNull();
  });
  it('prefers prefixes, consecutive letters and word starts', () => {
    const s = (q: string, t: string) => fuzzyScore(q, t)!;
    expect(s('bloom', 'bloom.intensity')).toBeGreaterThan(s('bloom', 'a.b.l.o.o.m'));
    expect(s('bi', 'bloom.intensity')).toBeGreaterThan(
      s('bi', 'tonemap.exposure.bi'.replace('bi', 'xbxi')),
    );
    expect(s('int', 'bloom.intensity')).toBeGreaterThan(s('int', 'bloom.s.i.n.t'));
  });
});

describe('rankEntries', () => {
  const entries: Entry[] = [
    cmd('panic.bypass', 'Panic: Safe'),
    cmd('layout.toggleShowProduction', 'Switch layout (Show / Production)'),
    param('bloom.intensity', 'intensity', INTENSITY),
    param('bloom.threshold', 'threshold', INTENSITY),
    param('tonemap.mode', 'tonemap', MODE),
  ];
  it('matches a command by title and by id', () => {
    expect(rankEntries(entries, 'safe')[0]!.id).toBe('panic.bypass');
    expect(rankEntries(entries, 'panic.by')[0]!.id).toBe('panic.bypass');
    expect(rankEntries(entries, 'layout')[0]!.id).toBe('layout.toggleShowProduction');
  });
  it('matches a param by id and by label', () => {
    expect(rankEntries(entries, 'bloom.int')[0]!.id).toBe('bloom.intensity');
    expect(rankEntries(entries, 'tonemap')[0]!.id).toBe('tonemap.mode');
    expect(rankEntries(entries, 'inten').map((e) => e.id)).toContain('bloom.intensity');
  });
  it('lists nothing for a query without a match', () => {
    expect(rankEntries(entries, 'zzzq')).toEqual([]);
  });
  it('empty query: recent entries first, most recent first, then commands, then params', () => {
    const ids = rankEntries(entries, '', [
      paramKey('tonemap.mode'),
      commandKey('panic.bypass'),
    ]).map((e) => e.id);
    expect(ids).toEqual([
      'tonemap.mode',
      'panic.bypass',
      'layout.toggleShowProduction',
      'bloom.intensity',
      'bloom.threshold',
    ]);
  });
  it('ignores recents that no longer exist', () => {
    expect(rankEntries(entries, '', ['cmd:gone'])).toHaveLength(entries.length);
  });
});

describe('parseParamValue', () => {
  it('clamps a float to the range and says so', () => {
    const r = parseParamValue(INTENSITY, '1.5');
    expect(r).toMatchObject({ ok: true, value: 1.5, note: null });
    expect(parseParamValue(INTENSITY, '99')).toMatchObject({ ok: true, value: 10 });
    const hi = parseParamValue(INTENSITY, '99');
    expect(hi.ok && hi.note).toMatch(/0\.\.10/);
    expect(parseParamValue(INTENSITY, '-3')).toMatchObject({ ok: true, value: 0 });
  });
  it('rounds an int', () => {
    expect(parseParamValue(LEVELS, '4.6')).toMatchObject({ ok: true, value: 5 });
    expect(parseParamValue(LEVELS, '40')).toMatchObject({ ok: true, value: 9 });
  });
  it('rejects non-numbers and empty text', () => {
    expect(parseParamValue(INTENSITY, 'abc').ok).toBe(false);
    expect(parseParamValue(INTENSITY, '').ok).toBe(false);
    expect(parseParamValue(INTENSITY, 'Infinity').ok).toBe(false);
  });
  it('bool: on / off / true / false / 1 / 0', () => {
    for (const w of ['on', 'true', '1', 'ON'])
      expect(parseParamValue(ENABLED, w)).toMatchObject({ ok: true, value: true });
    for (const w of ['off', 'false', '0'])
      expect(parseParamValue(ENABLED, w)).toMatchObject({ ok: true, value: false });
    expect(parseParamValue(ENABLED, 'maybe').ok).toBe(false);
  });
  it('enum: an option or its unique prefix', () => {
    expect(parseParamValue(MODE, 'neutral')).toMatchObject({ ok: true, value: 'neutral' });
    expect(parseParamValue(MODE, 'nar')).toMatchObject({ ok: true, value: 'narkowicz' });
    expect(parseParamValue(MODE, 'n').ok).toBe(false); // ambiguous
    expect(parseParamValue(MODE, 'zzz').ok).toBe(false);
  });
  it('color / vec: the right number of numbers, clamped', () => {
    expect(parseParamValue(TINT, '1 0.5 0')).toMatchObject({ ok: true, value: [1, 0.5, 0] });
    expect(parseParamValue(TINT, '1, 2, -1')).toMatchObject({ ok: true, value: [1, 1, 0] });
    expect(parseParamValue(TINT, '1 0.5').ok).toBe(false);
  });
});

describe('argChoices', () => {
  it('a command offers its values, filtered by the typed text', () => {
    const e = cmd('panic.set', 'Panic: set', {
      arg: { values: ['off', 'safe', 'blackout'], toArgs: (v) => ({ mode: v }) },
    });
    expect(argChoices(e, '').map((c) => c.label)).toEqual(['off', 'safe', 'blackout']);
    expect(argChoices(e, 'sa').map((c) => c.label)).toEqual(['safe']);
    expect(argChoices(e, 'sa')[0]).toMatchObject({ payload: { mode: 'safe' }, blocked: null });
    expect(argChoices(e, 'zz')).toEqual([]);
  });
  it('a command value that is not enabled is blocked', () => {
    const e = cmd('test.pick', 'Editor look', {
      arg: { values: ['1', '2'], toArgs: (v) => ({ index: Number(v) - 1 }) },
    });
    const ch = argChoices(e, '', (a) => (a as { index: number }).index === 0);
    expect(ch.map((c) => c.blocked)).toEqual([null, 'not available now']);
  });
  it('PB03: a free-text argument offers the typed word, blocked by its problem', () => {
    const e = cmd('scene.new', 'New Scene...', {
      arg: {
        values: [],
        toArgs: (v) => v,
        required: true,
        free: (t) => (t === '' ? 'type a scene name' : t === 'main' ? 'exists' : null),
      },
    });
    expect(argChoices(e, '')).toEqual([
      { completion: '', label: '', note: null, blocked: 'type a scene name', payload: '' },
    ]);
    expect(argChoices(e, 'fresh')).toEqual([
      { completion: 'fresh', label: 'fresh', note: null, blocked: null, payload: 'fresh' },
    ]);
    expect(argChoices(e, 'main')[0]!.blocked).toBe('exists');
  });
  it('a command without an argument blocks one', () => {
    expect(argChoices(cmd('editor.apply', 'Apply'), 'x')[0]!.blocked).toBe('takes no argument');
  });
  it('a disabled command blocks every choice', () => {
    const e = cmd('panic.set', 'Panic', {
      disabled: 'nope',
      arg: { values: ['off'], toArgs: (v) => v },
    });
    expect(argChoices(e, '')[0]!.blocked).toBe('nope');
  });
  it('a number param gives one row with the clamped value', () => {
    const ch = argChoices(param('bloom.intensity', 'intensity', INTENSITY, 1), '99');
    expect(ch).toHaveLength(1);
    expect(ch[0]).toMatchObject({ payload: 10, blocked: null });
    expect(ch[0]!.note).toMatch(/adjusted/);
  });
  it('a number param with no or bad text is blocked', () => {
    const e = param('bloom.intensity', 'intensity', INTENSITY, 1);
    expect(argChoices(e, '')[0]!.blocked).toBe('type a value');
    expect(argChoices(e, 'x')[0]!.blocked).toMatch(/number/);
  });
  it('bool and enum params offer their values', () => {
    expect(argChoices(param('bloom.enabled', 'bloom', ENABLED), '').map((c) => c.label)).toEqual([
      'on',
      'off',
    ]);
    const m = argChoices(param('tonemap.mode', 'tonemap', MODE), 'ne');
    expect(m.map((c) => c.label)).toEqual(['neutral', 'none']);
    expect(m[0]).toMatchObject({ payload: 'neutral', blocked: null });
  });
  it('a disabled param blocks its choices with the reason', () => {
    const e = { ...param('lighting.x', 'x', INTENSITY), disabled: 'Stage 3 view is closed' };
    expect(argChoices(e, '2')[0]!.blocked).toBe('Stage 3 view is closed');
  });
});

describe('pushRecent', () => {
  it('moves to the front without duplicates and caps the list', () => {
    expect(pushRecent(['a', 'b', 'c'], 'b')).toEqual(['b', 'a', 'c']);
    const many = Array.from({ length: RECENT_MAX + 3 }, (_, i) => `k${i}`);
    expect(pushRecent(many, 'new')).toHaveLength(RECENT_MAX);
    expect(pushRecent(many, 'new')[0]).toBe('new');
  });
});
