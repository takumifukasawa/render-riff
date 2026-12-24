import { describe, expect, it } from 'vitest';
import { functionRenameProblem } from '../../../../shared/project-rename-refs';
import {
  fixedFunctionFiles,
  followRenamedFunctions,
  materialFileApplies,
  postGradeFunction,
  syncPostFunctions,
} from './app-functions';
import { createFunctionRegistry, listFunctionRegistry, registerFunctionRegistry } from './registry';
import { createFunctionSessions } from './sessions';

const setup = () => {
  const r = createFunctionRegistry();
  registerFunctionRegistry(r, postGradeFunction());
  return r;
};

describe('post pass functions (G5P3)', () => {
  it('files are registered once and applied through the route; the chain slots keep their names', async () => {
    const r = setup();
    const calls: string[] = [];
    const route = async (id: string) => {
      calls.push(id);
      return { status: 'applied', diagnostics: [] };
    };
    const files = ['lines.glsl', 'grade.glsl', 'fullpass.glsl', 'x/b.glsl', 'a.post.json'];
    expect(syncPostFunctions(r, files, route)).toEqual(['post.lines']);
    expect(syncPostFunctions(r, files, route)).toEqual([]);
    const f = listFunctionRegistry(r)[1]!;
    expect([f.sketch, f.file, f.label]).toEqual(['post', 'lines.glsl', 'Post · lines']);
    expect(f.defaultText()).toContain('vec3 post(vec3 color, vec2 uv)');
    await f.apply('text');
    expect(calls).toEqual(['post.lines']);
    expect(Object.keys(fixedFunctionFiles(r))).toEqual(['post.grade']);
  });

  it('a saved file is applied, as a material one', () => {
    expect(materialFileApplies('save', 'post.lines', [])).toBe(true);
    expect(materialFileApplies('load', 'post.lines', [])).toBe(false);
    expect(materialFileApplies('save', 'post.grade', [])).toBe(false);
  });

  it('a renamed file: its function follows inside post/; the grade slot may move anywhere', () => {
    const r = setup();
    syncPostFunctions(r, ['lines.glsl']);
    const fns = listFunctionRegistry(r);
    const item = { from: 'post/lines.glsl', to: 'post/bars.glsl' };
    expect(functionRenameProblem(item, fns)).toBeNull();
    expect(functionRenameProblem({ from: item.from, to: 'other/bars.glsl' }, fns)).toMatch(
      /post\//,
    );
    expect(functionRenameProblem({ from: item.from, to: 'post/grade.glsl' }, fns)).not.toBeNull();
    expect(
      functionRenameProblem({ from: 'post/grade.glsl', to: 'looks/warm.glsl' }, fns),
    ).toBeNull();
    followRenamedFunctions(r, createFunctionSessions('post.lines'), item);
    expect(listFunctionRegistry(r).map((f) => f.id)).toEqual(['post.grade', 'post.bars']);
  });
});
