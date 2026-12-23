// VM1: project.json `settings.midi.targets` as plain data: parse, one slot's change, merge.
import { describe, expect, it } from 'vitest';
import {
  effectiveMidiTargets,
  midiTargetsOf,
  parseMidiTargetChange,
  withMidiTarget,
} from './project-midi';

const DEFAULTS = Array.from({ length: 16 }, (_, i) => (i < 12 ? `d.p${i}` : null));

describe('midiTargetsOf', () => {
  it('no setting: no assignment and no problem', () => {
    for (const s of [{}, { midi: {} }, { midi: { other: 1 } }, { midi: { targets: {} } }])
      expect(midiTargetsOf(s)).toEqual({ overrides: {}, problems: [] });
  });

  it('reads ids and null (drives nothing)', () => {
    const r = midiTargetsOf({ midi: { targets: { '0': 'vfx.e-dust.throttle', '15': null } } });
    expect(r).toEqual({ overrides: { 0: 'vfx.e-dust.throttle', 15: null }, problems: [] });
  });

  it('a malformed slot is dropped with a reason, the others stay', () => {
    const r = midiTargetsOf({
      midi: {
        targets: { '1': 7, '2': 'nodot', '3': 'a.\u0001', '4': `a.${'x'.repeat(300)}`, '5': 'a.b' },
      },
    });
    expect(r.overrides).toEqual({ 5: 'a.b' });
    expect(r.problems.map((p) => p.slot)).toEqual([1, 2, 3, 4]);
    expect(r.problems[0]!.reason).toMatch(/param id or null/);
  });

  it('a key that is no slot, and a setting that is no object, are said', () => {
    const r = midiTargetsOf({ midi: { targets: { '16': 'a.b', '01': 'a.b', x: 'a.b' } } });
    expect(r.overrides).toEqual({});
    expect(r.problems.map((p) => p.slot)).toEqual([null, null, null]);
    expect(midiTargetsOf({ midi: 3 }).problems).toHaveLength(1);
    expect(midiTargetsOf({ midi: { targets: ['a.b'] } }).problems).toHaveLength(1);
  });
});

describe('withMidiTarget', () => {
  it('changes one slot and keeps every other key, also ones it cannot read', () => {
    const s = { look: { a: 1 }, midi: { later: true, targets: { '1': 7, '16': 'a.b' } } };
    expect(withMidiTarget(s, 0, { id: 'vfx.e.throttle' }, DEFAULTS)).toEqual({
      look: { a: 1 },
      midi: { later: true, targets: { '0': 'vfx.e.throttle', '1': 7, '16': 'a.b' } },
    });
    expect(s.midi.targets).toEqual({ '1': 7, '16': 'a.b' }); // not mutated
  });

  it('the default (asked for, or the same id) is stored as no entry; empty parts go', () => {
    const s = { x: 1, midi: { targets: { '0': 'a.b' } } };
    expect(withMidiTarget(s, 0, 'default', DEFAULTS)).toEqual({ x: 1 });
    expect(withMidiTarget(s, 0, { id: 'd.p0' }, DEFAULTS)).toEqual({ x: 1 });
    // slot 12 drives nothing by default
    expect(
      withMidiTarget({ midi: { targets: { '12': 'a.b' } } }, 12, { id: null }, DEFAULTS),
    ).toEqual({});
    expect(withMidiTarget({}, 0, { id: null }, DEFAULTS)).toEqual({
      midi: { targets: { '0': null } },
    });
  });

  it('nothing to change: the same object (nothing is written)', () => {
    const s = { midi: { targets: { '0': 'a.b' } } };
    expect(withMidiTarget(s, 0, { id: 'a.b' }, DEFAULTS)).toBe(s);
    expect(withMidiTarget(s, 1, 'default', DEFAULTS)).toBe(s);
  });
});

describe('effectiveMidiTargets', () => {
  it('assignments over the defaults; a malformed slot has its default', () => {
    const e = effectiveMidiTargets(
      DEFAULTS,
      midiTargetsOf({ midi: { targets: { '0': 'a.b', '1': null, '2': 5, '13': 'a.b' } } }),
    );
    expect(e.targets.slice(0, 4)).toEqual(['a.b', null, 'd.p2', 'd.p3']);
    expect(e.targets[13]).toBe('a.b'); // two slots may name the same param
    expect(e.custom.slice(0, 4)).toEqual([true, true, false, false]);
    expect(e.problems).toHaveLength(1);
  });
});

it('parseMidiTargetChange: a param id, nothing, the default; anything else is refused', () => {
  expect(parseMidiTargetChange('default')).toBe('default');
  expect(parseMidiTargetChange({ id: null, x: 1 })).toEqual({ id: null });
  expect(parseMidiTargetChange({ id: 'a.b' })).toEqual({ id: 'a.b' });
  for (const v of [undefined, null, 'a.b', {}, { id: 4 }, { id: 'nodot' }, { id: undefined }])
    expect(parseMidiTargetChange(v)).toBeNull();
});
