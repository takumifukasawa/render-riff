import type { PostFile } from '@render-riff/features';
import { describe, expect, it } from 'vitest';
import type { Scene } from '@render-riff/scene';
import type { TimelineAsset } from '@render-riff/timeline';
import {
  buildExportManifest,
  checkExportFolder,
  planExportWrite,
  relativePathProblem,
  secretsIn,
  serializeExportJson,
  type ExportInput,
} from './manifest';

const fi = (n: string) => ({ hash: `h-${n}`, bytes: n.length });

const entity = (name: string, type: string, data: Record<string, unknown>) => ({
  id: name.toLowerCase(),
  name,
  parent: null,
  transform: {},
  components: [{ id: 'c1', type, data }],
});

function scene(entities: unknown[]): Scene {
  return { version: 8, entities } as unknown as Scene;
}

const tl = (audio?: string, extra: object = {}): TimelineAsset =>
  ({
    tracks: [],
    ...(audio ? { audio: { file: audio } } : {}),
    ...extra,
  }) as unknown as TimelineAsset;

function input(over: Partial<ExportInput> = {}): ExportInput {
  const files = [
    'vfx/sparks.vfx.json',
    'sdf/blob.glsl',
    'luts/warm.cube',
    'audio/song.wav',
    'lane/update.glsl',
  ];
  return {
    profile: 'webgpu-player',
    scene: {
      name: 'main',
      ...fi('scene'),
      doc: scene([
        entity('Director', 'timelineDirector', { timeline: 'intro' }),
        entity('Sparks', 'particles', { lane: 'sparks' }),
        entity('Cloud', 'particles', { lane: 'pointcloud' }),
        entity('Blob', 'sdf', { map: 'blob.glsl' }),
        entity('Post', 'postProcess', { grade: { lut: { path: 'luts/warm.cube' } } }),
      ]),
    },
    timelines: new Map([['intro', { ...fi('tl'), asset: tl('audio/song.wav') }]]),
    projectFiles: new Map(files.map((f) => [f, fi(f)])),
    builtinEffects: new Set(['pointcloud']),
    functionFiles: {},
    functionDefaults: { 'lane.update': 'lane/update.glsl', 'post.grade': 'post/grade.glsl' },
    ...over,
  };
}

