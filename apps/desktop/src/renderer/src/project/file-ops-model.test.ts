import { describe, expect, it } from 'vitest';
import { defaultScene, postProcessData, type Entity, type Scene } from '@render-riff/scene';
import { appSceneRegistry } from '../scene/app-registry';
import {
  deleteQuestion,
  editablePath,
  fileMenuEntries,
  fileTarget,
  functionFileRefs,
  newItemFolder,
  protectedReason,
  referencesTo,
  renameOutcome,
  renameProblem,
  renameWarning,
  sceneFileRefs,
  goneFunctionFiles,
  mergeFileRefs,
  nameStemLength,
  type MenuTarget,
} from './file-ops-model';
import { RECORDINGS_FOLDER, type ProjectItem } from './project-model';
import { roleSpec, rot, testEntity, withRole } from '@render-riff/scene/src/test-builders';

const item = (p: Partial<ProjectItem> & { path: string }): ProjectItem => ({
  name: p.path.slice(p.path.lastIndexOf('/') + 1),
  folder: p.path.includes('/') ? p.path.slice(0, p.path.lastIndexOf('/')) : '',
  kind: 'other',
  inert: true,
  ...p,
});
const ctx = { sceneName: 'main', platform: 'mac' as const, isWindows: false };
const enabled = (t: MenuTarget) =>
  Object.fromEntries(fileMenuEntries(t, ctx).map((e) => [e.action, e.enabled]));

describe('fileMenuEntries (PB02)', () => {
  it('an ordinary file: everything applies (New Scene / New Material only in their folders); New goes next to it', () => {
    const t: MenuTarget = { kind: 'item', item: item({ path: 'sdf/sphere.glsl', kind: 'sdf' }) };
    const { 'new-scene': newScene, 'new-material': newMaterial, ...rest } = enabled(t);
    expect(Object.values(rest).every(Boolean)).toBe(true);
    expect([newScene, newMaterial]).toEqual([false, false]);
    expect(newItemFolder(t)).toBe('sdf');
    expect(editablePath(t)).toBe('sdf/sphere.glsl');
    expect(fileMenuEntries(t, ctx).map((e) => e.label)).toEqual([
      'New Folder',
      'New Shader',
      'New Material',
      'New Scene',
      'Place in Scene',
      'Rename',
      'Delete',
      'Reveal in Finder',
      'Copy Path',
      'Copy Absolute Path',
    ]);
  });

  it('the open scene, its folder and project.json: Rename / Delete disabled with a reason', () => {
    for (const path of ['scenes/main.scene.json', 'scenes', 'project.json']) {
      const t: MenuTarget = {
        kind: 'item',
        item: item({ path, kind: path === 'scenes' ? 'dir' : 'scene' }),
      };
      const rename = fileMenuEntries(t, ctx).find((e) => e.action === 'rename')!;
      expect(rename.enabled).toBe(false);
      expect(rename.reason).toBeTruthy();
      expect(enabled(t)['reveal']).toBe(true);
    }
    expect(protectedReason('scenes/other.scene.json', 'main')).toBeNull();
  });

  it('PF01: project.json and the open scene are compared ignoring case', () => {
    expect(protectedReason('PROJECT.JSON', null)).toMatch(/project file/);
    expect(protectedReason('Project.json', null)).toMatch(/project file/);
    expect(protectedReason('Scenes/Main.scene.json', 'main')).toMatch(/open in the editor/);
    expect(protectedReason('SCENES', 'main')).toMatch(/holds the scene/);
  });

  it('a recording (app data): Reveal / Copy Path only', () => {
    const rec = item({
      path: `${RECORDINGS_FOLDER}/take.rrclip`,
      folder: RECORDINGS_FOLDER,
      kind: 'recording',
      recordingFile: 'take.rrclip',
    });
    const t: MenuTarget = { kind: 'item', item: rec };
    expect(enabled(t)).toEqual({
      'new-folder': false,
      'new-shader': false,
      'new-material': false,
      'new-scene': false,
      place: false,
      rename: false,
      delete: false,
      reveal: true,
      'copy-path': true,
      'copy-absolute-path': true,
    });
    expect(fileTarget(t)).toEqual({ scope: 'recordings', file: 'take.rrclip' });
  });

  it('the empty contents area: New + Reveal / Copy of the folder; nothing to rename', () => {
    const t: MenuTarget = { kind: 'folder', folder: 'sdf', from: 'contents' };
    expect(enabled(t)).toMatchObject({
      'new-folder': true,
      rename: false,
      delete: false,
      reveal: true,
    });
    expect(fileTarget(t)).toEqual({ scope: 'project', path: 'sdf' });
    const root: MenuTarget = { kind: 'folder', folder: '', from: 'contents' };
    expect(enabled(root)).toMatchObject({
      'new-folder': true,
      'copy-path': false,
      'copy-absolute-path': true,
    });
  });

  it('a tree folder: its own Rename / Delete; the root and the recordings folder have none', () => {
    expect(enabled({ kind: 'folder', folder: 'sdf', from: 'tree' })).toMatchObject({
      rename: true,
      delete: true,
    });
    expect(enabled({ kind: 'folder', folder: '', from: 'tree' })).toMatchObject({
      rename: false,
      'new-shader': true,
    });
    const rec: MenuTarget = { kind: 'folder', folder: RECORDINGS_FOLDER, from: 'tree' };
    expect(enabled(rec)).toMatchObject({
      'new-folder': false,
      rename: false,
      reveal: true,
      'copy-path': false,
    });
    expect(fileTarget(rec)).toEqual({ scope: 'recordings' });
  });
});

