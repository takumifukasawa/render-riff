import { describe, expect, it, vi } from 'vitest';
import {
  applyPreset,
  capturePreset,
  ControlBindings,
  defineParams,
  ParamRegistry,
  ParamSet,
  parseControlTargets,
  parseParamsJson,
  parsePresets,
  PresetBank,
} from './index';

const LOOK = defineParams('look', [
  { id: 'gain', label: 'gain', type: 'float', default: 1, min: 0, max: 2, midi: true },
  { id: 'level', label: 'level', type: 'int', default: 1, min: 0, max: 2, midi: true },
  { id: 'snap', label: 'snap', type: 'float', default: 0.5, min: 0, max: 1, step: 0.1 },
  { id: 'on', label: 'on', type: 'bool', default: false, midi: true },
  {
    id: 'mode',
    label: 'mode',
    type: 'enum',
    default: 'a',
    options: ['a', 'b', 'c'],
    liveSafe: false,
  },
  { id: 'tint', label: 'tint', type: 'color', default: [1, 0.5, 0] },
  { id: 'offset', label: 'offset', type: 'vec2', default: [0, 0], min: -1, max: 1 },
  { id: 'pos', label: 'pos', type: 'vec3', default: [0, 1, 0], unit: 'm', group: 'xform' },
]);

describe('defineParams', () => {
  it('rejects invalid declarations', () => {
    expect(() =>
      defineParams('x', [{ id: '1a', label: 'x', type: 'bool', default: true }]),
    ).toThrow(/invalid id/);
    expect(() =>
      defineParams('x', [
        { id: 'a', label: 'a', type: 'bool', default: true },
        { id: 'a', label: 'a', type: 'bool', default: true },
      ]),
    ).toThrow(/duplicate/);
    expect(() =>
      defineParams('x', [{ id: 'a', label: 'a', type: 'float', default: 0, midi: true }]),
    ).toThrow(/needs min and max/);
    expect(() =>
      defineParams('x', [{ id: 'a', label: 'a', type: 'enum', default: 'z', options: ['a'] }]),
    ).toThrow(/default/);
    expect(() =>
      defineParams('x', [{ id: 'a', label: 'a', type: 'float', default: 0, min: 2, max: 1 }]),
    ).toThrow(/min > max/);
    expect(() =>
      defineParams('x', [{ id: 'a', label: 'a', type: 'vec2', default: [0, 0], midi: true }]),
    ).toThrow(/not a scalar/);
  });
});