describe('buildExportManifest', () => {
  it('lists exactly the referenced files', () => {
    const m = buildExportManifest(input());
    expect(m.missing).toEqual([]);
    expect(m.refused).toEqual([]);
    expect(m.ok).toBe(true);
    expect(m.entries.map((e) => `${e.kind}:${e.path}`)).toEqual([
      'audio:audio/song.wav',
      'glsl:lane/update.glsl',
      'lut:luts/warm.cube',
      'scene:scenes/main.scene.json',
      'sdf-map:sdf/blob.glsl',
      'timeline:timelines/intro.timeline.json',
      'effect:vfx/sparks.vfx.json',
    ]);
    expect(m.notes.some((n) => n.includes('built-in effect pointcloud'))).toBe(true);
    expect(m.notes.some((n) => n.includes('post/grade.glsl') && n.includes('default body'))).toBe(
      true,
    );
    expect(m.json.files.map((f) => f.path)).toEqual(m.entries.map((e) => e.path));
    expect(serializeExportJson(m.json).endsWith('}\n')).toBe(true);
  });

  it('FU4: the free-particles effect file is exported when the project has it, else a note', () => {
    const base = input();
    const doc = scene([
      entity('Dust', 'particles', { lane: 'free-particles' }),
      entity('Haze', 'particles', { lane: 'free-particles' }),
    ]);
    const over = { scene: { ...base.scene, doc }, timelines: new Map() };
    const path = 'vfx/freeParticles.vfx.json';
    const files = new Map(base.projectFiles).set(path, fi('free'));
    const own = buildExportManifest(input({ ...over, projectFiles: files }));
    expect(own.ok).toBe(true);
    expect(own.entries.find((e) => e.path === path)).toEqual({
      path,
      kind: 'effect',
      ...fi('free'),
      usedBy: ['entity "Dust"', 'entity "Haze"'],
    });

    const none = buildExportManifest(input(over));
    expect(none.missing).toEqual([]);
    expect(none.ok).toBe(true);
    expect(none.entries.map((e) => e.path)).not.toContain(path);
    expect(none.notes).toContain('entity "Dust": built-in effect freeParticles');

    const key = ['sk', 'abcdefghijklmnopqrstuvwxyz0123'].join('-');
    const bad = buildExportManifest(
      input({ ...over, projectFiles: files, texts: new Map([[path, `{"name":"${key}"}`]]) }),
    );
    expect(bad.refused.map((r) => r.path)).toEqual([path]);
    expect(bad.entries.map((e) => e.path)).not.toContain(path);
  });

  it('uses the functionFiles entry over the default', () => {
    const base = input();
    const files = new Map(base.projectFiles).set('mine/up.glsl', fi('x'));
    const m = buildExportManifest(
      input({ projectFiles: files, functionFiles: { 'lane.update': 'mine/up.glsl' } }),
    );
    const paths = m.entries.map((e) => e.path);
    expect(paths).toContain('mine/up.glsl');
    expect(paths).not.toContain('lane/update.glsl');
  });

  it('reports missing referenced files with the element', () => {
    const files = new Map(input().projectFiles);
    files.delete('vfx/sparks.vfx.json');
    files.delete('audio/song.wav');
    const m = buildExportManifest(input({ projectFiles: files, timelines: new Map() }));
    expect(m.ok).toBe(false);
    expect(m.missing.map((p) => p.path).sort()).toEqual([
      'timelines/intro.timeline.json',
      'vfx/sparks.vfx.json',
    ]);
    expect(m.missing.find((p) => p.path === 'vfx/sparks.vfx.json')!.element).toBe(
      'entity "Sparks"',
    );
    const m2 = buildExportManifest(input({ projectFiles: files }));
    expect(m2.missing.find((p) => p.path === 'audio/song.wav')!.element).toBe('timeline "intro"');
  });

  it('refuses absolute and escaping paths and names the element', () => {
    const m = buildExportManifest(
      input({
        scene: {
          name: 'main',
          ...fi('scene'),
          doc: scene([
            entity('Post', 'postProcess', { grade: { lut: { path: '/Users/me/warm.cube' } } }),
            entity('Blob', 'sdf', { map: '../../etc/x.glsl' }),
          ]),
        },
        timelines: new Map(),
      }),
    );
    expect(m.ok).toBe(false);
    const els = m.refused.map((r) => `${r.element}|${r.message}`);
    expect(els.some((e) => e.startsWith('entity "Post"') && e.includes('absolute path'))).toBe(
      true,
    );
    expect(els.some((e) => e.startsWith('entity "Blob"') && e.includes('escapes'))).toBe(true);
    expect(m.entries.map((e) => e.path)).not.toContain('/Users/me/warm.cube');
  });

  it('refuses a secret in the scene, a timeline and a file text', () => {
    const key = ['sk', 'abcdefghijklmnopqrstuvwxyz0123'].join('-');
    const m = buildExportManifest(
      input({
        scene: {
          name: 'main',
          ...fi('scene'),
          doc: scene([entity('Note', 'text', { label: key })]),
        },
        timelines: new Map(),
        texts: new Map(),
      }),
    );
    expect(m.refused[0]!.element).toBe('scene "main"');
    expect(m.refused[0]!.path).toContain('entities[0].components[0].data.label');
    const m2 = buildExportManifest(
      input({
        timelines: new Map([
          ['intro', { ...fi('tl'), asset: tl(undefined, { note: `password: ${'a'.repeat(16)}` }) }],
        ]),
        texts: new Map([
          ['lane/update.glsl', ['// -----BEGIN RSA', 'PRIVATE', 'KEY-----'].join(' ')],
        ]),
      }),
    );
    const els = m2.refused.map((r) => r.element);
    expect(els).toContain('timeline "intro"');
    expect(els).toContain('file lane/update.glsl');
    expect(m2.entries.map((e) => e.path)).not.toContain('lane/update.glsl');
  });

  it('refuses a bad function file path', () => {
    const m = buildExportManifest(input({ functionFiles: { 'lane.update': 'C:\\x\\u.glsl' } }));
    expect(m.refused[0]).toMatchObject({ element: 'function lane.update' });
  });
});

