import { describe, expect, it } from 'vitest';
import type { ProjectTreeEntry } from '../../../shared/project-tree';
import { projectTreeRows, recordingRows, type TreeContext } from './project-model';

const fn = (id: string, sketch: string, file: string) => ({
  id,
  label: `${id} label`,
  sketch,
  file,
});
const dir = (path: string): ProjectTreeEntry => ({ path, kind: 'dir', bytes: 0 });
const file = (path: string): ProjectTreeEntry => ({ path, kind: 'file', bytes: 1 });

const ctx = (over: Partial<TreeContext> = {}): TreeContext => ({
  functions: [
    fn('a', 'default', 'acceleration.glsl'),
    fn('b', 'vfx-pointcloud', 'update.glsl'),
    fn('s', 'sdf', 'sphere.glsl'),
  ],
  activeId: 'b',
  dirtyIds: ['a'],
  errorIds: ['b'],
  sceneName: 'main',
  projectName: 'Sample',
  collapsed: new Set(),
  ...over,
});

const entries: ProjectTreeEntry[] = [
  file('project.json'),
  file('notes.txt'),
  dir('default'),
  file('default/acceleration.glsl'),
  dir('Zed'),
  dir('vfx-pointcloud'),
  file('vfx-pointcloud/update.glsl'),
  dir('scenes'),
  file('scenes/main.scene.json'),
  file('scenes/other.scene.json'),
  dir('sdf'),
  file('sdf/sphere.glsl'),
  file('sdf/unused.glsl'),
  dir('luts'),
  file('luts/warm.cube'),
  file('default/deep.cube'),
  file('Readme.md'),
];

describe('projectTreeRows (PJ03 Project panel)', () => {
  it('sorts folders first then files, each by name ignoring case, nested by depth', () => {
    const rows = projectTreeRows(entries, ctx());
    expect(rows.map((r) => `${r.depth}:${r.path}`)).toEqual([
      '0:default',
      '1:default/acceleration.glsl',
      '1:default/deep.cube',
      '0:luts',
      '1:luts/warm.cube',
      '0:scenes',
      '1:scenes/main.scene.json',
      '1:scenes/other.scene.json',
      '0:sdf',
      '1:sdf/sphere.glsl',
      '1:sdf/unused.glsl',
      '0:vfx-pointcloud',
      '1:vfx-pointcloud/update.glsl',
      '0:Zed',
      '0:notes.txt',
      '0:project.json',
      '0:Readme.md',
    ]);
  });

  it('shader rows carry their function with active, unsaved and compile-error marks', () => {
    const rows = projectTreeRows(entries, ctx());
    const by = (p: string) => rows.find((r) => r.path === p)!;
    expect(by('default/acceleration.glsl')).toMatchObject({
      kind: 'shader',
      functionId: 'a',
      active: false,
      dirty: true,
      error: false,
      inert: false,
    });
    expect(by('vfx-pointcloud/update.glsl')).toMatchObject({
      functionId: 'b',
      active: true,
      dirty: false,
      error: true,
    });
    expect(by('sdf/sphere.glsl')).toMatchObject({ kind: 'sdf', functionId: 's', label: 'SDF' });
    // an SDF file no scene uses has no editable function: listed, greyed
    expect(by('sdf/unused.glsl')).toMatchObject({ kind: 'sdf', inert: true });
    expect(by('sdf/unused.glsl').reason).toMatch(/does not use/); // RV01: the tooltip says why
    expect(by('sdf/unused.glsl').functionId).toBeUndefined();
  });

  it('marks the open scene; other scenes and project.json open nothing; project.json shows the name', () => {
    const rows = projectTreeRows(entries, ctx());
    const by = (p: string) => rows.find((r) => r.path === p)!;
    expect(by('scenes/main.scene.json')).toMatchObject({ kind: 'scene', open: true, inert: true });
    expect(by('scenes/other.scene.json')).toMatchObject({ open: false, inert: true });
    expect(by('scenes/other.scene.json').reason).toMatch(/another scene is not available yet/);
    expect(by('project.json')).toMatchObject({
      kind: 'project',
      projectName: 'Sample',
      inert: true,
    });
  });

  it('LUTs load only one level under the root (the path grade.lut accepts); others are greyed; unknown files are greyed', () => {
    const rows = projectTreeRows(entries, ctx());
    const by = (p: string) => rows.find((r) => r.path === p)!;
    expect(by('luts/warm.cube')).toMatchObject({
      kind: 'lut',
      lutPath: 'luts/warm.cube',
      inert: false,
    });
    expect(by('notes.txt')).toMatchObject({ kind: 'other', inert: true });
    expect(by('notes.txt').reason).toBeTruthy();
    const deep = projectTreeRows([dir('a'), dir('a/b'), file('a/b/x.cube')], ctx()).find(
      (r) => r.path === 'a/b/x.cube',
    );
    expect(deep).toMatchObject({ kind: 'lut', inert: true });
    expect(deep!.reason).toMatch(/one folder under the project/); // RV01
  });

  it('a collapsed folder hides its children and says so', () => {
    const rows = projectTreeRows(entries, ctx({ collapsed: new Set(['default', 'sdf']) }));
    expect(rows.find((r) => r.path === 'default')).toMatchObject({ kind: 'dir', expanded: false });
    expect(rows.some((r) => r.path.startsWith('default/') || r.path.startsWith('sdf/'))).toBe(
      false,
    );
    expect(rows.find((r) => r.path === 'luts')?.expanded).toBe(true);
  });

  it('an entry whose parent is not listed (a cap cut it) hangs off the root', () => {
    expect(projectTreeRows([file('gone/x.txt')], ctx()).map((r) => r.path)).toEqual(['gone/x.txt']);
  });
});

describe('recordingRows', () => {
  it('rows carry the file and the length', () => {
    expect(
      recordingRows([
        {
          file: 'r.rrclip',
          bytes: 1,
          frames: 3,
          durationMs: 2500,
          modifiedAt: 0,
          recovered: false,
        },
      ]),
    ).toEqual([{ name: 'r.rrclip', kind: 'Recording, 2.5 s', value: 'r.rrclip' }]);
  });
});