describe('ParamSet', () => {
  it('starts at defaults (with optional initial values) and reads typed values', () => {
    const s = new ParamSet(LOOK, { gain: 1.5 });
    expect(s.get('gain')).toBe(1.5);
    expect(s.get('mode')).toBe('a');
    expect(s.get('pos')).toEqual([0, 1, 0]);
    expect(s.values().level).toBe(1);
  });

  it('clamps, snaps and rejects wrong types', () => {
    const s = new ParamSet(LOOK);
    s.set('gain', 7);
    expect(s.get('gain')).toBe(2);
    s.set('level', 1.6);
    expect(s.get('level')).toBe(2);
    s.set('snap', 0.33);
    expect(s.get('snap')).toBe(0.3);
    s.set('offset', [-3, 0.25]);
    expect(s.get('offset')).toEqual([-1, 0.25]);
    s.set('tint', [2, -1, 0.5]);
    expect(s.get('tint')).toEqual([1, 0, 0.5]);
    expect(() => s.setAny('gain', '1')).toThrow(/finite number/);
    expect(() => s.setAny('mode', 'z')).toThrow(/one of/);
    expect(() => s.setAny('nope', 1)).toThrow(/no param/);
    expect(() => s.setAny('pos', [1, 2])).toThrow(/3 finite numbers/);
  });

  it('normalized get / set for scalars', () => {
    const s = new ParamSet(LOOK);
    expect(s.setNormalized('gain', 0.25)).toBe(true);
    expect(s.get('gain')).toBe(0.5);
    expect(s.getNormalized('gain')).toBe(0.25);
    s.setNormalized('level', 0.8); // 1.6 -> 2
    expect(s.get('level')).toBe(2);
    s.setNormalized('gain', 7); // clamped to 1
    expect(s.get('gain')).toBe(2);
    s.setNormalized('gain', NaN); // non-finite = 0
    expect(s.get('gain')).toBe(0);
    s.setNormalized('on', 0.6);
    expect(s.get('on')).toBe(true);
    s.setNormalized('mode', 0.5);
    expect(s.get('mode')).toBe('b');
    expect(s.getNormalized('mode')).toBe(0.5);
    expect(s.setNormalized('pos', 0.5)).toBe(false);
    expect(Number.isNaN(s.getNormalized('pos'))).toBe(true);
  });

  it('notifies on actual changes only', () => {
    const s = new ParamSet(LOOK);
    const cb = vi.fn();
    const off = s.subscribe(cb);
    s.set('gain', 1); // same
    s.set('gain', 0.5);
    s.set('pos', [0, 1, 0]); // same tuple
    expect(cb).toHaveBeenCalledTimes(1);
    expect(cb).toHaveBeenCalledWith({ id: 'gain', value: 0.5, previous: 1 });
    off();
    s.set('gain', 0.25);
    expect(cb).toHaveBeenCalledTimes(1);
  });

  it('round-trips JSON with schema version and validates on load', () => {
    const a = new ParamSet(LOOK);
    a.set('gain', 0.75);
    a.set('mode', 'c');
    a.set('pos', [1, 2, 3]);
    const text = JSON.stringify(a);
    const b = new ParamSet(LOOK);
    expect(b.load(text)).toEqual({
      ok: true,
      applied: expect.arrayContaining(['gain', 'mode', 'pos']),
    });
    expect(b.snapshot()).toEqual(a.snapshot());

    expect(parseParamsJson({ ...a.toJSON(), version: 2 }).ok).toBe(false);
    expect(b.load({ ...a.toJSON(), set: 'other' })).toMatchObject({ ok: false });
    // all-or-nothing
    const bad = { ...a.toJSON(), values: { gain: 0.1, mode: 'zz' } };
    expect(b.load(bad)).toMatchObject({
      ok: false,
      errors: ['values.mode: expected one of a | b | c'],
    });
    expect(b.get('gain')).toBe(0.75);
    // unknown ids: ignored, or errors when strict
    const extra = { ...a.toJSON(), values: { gain: 0.2, removed: 1 } };
    expect(b.load(extra, { strict: true }).ok).toBe(false);
    expect(b.load(extra).ok).toBe(true);
    expect(b.get('gain')).toBe(0.2);
    expect(b.load('{nope').ok).toBe(false);
  });

  it('liveOnly skips non-liveSafe params', () => {
    const s = new ParamSet(LOOK);
    const r = s.applyValues({ mode: 'b', gain: 0.5 }, { liveOnly: true });
    expect(r).toEqual({ ok: true, applied: ['gain'] });
    expect(s.get('mode')).toBe('a');
  });
});

describe('presets', () => {
  it('capture / apply replace and merge', () => {
    const s = new ParamSet(LOOK);
    s.set('gain', 0.5);
    s.set('level', 2);
    const p = capturePreset(s, 'half', ['gain']);
    expect(p).toEqual({ name: 'half', values: { gain: 0.5 } });
    s.set('gain', 2);
    applyPreset(s, p, { mode: 'merge' });
    expect(s.get('gain')).toBe(0.5);
    expect(s.get('level')).toBe(2);
    applyPreset(s, p); // replace: level back to default
    expect(s.get('level')).toBe(1);
  });

  it('bank: save, apply, serialize, parse with validation', () => {
    const s = new ParamSet(LOOK);
    const bank = new PresetBank('look');
    s.set('mode', 'c');
    s.set('gain', 0.3);
    bank.save(s, 'one');
    s.reset();
    bank.save(s, 'zero');
    expect(bank.names()).toEqual(['one', 'zero']);
    expect(bank.apply(s, 'one', { liveOnly: true }).ok).toBe(true);
    expect(s.get('gain')).toBe(0.3);
    expect(s.get('mode')).toBe('a'); // not liveSafe
    bank.apply(s, 'one');
    expect(s.get('mode')).toBe('c');
    expect(bank.apply(s, 'missing').ok).toBe(false);

    const parsed = parsePresets(JSON.stringify(bank), LOOK.params);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) expect(parsed.bank.toJSON()).toEqual(bank.toJSON());
    const broken = { ...bank.toJSON(), presets: [{ name: 'x', values: { gain: 'loud' } }] };
    expect(parsePresets(broken, LOOK.params)).toMatchObject({ ok: false });
    const dup = { ...bank.toJSON(), presets: [bank.get('one'), bank.get('one')] };
    expect(parsePresets(dup).ok).toBe(false);
    expect(parsePresets({ ...bank.toJSON(), version: 9 }).ok).toBe(false);
    expect(() => bank.save(new ParamSet(defineParams('other', [])), 'x')).toThrow();
  });
});

