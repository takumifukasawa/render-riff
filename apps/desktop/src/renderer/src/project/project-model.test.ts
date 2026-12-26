import { describe, expect, it } from 'vitest';
import type { RecordingInfo } from '../../../shared/capture';
import type { ProjectTreeEntry } from '../../../shared/project-tree';
import { ASSET_TYPES } from './asset-types';
import {
  RECORDINGS_FOLDER,
  breadcrumb,
  folderItems,
  folderRows,
  formatModified,
  itemAction,
  moveSelection,
  recordingItems,
  resolveFolder,
  visibleItems,
  type ItemContext,
} from './project-model';

const fn = (id: string, sketch: string, file: string) => ({
  id,
  label: `${id} label`,
  sketch,
  file,
});
const dir = (path: string): ProjectTreeEntry => ({ path, kind: 'dir', bytes: 0, mtimeMs: 5 });
const file = (path: string, mtimeMs = 7): ProjectTreeEntry => ({
  path,
  kind: 'file',
  bytes: 1,
  mtimeMs,
});

const ctx = (over: Partial<ItemContext> = {}): ItemContext => ({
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
  ...over,
});

const rec = (name: string, durationMs = 2500): RecordingInfo => ({
  file: name,
  bytes: 1,
  frames: 3,
  durationMs,
  modifiedAt: 42,
  recovered: false,
});

const entries: ProjectTreeEntry[] = [
  file('project.json'),
  file('notes.txt'),
  dir('default'),
  file('default/acceleration.glsl'),
  dir('Zed'),
  dir('Zed/inner'),
  dir('Zed/inner/deepest'),
  file('Zed/inner/pic.PNG'),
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
  file('Zed/inner/deep.cube'),
  file('default/take.rrclip'),
  file('Readme.md'),
];

const parentOf = (path: string) => (path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '');
const item = (path: string) =>
  folderItems(entries, parentOf(path), ctx(), []).find((r) => r.path === path)!;

describe('folderRows (PB01 folder tree)', () => {
  it('the project root, then folders only (no files), nested and sorted by name ignoring case, then the Recordings virtual folder', () => {
    const rows = folderRows(entries, { projectName: 'Sample', collapsed: new Set() });
    expect(rows.map((r) => `${r.depth}:${r.path}`)).toEqual([
      '0:',
      '1:default',
      '1:luts',
      '1:scenes',
      '1:sdf',
      '1:vfx-pointcloud',
      '1:Zed',
      '2:Zed/inner',
      '3:Zed/inner/deepest',
      `0:${RECORDINGS_FOLDER}`,
    ]);
    expect(rows[0]).toMatchObject({ name: 'Sample', hasChildren: true, expanded: true });
    expect(rows.find((r) => r.path === 'default')).toMatchObject({ hasChildren: false });
    expect(rows.find((r) => r.path === 'Zed')).toMatchObject({ hasChildren: true, expanded: true });
    expect(rows.at(-1)).toMatchObject({ name: 'Recordings (app data)', virtual: true });
  });

  it('a collapsed folder hides its subfolders and says so; the root without a name is "Project"', () => {
    const rows = folderRows(entries, { projectName: null, collapsed: new Set(['Zed']) });
    expect(rows[0]!.name).toBe('Project');
    expect(rows.find((r) => r.path === 'Zed')).toMatchObject({ expanded: false });
    expect(rows.some((r) => r.path.startsWith('Zed/'))).toBe(false);
  });

  it('a folder whose parent is not listed (a cap cut it) hangs off the root', () => {
    const rows = folderRows([dir('gone/x')], { projectName: 'P', collapsed: new Set() });
    expect(rows.map((r) => r.path)).toEqual(['', 'gone/x', RECORDINGS_FOLDER]);
  });
});

