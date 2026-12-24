import { describe, expect, it, vi } from 'vitest';
import {
  applyPreset,
  capturePreset,
  defineParams,
  parseControlTargets,
  parseParamsJson,
  parsePresets,
  createParamSet,
  getParam,
  paramValues,
  setParam,
  setParamAny,
  setParamNormalized,
  getParamNormalized,
  subscribeParams,
  loadParamSet,
  snapshotParams,
  paramSetToJSON,
  applyParamValues,
  resetParams,
  createPresetBank,
  savePreset,
  presetNames,
  applyBankPreset,
  presetBankToJSON,
  getPreset,
  putPreset,
  createParamRegistry,
  registerParamSet,
  resolveParam,
  setParamAliases,
  canonicalParamId,
  listParams,
  createControlBindings,
  checkControlBindings,
  applyControlSlots,
  reschemaParamSet,
  holdParam,
  releaseParam,
  writeHeldParam,
  hasParam,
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
    const s = createParamSet(LOOK, { gain: 1.5 });
    expect(getParam(s, 'gain')).toBe(1.5);
    expect(getParam(s, 'mode')).toBe('a');
    expect(getParam(s, 'pos')).toEqual([0, 1, 0]);
    expect(paramValues(s).level).toBe(1);
  });

  it('clamps, snaps and rejects wrong types', () => {
    const s = createParamSet(LOOK);
    setParam(s, 'gain', 7);
    expect(getParam(s, 'gain')).toBe(2);
    setParam(s, 'level', 1.6);
    expect(getParam(s, 'level')).toBe(2);
    setParam(s, 'snap', 0.33);
    expect(getParam(s, 'snap')).toBe(0.3);
    setParam(s, 'offset', [-3, 0.25]);
    expect(getParam(s, 'offset')).toEqual([-1, 0.25]);
    setParam(s, 'tint', [2, -1, 0.5]);
    expect(getParam(s, 'tint')).toEqual([1, 0, 0.5]);
    expect(() => setParamAny(s, 'gain', '1')).toThrow(/finite number/);
    expect(() => setParamAny(s, 'mode', 'z')).toThrow(/one of/);
    expect(() => setParamAny(s, 'nope', 1)).toThrow(/no param/);
    expect(() => setParamAny(s, 'pos', [1, 2])).toThrow(/3 finite numbers/);
  });

  it('normalized get / set for scalars', () => {
    const s = createParamSet(LOOK);
    expect(setParamNormalized(s, 'gain', 0.25)).toBe(true);
    expect(getParam(s, 'gain')).toBe(0.5);
    expect(getParamNormalized(s, 'gain')).toBe(0.25);
    setParamNormalized(s, 'level', 0.8); // 1.6 -> 2
    expect(getParam(s, 'level')).toBe(2);
    setParamNormalized(s, 'gain', 7); // clamped to 1
    expect(getParam(s, 'gain')).toBe(2);
    setParamNormalized(s, 'gain', NaN); // non-finite = 0
    expect(getParam(s, 'gain')).toBe(0);
    setParamNormalized(s, 'on', 0.6);
    expect(getParam(s, 'on')).toBe(true);
    setParamNormalized(s, 'mode', 0.5);
    expect(getParam(s, 'mode')).toBe('b');
    expect(getParamNormalized(s, 'mode')).toBe(0.5);
    expect(setParamNormalized(s, 'pos', 0.5)).toBe(false);
    expect(Number.isNaN(getParamNormalized(s, 'pos'))).toBe(true);
  });

  it('notifies on actual changes only', () => {
    const s = createParamSet(LOOK);
    const cb = vi.fn();
    const off = subscribeParams(s, cb);
    setParam(s, 'gain', 1); // same
    setParam(s, 'gain', 0.5);
    setParam(s, 'pos', [0, 1, 0]); // same tuple
    expect(cb).toHaveBeenCalledTimes(1);
    expect(cb).toHaveBeenCalledWith({ id: 'gain', value: 0.5, previous: 1 });
    off();
    setParam(s, 'gain', 0.25);
    expect(cb).toHaveBeenCalledTimes(1);
  });

  it('round-trips JSON with schema version and validates on load', () => {
    const a = createParamSet(LOOK);
    setParam(a, 'gain', 0.75);
    setParam(a, 'mode', 'c');
    setParam(a, 'pos', [1, 2, 3]);
    const text = JSON.stringify(paramSetToJSON(a));
    const b = createParamSet(LOOK);
    expect(loadParamSet(b, text)).toEqual({
      ok: true,
      applied: expect.arrayContaining(['gain', 'mode', 'pos']),
    });
    expect(snapshotParams(b)).toEqual(snapshotParams(a));

    expect(parseParamsJson({ ...paramSetToJSON(a), version: 2 }).ok).toBe(false);
    expect(loadParamSet(b, { ...paramSetToJSON(a), set: 'other' })).toMatchObject({ ok: false });
    // all-or-nothing
    const bad = { ...paramSetToJSON(a), values: { gain: 0.1, mode: 'zz' } };
    expect(loadParamSet(b, bad)).toMatchObject({
      ok: false,
      errors: ['values.mode: expected one of a | b | c'],
    });
    expect(getParam(b, 'gain')).toBe(0.75);
    // unknown ids: ignored, or errors when strict
    const extra = { ...paramSetToJSON(a), values: { gain: 0.2, removed: 1 } };
    expect(loadParamSet(b, extra, { strict: true }).ok).toBe(false);
    expect(loadParamSet(b, extra).ok).toBe(true);
    expect(getParam(b, 'gain')).toBe(0.2);
    expect(loadParamSet(b, '{nope').ok).toBe(false);
  });

  it('liveOnly skips non-liveSafe params', () => {
    const s = createParamSet(LOOK);
    const r = applyParamValues(s, { mode: 'b', gain: 0.5 }, { liveOnly: true });
    expect(r).toEqual({ ok: true, applied: ['gain'] });
    expect(getParam(s, 'mode')).toBe('a');
  });
});

