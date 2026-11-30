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
  renameProblem,
  renameWarning,
  sceneFileRefs,
  type MenuTarget,
} from './file-ops-model';
import { RECORDINGS_FOLDER, type ProjectItem } from './project-model';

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
  it('an ordinary file: everything applies; New goes next to it', () => {
    const t: MenuTarget = { kind: 'item', item: item({ path: 'sdf/sphere.glsl', kind: 'sdf' }) };
    expect(Object.values(enabled(t)).every(Boolean)).toBe(true);
    expect(newItemFolder(t)).toBe('sdf');
    expect(editablePath(t)).toBe('sdf/sphere.glsl');
    expect(fileMenuEntries(t, ctx).map((e) => e.label)).toEqual([
      'New Folder',
      'New Shader',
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

describe('references (Q124: warn, do not rewrite)', () => {
  const sdf: Entity = {
    id: 'blob',
    name: 'Blob',
    parent: null,
    transform: { t: [0, 0, 0], r: [0, 0, 0, 1], s: [1, 1, 1] },
    actor: { type: 'sdf', data: { map: 'sphere.glsl', size: [1, 1, 1], color: [1, 1, 1] } },
    components: {},
  };
  const post: Entity = {
    ...sdf,
    id: 'pp',
    name: 'Grade',
    actor: { type: 'postProcess', data: postProcessData({ 'grade.lut.path': 'luts/warm.cube' }) },
  };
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
    expect(renameWarning('sdf/sphere.glsl', refs)).toMatch(
      /SDF object "Blob" uses sdf\/sphere\.glsl.*does not update/,
    );
    expect(renameWarning('sdf/box.glsl', refs)).toBeNull();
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