describe('folderItems (PB01 contents of the selected folder)', () => {
  it('direct children only: folders first, then files, each by name ignoring case', () => {
    expect(folderItems(entries, '', ctx(), []).map((r) => r.path)).toEqual([
      'default',
      'luts',
      'scenes',
      'sdf',
      'vfx-pointcloud',
      'Zed',
      'notes.txt',
      'project.json',
      'Readme.md',
    ]);
    expect(folderItems(entries, 'default', ctx(), []).map((r) => r.name)).toEqual([
      'acceleration.glsl',
      'take.rrclip',
    ]);
    expect(folderItems(entries, 'Zed', ctx(), []).map((r) => r.path)).toEqual(['Zed/inner']);
  });

  it('items carry kind, path, folder, type and the modified time', () => {
    expect(item('default')).toMatchObject({ kind: 'dir', folder: '', inert: false, mtimeMs: 5 });
    expect(item('notes.txt')).toMatchObject({
      kind: 'other',
      assetType: 'other',
      folder: '',
      mtimeMs: 7,
    });
  });

  it('shader items carry their function with active, unsaved and compile-error marks', () => {
    expect(item('default/acceleration.glsl')).toMatchObject({
      kind: 'shader',
      assetType: 'shader',
      functionId: 'a',
      active: false,
      dirty: true,
      error: false,
      inert: false,
    });
    expect(item('vfx-pointcloud/update.glsl')).toMatchObject({
      functionId: 'b',
      active: true,
      dirty: false,
      error: true,
    });
    expect(item('sdf/sphere.glsl')).toMatchObject({
      kind: 'sdf',
      assetType: 'sdf',
      functionId: 's',
    });
    // an SDF file no scene uses has no editable function: listed, greyed
    expect(item('sdf/unused.glsl')).toMatchObject({ kind: 'sdf', inert: true });
    expect(item('sdf/unused.glsl').reason).toMatch(/does not use/); // RV01: the tooltip says why
    expect(item('sdf/unused.glsl').functionId).toBeUndefined();
  });

  it('marks the open scene; another scene of scenes/ opens (PB04); project.json opens nothing and shows the name', () => {
    expect(item('scenes/main.scene.json')).toMatchObject({
      kind: 'scene',
      assetType: 'scene',
      open: true,
      inert: true,
    });
    expect(item('scenes/main.scene.json').reason).toMatch(/open in the editor/);
    expect(item('scenes/other.scene.json')).toMatchObject({
      open: false,
      inert: false,
      scenePath: 'scenes/other.scene.json',
    });
    expect(item('scenes/other.scene.json').reason).toBeUndefined();
    expect(item('project.json')).toMatchObject({
      kind: 'project',
      assetType: 'other',
      projectName: 'Sample',
      inert: true,
    });
  });

  it('LUTs load only one level under the root; deeper ones, images, project recordings and unknown files are greyed with a reason', () => {
    expect(item('luts/warm.cube')).toMatchObject({
      kind: 'lut',
      assetType: 'lut',
      lutPath: 'luts/warm.cube',
      inert: false,
    });
    expect(item('Zed/inner/deep.cube')).toMatchObject({ kind: 'lut', inert: true });
    expect(item('Zed/inner/deep.cube').reason).toMatch(/one folder under the project/); // RV01
    expect(item('Zed/inner/pic.PNG')).toMatchObject({
      kind: 'image',
      assetType: 'image',
      inert: true,
    });
    expect(item('Zed/inner/pic.PNG').reason).toBeTruthy();
    expect(item('default/take.rrclip')).toMatchObject({ kind: 'recording', inert: true });
    expect(item('default/take.rrclip').reason).toBeTruthy();
    expect(item('notes.txt')).toMatchObject({ kind: 'other', inert: true });
    expect(item('notes.txt').reason).toBeTruthy();
  });

  it('the Recordings virtual folder lists the app-data recordings', () => {
    const items = folderItems(entries, RECORDINGS_FOLDER, ctx(), [
      rec('b.rrclip'),
      rec('a.rrclip', 1000),
    ]);
    expect(items.map((r) => r.name)).toEqual(['a.rrclip', 'b.rrclip']);
    expect(items[0]).toMatchObject({
      kind: 'recording',
      assetType: 'recording',
      folder: RECORDINGS_FOLDER,
      recordingFile: 'a.rrclip',
      detail: 'Recording, 1.0 s',
      mtimeMs: 42,
      inert: false,
    });
    // PB04: a double-click makes it the capture playback clip
    expect(items[0]!.reason).toBeUndefined();
  });

  it('an entry whose parent is not listed hangs off the root', () => {
    expect(folderItems([file('gone/x.txt')], '', ctx(), []).map((r) => r.path)).toEqual([
      'gone/x.txt',
    ]);
  });
});

