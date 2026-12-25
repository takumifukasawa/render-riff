import { describe, expect, it } from 'vitest';
import {
  fieldFunction,
  followRenamedFunctions,
  renameDraftProblem,
  syncSdfMapFunctions,
  syncVfxModuleFunctions,
  type FunctionRoute,
} from './app-functions';
import {
  createFunctionRegistry,
  findFunctionRegistry,
  listFunctionRegistry,
  registerFunctionRegistry,
} from './registry';
import {
  activeFunctionSessions,
  adoptedFunctionSessions,
  createFunctionSessions,
  editedFunctionSessions,
  fileGoneFunctionSessions,
  goneFunctionSessions,
  isDirtyFunctionSessions,
  selectFunctionSessions,
  textFunctionSessions,
} from './sessions';

/** PB06 (Q124 rewrite): the function sessions follow a rename done in the Project panel. */
const setup = () => {
  const registry = createFunctionRegistry();
  const calls: string[] = [];
  const route: FunctionRoute = async (id) => {
    calls.push(id);
    return { status: 'applied', diagnostics: [] };
  };
  registerFunctionRegistry(registry, fieldFunction('// f', route));
  syncVfxModuleFunctions(registry, ['pc.glsl'], route);
  syncSdfMapFunctions(registry, ['sphere.glsl', 'blob.glsl'], route);
  return { registry, sessions: createFunctionSessions('field.fieldUpdate'), calls };
};
const paths = (r: ReturnType<typeof setup>['registry']) =>
  listFunctionRegistry(r).map((f) => `${f.id}=${f.sketch}/${f.file}`);

describe('followRenamedFunctions', () => {
  it('a field file keeps its id and place and reads the new path; no "gone" mark', () => {
    const { registry, sessions } = setup();
    adoptedFunctionSessions(sessions, 'field.fieldUpdate', 'old');
    editedFunctionSessions(sessions, 'field.fieldUpdate', 'unsaved edit');
    const r = followRenamedFunctions(registry, sessions, {
      from: 'field/fieldUpdate.glsl',
      to: 'field/step.glsl',
    });
    expect(r).toEqual([
      {
        id: 'field.fieldUpdate',
        was: 'field.fieldUpdate',
        label: 'Field · fieldUpdate',
        from: 'field/fieldUpdate.glsl',
        to: 'field/step.glsl',
      },
    ]);
    expect(paths(registry)[0]).toBe('field.fieldUpdate=field/step.glsl');
    expect(textFunctionSessions(sessions, 'field.fieldUpdate')).toBe('unsaved edit');
    expect(isDirtyFunctionSessions(sessions, 'field.fieldUpdate')).toBe(true);
    expect(goneFunctionSessions(sessions, 'field.fieldUpdate')).toBeNull();
  });

  it('a folder rename moves every function under it', () => {
    const { registry, sessions } = setup();
    followRenamedFunctions(registry, sessions, { from: 'field', to: 'grid' });
    expect(paths(registry)[0]).toBe('field.fieldUpdate=grid/fieldUpdate.glsl');
    expect(paths(registry)[1]).toBe('vfxModule.pc=vfx/pc.glsl');
  });

  it('G2a-2: a VFX module function becomes the function of the new file, keeping its text and place', async () => {
    const { registry, sessions, calls } = setup();
    adoptedFunctionSessions(sessions, 'vfxModule.pc', 'void module() {}');
    editedFunctionSessions(sessions, 'vfxModule.pc', 'edited');
    const r = followRenamedFunctions(registry, sessions, {
      from: 'vfx/pc.glsl',
      to: 'vfx/lift.glsl',
    });
    expect(r).toEqual([
      {
        id: 'vfxModule.lift',
        was: 'vfxModule.pc',
        label: 'VFX module · lift',
        from: 'vfx/pc.glsl',
        to: 'vfx/lift.glsl',
      },
    ]);
    expect(paths(registry)[1]).toBe('vfxModule.lift=vfx/lift.glsl');
    expect(textFunctionSessions(sessions, 'vfxModule.lift')).toBe('edited');
    await findFunctionRegistry(registry, 'vfxModule.lift')!.apply('x');
    expect(calls).toEqual(['vfxModule.lift']);
  });

  it('an SDF map function becomes the function of the new file, keeping text, place and the active tab', async () => {
    const { registry, sessions, calls } = setup();
    adoptedFunctionSessions(sessions, 'sdf.sphere', 'float map(vec3 p) { return 1.0; }');
    editedFunctionSessions(sessions, 'sdf.sphere', 'edited');
    selectFunctionSessions(sessions, 'sdf.sphere');
    const r = followRenamedFunctions(registry, sessions, {
      from: 'sdf/sphere.glsl',
      to: 'sdf/ball.glsl',
    });
    expect(r).toMatchObject([{ id: 'sdf.ball', from: 'sdf/sphere.glsl', to: 'sdf/ball.glsl' }]);
    expect(paths(registry).filter((p) => p.startsWith('sdf.'))).toEqual([
      'sdf.ball=sdf/ball.glsl',
      'sdf.blob=sdf/blob.glsl',
    ]);
    expect(findFunctionRegistry(registry, 'sdf.sphere')).toBeUndefined();
    expect(activeFunctionSessions(sessions)).toBe('sdf.ball');
    expect(textFunctionSessions(sessions, 'sdf.ball')).toBe('edited');
    expect(textFunctionSessions(sessions, 'sdf.sphere')).toBeNull();
    await findFunctionRegistry(registry, 'sdf.ball')!.apply('x');
    expect(calls).toEqual(['sdf.ball']);
  });

  it('the new SDF function may already be registered by the scene sync: the old one is dropped', () => {
    const { registry, sessions } = setup();
    syncSdfMapFunctions(registry, ['ball.glsl']);
    followRenamedFunctions(registry, sessions, { from: 'sdf/sphere.glsl', to: 'sdf/ball.glsl' });
    expect(
      listFunctionRegistry(registry)
        .filter((f) => f.id.startsWith('sdf.'))
        .map((f) => f.id),
    ).toEqual(['sdf.blob', 'sdf.ball']);
  });

  it('unrelated renames change nothing', () => {
    const { registry, sessions } = setup();
    const before = paths(registry);
    expect(
      followRenamedFunctions(registry, sessions, { from: 'luts/a.cube', to: 'luts/b.cube' }),
    ).toEqual([]);
    expect(paths(registry)).toEqual(before);
  });

  it('DA2: a rename to the name of a deleted function with an unsaved draft is refused, the draft stays', () => {
    const { registry, sessions } = setup();
    const item = { from: 'sdf/sphere.glsl', to: 'sdf/blob.glsl' };
    adoptedFunctionSessions(sessions, 'sdf.blob', 'saved');
    fileGoneFunctionSessions(sessions, 'sdf.blob', 'sdf/blob.glsl was moved to the trash');
    expect(renameDraftProblem(registry, sessions, item)).toBeNull(); // nothing unsaved
    editedFunctionSessions(sessions, 'sdf.blob', 'draft');
    expect(renameDraftProblem(registry, sessions, item)).toMatch(
      /^sdf\/blob\.glsl: .*unsaved text.*another name/,
    );
    expect(textFunctionSessions(sessions, 'sdf.blob')).toBe('draft');
    // a rename to another name, and one that no function's file takes part in, are not
    expect(renameDraftProblem(registry, sessions, { ...item, to: 'sdf/ball.glsl' })).toBeNull();
    expect(
      renameDraftProblem(registry, sessions, { from: 'luts/a.cube', to: 'luts/b.cube' }),
    ).toBeNull();
  });
});
