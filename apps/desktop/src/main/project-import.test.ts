import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createProjectFromSample } from './project-new';
import { copyUserWork, findUserWork, summarizeUserWork, userWorkModes } from './project-import';

const dirs: string[] = [];
const tmp = () => {
  const d = mkdtempSync(join(tmpdir(), 'rr-pj04-'));
  dirs.push(d);
  return d;
};
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const put = (root: string, rel: string, text: string) => {
  mkdirSync(dirname(join(root, rel)), { recursive: true });
  writeFileSync(join(root, rel), text);
};

function sample(): string {
  const s = tmp();
  put(s, 'project.json', '{"sample":true}');
  put(s, 'default/acceleration.glsl', 'vec3 a;');
  put(s, 'field/fieldUpdate.glsl', 'vec3 f;');
  return s;
}
/** A root that started as a copy of the sample, then got user work. */
function workRoot(): string {
  const r = tmp();
  put(r, 'project.json', '{"mine":true}');
  put(r, 'default/acceleration.glsl', 'vec3 a;');
  put(r, 'field/fieldUpdate.glsl', 'vec3 EDITED;');
  put(r, 'scenes/main.scene.json', '{"scene":1}');
  put(r, 'sdf/sphere.glsl', 'float sdf;');
  put(r, 'luts/warm.cube', 'LUT');
  put(r, '.hidden/x', 'x');
  return r;
}

describe('findUserWork (compare to the sample)', () => {
  it('lists new files and files that differ from the sample, never project.json or dot-files', async () => {
    const files = await findUserWork({ root: workRoot(), sampleDir: sample(), mode: 'compare' });
    expect(files).toEqual([
      'field/fieldUpdate.glsl',
      'luts/warm.cube',
      'scenes/main.scene.json',
      'sdf/sphere.glsl',
    ]);
  });

  it('is empty for an untouched copy of the sample', async () => {
    const s = sample();
    const r = tmp();
    await createProjectFromSample(s, r);
    expect(await findUserWork({ root: r, sampleDir: s, mode: 'compare' })).toEqual([]);
  });

  it('entries mode (root is the sample dir, no git): anything outside the sample entries', async () => {
    const r = workRoot();
    put(r, 'vfx-pointcloud/update.glsl', 'x');
    expect(await findUserWork({ root: r, sampleDir: r, mode: 'entries' })).toEqual([
      'luts/warm.cube',
      'scenes/main.scene.json',
      'sdf/sphere.glsl',
    ]);
  });
});

describe('findUserWork (git: tracked + unmodified = sample)', () => {
  const git = (cwd: string, ...args: string[]) =>
    execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...args], {
      cwd,
      stdio: 'ignore',
    });
  it('untracked, ignored and modified tracked files are user work', async () => {
    const repo = tmp();
    const root = join(repo, 'sketches');
    put(root, 'default/acceleration.glsl', 'vec3 a;');
    put(root, 'field/fieldUpdate.glsl', 'vec3 f;');
    put(repo, '.gitignore', 'sketches/scenes/\n');
    git(repo, 'init', '-q');
    git(repo, 'add', '-A');
    git(repo, 'commit', '-qm', 'init');
    put(root, 'field/fieldUpdate.glsl', 'vec3 EDITED;');
    put(root, 'scenes/main.scene.json', '{}');
    put(root, 'sdf/sphere.glsl', 's');
    expect(await findUserWork({ root, sampleDir: root, mode: 'git' })).toEqual([
      'field/fieldUpdate.glsl',
      'scenes/main.scene.json',
      'sdf/sphere.glsl',
    ]);
  });

  it('git unavailable (not a repo): null so the caller falls back', async () => {
    const root = tmp();
    put(root, 'a.glsl', 'x');
    expect(await findUserWork({ root, sampleDir: root, mode: 'git' })).toBeNull();
  });
});

describe('summary + copy', () => {
  it('counts per top-level folder', () => {
    expect(
      summarizeUserWork(['scenes/a.scene.json', 'scenes/b.scene.json', 'sdf/x.glsl', 'n.txt']),
    ).toEqual({
      total: 4,
      folders: [
        { folder: '.', count: 1 },
        { folder: 'scenes', count: 2 },
        { folder: 'sdf', count: 1 },
      ],
    });
  });

  it('copies over the sample copy (user wins), leaves the old root untouched', async () => {
    const s = sample();
    const r = workRoot();
    const target = join(tmp(), 'New');
    await createProjectFromSample(s, target);
    const files = (await findUserWork({ root: r, sampleDir: s, mode: 'compare' }))!;
    await copyUserWork(r, target, files);
    expect(readFileSync(join(target, 'field/fieldUpdate.glsl'), 'utf8')).toBe('vec3 EDITED;');
    expect(readFileSync(join(target, 'scenes/main.scene.json'), 'utf8')).toBe('{"scene":1}');
    expect(existsSync(join(target, 'sdf/sphere.glsl'))).toBe(true);
    expect(existsSync(join(target, 'luts/warm.cube'))).toBe(true);
    expect(readFileSync(join(target, 'project.json'), 'utf8')).toContain('"name": "New"');
    expect(readFileSync(join(r, 'field/fieldUpdate.glsl'), 'utf8')).toBe('vec3 EDITED;');
    expect(readFileSync(join(r, 'project.json'), 'utf8')).toBe('{"mine":true}');
  });

  it('refuses a path that escapes the root', async () => {
    await expect(copyUserWork(tmp(), tmp(), ['../evil'])).rejects.toThrow(/outside/);
  });
});

describe('userWorkModes', () => {
  it('a recorded project is never offered; dev sketches/ uses git, the rest compares', () => {
    const base = { packaged: false, rootIsSample: true };
    expect(userWorkModes({ ...base, source: 'last' })).toEqual([]);
    expect(userWorkModes({ ...base, source: 'sample' })).toEqual(['git', 'entries']);
    expect(userWorkModes({ ...base, rootIsSample: false, source: 'override' })).toEqual([
      'compare',
    ]);
    expect(userWorkModes({ packaged: true, rootIsSample: false, source: 'app-data' })).toEqual([
      'compare',
    ]);
  });
});