describe('visibleItems (PB01 search + type filter)', () => {
  it('no query, no filter = the folder contents', () => {
    expect(visibleItems(entries, { folder: 'sdf', query: '', filter: 'all' }, ctx(), [])).toEqual(
      folderItems(entries, 'sdf', ctx(), []),
    );
  });

  it('a type filter alone keeps the folder but only that type (folders hidden)', () => {
    const r = visibleItems(entries, { folder: 'Zed/inner', query: '', filter: 'lut' }, ctx(), []);
    expect(r.map((x) => x.path)).toEqual(['Zed/inner/deep.cube']);
    expect(
      visibleItems(entries, { folder: '', query: '', filter: 'other' }, ctx(), []).map(
        (x) => x.path,
      ),
    ).toEqual(['notes.txt', 'project.json', 'Readme.md']);
  });

  it('a query searches names across the whole project and the recordings, ignoring case; results keep their folder', () => {
    const r = visibleItems(entries, { folder: 'luts', query: '  DEEP ', filter: 'all' }, ctx(), [
      rec('deep-take.rrclip'),
    ]);
    // folders and files whose name contains "deep", sorted by name, then by folder
    expect(r.map((x) => x.path)).toEqual([
      `${RECORDINGS_FOLDER}/deep-take.rrclip`,
      'Zed/inner/deep.cube',
      'Zed/inner/deepest',
    ]);
    expect(r.map((x) => x.folder)).toEqual([RECORDINGS_FOLDER, 'Zed/inner', 'Zed/inner']);
    const same = visibleItems(entries, { folder: '', query: 'update', filter: 'all' }, ctx(), []);
    expect(same.map((x) => x.path)).toEqual(['vfx-pointcloud/update.glsl']);
  });

  it('query + filter: only that type, folders left out', () => {
    const r = visibleItems(entries, { folder: '', query: 'glsl', filter: 'shader' }, ctx(), []);
    expect(r.map((x) => x.path)).toEqual([
      'default/acceleration.glsl',
      'vfx-pointcloud/update.glsl',
    ]);
    const recs = visibleItems(entries, { folder: '', query: 'take', filter: 'recording' }, ctx(), [
      rec('take2.rrclip'),
    ]);
    expect(recs.map((x) => x.name)).toEqual(['take.rrclip', 'take2.rrclip']);
    expect(
      visibleItems(entries, { folder: '', query: 'e', filter: 'scene' }, ctx(), []).map(
        (x) => x.path,
      ),
    ).toEqual(['scenes/main.scene.json', 'scenes/other.scene.json']);
  });
});

describe('breadcrumb / resolveFolder', () => {
  it('the project, then each folder segment, each with its own path', () => {
    expect(breadcrumb('Zed/inner/deepest', 'Sample')).toEqual([
      { path: '', name: 'Sample' },
      { path: 'Zed', name: 'Zed' },
      { path: 'Zed/inner', name: 'inner' },
      { path: 'Zed/inner/deepest', name: 'deepest' },
    ]);
    expect(breadcrumb('', null)).toEqual([{ path: '', name: 'Project' }]);
    expect(breadcrumb(RECORDINGS_FOLDER, 'Sample')).toEqual([
      { path: RECORDINGS_FOLDER, name: 'Recordings (app data)' },
    ]);
  });

  it('a folder that is no longer listed falls back to the nearest listed parent', () => {
    expect(resolveFolder(entries, 'Zed/inner')).toBe('Zed/inner');
    expect(resolveFolder(entries, 'Zed/gone/deeper')).toBe('Zed');
    expect(resolveFolder(entries, 'nope')).toBe('');
    expect(resolveFolder(entries, RECORDINGS_FOLDER)).toBe(RECORDINGS_FOLDER);
  });
});

describe('itemAction (the one activation seam: double-click / Enter, PB04)', () => {
  it('folder = open it, editable shader = show its function, loadable LUT = apply it, scene = open it, recording = play it, the rest = nothing', () => {
    expect(itemAction(item('default'))).toEqual({ kind: 'open-folder', path: 'default' });
    expect(itemAction(item('sdf/sphere.glsl'))).toEqual({ kind: 'select-function', id: 's' });
    expect(itemAction(item('luts/warm.cube'))).toEqual({
      kind: 'load-lut',
      path: 'luts/warm.cube',
    });
    expect(itemAction(item('Zed/inner/deep.cube'))).toBeNull();
    const [wash] = visibleItems(
      [
        { path: 'wash.material.json', kind: 'file' },
        { path: 'materials/wash.material.json', kind: 'file' },
      ] as never,
      { folder: '', query: 'wash', filter: 'all' },
      ctx(),
      [],
    ).filter((i) => i.materialId !== undefined);
    expect(wash).toMatchObject({ path: 'materials/wash.material.json', inert: false });
    expect(itemAction(wash!)).toEqual({ kind: 'select-material', id: 'wash' });
    const [post] = visibleItems(
      [file('post/glow.post.json')], // M4R
      { folder: '', query: 'glow', filter: 'all' },
      ctx(),
      [],
    );
    expect(itemAction(post!)).toEqual({ kind: 'select-post', id: 'glow' });
    expect(itemAction(item('scenes/main.scene.json'))).toBeNull(); // already open
    expect(itemAction(item('scenes/other.scene.json'))).toEqual({
      kind: 'open-scene',
      path: 'scenes/other.scene.json',
    });
    expect(itemAction(recordingItems([rec('a.rrclip')])[0]!)).toEqual({
      kind: 'play-recording',
      file: 'a.rrclip',
    });
    expect(itemAction(item('default/take.rrclip'))).toBeNull(); // a project recording: not playable
    expect(itemAction(item('project.json'))).toBeNull();
  });
});

