import { chmod, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DEFAULT_SURFACE_GLSL } from '@render-riff/features';
import {
  SURFACE_DEFAULT_METALLIC,
  SURFACE_DEFAULT_ROUGHNESS,
} from '@render-riff/render-graph/standard';
import { BUILTIN_MESH_MATERIAL, parseMaterialFile } from '@render-riff/scene';
import { newProject, serializeProjectFile } from '../shared/project';
import { glslCode, isEditedSurface, migrateSceneSurface } from './surface-migration';

const EDITED = 'Surface surface(Surface s) {\n  s.roughness = 0.1; // shiny\n  return s;\n}\n';

describe('the comparison with the default surface()', () => {
  it('comments and whitespace do not count', () => {
    for (const same of [
      DEFAULT_SURFACE_GLSL,
      'Surface surface(Surface s){return s;}',
      '/* rr */\r\nSurface   surface ( Surface s )\n{ // a /* not a block\n\treturn/**/s ;\n}\n// end',
      '/* one // still the block */ Surface surface(Surface s) { return s; } /* open',
      '\uFEFFSurface surface(Surface s) { return s; }',
    ])
      expect(isEditedSurface(same), same).toBe(false);
  });

  it('code does, also behind something that looks like a comment', () => {
    for (const edited of [
      EDITED,
      '',
      'Surface surface(Surface s) { returns; }',
      '// Surface surface(Surface s) { return s; }',
      '#define A "/*"\nSurface surface(Surface s) { return s; }',
      'Surface surface(Surface s) { return s; } // x\nfloat f;',
    ])
      expect(isEditedSurface(edited), edited).toBe(true);
    expect(glslCode('a "// b  c" /* d */ e')).toBe('a "// b  c" e');
  });

  it('the slot started from the built-in material: the migrated file needs no values', () => {
    expect(BUILTIN_MESH_MATERIAL).toMatchObject({
      roughness: SURFACE_DEFAULT_ROUGHNESS,
      metallic: SURFACE_DEFAULT_METALLIC,
      emissive: [0, 0, 0],
    });
  });
});

