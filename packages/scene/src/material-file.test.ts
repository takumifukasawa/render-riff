// M2b-1: `materials/<id>.material.json`: names, what parses, the messages, the stored text.
import { describe, expect, it } from 'vitest';
import {
  materialFileName,
  materialIdOfFile,
  materialTextureUses,
  parseMaterialFile,
  serializeMaterialFile,
  type MaterialFile,
} from './index';

const parse = (json: unknown, file = 'stripes.material.json') =>
  parseMaterialFile(file, typeof json === 'string' ? json : JSON.stringify(json));
const base = { version: 1, id: 'stripes' };
const error = (json: unknown, file?: string): string => {
  const r = parse(json, file);
  expect(r.ok).toBe(false);
  return r.ok ? '' : r.error;
};

describe('material file names', () => {
  it('id <-> <id>.material.json', () => {
    expect(materialFileName('a-b_1')).toBe('a-b_1.material.json');
    expect(materialIdOfFile('a-b_1.material.json')).toBe('a-b_1');
    for (const f of ['a.glsl', '.material.json', 'a.b.material.json', '../a.material.json'])
      expect(materialIdOfFile(f), f).toBeNull();
    expect(() => materialFileName('a/b')).toThrow(/invalid material id "a\/b"/);
  });
});

describe('parseMaterialFile', () => {
  it('reads a file; shader and values are optional', () => {
    expect(parse(base)).toEqual({ ok: true, file: base });
    const full = {
      ...base,
      shader: 'stripes.glsl',
      values: { color: [1, 0.4, 0.1], width: 0.1, flip: true },
    };
    expect(parse(full)).toEqual({ ok: true, file: full });
  });

  it.each<[string, unknown, RegExp]>([
    ['not JSON', '{', /not JSON/],
    ['not an object', [], /expected an object/],
    ['no version', { id: 'stripes' }, /version: expected 1/],
    ['a string version', { ...base, version: '1' }, /version: expected 1/],
    ['a newer version', { ...base, version: 2 }, /version: 2 is newer .*reads 1/],
    ['a newer version with new keys', { version: 2, new: 1 }, /version: 2 is newer/],
    ['no id', { version: 1 }, /id: .*expected "stripes"/],
    ['another id', { ...base, id: 'dots' }, /id: "dots" differs .*expected "stripes"/],
    [
      'an unknown key',
      { ...base, colour: 1 },
      /colour: unknown key .*version, id, shader, textures, values/,
    ],
    ['a shader path', { ...base, shader: 'a/b.glsl' }, /shader: expected .*no folder/],
    ['a shader of another kind', { ...base, shader: 'a.wgsl' }, /shader: expected/],
    ['a null shader', { ...base, shader: null }, /shader: expected/],
    ['values that are no object', { ...base, values: [1] }, /values must be an object/],
    ['a string value', { ...base, values: { width: 'x' } }, /values\.width must be/],
    ['a dotted name', { ...base, values: { 'a.b': 1 } }, /values: key "a\.b"/],
  ])('refuses %s', (_what, json, message) => {
    const e = error(json);
    expect(e).toMatch(/^materials\/stripes\.material\.json: /);
    expect(e).toMatch(message);
  });

  it('refuses a bad file name', () => {
    expect(error(base, 'a b.material.json')).toMatch(
      /^materials\/a b\.material\.json: a material file is named <id>\.material\.json/,
    );
  });
});

describe('serializeMaterialFile', () => {
  it('has one text per content, and round-trips', () => {
    const file: MaterialFile = {
      values: {
        width: 0.1,
        flip: true,
        emissiveIntensity: 2,
        emissive: [0, 0, 0],
        color: [1, 0.4, 0.1],
      },
      shader: 'stripes.glsl',
      id: 'stripes',
      version: 1,
    };
    const text = serializeMaterialFile(file);
    expect(text).toBe(`{
  "version": 1,
  "id": "stripes",
  "shader": "stripes.glsl",
  "values": {
    "color": [1, 0.4, 0.1],
    "emissive": [0, 0, 0],
    "emissiveIntensity": 2,
    "flip": true,
    "width": 0.1
  }
}
`);
    const r = parse(text);
    expect(r).toEqual({ ok: true, file });
    if (r.ok) expect(serializeMaterialFile(r.file)).toBe(text);
    expect(serializeMaterialFile({ version: 1, id: 'a' })).toBe(
      '{\n  "version": 1,\n  "id": "a"\n}\n',
    );
  });
});

describe('M4T: textures of a material file', () => {
  const parseA = (rest: object) => parse({ version: 1, id: 'a', ...rest }, 'a.material.json');

  it('takes image file names by slot or declared name; the slots come first in the text', () => {
    const textures = { mask: 'm_1.webp', metallic: 'orm.jpg', color: 'wood.png' };
    const r = parseA({ values: { uvScale: [2, 3] }, textures });
    expect(r).toMatchObject({ ok: true, file: { textures } });
    if (!r.ok) return;
    expect(serializeMaterialFile(r.file)).toBe(`{
  "version": 1,
  "id": "a",
  "textures": {
    "color": "wood.png",
    "metallic": "orm.jpg",
    "mask": "m_1.webp"
  },
  "values": {
    "uvScale": [2, 3]
  }
}
`);
  });

  it.each([
    [[], /textures must be an object/],
    [{ color: 'a.gif' }, /textures\.color: expected a <name>\.png/],
    [{ color: '../a.png' }, /textures\.color/],
    [{ color: 'sub/a.png' }, /textures\.color/],
    [{ color: 3 }, /textures\.color/],
    [{ 'a.b': 'a.png' }, /key "a\.b"/],
  ])('refuses %j', (textures, message) => {
    const r = parseA({ textures });
    expect(r.ok ? '' : r.error).toMatch(message);
  });
});

describe('M4T: materialTextureUses', () => {
  const declaration = {
    ...{ doc: null, params: [] },
    textures: [{ name: 'mask', doc: '', colorSpace: 'linear' as const, slot: 1 }],
  };
  const files = { mask: 'm.png', nope: 'n.png', color: 'c.png', roughness: 'r.png' };

  it('gives slot and colour space, in slot order; an undeclared name is a problem', () => {
    const problems: string[] = [];
    expect(materialTextureUses(files, declaration, problems)).toEqual([
      { name: 'color', file: 'c.png', slot: 0, colorSpace: 'srgb' },
      { name: 'roughness', file: 'r.png', slot: 2, colorSpace: 'linear' },
      { name: 'mask', file: 'm.png', slot: 5, colorSpace: 'linear' },
    ]);
    expect(problems).toEqual(['textures.nope: the material has no such texture']);
  });

  it('judges no name while the declaration is not known; without a shader only the slots exist', () => {
    const problems: string[] = [];
    expect(materialTextureUses(files, null, problems).map((u) => u.name)).toEqual([
      'color',
      'roughness',
    ]);
    expect(problems).toEqual([]);
    materialTextureUses(files, undefined, problems);
    expect(problems).toHaveLength(2);
    expect(materialTextureUses(undefined)).toEqual([]);
  });
});
