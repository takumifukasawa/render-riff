import { describe, expect, it } from 'vitest';
import {
  argsProblem,
  enumArgSchema,
  objectArgSchema,
  paletteArgOf,
  validateSchema,
  type CommandArgs,
} from './args-schema';

describe('validateSchema (AI02)', () => {
  it('types, enums and const', () => {
    expect(validateSchema({ type: 'string' }, 'a')).toBeNull();
    expect(validateSchema({ type: 'string' }, 1)).toMatchObject({ path: [], message: /string/ });
    expect(validateSchema({ type: ['string', 'null'] }, null)).toBeNull();
    expect(validateSchema({ type: 'integer' }, 1.5)).not.toBeNull();
    expect(validateSchema({ type: 'number' }, 2)).toBeNull();
    expect(validateSchema(enumArgSchema(['a', 'b']), 'c')?.message).toMatch(/"a", "b"/);
    expect(validateSchema({ const: 3 }, 3)).toBeNull();
    expect(validateSchema({ const: 3 }, 4)).not.toBeNull();
  });

  it('strings, numbers, arrays: bounds and patterns', () => {
    expect(validateSchema({ type: 'string', pattern: '^[a-z]+$' }, 'A')).not.toBeNull();
    expect(validateSchema({ type: 'string', maxLength: 2 }, 'abc')).not.toBeNull();
    expect(validateSchema({ type: 'number', minimum: 0, maximum: 1 }, 2)).not.toBeNull();
    expect(validateSchema({ type: 'array', items: { type: 'number' } }, [1, 'x'])).toMatchObject({
      path: [1],
    });
  });

  it('objects: required, nested path, additionalProperties false', () => {
    const s = objectArgSchema('kind', enumArgSchema(['cube']));
    expect(validateSchema(s, { kind: 'cube' })).toBeNull();
    expect(validateSchema(s, {})).toEqual({ path: ['kind'], message: 'required' });
    expect(validateSchema(s, { kind: 'x' })).toMatchObject({ path: ['kind'] });
    expect(validateSchema(s, { kind: 'cube', more: 1 })).toEqual({
      path: ['more'],
      message: 'unknown property',
    });
    expect(validateSchema(s, { kind: 'cube' }, ['args'])).toBeNull();
    expect(validateSchema(s, {}, ['args'])?.path).toEqual(['args', 'kind']);
  });
});

describe('argsProblem', () => {
  it('no spec: no args only', () => {
    expect(argsProblem(undefined, undefined)).toBeNull();
    expect(argsProblem(undefined, 'x')?.message).toMatch(/no args/);
  });
  it('required vs optional args; check after the schema', () => {
    const spec: CommandArgs = {
      schema: { type: 'string' },
      check: (a) => (a === 'main' ? 'taken' : null),
    };
    expect(argsProblem(spec, undefined)?.message).toMatch(/needs args/);
    expect(argsProblem({ ...spec, optional: true }, undefined)).toBeNull();
    expect(argsProblem(spec, 3)?.message).toMatch(/string/);
    expect(argsProblem(spec, 'main')?.message).toBe('taken');
    expect(argsProblem(spec, 'other')).toBeNull();
  });
});

describe('paletteArgOf: the palette argument is derived from the schema', () => {
  it('a string enum: the word is the args', () => {
    const a = paletteArgOf({ schema: enumArgSchema(['x.json', 'y.json']) });
    expect(a?.values).toEqual(['x.json', 'y.json']);
    expect(a?.toArgs('x.json')).toBe('x.json');
    expect(a?.required).toBe(true);
    expect(a?.free).toBeUndefined();
  });
  it('an object with one required string property: the word is that property', () => {
    const a = paletteArgOf({ schema: objectArgSchema('word', enumArgSchema(['off', 'safe'])) });
    expect(a?.values).toEqual(['off', 'safe']);
    expect(a?.toArgs('safe')).toEqual({ word: 'safe' });
  });
  it('a string without enum is free text, blocked by check then the schema', () => {
    const a = paletteArgOf({
      schema: { type: 'string', pattern: '^[a-z]+$' },
      check: (v) => (v === '' ? 'type a name' : null),
    });
    expect(a?.values).toEqual([]);
    expect(a?.free?.('')).toBe('type a name');
    expect(a?.free?.('A')).toMatch(/match/);
    expect(a?.free?.('ok')).toBeNull();
  });
  it('optional args: the palette may run without the word', () => {
    expect(paletteArgOf({ schema: enumArgSchema(['a']), optional: true })?.required).toBe(false);
  });
  it('other shapes give no palette argument', () => {
    expect(paletteArgOf(undefined)).toBeNull();
    expect(
      paletteArgOf({
        schema: { type: 'object', properties: { text: { type: 'string' } } },
        optional: true,
      }),
    ).toBeNull();
    expect(paletteArgOf({ schema: objectArgSchema('n', { type: 'number' }) })).toBeNull();
  });
});
