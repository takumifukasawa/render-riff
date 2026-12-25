import { describe, expect, it } from 'vitest';
import { shaderKey } from './export/shader-table';
import {
  pairedCode,
  sdfMaterialFragmentId,
  shaderVariantOf,
  splitPairedCode,
  texturedFragmentId,
} from './shader-variant';

describe('shader variants (M4A)', () => {
  it('names a pair and the textured variant in the fragment id', () => {
    const id = sdfMaterialFragmentId('sphere', 'wood');
    expect(id).toBe('sdfMaterial:sphere:wood');
    const pair = { map: 'sphere', material: 'wood' };
    expect(shaderVariantOf(id)).toEqual({ fragmentId: id, textures: false, pair });
    expect(shaderVariantOf(texturedFragmentId(id))).toEqual({
      fragmentId: id,
      textures: true,
      pair,
    });
    expect(shaderVariantOf('map')).toEqual({ fragmentId: 'map', textures: false, pair: null });
    expect(() => sdfMaterialFragmentId('a:b', 'c')).toThrow(/":"/);
  });

  it('holds both sources in one code', () => {
    for (const [map, material] of [
      ['a', 'b'],
      ['', '1\nx'],
      ['3\n\u{1f600}日', ''],
    ] as const)
      expect(splitPairedCode(pairedCode(map, material))).toEqual({ map, material });
    expect(pairedCode('ab', 'c')).not.toBe(pairedCode('a', 'bc'));
    for (const bad of ['', 'float map', '9\nshort'])
      expect(() => splitPairedCode(bad)).toThrow(/sdfMaterial/);
  });

  it('gives an export key per source and per variant', async () => {
    const id = sdfMaterialFragmentId('sphere', 'wood');
    const requests = [
      { fragmentId: id, code: pairedCode('m', 's') },
      { fragmentId: id, code: pairedCode('m2', 's') },
      { fragmentId: id, code: pairedCode('m', 's2') },
      { fragmentId: texturedFragmentId(id), code: pairedCode('m', 's') },
      { fragmentId: 'map', code: 'm' },
      { fragmentId: texturedFragmentId('map'), code: 'm' },
    ];
    const keys = await Promise.all(requests.map(shaderKey));
    expect(new Set(keys).size).toBe(keys.length);
    expect(keys[3]).toMatch(/^slot\/tex:sdfMaterial:sphere:wood\/[0-9a-f]{64}$/);
  });
});