describe('migrateSceneSurface', () => {
  let root = '';
  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'rr-m2c-'));
  });
  afterEach(async () => {
    await chmod(join(root, 'materials'), 0o755).catch(() => {});
    await rm(root, { recursive: true, force: true });
  });
  const put = async (path: string, text: string) => {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), text);
  };
  const get = (path: string) => readFile(join(root, path), 'utf8');
  const project = (settings: Record<string, unknown> = {}) =>
    put('project.json', serializeProjectFile({ ...newProject('p'), settings }));
  const settings = async () =>
    (JSON.parse(await get('project.json')) as { project: { settings: unknown } }).project.settings;
  /** Every file with its text. */
  const snapshot = async () => {
    const out: Record<string, string> = {};
    for (const e of await readdir(root, { recursive: true, withFileTypes: true }))
      if (e.isFile()) {
        const p = join(e.parentPath, e.name);
        out[p.slice(root.length + 1)] = await readFile(p, 'utf8');
      } else out[join(e.parentPath, e.name).slice(root.length + 1)] = '<dir>';
    return out;
  };
  const material = async () => {
    const r = parseMaterialFile(
      'default.material.json',
      await get('materials/default.material.json'),
    );
    if (!r.ok) throw new Error(r.error);
    return r.file;
  };

  it('an edited file becomes the default material; a second run does nothing', async () => {
    await project({ other: 1 });
    await put('materials/surface.glsl', EDITED);
    const notes = await migrateSceneSurface(root);
    expect(notes).toMatchObject([{ level: 'info' }]);
    expect(notes[0]!.message).toContain('materials/default.material.json');
    expect(await material()).toEqual({ version: 1, id: 'default', shader: 'surface.glsl' });
    expect(await get('materials/surface.glsl')).toBe(EDITED);
    expect(await settings()).toEqual({ other: 1, surfaceMigrated: true });
    const after = await snapshot();
    expect(await migrateSceneSurface(root)).toEqual([]);
    expect(await snapshot()).toEqual(after);
    // deleting the material brings the built-in look back for good
    await rm(join(root, 'materials/default.material.json'));
    expect(await migrateSceneSurface(root)).toEqual([]);
    expect(await readdir(join(root, 'materials'))).toEqual(['surface.glsl']);
  });

  it('F4R: unedited, absent, or a material file exists: only the mark is written, once', async () => {
    const row = { functionFiles: { 'scene.surface': 'materials/skin.glsl' } };
    for (const [name, files, s] of [
      ['absent', {}, {}],
      ['absent, mapped', { 'materials/surface.glsl': EDITED }, row],
      ['unedited', { 'materials/surface.glsl': `// mine\n${DEFAULT_SURFACE_GLSL}` }, { other: 1 }],
      ['unedited, mapped', { 'materials/skin.glsl': DEFAULT_SURFACE_GLSL }, row],
      [
        'has a default material',
        { 'materials/surface.glsl': EDITED, 'materials/default.material.json': 'mine' },
        {},
      ],
      // surface.glsl is that material's shader now, not the slot's edited file
      [
        'has a named material',
        { 'materials/surface.glsl': EDITED, 'materials/skin.material.json': 'mine' },
        {},
      ],
    ] as const) {
      await rm(root, { recursive: true, force: true });
      await project(s);
      for (const [p, t] of Object.entries(files)) await put(p, t);
      const before = await snapshot();
      expect(await migrateSceneSurface(root), name).toEqual([]);
      expect(await settings(), name).toEqual({ ...s, surfaceMigrated: true });
      const after = await snapshot();
      expect({ ...after, 'project.json': '' }, name).toEqual({ ...before, 'project.json': '' });
      // a surface.glsl of today (M2c is long ago) is a shader like any other
      await put('materials/surface.glsl', EDITED);
      await rm(join(root, 'materials/default.material.json'), { force: true });
      const then = await snapshot();
      expect(await migrateSceneSurface(root), name).toEqual([]);
      expect(await snapshot(), name).toEqual(then);
    }
  });

  it("F4R: the mark keeps what the file has, and a write that fails is nobody's problem", async () => {
    const raw = {
      kind: 'render-riff.project',
      version: 1,
      future: [1],
      project: { name: 'p', x: 2 },
    };
    await put('project.json', JSON.stringify(raw));
    expect(await migrateSceneSurface(root)).toEqual([]);
    expect(await get('project.json')).toBe(
      `${JSON.stringify({ ...raw, project: { ...raw.project, settings: { surfaceMigrated: true } } }, null, 2)}\n`,
    );

    await put('project.json', '{"kind":"render-riff.project","version":99}');
    let before = await snapshot();
    expect(await migrateSceneSurface(root)).toEqual([]);
    expect(await snapshot()).toEqual(before);

    await project();
    before = await snapshot();
    await chmod(root, 0o555);
    try {
      expect(await migrateSceneSurface(root)).toEqual([]);
      expect(await snapshot()).toEqual(before);
    } finally {
      await chmod(root, 0o755);
    }
    // no project.json (it could not be made): none is made here
    await rm(join(root, 'project.json'));
    expect(await migrateSceneSurface(root)).toEqual([]);
    expect(await readdir(root)).not.toContain('project.json');
  });

  it('F4R: a run that was stopped is finished by the next one', async () => {
    const mapped = {
      functionFiles: { 'scene.surface': 'looks/my.glsl', 'post.grade': 'post/g.glsl' },
    };
    const json = (shader: string) => JSON.stringify({ version: 1, id: 'default', shader });
    // after the material, before project.json; the shader in place
    await project();
    await put('materials/surface.glsl', EDITED);
    await put('materials/default.material.json', json('surface.glsl'));
    expect(await migrateSceneSurface(root)).toEqual([]);
    expect(await settings()).toEqual({ surfaceMigrated: true });
    // ... and with a copy of it
    await rm(join(root, 'materials'), { recursive: true });
    await project(mapped);
    await put('looks/my.glsl', EDITED);
    await put('materials/my.glsl', EDITED);
    await put('materials/default.material.json', json('my.glsl'));
    expect(await migrateSceneSurface(root)).toEqual([]);
    expect(await settings()).toEqual({
      functionFiles: { 'post.grade': 'post/g.glsl' },
      surfaceMigrated: true,
    });
    // after the copy, before the material: the copy is used
    await rm(join(root, 'materials/default.material.json'));
    await project(mapped);
    expect(await migrateSceneSurface(root)).toMatchObject([{ level: 'info' }]);
    expect((await material()).shader).toBe('my.glsl');
    expect((await readdir(join(root, 'materials'))).sort()).toEqual([
      'default.material.json',
      'my.glsl',
    ]);
  });

  it('a mapped file inside materials/ is used where it is; its row goes, the others stay', async () => {
    await project({
      functionFiles: {
        'scene.surface': 'materials/skin.glsl',
        'post.grade': 'post/g.glsl',
        old: 3,
      },
    });
    await put('materials/skin.glsl', EDITED);
    await put('materials/surface.glsl', 'not the slot any more');
    await migrateSceneSurface(root);
    expect((await material()).shader).toBe('skin.glsl');
    expect(await settings()).toEqual({
      functionFiles: { 'post.grade': 'post/g.glsl', old: 3 },
      surfaceMigrated: true,
    });
  });

  it('a mapped file outside materials/ is copied under a free name and said so', async () => {
    await project({ functionFiles: { 'scene.surface': 'looks/skin.glsl' } });
    await put('looks/skin.glsl', EDITED);
    await put('materials/skin.glsl', 'taken');
    await put('materials/skin-2.glsl', 'taken too');
    const [note] = await migrateSceneSurface(root);
    expect(note!.message).toContain('looks/skin.glsl was copied to materials/skin-3.glsl');
    expect((await material()).shader).toBe('skin-3.glsl');
    expect(await get('materials/skin-3.glsl')).toBe(EDITED);
    expect(await get('looks/skin.glsl')).toBe(EDITED);
    expect(await get('materials/skin.glsl')).toBe('taken');
    expect(await settings()).toEqual({ surfaceMigrated: true });
  });

  it('a write that fails leaves the project as it was and reports once', async () => {
    // project.json cannot be rewritten (a newer build's file): the last of the writes fails
    const newer = '{"kind":"render-riff.project","version":99}';
    await put('project.json', newer);
    await put('materials/surface.glsl', EDITED);
    let before = await snapshot();
    expect(await migrateSceneSurface(root)).toMatchObject([
      { level: 'error', message: expect.stringMatching(/^materials\/surface\.glsl .*version 99/) },
    ]);
    expect(await snapshot()).toEqual(before);

    // a shader that was there stays, also when it is the one the run would have used
    await rm(join(root, 'materials/surface.glsl'));
    const over = {
      functionFiles: { 'scene.surface': 'looks/skin.glsl' },
      many: Array(20_000).fill(1),
    };
    await put(
      'project.json',
      JSON.stringify({
        kind: 'render-riff.project',
        version: 1,
        project: { name: 'p', settings: over },
      }),
    );
    await put('looks/skin.glsl', EDITED);
    await put('materials/skin.glsl', EDITED);
    before = await snapshot();
    expect(await migrateSceneSurface(root)).toMatchObject([{ level: 'error' }]);
    expect(await snapshot()).toEqual(before);

    // the materials folder is read-only: the first one fails
    await rm(join(root, 'materials/skin.glsl'));
    await project({ functionFiles: { 'scene.surface': 'looks/skin.glsl' } });
    await put('looks/skin.glsl', EDITED);
    await chmod(join(root, 'materials'), 0o555);
    before = await snapshot();
    expect(await migrateSceneSurface(root)).toMatchObject([{ level: 'error' }]);
    expect(await snapshot()).toEqual(before);
  });

  it('a failure removes the copy and the folder it made', async () => {
    // fits as one line, not as the indented text the app writes
    const s = {
      functionFiles: { 'scene.surface': 'looks/skin.glsl' },
      many: Array(20_000).fill(1),
    };
    const file = { kind: 'render-riff.project', version: 1, project: { name: 'p', settings: s } };
    await put('project.json', JSON.stringify(file));
    await put('looks/skin.glsl', EDITED);
    const before = await snapshot();
    expect(await migrateSceneSurface(root)).toMatchObject([
      { level: 'error', message: expect.stringContaining('project.json would be over') },
    ]);
    expect(await snapshot()).toEqual(before);
  });
});
