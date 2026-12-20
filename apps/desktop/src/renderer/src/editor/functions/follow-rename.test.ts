import { describe, expect, it } from 'vitest';
import {
  fieldFunction,
  followRenamedFunctions,
  laneFunction,
  syncSdfMapFunctions,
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
  registerFunctionRegistry(registry, laneFunction('pc', 'Point cloud', '// d', route));
  registerFunctionRegistry(registry, fieldFunction('// f', route));
  syncSdfMapFunctions(registry, ['sphere.glsl', 'blob.glsl'], route);
  return { registry, sessions: createFunctionSessions('vfx.pc.update'), calls };
};
const paths = (r: ReturnType<typeof setup>['registry']) =>
  listFunctionRegistry(r).map((f) => `${f.id}=${f.sketch}/${f.file}`);

describe('followRenamedFunctions', () => {
  it('a lane file keeps its id and place and reads the new path; no "gone" mark', () => {
    const { registry, sessions } = setup();
    adoptedFunctionSessions(sessions, 'vfx.pc.update', 'old');
    editedFunctionSessions(sessions, 'vfx.pc.update', 'unsaved edit');
    const r = followRenamedFunctions(registry, sessions, {
      from: 'vfx-pc/update.glsl',
      to: 'vfx-pc/step.glsl',
    });
    expect(r).toEqual([
      {
        id: 'vfx.pc.update',
        label: 'Point cloud · update',
        from: 'vfx-pc/update.glsl',
        to: 'vfx-pc/step.glsl',
      },
    ]);
    expect(paths(registry)[0]).toBe('vfx.pc.update=vfx-pc/step.glsl');
    expect(textFunctionSessions(sessions, 'vfx.pc.update')).toBe('unsaved edit');
    expect(isDirtyFunctionSessions(sessions, 'vfx.pc.update')).toBe(true);
    expect(goneFunctionSessions(sessions, 'vfx.pc.update')).toBeNull();
  });

  it('a folder rename moves every function under it', () => {
    const { registry, sessions } = setup();
    followRenamedFunctions(registry, sessions, { from: 'vfx-pc', to: 'vfx-cloud' });
    expect(paths(registry)[0]).toBe('vfx.pc.update=vfx-cloud/update.glsl');
    expect(paths(registry)[1]).toBe('field.fieldUpdate=field/fieldUpdate.glsl');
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
});
