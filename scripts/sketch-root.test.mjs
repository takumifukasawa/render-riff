// F404: the e2e sketch root is seeded from git-tracked files only.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { seedSketchRoot } from '../apps/desktop/e2e/sketch-root.ts';

function makeRepo() {
  const repo = mkdtempSync(join(tmpdir(), 'rr-f404-repo-'));
  const git = (...a) => execFileSync('git', a, { cwd: repo, stdio: 'pipe' });
  git('init', '-q');
  writeFileSync(join(repo, '.gitignore'), 'sketches/scenes/\n');
  mkdirSync(join(repo, 'sketches/default'), { recursive: true });
  writeFileSync(join(repo, 'sketches/default/a.glsl'), 'tracked');
  git('add', '.');
  git(
    '-c',
    'user.email=' + 'tester' + '@' + 'localhost',
    '-c',
    'user.name=t',
    'commit',
    '-qm',
    'x',
  );
  // untracked folder + ignored scene (what a dev run leaves behind)
  mkdirSync(join(repo, 'sketches/sdf'), { recursive: true });
  writeFileSync(join(repo, 'sketches/sdf/sphere.glsl'), 'untracked');
  mkdirSync(join(repo, 'sketches/scenes'), { recursive: true });
  writeFileSync(join(repo, 'sketches/scenes/x.scene.json'), '{}');
  return repo;
}

describe('seedSketchRoot', () => {
  it('copies tracked sketches only, never untracked or ignored files', () => {
    const repo = makeRepo();
    const dir = seedSketchRoot(mkdtempSync(join(tmpdir(), 'rr-f404-dst-')), repo);
    expect(readFileSync(join(dir, 'default/a.glsl'), 'utf8')).toBe('tracked');
    expect(existsSync(join(dir, 'sdf/sphere.glsl'))).toBe(false);
    expect(existsSync(join(dir, 'scenes/x.scene.json'))).toBe(false);
  });
});
