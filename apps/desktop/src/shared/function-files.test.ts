import { describe, expect, it } from 'vitest';
import {
  FUNCTION_FILES_KEY,
  MAX_FUNCTION_FILES,
  functionFilesOf,
  renameFunctionFiles,
  sanitizeFunctionFiles,
  withFunctionFiles,
} from './function-files';
import { newProject, parseProjectFile, serializeProjectFile } from './project';

describe('function file map (PB07, Q130)', () => {
  it('missing or malformed = every default; bad entries are dropped, good ones kept', () => {
    expect(functionFilesOf({})).toEqual({});
    expect(sanitizeFunctionFiles('x')).toEqual({});
    expect(sanitizeFunctionFiles([1])).toEqual({});
    expect(
      sanitizeFunctionFiles({
        'vfx.pointcloud.update': 'vfx-pointcloud/mine.glsl',
        'field.fieldUpdate': '../escape.glsl', // not a sketch file path
        'post.grade': 'post/grade.txt', // not a shader
        'scene.surface': 7,
        'sdf.ball': 'sdf/ball.glsl', // an SDF map's file is its identity
        'material.a': 'materials/a.glsl', // so is a material's
        'post.lines': 'post/lines.glsl', // and a post pass's shader
        'post.fullpass': 'post/full.glsl',
        'bad id!': 'post/x.glsl',
      }),
    ).toEqual({
      'vfx.pointcloud.update': 'vfx-pointcloud/mine.glsl',
      'post.fullpass': 'post/full.glsl',
    });
  });

  it('caps the entries', () => {
    const raw = Object.fromEntries(
      Array.from({ length: MAX_FUNCTION_FILES + 10 }, (_, i) => [`fn.n${i}`, `post/f${i}.glsl`]),
    );
    expect(Object.keys(sanitizeFunctionFiles(raw))).toHaveLength(MAX_FUNCTION_FILES);
  });

  it('round trips through project.json; the other settings and an older file (no key) are fine', () => {
    const old = parseProjectFile(serializeProjectFile(newProject('P')));
    expect(old.ok && functionFilesOf(old.project.settings)).toEqual({});
    const settings = withFunctionFiles({ web: { x: 1 } }, { 'post.grade': 'post/look.glsl' });
    const text = serializeProjectFile({ name: 'P', settings });
    const back = parseProjectFile(text);
    expect(back.ok && back.project.settings).toEqual({
      web: { x: 1 },
      [FUNCTION_FILES_KEY]: { 'post.grade': 'post/look.glsl' },
    });
    // an empty map removes the key
    expect(withFunctionFiles(settings, {})).toEqual({ web: { x: 1 } });
  });

  it('a rename moves the functions whose file it is (or that sit in the renamed folder)', () => {
    const current = {
      'post.grade': 'post/grade.glsl',
      'post.fullpass': 'post/fullpass.glsl',
      'scene.surface': 'materials/surface.glsl',
    };
    const stored = {
      'scene.surface': 'materials/surface.glsl',
      'field.fieldUpdate': 'field/f.glsl',
    };
    const one = renameFunctionFiles(current, stored, {
      from: 'post/grade.glsl',
      to: 'post/look.glsl',
    });
    expect(one.moved).toEqual(['post.grade']);
    expect(one.files).toEqual({ ...stored, 'post.grade': 'post/look.glsl' });
    const folder = renameFunctionFiles(current, {}, { from: 'post', to: 'fx' });
    expect(folder.moved).toEqual(['post.grade', 'post.fullpass']);
    expect(folder.files).toEqual({
      'post.grade': 'fx/grade.glsl',
      'post.fullpass': 'fx/fullpass.glsl',
    });
    expect(
      renameFunctionFiles(current, {}, { from: 'sdf/a.glsl', to: 'sdf/b.glsl' }).moved,
    ).toEqual([]);
  });
});
