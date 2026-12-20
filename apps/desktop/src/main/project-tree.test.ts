import { mkdirSync, mkdtempSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { newProject, serializeProjectFile } from '../shared/project';
import { MAX_TREE_DEPTH, MAX_TREE_ENTRIES } from '../shared/project-tree';
import { isListedName, listProjectTree } from './project-tree';

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'rr-tree-'));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));
const put = (rel: string, text = 'x') => {
  const p = join(root, rel);
  mkdirSync(join(p, '..'), { recursive: true });
  writeFileSync(p, text);
};

describe('listProjectTree (PJ03)', () => {
  it('lists folders and files with sizes, in name order, relative to the root', async () => {
    put('project.json', '{}');
    put('default/acceleration.glsl', 'abc');
    put('luts/warm.cube');
    const r = await listProjectTree(root);
    expect(r.truncated).toBe(false);
    expect(r.projectName).toBeNull(); // `{}` is not a project file
    expect(r.entries.map(({ path, kind, bytes }) => ({ path, kind, bytes }))).toEqual([
      { path: 'default', kind: 'dir', bytes: 0 },
      { path: 'default/acceleration.glsl', kind: 'file', bytes: 3 },
      { path: 'luts', kind: 'dir', bytes: 0 },
      { path: 'luts/warm.cube', kind: 'file', bytes: 1 },
      { path: 'project.json', kind: 'file', bytes: 2 },
    ]);
  });

  it('PB01: every entry carries its modification time (the list view\'s "modified" column)', async () => {
    put('luts/warm.cube');
    const at = new Date('2026-11-30T12:34:56Z');
    utimesSync(join(root, 'luts/warm.cube'), at, at);
    utimesSync(join(root, 'luts'), at, at);
    const r = await listProjectTree(root);
    expect(r.entries).toEqual([
      { path: 'luts', kind: 'dir', bytes: 0, mtimeMs: at.getTime() },
      { path: 'luts/warm.cube', kind: 'file', bytes: 1, mtimeMs: at.getTime() },
    ]);
  });

  it('ignores dot-files, dot-folders, node_modules and symbolic links', async () => {
    put('a.glsl');
    put('.git/config');
    put('.DS_Store');
    put('node_modules/x/index.js');
    put('sub/.hidden');
    symlinkSync(root, join(root, 'loop'));
    const r = await listProjectTree(root);
    expect(r.entries.map((e) => e.path)).toEqual(['a.glsl', 'sub']);
    expect(isListedName('.x')).toBe(false);
    expect(isListedName('node_modules')).toBe(false);
    expect(isListedName('luts')).toBe(true);
  });

  it('stops at the depth cap and says so', async () => {
    const deep = Array.from({ length: MAX_TREE_DEPTH + 2 }, (_, i) => `d${i}`).join('/');
    put(`${deep}/f.txt`);
    const r = await listProjectTree(root);
    expect(r.truncated).toBe(true);
    expect(r.entries.length).toBe(MAX_TREE_DEPTH);
    expect(r.entries.every((e) => e.kind === 'dir')).toBe(true);
  });

  it('stops at the entry cap and says so', async () => {
    for (let i = 0; i < MAX_TREE_ENTRIES + 20; i++) put(`f${String(i).padStart(5, '0')}.txt`);
    const r = await listProjectTree(root);
    expect(r.truncated).toBe(true);
    expect(r.entries.length).toBe(MAX_TREE_ENTRIES);
  });

  it('reads the name from a valid project.json', async () => {
    put('project.json', serializeProjectFile(newProject('Looks')));
    expect((await listProjectTree(root)).projectName).toBe('Looks');
  });

  it('a missing root lists nothing', async () => {
    expect(await listProjectTree(join(root, 'nope'))).toEqual({
      entries: [],
      truncated: false,
      projectName: null,
    });
  });
});