describe('presets', () => {
  it('capture / apply replace and merge', () => {
    const s = createParamSet(LOOK);
    setParam(s, 'gain', 0.5);
    setParam(s, 'level', 2);
    const p = capturePreset(s, 'half', ['gain']);
    expect(p).toEqual({ name: 'half', values: { gain: 0.5 } });
    setParam(s, 'gain', 2);
    applyPreset(s, p, { mode: 'merge' });
    expect(getParam(s, 'gain')).toBe(0.5);
    expect(getParam(s, 'level')).toBe(2);
    applyPreset(s, p); // replace: level back to default
    expect(getParam(s, 'level')).toBe(1);
  });

  it('bank: save, apply, serialize, parse with validation', () => {
    const s = createParamSet(LOOK);
    const bank = createPresetBank('look');
    setParam(s, 'mode', 'c');
    setParam(s, 'gain', 0.3);
    savePreset(bank, s, 'one');
    resetParams(s);
    savePreset(bank, s, 'zero');
    expect(presetNames(bank)).toEqual(['one', 'zero']);
    expect(applyBankPreset(bank, s, 'one', { liveOnly: true }).ok).toBe(true);
    expect(getParam(s, 'gain')).toBe(0.3);
    expect(getParam(s, 'mode')).toBe('a'); // not liveSafe
    applyBankPreset(bank, s, 'one');
    expect(getParam(s, 'mode')).toBe('c');
    expect(applyBankPreset(bank, s, 'missing').ok).toBe(false);

    const parsed = parsePresets(JSON.stringify(presetBankToJSON(bank)), LOOK.params);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) expect(presetBankToJSON(parsed.bank)).toEqual(presetBankToJSON(bank));
    const broken = {
      ...presetBankToJSON(bank),
      presets: [{ name: 'x', values: { gain: 'loud' } }],
    };
    expect(parsePresets(broken, LOOK.params)).toMatchObject({ ok: false });
    const dup = {
      ...presetBankToJSON(bank),
      presets: [getPreset(bank, 'one'), getPreset(bank, 'one')],
    };
    expect(parsePresets(dup).ok).toBe(false);
    expect(parsePresets({ ...presetBankToJSON(bank), version: 9 }).ok).toBe(false);
    expect(() => savePreset(bank, createParamSet(defineParams('other', [])), 'x')).toThrow();
  });
});

