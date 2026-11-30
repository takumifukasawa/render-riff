import { describe, expect, it } from 'vitest';
import {
  depthProblem,
  isProjectFileTarget,
  isProjectRelPath,
  nameProblem,
  uniqueName,
} from './project-files';

describe('nameProblem (PB02)', () => {
  it('accepts ordinary names', () => {
    for (const ok of ['a.glsl', 'New Folder', 'shot_01.cube', 'x-y', 'ümlaut', 'a.b.c'])
      expect(nameProblem(ok)).toBeNull();
  });
  it('refuses separators, dots, reserved names, control characters, hidden names', () => {
    expect(nameProblem('a/b')).toMatch(/\//);
    expect(nameProblem('a\\b')).toMatch(/\\/);
    expect(nameProblem('..')).toMatch(/\.\./);
    expect(nameProblem('.git')).toMatch(/hidden/);
    expect(nameProblem('CON')).toMatch(/reserved/);
    expect(nameProblem('lpt1.txt')).toMatch(/reserved/);
    expect(nameProblem('a\u0001')).toMatch(/control/);
    expect(nameProblem('a?')).toMatch(/\?/);
    expect(nameProblem('')).toMatch(/empty/);
    expect(nameProblem(' a')).toMatch(/space/);
    expect(nameProblem('a.')).toMatch(/end/);
    expect(nameProblem('node_modules')).toMatch(/hidden/);
    expect(nameProblem('x'.repeat(200))).toMatch(/long/);
    expect(nameProblem(3)).toMatch(/text/);
  });
});

describe('isProjectRelPath / isProjectFileTarget', () => {
  it('accepts relative paths, the root only when asked', () => {
    expect(isProjectRelPath('sdf/sphere.glsl')).toBe(true);
    expect(isProjectRelPath('')).toBe(false);
    expect(isProjectRelPath('', { root: true })).toBe(true);
  });
  it('refuses traversal, absolute, backslashes, dot segments', () => {
    for (const bad of ['../x', 'a/../b', '/etc', 'C:/x', 'a\\b', 'a//b', './a', 'a/.git', 3])
      expect(isProjectRelPath(bad)).toBe(false);
  });
  it('PF01: refuses segments Windows resolves to another name (trailing dot / space, : streams)', () => {
    for (const bad of [
      'project.json.',
      'project.json ',
      'scenes./main.scene.json',
      'scenes /main.scene.json',
      'sdf/a.glsl:s',
      'a:b',
      'project.json::$DATA',
    ])
      expect(isProjectRelPath(bad)).toBe(false);
    expect(isProjectRelPath('sdf/a.b.glsl')).toBe(true);
    expect(isProjectRelPath('New Folder/x y.glsl')).toBe(true);
  });
  it('targets', () => {
    expect(isProjectFileTarget({ scope: 'project', path: '' })).toBe(true);
    expect(isProjectFileTarget({ scope: 'recordings' })).toBe(true);
    expect(isProjectFileTarget({ scope: 'recordings', file: 'a.rrclip' })).toBe(true);
    expect(isProjectFileTarget({ scope: 'recordings', file: '../a' })).toBe(false);
    expect(isProjectFileTarget({ scope: 'other', path: 'a' })).toBe(false);
    expect(isProjectFileTarget(null)).toBe(false);
  });
});

describe('uniqueName / depthProblem', () => {
  it('numbers a taken name', () => {
    const taken = new Set(['a.glsl', 'a-2.glsl']);
    expect(uniqueName('a', '.glsl', (n) => taken.has(n))).toBe('a-3.glsl');
    expect(uniqueName('b', '', () => false)).toBe('b');
  });
  it('limits the depth to what the panel lists', () => {
    expect(depthProblem('a/b/c/d/e/f')).toBeNull();
    expect(depthProblem('a/b/c/d/e/f/g')).toMatch(/too deep/);
  });
});