describe('material files (M2e)', () => {
  const mesh = (name: string, material?: string, over: Record<string, unknown> = {}) =>
    entity(name, 'mesh', { kind: 'cube', ...(material ? { material } : {}), ...over });
  /** A project whose `materials/` holds the materials (id -> shader) and the GLSL files `glsl`. */
  const project = (
    entities: unknown[],
    materials: Record<string, string | undefined>,
    glsl: string[] = [],
  ) => {
    const files = [
      ...Object.keys(materials).map((id) => `materials/${id}.material.json`),
      ...glsl.map((f) => `materials/${f}`),
    ];
    return buildExportManifest(
      input({
        scene: { name: 'main', ...fi('scene'), doc: scene(entities) },
        timelines: new Map(),
        functionDefaults: {},
        projectFiles: new Map(files.map((f) => [f, fi(f)])),
        materials: new Map(
          Object.entries(materials).map(([id, shader]) => [
            id,
            { version: 1, id, ...(shader ? { shader } : {}) },
          ]),
        ),
      }),
    );
  };
  const listed = (m: ReturnType<typeof project>) =>
    m.entries.filter((e) => e.kind !== 'scene').map((e) => `${e.kind}:${e.path}`);

  it('a named material and its GLSL file, with who uses them; other materials stay out', () => {
    const m = project(
      [mesh('Box', 'red'), mesh('Ball', 'red', { enabled: false })],
      { red: 'tint.glsl', unused: 'x.glsl', default: 'tint.glsl' },
      ['tint.glsl', 'x.glsl'],
    );
    expect(m.ok).toBe(true);
    expect(listed(m)).toEqual(['material:materials/red.material.json', 'glsl:materials/tint.glsl']);
    expect(m.entries.map((e) => e.usedBy)).toEqual([
      ['entity "Box"', 'entity "Ball"'],
      ['material "red"'],
      ['export'],
    ]);
  });

  it('a mesh that names none takes default when the project has it; without it nothing is missing', () => {
    const own = project([mesh('Box')], { default: 'a.glsl' }, ['a.glsl']);
    expect(own.ok).toBe(true);
    expect(listed(own)).toEqual([
      'glsl:materials/a.glsl',
      'material:materials/default.material.json',
    ]);
    const none = project([mesh('Box'), mesh('Ball', 'default')], {});
    expect(none.missing).toEqual([]);
    expect(none.ok).toBe(true);
    expect(listed(none)).toEqual([]);
  });

  it('two materials share one GLSL file; a material without shader is its file only', () => {
    const m = project(
      [mesh('A', 'red'), mesh('B', 'blue'), mesh('C', 'plain')],
      { red: 'tint.glsl', blue: 'tint.glsl', plain: undefined },
      ['tint.glsl'],
    );
    expect(m.ok).toBe(true);
    expect(listed(m)).toEqual([
      'material:materials/blue.material.json',
      'material:materials/plain.material.json',
      'material:materials/red.material.json',
      'glsl:materials/tint.glsl',
    ]);
    expect(m.entries.find((e) => e.kind === 'glsl')!.usedBy).toEqual([
      'material "red"',
      'material "blue"',
    ]);
  });

  it('M4X: the material of an SDF object, none without one; the images of a material', () => {
    const ball = (name: string, data: object) => entity(name, 'sdf', { map: 'b.glsl', ...data });
    const files = [
      ...['materials/wood.material.json', 'materials/default.material.json'],
      ...['textures/w.png', 'textures/unused.png', 'sdf/b.glsl'],
    ];
    const textures = { color: 'w.png', mask: 'gone.png' };
    const m = buildExportManifest(
      input({
        scene: {
          ...{ name: 'main', ...fi('scene') },
          doc: scene([ball('A', { material: 'wood' }), ball('B', {})]),
        },
        timelines: new Map(),
        functionDefaults: {},
        projectFiles: new Map(files.map((f) => [f, fi(f)])),
        materials: new Map([['wood', { version: 1, id: 'wood', textures }]]),
      }),
    );
    expect(listed(m)).toEqual([
      'material:materials/wood.material.json',
      'sdf-map:sdf/b.glsl',
      'texture:textures/w.png',
    ]);
    expect(m.entries.find((e) => e.kind === 'texture')?.usedBy).toEqual(['material "wood"']);
    expect(m.missing).toMatchObject([{ element: 'material "wood"', path: 'textures/gone.png' }]);
  });

  it('a missing material file and a missing GLSL file are named with what uses them', () => {
    const m = project([mesh('A', 'gone'), mesh('B', 'red')], { red: 'gone.glsl' });
    expect(m.ok).toBe(false);
    expect(m.missing).toEqual([
      {
        element: 'entity "A"',
        path: 'materials/gone.material.json',
        message: 'file not found in the project',
      },
      {
        element: 'material "red"',
        path: 'materials/gone.glsl',
        message: 'file not found in the project',
      },
    ]);
  });

  it('a file that is there but was not parsed is a problem, default included', () => {
    const files = new Map([['materials/default.material.json', fi('x')]]);
    const m = buildExportManifest(
      input({
        scene: { name: 'main', ...fi('scene'), doc: scene([mesh('A')]) },
        timelines: new Map(),
        functionDefaults: {},
        projectFiles: files,
      }),
    );
    expect(m.missing).toMatchObject([
      { element: 'entity "A"', path: 'materials/default.material.json' },
    ]);
  });
});

