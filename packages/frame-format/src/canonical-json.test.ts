import { describe, expect, it } from 'vitest';
import { canonicalJson } from './canonical-json';

describe('canonicalJson', () => {
  it('sorts keys recursively, drops undefined, keeps array order, no whitespace', () => {
    expect(canonicalJson({ b: 1, a: { d: [3, 1], c: 'x' }, z: undefined })).toBe(
      '{"a":{"c":"x","d":[3,1]},"b":1}',
    );
  });

  it('formats numbers the ECMAScript way (Swift mirrors this)', () => {
    const cases: [number, string][] = [
      [0, '0'],
      [-0, '0'],
      [5, '5'],
      [0.1, '0.1'],
      [1e-7, '1e-7'],
      [0.000001, '0.000001'],
      [1e21, '1e+21'],
      [1e20, '100000000000000000000'],
      [1764000000123.25, '1764000000123.25'],
      [-0.7071067811865476, '-0.7071067811865476'],
      [Number.MAX_SAFE_INTEGER, '9007199254740991'],
    ];
    for (const [n, s] of cases) expect(canonicalJson(n)).toBe(s);
  });

  it('escapes strings like JSON.stringify', () => {
    expect(canonicalJson('a"b\\c\n\u0001é')).toBe('"a\\"b\\\\c\\n\\u0001é"');
  });

  it('rejects non-finite numbers', () => {
    expect(() => canonicalJson({ a: Number.NaN })).toThrow();
    expect(() => canonicalJson(Infinity)).toThrow();
  });
});
