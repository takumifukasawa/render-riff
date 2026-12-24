import { describe, expect, it } from 'vitest';
import { createParamSet, defineParams, isMidiBindable } from '@render-riff/params';
import type { MaterialParam } from '@render-riff/scene';
import {
  isPostShaderFile,
  parsePostFile,
  postFileName,
  postIdOfFile,
  postParamDecls,
  resolvePostValues,
  serializePostFile,
  type PostFile,
  type PostFileDeclaration,
} from './post-file';

const GOOD = {
  version: 1,
  id: 'scanlines',
  shader: 'scanlines.glsl',
  point: 'afterTonemap',
  priority: 0,
  enabled: true,
  mix: 1,
  values: { density: 240, strength: 0.35, tint: [1, 0.9, 0.8] },
};
const parse = (patch: Record<string, unknown> = {}, file = 'scanlines.post.json') =>
  parsePostFile(file, JSON.stringify({ ...GOOD, ...patch }));
const errorOf = (patch: Record<string, unknown>, file?: string) => {
  const r = parse(patch, file);
  return r.ok ? null : r.error;
};

const param = (
  name: string,
  type: MaterialParam['type'],
  def: number[],
  offset: number,
  rest: Partial<MaterialParam> = {},
): MaterialParam => ({
  name,
  type,
  default: def,
  min: null,
  max: null,
  unit: null,
  doc: `${name}.`,
  offset,
  size: def.length,
  ...rest,
});
const DECLARED: PostFileDeclaration = {
  doc: null,
  reads: [],
  params: [
    param('density', 'float', [240], 0, { min: 1, max: 2000, unit: 'lines' }),
    param('tint', 'vec3', [1, 1, 1], 1),
    param('steps', 'int', [4], 4, { min: 1, max: 8 }),
    param('open', 'float', [1], 5, { min: 0 }),
    param('flip', 'bool', [1], 6),
    param('box', 'vec4', [0, 0, 1, 1], 7, { min: 0, max: 1 }),
  ],
};