describe('moveSelection (keyboard in the contents)', () => {
  it('left / right step by one, up / down by a row of tiles, clamped; nothing selected starts at the first', () => {
    expect(moveSelection(-1, 'ArrowDown', 3, 7)).toBe(0);
    expect(moveSelection(-1, 'ArrowRight', 3, 7)).toBe(0);
    expect(moveSelection(1, 'ArrowRight', 3, 7)).toBe(2);
    expect(moveSelection(1, 'ArrowLeft', 3, 7)).toBe(0);
    expect(moveSelection(0, 'ArrowLeft', 3, 7)).toBe(0);
    expect(moveSelection(1, 'ArrowDown', 3, 7)).toBe(4);
    expect(moveSelection(5, 'ArrowDown', 3, 7)).toBe(6);
    expect(moveSelection(4, 'ArrowUp', 3, 7)).toBe(1);
    expect(moveSelection(1, 'ArrowUp', 3, 7)).toBe(0);
    expect(moveSelection(6, 'ArrowRight', 3, 7)).toBe(6);
    expect(moveSelection(2, 'Home', 3, 7)).toBe(0);
    expect(moveSelection(2, 'End', 3, 7)).toBe(6);
    // the list view is one column
    expect(moveSelection(2, 'ArrowDown', 1, 7)).toBe(3);
    expect(moveSelection(0, 'ArrowDown', 3, 0)).toBe(-1);
  });
});

describe('formatModified', () => {
  it('local date and minutes', () => {
    expect(formatModified(new Date(2026, 10, 30, 9, 5).getTime())).toBe('2026-11-30 09:05');
    expect(formatModified(undefined)).toBe('');
  });
});

const at = (path: string) => {
  const dir = parentOf(path);
  const e: ProjectTreeEntry[] = [
    ...(dir ? [{ path: dir, kind: 'dir' as const, bytes: 0, mtimeMs: 1 }] : []),
    { path, kind: 'file' as const, bytes: 1, mtimeMs: 1 },
  ];
  return folderItems(e, parentOf(path), ctx(), []).find((r) => r.path === path)!;
};
describe('images (M4U)', () => {
  it('an image a material can name is a texture; another one says where it must be', () => {
    expect(at('textures/wood.png')).toMatchObject({ kind: 'texture', assetType: 'texture' });
    for (const p of ['textures/my wood.png', 'textures/a.gif', 'textures/sub/a.png', 'a.png']) {
      expect(at(p)).toMatchObject({ kind: 'image', assetType: 'image', inert: true });
      expect(at(p).reason).toMatch(/textures\//);
    }
  });
});
describe('audio files (CA2)', () => {
  it('a wav / flac / ogg under audio/ is an audio asset you drag onto a timeline', () => {
    for (const p of ['audio/loop.wav', 'audio/sub/a.FLAC', 'audio/b.ogg']) {
      expect(at(p)).toMatchObject({ kind: 'audio', assetType: 'audio', inert: false });
      expect(at(p).reason).toMatch(/drag it onto a timeline/);
      expect(at(p).reason).not.toMatch(/encoder delay/);
    }
  });
  it('mp3 and m4a carry the encoder-delay advice', () => {
    expect(at('audio/a.mp3').reason).toMatch(/encoder delay/);
    expect(at('audio/a.m4a').reason).toMatch(/wav, flac and ogg are recommended/);
  });
  it('audio outside audio/ is greyed and says where it must be', () => {
    expect(at('sounds/a.wav')).toMatchObject({ kind: 'audio', assetType: 'audio', inert: true });
    expect(at('sounds/a.wav').reason).toMatch(/audio\/ folder/);
  });
  it('the type filter lists Audio', () => {
    expect(ASSET_TYPES.some((t) => t.id === 'audio' && t.label === 'Audio')).toBe(true);
  });
});