describe('registry + control bindings', () => {
  const VFX = defineParams('vfx.lane', [
    { id: 'throttle', label: 'throttle', type: 'float', default: 0, min: 0, max: 1, midi: true },
    { id: 'size.size', label: 'size', type: 'float', default: 0.004, min: 0, max: 10, midi: true },
  ]);

  it('resolves global ids by the longest namespace', () => {
    const r = createParamRegistry();
    const look = createParamSet(LOOK);
    const lane = createParamSet(VFX);
    registerParamSet(r, look);
    const off = registerParamSet(r, lane, 'vfx.pointcloud');
    expect(resolveParam(r, 'look.gain')?.param).toBe('gain');
    expect(resolveParam(r, 'vfx.pointcloud.size.size')?.set).toBe(lane);
    expect(resolveParam(r, 'vfx.pointcloud.nope')).toBeNull();
    expect(resolveParam(r, 'nothing.gain')).toBeNull();
    expect(() => registerParamSet(r, look)).toThrow(/already/);
    expect(listParams(r).map((x) => x.id)).toContain('vfx.pointcloud.throttle');
    off();
    expect(resolveParam(r, 'vfx.pointcloud.throttle')).toBeNull();
  });

  it('a param follows its slot only when the slot changes', () => {
    const r = createParamRegistry();
    const look = createParamSet(LOOK);
    const lane = createParamSet(VFX);
    registerParamSet(r, look);
    registerParamSet(r, lane, 'vfx.pointcloud');
    const slots = new Float32Array(4);
    const b = createControlBindings(
      r,
      ['vfx.pointcloud.throttle', 'look.gain', null, 'look.mode'],
      slots,
    );
    expect(checkControlBindings(b)).toEqual(['slot 3: look.mode is not midi-bindable']);
    setParam(lane, 'throttle', 1); // e.g. dev flag
    slots[1] = 0.5;
    applyControlSlots(b, slots);
    expect(getParam(lane, 'throttle')).toBe(1); // slot 0 did not change
    expect(getParam(look, 'gain')).toBe(1);
    slots[0] = 0.25;
    applyControlSlots(b, slots);
    expect(getParam(lane, 'throttle')).toBe(0.25);
    setParam(look, 'gain', 2);
    applyControlSlots(b, slots); // no change
    expect(getParam(look, 'gain')).toBe(2);
  });

  it('without initial values the first value of a slot applies; non-bindable targets warn once', () => {
    const r = createParamRegistry();
    const look = createParamSet(LOOK);
    registerParamSet(r, look);
    const warn = vi.fn();
    const b = createControlBindings(r, ['look.gain', 'look.mode'], undefined, { warn });
    applyControlSlots(b, [0, 0.4]);
    applyControlSlots(b, [0, 0.9]);
    expect(getParam(look, 'gain')).toBe(0);
    expect(getParam(look, 'mode')).toBe('a');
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

describe('aliases (FU3: a second id of a param)', () => {
  const schema = defineParams('lane', [
    { id: 'throttle', label: 't', type: 'float', default: 0, min: 0, max: 1, midi: true },
    { id: 'out.size', label: 's', type: 'float', default: 3, min: 1, max: 32, midi: true },
  ]);
  const make = () => {
    const r = createParamRegistry();
    const a = createParamSet(schema);
    const b = createParamSet(schema);
    registerParamSet(r, a, 'vfx.a');
    registerParamSet(r, b, 'vfx.b');
    return { r, a, b };
  };

  it('leads to the param itself (one value, listed once) and follows when the target changes', () => {
    const { r, a, b } = make();
    const to = (x: string) =>
      new Map([
        ['vfx.free.throttle', `vfx.${x}.throttle`],
        ['vfx.free.size', `vfx.${x}.out.size`],
      ]);
    expect(setParamAliases(r, to('a'))).toBe(true);
    expect(setParamAliases(r, to('a'))).toBe(false);
    expect(resolveParam(r, 'vfx.free.throttle')?.set).toBe(a);
    expect(resolveParam(r, 'vfx.free.size')).toMatchObject({ set: a, param: 'out.size' });
    expect(resolveParam(r, 'vfx.free.out.size')).toBeNull(); // only the ids that are named
    expect(canonicalParamId(r, 'vfx.free.size')).toBe('vfx.a.out.size');
    expect(canonicalParamId(r, 'vfx.a.throttle')).toBe('vfx.a.throttle');
    expect(listParams(r).map((p) => p.id)).toEqual([
      'vfx.a.throttle',
      'vfx.a.out.size',
      'vfx.b.throttle',
      'vfx.b.out.size',
    ]);
    setParamAliases(r, to('b'));
    expect(resolveParam(r, 'vfx.free.throttle')?.set).toBe(b);
    setParamAliases(r, new Map());
    expect(resolveParam(r, 'vfx.free.throttle')).toBeNull();
  });

  it('a declared param wins; a target nobody declares resolves to nothing; slots go through', () => {
    const { r, a } = make();
    setParamAliases(r, new Map([['vfx.b.throttle', 'vfx.a.throttle']]));
    expect(resolveParam(r, 'vfx.b.throttle')?.set).not.toBe(a);
    expect(canonicalParamId(r, 'vfx.b.throttle')).toBe('vfx.b.throttle');
    setParamAliases(r, new Map([['vfx.free.throttle', 'vfx.gone.throttle']]));
    expect(resolveParam(r, 'vfx.free.throttle')).toBeNull();
    setParamAliases(r, new Map([['vfx.free.throttle', 'vfx.a.throttle']]));
    applyControlSlots(createControlBindings(r, ['vfx.free.throttle']), [0.5]);
    expect(getParam(a, 'throttle')).toBeCloseTo(0.5);
  });
});

describe('typing (checked by tsc)', () => {
  it('get / set are typed by the declarations', () => {
    const s = createParamSet(LOOK);
    const mode: 'a' | 'b' | 'c' = getParam(s, 'mode');
    const pos: readonly [number, number, number] = getParam(s, 'pos');
    expect([mode, pos.length]).toEqual(['a', 3]);
    // @ts-expect-error unknown id
    expect(() => getParam(s, 'nope')).toThrow();
    // @ts-expect-error wrong value type
    expect(() => setParam(s, 'gain', 'loud')).toThrow();
    // @ts-expect-error not an option
    expect(() => setParam(s, 'mode', 'z')).toThrow();
  });

  it('parsePresets drops undeclared and prototype-polluting keys', () => {
    const text =
      '{"schema":"render-riff.params-presets","version":1,"set":"look","presets":' +
      '[{"name":"p","values":{"gain":0.3,"stray":1,"__proto__":{"polluted":true},' +
      '"constructor":1,"prototype":2}}]}';
    const parsed = parsePresets(text, LOOK.params);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    const values = getPreset(parsed.bank, 'p')!.values;
    expect(Object.keys(values)).toEqual(['gain']);
    expect(Object.getPrototypeOf(values)).toBeNull();
    expect(({} as Record<string, unknown>)['polluted']).toBeUndefined();
    // without decls: unknown ids are kept (forward compat) but never the forbidden keys
    const loose = parsePresets(text);
    expect(loose.ok && Object.keys(getPreset(loose.bank, 'p')!.values).sort()).toEqual([
      'gain',
      'stray',
    ]);
    // applying a preset that carries an own __proto__ never touches the prototype
    const s = createParamSet(LOOK);
    const bank = createPresetBank(LOOK.id);
    putPreset(bank, {
      name: 'q',
      values: JSON.parse('{"__proto__":{"gain":9},"gain":0.2}') as Record<string, number>,
    });
    expect(applyBankPreset(bank, s, 'q').ok).toBe(true);
    expect(getParam(s, 'gain')).toBe(0.2);
  });
});

describe('reschemaParamSet (G1a: a rebuilt VFX lane keeps its ParamSet)', () => {
  const v1 = defineParams('vfx.l', [
    { id: 'a', label: 'a', type: 'float', default: 1, min: 0, max: 10, midi: true },
    { id: 'b', label: 'b', type: 'float', default: 2, min: 0, max: 10 },
    { id: 'gone', label: 'gone', type: 'bool', default: false },
  ] as const);
  const v2 = defineParams('vfx.l', [
    { id: 'new', label: 'new', type: 'float', default: 5, min: 0, max: 10 },
    { id: 'a', label: 'a', type: 'float', default: 1, min: 0, max: 10, midi: true },
    { id: 'b', label: 'b', type: 'float', default: 3, min: 0, max: 10 },
  ] as const);

  it('carries live values of unchanged params; new and re-defaulted ones take the default', () => {
    const p = createParamSet(v1);
    setParamAny(p, 'a', 7);
    setParamAny(p, 'b', 8);
    const heard: string[] = [];
    subscribeParams(p, (c) => heard.push(`${c.id}=${String(c.value)}`));
    holdParam(p, 'gone');
    const r = reschemaParamSet(p, v2);
    expect(r).toEqual({ carried: ['a'], reset: ['b'] });
    expect(p.schema).toBe(v2);
    expect({ ...p.vals }).toEqual({ new: 5, a: 7, b: 3 });
    expect(heard).toEqual(['b=3']);
    expect(p.holds.has('gone')).toBe(false);
    expect(hasParam(p, 'gone')).toBe(false);
  });

  it('M3a: a held param keeps the value the timeline shows; the new default is its base', () => {
    const p = createParamSet(v1);
    holdParam(p, 'b');
    writeHeldParam(p, 'b', 9);
    const heard: string[] = [];
    subscribeParams(p, (c) => heard.push(`${c.id}=${String(c.value)}`));
    expect(reschemaParamSet(p, v2)).toEqual({ carried: ['a'], reset: ['b'] });
    expect(getParam(p, 'b')).toBe(9);
    expect(heard).toEqual([]);
    releaseParam(p, 'b');
    expect(getParam(p, 'b')).toBe(3);
  });

  it('M3a: a narrower range takes the held value and its base in', () => {
    const p = createParamSet(v1);
    setParamAny(p, 'a', 8);
    holdParam(p, 'a');
    writeHeldParam(p, 'a', 9);
    reschemaParamSet(
      p,
      defineParams('vfx.l', [
        { id: 'a', label: 'a', type: 'float', default: 1, min: 0, max: 5, midi: true },
      ]),
    );
    expect(getParam(p, 'a')).toBe(5);
    releaseParam(p, 'a');
    expect(getParam(p, 'a')).toBe(5);
  });

  it('MT1: a param being dragged keeps its live value though its default changed', () => {
    const p = createParamSet(v1);
    setParamAny(p, 'b', 8);
    expect(reschemaParamSet(p, v2, (id) => id === 'b' || id === 'new')).toEqual({
      ...{ carried: ['a', 'b'], reset: [] },
    });
    expect({ ...p.vals }).toEqual({ new: 5, a: 1, b: 8 });
    // under a timeline's hold it is the base that stays
    holdParam(p, 'b');
    writeHeldParam(p, 'b', 9);
    reschemaParamSet(p, v1, (id) => id === 'b');
    expect(getParam(p, 'b')).toBe(9);
    releaseParam(p, 'b');
    expect(getParam(p, 'b')).toBe(8);
  });

  it('a binding by global id follows the set after the reschema', () => {
    const p = createParamSet(v1);
    const r = createParamRegistry();
    registerParamSet(r, p);
    reschemaParamSet(p, v2);
    const b = createControlBindings(r, ['vfx.l.a']);
    applyControlSlots(b, [0.5]);
    expect(getParam(p, 'a')).toBe(5);
  });

  it('rejects another schema id', () => {
    expect(() => reschemaParamSet(createParamSet(v1), defineParams('other', []))).toThrow();
  });
});