describe('parsePostFile', () => {
  it('takes the sample of the plan, and the least a file may say', () => {
    expect(parse()).toEqual({ ok: true, file: GOOD });
    const least = { version: 1, id: 'a', shader: 'x.glsl', point: 'final' };
    expect(parsePostFile('a.post.json', JSON.stringify(least))).toEqual({ ok: true, file: least });
  });

  it.each([
    [{ version: 2 }, /version: 2 is newer/],
    [{ version: '1' }, /version: expected 1/],
    [{ id: 'other' }, /id: "other" differs from the file name \(expected "scanlines"\)/],
    [{ colour: 1 }, /colour: unknown key \(a post file has version, id, shader, point/],
    [{ shader: undefined }, /shader: expected a <name>.glsl/],
    [{ shader: '../a.glsl' }, /shader: expected a <name>.glsl/],
    [{ shader: 'grade.glsl' }, /shader: grade.glsl belongs to the built-in slot post.grade;/],
    [{ shader: 'grade' }, /shader: grade.glsl belongs to the built-in slot post.grade;/],
    [{ shader: 'fullpass.glsl' }, /built-in slot post.fullpass/],
    [{ point: 'afterBloom' }, /point: expected one of beforeBloom, afterTonemap, final/],
    [{ priority: '1' }, /priority: expected a finite number/],
    [{ enabled: 1 }, /enabled: expected true or false/],
    [{ mix: 1.5 }, /mix: expected a number from 0 to 1/],
    [{ values: { density: 'x' } }, /values.density must be/],
    [{ values: [1] }, /values must be an object/],
  ])('%j is refused with the field named', (patch, message) => {
    const e = errorOf(patch);
    expect(e).toMatch(message);
    expect(e).toMatch(/^post\/scanlines\.post\.json: /);
  });

  it('refuses other text and other file names', () => {
    const bad = (file: string, text: string) => {
      const r = parsePostFile(file, text);
      return r.ok ? null : r.error;
    };
    expect(bad('a.post.json', '{')).toMatch(/not JSON/);
    expect(bad('a.post.json', '[]')).toMatch(/expected an object/);
    expect(bad('a b.post.json', '{}')).toMatch(/a post file is named <id>.post.json/);
    expect(postIdOfFile('a.glsl')).toBeNull();
    expect(postIdOfFile(postFileName('a-1'))).toBe('a-1');
    expect(isPostShaderFile('grade.glsl')).toBe(false);
    expect(isPostShaderFile('grade2.glsl')).toBe(true);
  });
});

describe('values against the declaration', () => {
  it('unknown, wrong type and out of range are named and skipped; the rest is used', () => {
    const r = resolvePostValues(
      { density: 5000, tint: [1, 0, 0], steps: 1.5, nope: 1, open: 3 },
      DECLARED,
    );
    expect(r.problems).toEqual([
      'values.density: out of range [1, 2000]',
      'values.steps: expected an integer',
      'values.nope: unknown param (the shader declares density, tint, steps, open, flip, box)',
    ]);
    expect(Object.fromEntries(r.values)).toEqual({
      density: 240,
      tint: [1, 0, 0],
      steps: 4,
      open: 3,
      flip: true,
      box: [0, 0, 1, 1],
    });
  });

  it('live params: the file is the default; MIDI only with a range; vec4 is 4 floats', () => {
    const file: PostFile = {
      version: 1,
      id: 'scan',
      shader: 's.glsl',
      point: 'final',
      mix: 0.5,
      values: { density: 100, box: [0, 0, 0.5, 1] },
    };
    expect(postParamDecls(file, null).decls.map((d) => [d.id, d.default])).toEqual([
      ['enabled', true],
      ['mix', 0.5],
    ]);
    const { decls, slots, problems } = postParamDecls(file, DECLARED);
    expect(problems).toEqual([]);
    const set = createParamSet(defineParams('post.scan', decls));
    expect(set.vals).toMatchObject({ density: 100, box_z: 0.5, flip: true });
    expect(decls.filter(isMidiBindable).map((d) => d.id)).toEqual([
      'enabled',
      'mix',
      'density',
      'steps',
    ]);
    expect(slots.map((s) => [s.id, s.offset])).toEqual([
      ['density', 0],
      ['tint', 1],
      ['steps', 4],
      ['open', 5],
      ['flip', 6],
      ['box_x', 7],
      ['box_y', 8],
      ['box_z', 9],
      ['box_w', 10],
    ]);
  });

  it('a param that cannot be live is named and keeps its value; the schema stays valid', () => {
    const file: PostFile = { version: 1, id: 'a', shader: 's.glsl', point: 'final' };
    const r = postParamDecls(file, {
      ...DECLARED,
      params: [
        param('box', 'vec4', [0, 0, 0, 0], 0),
        param('box_x', 'float', [1], 4),
        param('_low', 'float', [2], 5),
        param('range', 'float', [3], 6, { min: 9, max: 1 }),
      ],
    });
    expect(r.problems).toEqual([
      "param box_x: param box_x is not live, x of the vec4 box has this live id: rename box_x or box (it keeps the file's value)",
      "param _low: invalid id (it keeps the file's value)",
      "param range: min > max (it keeps the file's value)",
    ]);
    expect(r.slots.slice(4)).toEqual([
      { id: 'box_x', name: 'box_x', offset: 4, fixed: 1 },
      { id: '_low', name: '_low', offset: 5, fixed: 2 },
      { id: 'range', name: 'range', offset: 6, fixed: 3 },
    ]);
    expect(() => defineParams('post.a', r.decls)).not.toThrow();
  });

  it('MT1: a vec4 after a float with the id of its first number: named, the other three are live', () => {
    const file: PostFile = { version: 1, id: 'a', shader: 's.glsl', point: 'final' };
    const params = [param('box_x', 'float', [1], 0), param('box', 'vec4', [0, 0, 0, 0], 1)];
    const r = postParamDecls(file, { ...DECLARED, params });
    expect(r.problems).toEqual([
      "param box_x: x of the vec4 box is not live, param box_x has this live id: rename box or box_x (it keeps the file's value)",
    ]);
    expect(r.decls.slice(2).map((d) => d.id)).toEqual(['box_x', 'box_y', 'box_z', 'box_w']);
    expect(r.slots.filter((s) => s.fixed !== undefined)).toEqual([
      { id: 'box_x', name: 'box', part: 0, offset: 1, fixed: 0 },
    ]);
  });

  it('MT1: a vec3 marked as a colour carries the mark', () => {
    const file: PostFile = { version: 1, id: 'a', shader: 's.glsl', point: 'final' };
    const params = [
      param('glow', 'vec3', [0, 0, 0], 0, { ui: 'color' }),
      param('dir', 'vec3', [0, 0, 0], 3),
    ];
    const [glow, dir] = postParamDecls(file, { ...DECLARED, params }).decls.slice(2);
    expect(glow).toMatchObject({ id: 'glow', type: 'vec3', ui: 'color' });
    expect(dir).not.toHaveProperty('ui');
  });

  it('G5R S7: a declared default outside its range is named, also when the file has a value', () => {
    const file: PostFile = { version: 1, id: 'a', shader: 's.glsl', point: 'final' };
    const declaration = {
      ...DECLARED,
      params: [param('gain', 'float', [5], 0, { min: 0, max: 1 }), param('ok', 'float', [5], 1)],
    };
    const problem = 'param gain: declared default: out of range [0, 1] (the nearest value is used)';
    expect(postParamDecls(file, declaration).problems).toEqual([problem]);
    const set = postParamDecls({ ...file, values: { gain: 0.5 } }, declaration);
    expect([set.problems, set.decls[2]!.default]).toEqual([[problem], 0.5]);
  });

  it('serialize: keys in a fixed order, absent ones stay absent, a newline at the end', () => {
    const file: PostFile = {
      values: { b: 1, a: [1, 2, 3] },
      mix: 0.5,
      enabled: false,
      point: 'final',
      shader: 's.glsl',
      id: 'scan',
      version: 1,
    };
    const text = serializePostFile(file);
    expect(Object.keys(JSON.parse(text) as object)).toEqual([
      'version',
      'id',
      'shader',
      'point',
      'enabled',
      'mix',
      'values',
    ]);
    expect(text.endsWith('}\n')).toBe(true);
    const back = parsePostFile('scan.post.json', text);
    expect(back).toEqual({ ok: true, file });
    expect(back.ok && serializePostFile(back.file)).toBe(text);
  });
});
