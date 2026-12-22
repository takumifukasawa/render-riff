// G0d: effects as files (`vfx/<id>.vfx.json`). The 4 built-ins are JSON files shipped with the
// package; they must resolve to exactly what the G0b TS definitions resolved to (the pre-G0b v1
// fixture converted by `upgradeEffectV1`, which G0b pinned to the TS definitions).
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { loadShaderCompiler } from '@render-riff/shader-compiler-wasm';
import { generateLaneShaders } from './codegen';
import { loadCustomModules } from './custom-module';
import {
  BUILTIN_EFFECT_FILES,
  BUILTIN_EFFECT_LIST,
  BUILTIN_EFFECTS,
  builtinEffectFile,
} from './effects';
import {
  EFFECT_FILE_SUFFIX,
  VFX_EFFECTS_DIR,
  effectFileName,
  effectIdOfFile,
  parseEffectFile,
} from './effect-file';
import {
  dropUserUpdate,
  resolveEffect,
  upgradeEffectV1,
  type EffectDef,
  type EffectDefV1,
} from './schema';
import { withoutAccel } from './__fixtures__/g2a';

const V1 = JSON.parse(
  readFileSync(`${__dirname}/__fixtures__/g0b-before/effects-v1.json`, 'utf8'),
) as EffectDefV1[];
const plain = (v: unknown): unknown => JSON.parse(JSON.stringify(v));

describe('built-in effect files', () => {
  it('are the 4 built-ins in lane order, one file each named <id>.vfx.json', () => {
    expect(BUILTIN_EFFECT_LIST.map((e) => e.id)).toEqual([
      'pointcloud',
      'voxels',
      'trails',
      'pointcloudAvoid',
    ]);
    expect([...BUILTIN_EFFECT_FILES.keys()]).toEqual(BUILTIN_EFFECT_LIST.map((e) => e.id));
    for (const [id, f] of BUILTIN_EFFECT_FILES) expect(f.file).toBe(`${id}.vfx.json`);
  });

  it('resolve identically to the G0b TS definitions (pre-G0b v1 fixture, converted)', () => {
    for (const v1 of V1) {
      const up = upgradeEffectV1(v1 as unknown as Record<string, unknown>);
      if (!up.ok) throw new Error(up.errors.join('; '));
      const file = BUILTIN_EFFECTS.get(v1.id);
      expect(file, v1.id).toBeDefined();
      // G2a: v1's update kernel is gone (the post kernel integrates; its constant acceleration is the file's Accelerate)
      const def = dropUserUpdate(up.def) as unknown as EffectDef;
      expect(plain(withoutAccel(file!)), v1.id).toEqual(plain(def));
      expect(plain(resolveEffect(withoutAccel(file!))), v1.id).toEqual(plain(resolveEffect(def)));
    }
    expect(BUILTIN_EFFECTS.size).toBe(V1.length);
  });

  it('the shipped text parses back to the same definition', () => {
    for (const [id, f] of BUILTIN_EFFECT_FILES) {
      const r = parseEffectFile(f.file, f.text);
      if (!r.ok) throw new Error(r.errors.join('; '));
      expect(r.def).toEqual(BUILTIN_EFFECTS.get(id));
      expect(builtinEffectFile(id)).toBe(f);
    }
    expect(builtinEffectFile('sparks')).toBeNull();
  });
});