describe('PF03: New Scene (F8) and Place in Scene (F7) in the context menu', () => {
  const entry = (t: MenuTarget, a: string) => fileMenuEntries(t, ctx).find((e) => e.action === a)!;
  it('New Scene applies in scenes/: the tree folder, its contents area, an item in it, the folder item', () => {
    for (const t of [
      { kind: 'folder', folder: 'scenes', from: 'tree' },
      { kind: 'folder', folder: 'scenes', from: 'contents' },
      { kind: 'item', item: item({ path: 'scenes/main.scene.json', kind: 'scene' }) },
      { kind: 'item', item: item({ path: 'scenes', kind: 'dir' }) },
    ] satisfies MenuTarget[])
      expect(entry(t, 'new-scene').enabled, JSON.stringify(t)).toBe(true);
  });
  it('elsewhere New Scene is disabled with the reason (never hidden)', () => {
    const e = entry({ kind: 'folder', folder: 'sdf', from: 'contents' }, 'new-scene');
    expect(e.enabled).toBe(false);
    expect(e.reason).toMatch(/scenes\//);
    expect(entry({ kind: 'folder', folder: 'scenes/old', from: 'tree' }, 'new-scene').enabled).toBe(
      false,
    );
  });
  it('M4R: New Material applies in materials/ only; its file is renamed without the ending', () => {
    for (const t of [
      { kind: 'folder', folder: 'materials', from: 'tree' },
      { kind: 'folder', folder: 'materials', from: 'contents' },
      { kind: 'item', item: item({ path: 'materials/a.glsl', kind: 'shader' }) },
      { kind: 'item', item: item({ path: 'materials', kind: 'dir' }) },
    ] satisfies MenuTarget[])
      expect(entry(t, 'new-material').enabled, JSON.stringify(t)).toBe(true);
    const e = entry({ kind: 'folder', folder: 'post', from: 'contents' }, 'new-material');
    expect(e).toMatchObject({ enabled: false, reason: expect.stringMatching(/materials\//) });
    const stem = (name: string) => name.slice(0, nameStemLength(name));
    expect(['a.material.json', 'b.post.json', 'c.glsl', 'folder', '.env'].map(stem)).toEqual([
      ...['a', 'b', 'c', 'folder', '.env'],
    ]);
  });
  it('Place in Scene: an SDF map or a loadable LUT; anything else says why', () => {
    expect(
      entry({ kind: 'item', item: item({ path: 'sdf/a.glsl', kind: 'sdf' }) }, 'place').enabled,
    ).toBe(true);
    expect(
      entry({ kind: 'item', item: item({ path: 'luts/a.cube', kind: 'lut' }) }, 'place').enabled,
    ).toBe(true);
    const deep = entry({ kind: 'item', item: item({ path: 'a/b/c.cube', kind: 'lut' }) }, 'place');
    expect(deep.enabled).toBe(false);
    expect(deep.reason).toMatch(/not loadable/);
    const shader = entry(
      { kind: 'item', item: item({ path: 'default/a.glsl', kind: 'shader' }) },
      'place',
    );
    expect(shader.reason).toMatch(/cannot be placed/);
    expect(entry({ kind: 'folder', folder: 'sdf', from: 'contents' }, 'place').reason).toMatch(
      /SDF map or a LUT/,
    );
  });
});

describe('references (Q124: a Rename rewrites them, PB06)', () => {
  const sdf: Entity = testEntity({
    id: 'blob',
    name: 'Blob',
    parent: null,
    transform: { t: [0, 0, 0], r: rot(), s: [1, 1, 1] },
    role: 'sdf',
    data: { map: 'sphere.glsl', size: [1, 1, 1], color: [1, 1, 1] },
    components: [],
  });
  const post: Entity = withRole(
    { ...sdf, id: 'pp', name: 'Grade' },
    roleSpec('postProcess', undefined, postProcessData({ 'grade.lut.path': 'luts/warm.cube' })),
  );
  const scene: Scene = { ...defaultScene(), entities: [sdf, post] };
  const refs = [
    ...sceneFileRefs([scene], appSceneRegistry),
    ...functionFileRefs([
      {
        id: 'vfx.pointcloud.update',
        label: 'PointCloud · update',
        sketch: 'vfx-pointcloud',
        file: 'update.glsl',
      },
      { id: 'sdf.sphere', label: 'SDF · sphere', sketch: 'sdf', file: 'sphere.glsl' },
    ]),
  ];

  it('finds the scene objects and functions using a file or anything in a folder', () => {
    expect(referencesTo('sdf/sphere.glsl', refs)).toEqual(['SDF object "Blob"']);
    expect(referencesTo('luts', refs)).toEqual(['Post Process Volume "Grade"']);
    expect(referencesTo('vfx-pointcloud/update.glsl', refs)).toEqual([
      'PointCloud · update (function)',
    ]);
    expect(referencesTo('sdf/box.glsl', refs)).toEqual([]);
    // PB06: a referenced scene object / LUT is rewritten with the rename: nothing to ask
    expect(renameWarning('sdf/sphere.glsl', refs)).toBeNull();
    expect(renameWarning('luts/warm.cube', refs)).toBeNull();
    expect(renameWarning('sdf/box.glsl', refs)).toBeNull();
  });

  it('PB07: a lane / field / post function file is remembered in project.json: nothing to ask', () => {
    expect(renameWarning('vfx-pointcloud/update.glsl', refs)).toBeNull();
    // a scene that could not be read still asks, and names the references it updates
    const both = [...refs, { path: 'vfx-pointcloud/lut.cube', by: 'Post Process Volume "G2"' }];
    expect(renameWarning('vfx-pointcloud', both, 'could not read scenes/d.scene.json')).toMatch(
      /^1 reference to vfx-pointcloud will be updated: Post Process Volume "G2"\. Not every scene/,
    );
  });

  it('PB06: what a finished Rename reports (updated counts, failures named, nothing silent)', () => {
    const ok = renameOutcome({
      from: 'sdf/a.glsl',
      to: 'sdf/b.glsl',
      openCount: 1,
      openProblem: null,
      refs: {
        updated: [{ scene: 'two', count: 2 }],
        openReferrers: ['main'],
        failed: [],
        notChecked: null,
        functionFiles: { moved: [], problem: null },
      },
      sceneName: 'main',
    });
    expect(ok).toEqual({
      status: 'Renamed sdf/a.glsl to sdf/b.glsl: 3 references updated (scenes main, two)',
      problems: [],
    });
    const bad = renameOutcome({
      from: 'sdf/a.glsl',
      to: 'sdf/b.glsl',
      openCount: 0,
      openProblem: 'an edit is in progress',
      refs: {
        updated: [],
        openReferrers: ['other'],
        failed: [{ scene: 'c', reason: 'EACCES' }],
        notChecked: 'could not read scenes/d.scene.json',
        functionFiles: { moved: ['vfx.pointcloud.update'], problem: 'EACCES' },
      },
      sceneName: 'main',
    });
    expect(bad.status).toBe('Renamed sdf/a.glsl to sdf/b.glsl');
    expect(bad.problems).toHaveLength(5);
    expect(bad.problems.join('\n')).toMatch(/function file map could not be written \(EACCES\)/);
    expect(bad.problems.join('\n')).toMatch(
      /open scene was not updated.*\n.*scenes\/c\.scene\.json was not updated \(EACCES\).*\n.*scene "other".*\n.*function file map.*\n.*Not every scene could be checked/,
    );
  });

  it('M4R: remote.json: its params count as references; one that could not be read is named', () => {
    const outcome = (remote: { ids: string[]; problem: string | null }) =>
      renameOutcome({
        from: 'post/a.post.json',
        to: 'post/b.post.json',
        openCount: 0,
        openProblem: null,
        refs: {
          updated: [],
          openReferrers: [],
          failed: [],
          notChecked: null,
          functionFiles: { moved: [], problem: null },
          remote,
        },
        sceneName: 'main',
      });
    expect(outcome({ ids: ['post.a.mix', 'post.a.enabled'], problem: null })).toEqual({
      status: 'Renamed post/a.post.json to post/b.post.json: 2 references updated (remote.json)',
      problems: [],
    });
    const bad = outcome({ ids: [], problem: 'not JSON' });
    expect(bad.status).toBe('Renamed post/a.post.json to post/b.post.json');
    expect(bad.problems).toEqual([
      expect.stringMatching(/^remote\.json was not checked \(not JSON\)/),
    ]);
  });

  it('asks before deleting a folder, several items or a referenced file; not a lone unused file', () => {
    expect(deleteQuestion([{ path: 'a.txt', dir: false }], refs)).toBeNull();
    expect(deleteQuestion([{ path: 'sdf', dir: true }], refs)).toMatch(
      /sdf and everything in it.*Blob/,
    );
    expect(
      deleteQuestion(
        [
          { path: 'a', dir: false },
          { path: 'b', dir: false },
        ],
        refs,
      ),
    ).toMatch(/2 items/);
    expect(deleteQuestion([{ path: 'sdf/sphere.glsl', dir: false }], refs)).toMatch(/Blob/);
    expect(deleteQuestion([{ path: 'sdf/sphere.glsl', dir: false }], refs)).toMatch(
      /created again with the default text the next time it is loaded \(the code in the trash is not used\)/,
    );
  });

  it('PF01 (spec F1): saved scenes other than the open one count; the open one is in memory', () => {
    const scanned = {
      refs: [
        { path: 'sdf/old.glsl', by: 'SDF object "Old" in scene "main"', scene: 'main' },
        { path: 'sdf/x.glsl', by: 'SDF object "X" in scene "b"', scene: 'b' },
      ],
      incomplete: null,
    };
    const all = mergeFileRefs(refs, scanned, 'Main');
    expect(referencesTo('sdf/x.glsl', all.refs)).toEqual(['SDF object "X" in scene "b"']);
    // the open scene's saved file is stale: its in-memory refs (refs) are the ones that count
    expect(referencesTo('sdf/old.glsl', all.refs)).toEqual([]);
    expect(renameWarning('sdf/x.glsl', all.refs)).toBeNull();
    expect(all.incomplete).toBeNull();
  });

  it('PF01: a partial scan always asks and says why', () => {
    const all = mergeFileRefs(
      refs,
      { refs: [], incomplete: 'could not read scenes/c.scene.json' },
      'main',
    );
    expect(renameWarning('sdf/box.glsl', all.refs, all.incomplete)).toBe(
      'Not every scene could be checked (could not read scenes/c.scene.json): a scene that was not read keeps the old name.',
    );
    expect(renameWarning('sdf/sphere.glsl', all.refs, all.incomplete)).toMatch(
      /^1 reference to sdf\/sphere\.glsl will be updated: SDF object "Blob"\. Not every scene could be checked \(could not read/,
    );
    expect(deleteQuestion([{ path: 'a.txt', dir: false }], all.refs, all.incomplete)).toMatch(
      /Move a\.txt to the trash\? Not every scene could be checked/,
    );
    const failed = mergeFileRefs(refs, null, 'main');
    expect(failed.incomplete).toMatch(/saved scenes could not be checked/);
  });

  it('PF01 (completeness F1): which Code tabs a rename / delete leaves without their file', () => {
    const fns = [
      {
        id: 'vfx.pointcloud.update',
        label: 'PointCloud · update',
        sketch: 'vfx-pointcloud',
        file: 'update.glsl',
      },
      { id: 'sdf.sphere', label: 'SDF · sphere', sketch: 'sdf', file: 'sphere.glsl' },
    ];
    expect(goneFunctionFiles('sdf/sphere.glsl', 'sdf/ball.glsl', fns)).toEqual([
      {
        id: 'sdf.sphere',
        label: 'SDF · sphere',
        note: 'sdf/sphere.glsl was renamed to sdf/ball.glsl',
      },
    ]);
    expect(goneFunctionFiles('vfx-pointcloud', 'vfx-pc', fns)).toEqual([
      {
        id: 'vfx.pointcloud.update',
        label: 'PointCloud · update',
        note: 'vfx-pointcloud/update.glsl was renamed to vfx-pc/update.glsl',
      },
    ]);
    expect(goneFunctionFiles('sdf', null, fns)).toEqual([
      { id: 'sdf.sphere', label: 'SDF · sphere', note: 'sdf/sphere.glsl was moved to the trash' },
    ]);
    expect(goneFunctionFiles('luts', null, fns)).toEqual([]);
  });
});

describe('renameProblem', () => {
  const entries = [
    { path: 'sdf', kind: 'dir' as const, bytes: 0, mtimeMs: 0 },
    { path: 'sdf/sphere.glsl', kind: 'file' as const, bytes: 1, mtimeMs: 0 },
    { path: 'sdf/box.glsl', kind: 'file' as const, bytes: 1, mtimeMs: 0 },
  ];
  it('the name rules, an existing sibling, a case-only rename', () => {
    expect(renameProblem('sdf/sphere.glsl', 'Box.glsl', entries)).toMatch(/already exists in sdf/);
    expect(renameProblem('sdf/sphere.glsl', 'Sphere.glsl', entries)).toBeNull();
    expect(renameProblem('sdf/sphere.glsl', 'a/b', entries)).toMatch(/\//);
    expect(renameProblem('sdf', 'project.json', entries)).toMatch(/project file/);
    expect(renameProblem('sdf/sphere.glsl', 'ball.glsl', entries)).toBeNull();
  });
});

describe('the `default` material (M2d)', () => {
  const path = (id: string) => `materials/${id}.material.json`;
  const scene = {
    ...defaultScene(),
    entities: [
      testEntity({ id: 'a', name: 'A', role: 'mesh', sub: 'cube', data: { material: 'gold' } }),
      testEntity({ id: 'b', name: 'B', role: 'mesh', sub: 'cube', data: {} }),
    ],
  };
  const scanned = {
    refs: [{ path: path('default'), by: 'P in scene "x"', scene: 'x', implicit: true as const }],
    incomplete: null,
  };
  const { refs } = mergeFileRefs(sceneFileRefs([scene], appSceneRegistry), scanned, 'main');

  it('a rename from or to it asks first, naming the meshes that name no material', () => {
    expect(renameWarning(path('gold'), refs, null, path('brass'))).toBeNull();
    expect(renameWarning(path('default'), refs, null, path('base'))).toMatch(
      /own \(1\), P in scene "x" uses .* will have the built-in look/,
    );
    expect(renameWarning(path('gold'), refs, null, path('default'))).toMatch(
      /own \(1\), P in scene "x" will be drawn with it/,
    );
    // no such mesh: nothing changes without being named
    expect(renameWarning(path('default'), refs.slice(0, 1), null, path('base'))).toBeNull();
    // with an unread scene: both, and the plain meshes are not counted as updated
    expect(renameWarning(path('default'), refs, 'x', path('base'))).toMatch(
      /built-in look\. Not every scene/,
    );
  });

  it('a delete names the meshes', () => {
    expect(deleteQuestion([{ path: path('gold'), dir: false }], refs)).toMatch(
      /mesh "A" uses it\. .*gold\.material\.json will be missing/,
    );
    expect(deleteQuestion([{ path: path('default'), dir: false }], refs)).toMatch(/own \(1\)/);
  });
});