describe('post pass files (G5P7)', () => {
  const file = (id: string, shader: string, over: Partial<PostFile> = {}): PostFile => ({
    version: 1,
    id,
    shader,
    point: 'final',
    ...over,
  });
  const project = (passes: Record<string, PostFile | null>, glsl: string[]) =>
    buildExportManifest(
      input({
        scene: { name: 'main', ...fi('scene'), doc: scene([]) },
        timelines: new Map(),
        functionDefaults: {},
        projectFiles: new Map(
          [
            ...Object.keys(passes).map((id) => `post/${id}.post.json`),
            ...glsl.map((f) => `post/${f}`),
          ].map((f) => [f, fi(f)]),
        ),
        postPasses: new Map(Object.entries(passes)),
      }),
    );

  it('all of them with their GLSL files, off or not; a GLSL file no pass names stays out', () => {
    const m = project(
      {
        scan: file('scan', 'lines.glsl'),
        off: file('off', 'lines.glsl', { enabled: false }),
        trail: file('trail', 'trail.glsl', { point: 'beforeBloom' }),
      },
      ['lines.glsl', 'trail.glsl', 'unused.glsl'],
    );
    expect(m.ok).toBe(true);
    expect(
      m.entries.filter((e) => e.kind !== 'scene').map((e) => [e.kind, e.path, e.usedBy]),
    ).toEqual([
      ['glsl', 'post/lines.glsl', ['post pass "scan"', 'post pass "off"']],
      ['post', 'post/off.post.json', ['project']],
      ['post', 'post/scan.post.json', ['project']],
      ['glsl', 'post/trail.glsl', ['post pass "trail"']],
      ['post', 'post/trail.post.json', ['project']],
    ]);
  });

  it('a missing GLSL file, a file that does not parse and too many files stop it', () => {
    const m = project({ scan: file('scan', 'gone.glsl'), bad: null }, []);
    expect(m.ok).toBe(false);
    expect(m.missing.map((p) => [p.element, p.path])).toEqual([
      ['post pass "scan"', 'post/gone.glsl'],
      ['project', 'post/bad.post.json'],
    ]);
    const ids = Array.from({ length: 17 }, (_, i) => `p${i}`);
    const many = project(Object.fromEntries(ids.map((id) => [id, file(id, 'a.glsl')])), ['a.glsl']);
    expect(many.missing.map((p) => [p.path, p.message])).toEqual([
      ['post/', expect.stringMatching(/^17 post pass files, but only 16 run/)],
    ]);
  });
});

describe('path and secret helpers', () => {
  it('relativePathProblem', () => {
    expect(relativePathProblem('a/b.glsl')).toBeNull();
    for (const bad of ['', '/a', 'a/../b', 'a\\b', 'C:/a', '~/a', 'a//b', 'file:///a', './a'])
      expect(relativePathProblem(bad), bad).not.toBeNull();
  });
  it('secretsIn', () => {
    expect(secretsIn('vec3 c = vec3(1.0);')).toEqual([]);
    expect(secretsIn(['tok', 'en = "', 'abcdefghijkl', '1234"'].join(''))).toEqual([
      'credential assignment',
    ]);
  });
});

describe('export folder rules', () => {
  const ctx = { projectDir: '/Users/me/proj', userDataDir: '/Users/me/Library/App/rr' };
  it('refuses inside the project, inside userData, relative, root', () => {
    expect(checkExportFolder('/Users/me/proj/out', ctx)).toMatch(/inside the project/);
    expect(checkExportFolder('/users/me/PROJ', ctx)).toMatch(/inside the project/);
    expect(checkExportFolder('/Users/me/Library/App/rr/x', ctx)).toMatch(/app data/);
    expect(checkExportFolder('out', ctx)).toMatch(/absolute/);
    expect(checkExportFolder('/', ctx)).toMatch(/root/);
    expect(checkExportFolder('/Users/me/proj/../p/x', ctx)).toMatch(/\.\./);
  });
  it('allows a sibling whose name starts like the project', () => {
    expect(checkExportFolder('/Users/me/proj-export', ctx)).toBeNull();
    expect(checkExportFolder('/Users/me/out', ctx)).toBeNull();
  });
  it('plans writes: empty, previous export, foreign', () => {
    expect(planExportWrite([], null)).toEqual({ ok: true, deleteFiles: [] });
    expect(planExportWrite(['a.txt'], null).ok).toBe(false);
    expect(planExportWrite(['export.json'], null).ok).toBe(false);
    const prev = {
      files: [{ path: 'a.js' }, { path: '../evil' }, { path: '/etc/passwd' }, { path: 5 }],
    };
    expect(planExportWrite(['export.json', 'a.js', 'mine.txt', 'evil', 'sub/b.js'], prev)).toEqual({
      ok: true,
      deleteFiles: ['a.js'],
    });
  });
});