describe('the sample project (sketches/vfx)', () => {
  const dir = `${__dirname}/../../../sketches/vfx`;
  it('holds the copies of the 4 built-ins, valid and equal to them (dev runs use sketches/); G2a: pointcloud runs its module file first', async () => {
    const sc = loadShaderCompiler();
    for (const [id, f] of BUILTIN_EFFECT_FILES) {
      const text = readFileSync(`${dir}/${f.file}`, 'utf8');
      const { modules, errors } = await loadCustomModules(
        JSON.parse(text),
        async (path) => readFileSync(`${dir}/${path}`, 'utf8'),
        async (mid, src) => sc.compileVfxModule(mid, src),
      );
      expect(errors).toEqual([]);
      const r = parseEffectFile(f.file, text, undefined, modules);
      if (!r.ok) throw new Error(r.errors.join('; '));
      const expected = structuredClone(BUILTIN_EFFECTS.get(id)!);
      // the old vfx-pointcloud/update.glsl, moved into a custom module (G2a)
      if (id === 'pointcloud')
        expected.update.unshift({ id: 'pointcloudUpdate', module: 'pointcloudUpdate.glsl' });
      expect(r.def, id).toEqual(expected);
      expect(() => generateLaneShaders(resolveEffect(r.def, modules))).not.toThrow();
    }
  });
});

describe('parseEffectFile', () => {
  const text = (mut: (d: Record<string, unknown>) => void = () => {}): string => {
    const d = JSON.parse(builtinEffectFile('pointcloud')!.text) as Record<string, unknown>;
    mut(d);
    return JSON.stringify(d);
  };

  it('names: vfx/<id>.vfx.json', () => {
    expect(VFX_EFFECTS_DIR).toBe('vfx');
    expect(EFFECT_FILE_SUFFIX).toBe('.vfx.json');
    expect(effectFileName('trails')).toBe('trails.vfx.json');
    expect(effectIdOfFile('trails.vfx.json')).toBe('trails');
    expect(effectIdOfFile('trails.json')).toBeNull();
    expect(effectIdOfFile('../x.vfx.json')).toBeNull();
    expect(() => effectFileName('a/b')).toThrow(/effect id/);
    expect(effectIdOfFile('my-x.vfx.json')).toBeNull();
  });

  it('a module error carries the file name and the module id', () => {
    const r = parseEffectFile(
      'pointcloud.vfx.json',
      text((d) => {
        (d['initialize'] as { id: string; params?: Record<string, unknown> }[])[1]!.params = {
          min: 'soon',
        };
      }),
    );
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.errors.length).toBeGreaterThan(0);
    for (const e of r.errors) expect(e.startsWith('vfx/pointcloud.vfx.json: ')).toBe(true);
    expect(r.errors.join('\n')).toMatch(/vfx\/pointcloud\.vfx\.json: initialize\.life[.:]/);
  });

  it('an unknown module names the file and the module id', () => {
    const r = parseEffectFile(
      'pointcloud.vfx.json',
      text((d) => {
        (d['update'] as { id: string; module: string }[]).at(-1)!.module = 'NoSuchModule';
      }),
    );
    expect(r.ok ? [] : r.errors).toContainEqual(
      expect.stringMatching(/^vfx\/pointcloud\.vfx\.json: update\.age[.:].*NoSuchModule/),
    );
  });

  it('broken JSON, a wrong name and an id that differs from the file name', () => {
    const bad = parseEffectFile('pointcloud.vfx.json', '{ "schema": ');
    expect(bad.ok ? [] : bad.errors).toEqual([
      expect.stringMatching(/^vfx\/pointcloud\.vfx\.json: not JSON: /),
    ]);
    const name = parseEffectFile('pointcloud.json', text());
    expect(name.ok ? [] : name.errors).toEqual([
      'vfx/pointcloud.json: an effect file is named <id>.vfx.json (id: [A-Za-z][A-Za-z0-9_]{0,31})',
    ]);
    const id = parseEffectFile('sparks.vfx.json', text());
    expect(id.ok ? [] : id.errors).toEqual([
      'vfx/sparks.vfx.json: id: "pointcloud" differs from the file name (expected "sparks")',
    ]);
  });

  it('a user effect with any valid id parses', () => {
    const r = parseEffectFile(
      'mySparks.vfx.json',
      text((d) => {
        d['id'] = 'mySparks';
        d['name'] = 'My sparks';
      }),
    );
    expect(r.ok ? r.def.id : r.errors).toBe('mySparks');
  });
});
