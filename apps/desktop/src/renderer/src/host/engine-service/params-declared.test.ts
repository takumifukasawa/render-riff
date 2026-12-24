import { describe, expect, it } from 'vitest';
import {
  createParamRegistry,
  createParamSet,
  defineParams,
  registerParamSet,
  setParam,
  setParamAliases,
} from '@render-riff/params';
import { listDeclaredParams } from './params-declared';

/** TB7b (decision 0029 §6): the output lists its declared params for the Timeline panel. */
describe('params.declared', () => {
  const bloom = createParamSet(
    defineParams('bloom', [
      { id: 'intensity', label: 'Intensity', type: 'float', default: 0.5, min: 0, max: 4 },
      { id: 'tint', label: 'Tint', type: 'color', default: [1, 1, 1] },
      { id: 'on', label: 'On', type: 'bool', default: true },
    ] as const),
  );
  const panic = createParamSet(
    defineParams('panic', [
      { id: 'mode', label: 'Mode', type: 'enum', default: 'off', options: ['off', 'bypass'] },
    ] as const),
  );

  it('lists registries and prefixed sets with type, range, tuple and the current value', () => {
    const reg = createParamRegistry();
    registerParamSet(reg, bloom);
    setParam(bloom, 'intensity', 2);
    const list = listDeclaredParams({
      registries: [reg, null],
      sets: [{ prefix: 'panic', set: panic }],
    });
    expect(list.map((p) => p.id)).toEqual([
      'bloom.intensity',
      'bloom.on',
      'bloom.tint',
      'panic.mode',
    ]);
    expect(list[0]).toEqual({
      id: 'bloom.intensity',
      type: 'float',
      range: { min: 0, max: 4 },
      tuple: 0,
      value: 2,
    });
    expect(list[2]).toMatchObject({ type: 'color', tuple: 3, range: null, value: [1, 1, 1] });
    expect(list[1]).toMatchObject({ type: 'bool', range: null, tuple: 0, value: true });
    expect(list[3]).toMatchObject({ type: 'enum', options: ['off', 'bypass'], value: 'off' });
  });

  it('MT1: a vec3 its shader marks as a colour is listed with the mark', () => {
    const reg = createParamRegistry();
    const vec3 = { type: 'vec3', default: [0, 0, 0] } as const;
    const decls = [
      { ...vec3, id: 'glow', label: 'glow', ui: 'color' },
      { ...vec3, id: 'dir', label: 'dir' },
    ] as const;
    registerParamSet(reg, createParamSet(defineParams('post.scan', decls)));
    const [dir, glow] = listDeclaredParams({ registries: [reg], sets: [] });
    expect(glow).toMatchObject({ id: 'post.scan.glow', type: 'vec3', ui: 'color' });
    expect(dir).not.toHaveProperty('ui');
  });

  it('FU3: a second id is listed after its param, marked `aliasOf`; one that leads nowhere is not', () => {
    const reg = createParamRegistry();
    registerParamSet(reg, bloom);
    setParamAliases(
      reg,
      new Map([
        ['old.level', 'bloom.intensity'],
        ['old.gone', 'nothing.here'],
      ]),
    );
    setParam(bloom, 'intensity', 3);
    const list = listDeclaredParams({ registries: [reg], sets: [] });
    expect(list.filter((p) => p.id.startsWith('old.'))).toEqual([
      {
        id: 'old.level',
        type: 'float',
        range: { min: 0, max: 4 },
        tuple: 0,
        value: 3,
        aliasOf: 'bloom.intensity',
      },
    ]);
    expect(list.filter((p) => p.aliasOf === undefined)).toHaveLength(3);
  });

  it('lists an id met twice once (the first source wins)', () => {
    const a = createParamRegistry();
    registerParamSet(a, bloom);
    const list = listDeclaredParams({ registries: [a, a], sets: [] });
    expect(list.filter((p) => p.id === 'bloom.intensity')).toHaveLength(1);
  });
});