describe('registry + control bindings', () => {
  const VFX = defineParams('vfx.lane', [
    { id: 'throttle', label: 'throttle', type: 'float', default: 0, min: 0, max: 1, midi: true },
    { id: 'size.size', label: 'size', type: 'float', default: 0.004, min: 0, max: 10, midi: true },
  ]);

  it('resolves global ids by the longest namespace', () => {
    const r = new ParamRegistry();
    const look = new ParamSet(LOOK);
    const lane = new ParamSet(VFX);
    r.register(look);
    const off = r.register(lane, 'vfx.pointcloud');
    expect(r.resolve('look.gain')?.param).toBe('gain');
    expect(r.resolve('vfx.pointcloud.size.size')?.set).toBe(lane);
    expect(r.resolve('vfx.pointcloud.nope')).toBeNull();
    expect(r.resolve('nothing.gain')).toBeNull();
    expect(() => r.register(look)).toThrow(/already/);
    expect(r.list().map((x) => x.id)).toContain('vfx.pointcloud.throttle');
    off();
    expect(r.resolve('vfx.pointcloud.throttle')).toBeNull();
  });

  it('a param follows its slot only when the slot changes', () => {
    const r = new ParamRegistry();
    const look = new ParamSet(LOOK);
    const lane = new ParamSet(VFX);
    r.register(look);
    r.register(lane, 'vfx.pointcloud');
    const slots = new Float32Array(4);
    const b = new ControlBindings(
      r,
      ['vfx.pointcloud.throttle', 'look.gain', null, 'look.mode'],
      slots,
    );
    expect(b.check()).toEqual(['slot 3: look.mode is not midi-bindable']);
    lane.set('throttle', 1); // e.g. dev flag
    slots[1] = 0.5;
    b.apply(slots);
    expect(lane.get('throttle')).toBe(1); // slot 0 did not change
    expect(look.get('gain')).toBe(1);
    slots[0] = 0.25;
    b.apply(slots);
    expect(lane.get('throttle')).toBe(0.25);
    look.set('gain', 2);
    b.apply(slots); // no change
    expect(look.get('gain')).toBe(2);
  });

  it('without initial values the first value of a slot applies; non-bindable targets warn once', () => {
    const r = new ParamRegistry();
    const look = new ParamSet(LOOK);
    r.register(look);
    const warn = vi.fn();
    const b = new ControlBindings(r, ['look.gain', 'look.mode'], undefined, { warn });
    b.apply([0, 0.4]);
    b.apply([0, 0.9]);
    expect(look.get('gain')).toBe(0);
    expect(look.get('mode')).toBe('a');
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('parses control target files', () => {
    expect(parseControlTargets('{"version":1,"slots":["a.b",null]}', 2)).toEqual({
      ok: true,
      targets: ['a.b', null],
    });
    expect(parseControlTargets({ version: 1, slots: ['a'] }, 2).ok).toBe(false);
    expect(parseControlTargets({ version: 1, slots: [3, null] }, 2).ok).toBe(false);
    expect(parseControlTargets('x', 2).ok).toBe(false);
  });
});

describe('typing (checked by tsc)', () => {
  it('get / set are typed by the declarations', () => {
    const s = new ParamSet(LOOK);
    const mode: 'a' | 'b' | 'c' = s.get('mode');
    const pos: readonly [number, number, number] = s.get('pos');
    expect([mode, pos.length]).toEqual(['a', 3]);
    // @ts-expect-error unknown id
    expect(() => s.get('nope')).toThrow();
    // @ts-expect-error wrong value type
    expect(() => s.set('gain', 'loud')).toThrow();
    // @ts-expect-error not an option
    expect(() => s.set('mode', 'z')).toThrow();
  });

  it('parsePresets drops undeclared and prototype-polluting keys', () => {
    const text =
      '{"schema":"render-riff.params-presets","version":1,"set":"look","presets":' +
      '[{"name":"p","values":{"gain":0.3,"stray":1,"__proto__":{"polluted":true},' +
      '"constructor":1,"prototype":2}}]}';
    const parsed = parsePresets(text, LOOK.params);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    const values = parsed.bank.get('p')!.values;
    expect(Object.keys(values)).toEqual(['gain']);
    expect(Object.getPrototypeOf(values)).toBeNull();
    expect(({} as Record<string, unknown>)['polluted']).toBeUndefined();
    // without decls: unknown ids are kept (forward compat) but never the forbidden keys
    const loose = parsePresets(text);
    expect(loose.ok && Object.keys(loose.bank.get('p')!.values).sort()).toEqual(['gain', 'stray']);
    // applying a preset that carries an own __proto__ never touches the prototype
    const s = new ParamSet(LOOK);
    const bank = new PresetBank(LOOK.id);
    bank.put({
      name: 'q',
      values: JSON.parse('{"__proto__":{"gain":9},"gain":0.2}') as Record<string, number>,
    });
    expect(bank.apply(s, 'q').ok).toBe(true);
    expect(s.get('gain')).toBe(0.2);
  });
});
