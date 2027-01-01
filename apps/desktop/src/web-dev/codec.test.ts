import { expect, it } from 'vitest';
import { decodeIpc, encodeIpc } from './codec';

const trip = (v: unknown) => decodeIpc(JSON.parse(JSON.stringify(encodeIpc(v))));

it('carries what the app sends over IPC unchanged', () => {
  const v = {
    args: ['default', undefined, null],
    numbers: [1.5, NaN, Infinity, -Infinity, -0],
    bytes: new Uint8Array([0, 1, 254, 255]),
    nested: { on: true, missing: undefined },
    tagged: { $rr: 'undefined' },
  };
  expect(trip(v)).toStrictEqual(v);
});

it('carries a file larger than one call can spread', () => {
  const big = new Uint8Array(300_000).map((_, i) => i % 251);
  expect(trip(big)).toEqual(big);
});

it('refuses a value it would change', () => {
  expect(() => encodeIpc(new Map())).toThrow('cannot carry');
  expect(() => encodeIpc({ at: new Date() })).toThrow('cannot carry');
});
