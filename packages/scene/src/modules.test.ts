/**
 * SA02 (decision 0022 D): `defineModule` and the module registry (enabled state, dependencies,
 * unknown dependencies and cycles refused, a module is off when a dependency is off), and the
 * built-in modules.
 */
import { describe, expect, expectTypeOf, it } from 'vitest';
import {
  activeComponentDefinitions,
  activeModules,
  CORE_MODULE,
  createBuiltinModuleRegistry,
  createModuleRegistry,
  defineComponent,
  defineModule,
  IPHONE_MODULE,
  isModuleActive,
  moduleDependents,
  moduleRegistry,
  moduleState,
  moduleSystems,
  registerModule,
  registerModules,
  REMOTE_MODULE,
  setModuleEnabled,
  unregisterModule,
  VFX_MODULE,
  type ModuleDefinition,
} from './index';

const noop = (): void => {};

describe('defineModule', () => {
  it('returns a plain definition with defaults for the optional fields', () => {
    const Spin = defineComponent({ id: 'spin' });
    const burst = (n: number): number => n;
    const m = defineModule({
      name: '@someone/foo',
      dependencies: ['render-riff'],
      components: [Spin],
      systems: [{ stage: 'fixedUpdate', order: 'after', run: noop }],
      exports: { burst },
    });
    expect(m.kind).toBe('module');
    expect(m.name).toBe('@someone/foo');
    expect(m.dependencies).toEqual(['render-riff']);
    expect(m.components).toEqual([Spin]);
    expect(m.systems[0]!.stage).toBe('fixedUpdate');
    expect(m.exports.burst).toBe(burst);
    expectTypeOf(m.exports.burst).toEqualTypeOf<(n: number) => number>();
    const bare = defineModule({ name: 'project' });
    expect(bare.dependencies).toEqual([]);
    expect(bare.components).toEqual([]);
    expect(bare.systems).toEqual([]);
    expect(bare.exports).toEqual({});
  });

  it('refuses bad names, repeated dependencies / component ids and bad systems', () => {
    expect(() => defineModule({ name: '' })).toThrow(/name/);
    expect(() => defineModule({ name: 'Bad Name' })).toThrow(/name/);
    expect(() => defineModule({ name: 'a', dependencies: ['b', 'b'] })).toThrow(/b/);
    const C = defineComponent({ id: 'c' });
    expect(() => defineModule({ name: 'a', components: [C, C] })).toThrow(/c/);
    expect(() =>
      // @ts-expect-error not a system stage
      defineModule({ name: 'a', systems: [{ stage: 'onEnable', order: 'before', run: noop }] }),
    ).toThrow(/stage/);
    expect(() =>
      // @ts-expect-error order is before | after
      defineModule({ name: 'a', systems: [{ stage: 'update', order: 'during', run: noop }] }),
    ).toThrow(/order/);
  });
});

describe('module registry', () => {
  const a = defineModule({ name: 'a' });
  const b = defineModule({ name: 'b', dependencies: ['a'] });
  const c = defineModule({ name: 'c', dependencies: ['b'] });

  it('records modules enabled by default, in dependency order', () => {
    const r = createModuleRegistry();
    registerModules(r, [c, b, a]);
    expect([...r.modules.keys()]).toEqual(['a', 'b', 'c']);
    expect(moduleState(r, 'c')).toEqual({ state: 'enabled' });
    expect(activeModules(r).map((m) => m.name)).toEqual(['a', 'b', 'c']);
    expect(moduleDependents(r, 'a')).toEqual(['b', 'c']);
  });

  it('SB02: unregisters a module nothing depends on (it can come back, its component ids free)', () => {
    const r = createBuiltinModuleRegistry();
    const spin = defineComponent({ id: 'spin' });
    const project = defineModule({ name: 'project', components: [spin] });
    registerModule(r, project);
    expect(activeComponentDefinitions(r)).toContain(spin);
    unregisterModule(r, 'project');
    expect(r.modules.has('project')).toBe(false);
    expect(activeComponentDefinitions(r)).not.toContain(spin);
    registerModule(
      r,
      defineModule({ name: 'project', components: [defineComponent({ id: 'spin' })] }),
    );
    expect(() => unregisterModule(r, CORE_MODULE)).toThrow(/always on/);
    expect(() => unregisterModule(r, 'nope')).toThrow(/unknown module/);
    registerModules(r, [a, b]);
    expect(() => unregisterModule(r, 'a')).toThrow(/b depends on a/);
  });

  it('refuses an unknown dependency, a duplicate name and cycles (nothing registered)', () => {
    const r = createModuleRegistry();
    expect(() => registerModule(r, b)).toThrow(/unknown dependency a/);
    registerModule(r, a);
    expect(() => registerModule(r, a)).toThrow(/already/);
    const x = defineModule({ name: 'x', dependencies: ['y'] });
    const y = defineModule({ name: 'y', dependencies: ['z'] });
    const z = defineModule({ name: 'z', dependencies: ['x'] });
    expect(() => registerModules(r, [x, y, z])).toThrow(/cycle: x -> y -> z -> x/);
    expect(() => registerModule(r, defineModule({ name: 's', dependencies: ['s'] }))).toThrow(
      /cycle: s -> s/,
    );
    expect([...r.modules.keys()]).toEqual(['a']);
  });

  it('reports a module disabled when a dependency is disabled', () => {
    const r = createModuleRegistry();
    registerModules(r, [a, b, c]);
    setModuleEnabled(r, 'a', false);
    expect(moduleState(r, 'a')).toEqual({ state: 'disabled' });
    expect(moduleState(r, 'b')).toEqual({
      state: 'dependency-disabled',
      dependency: 'a',
      cause: 'a',
    });
    expect(moduleState(r, 'c')).toEqual({
      state: 'dependency-disabled',
      dependency: 'b',
      cause: 'a',
    });
    expect(isModuleActive(r, 'c')).toBe(false);
    expect(activeModules(r)).toEqual([]);
    setModuleEnabled(r, 'a', true);
    expect(isModuleActive(r, 'c')).toBe(true);
    expect(() => setModuleEnabled(r, 'nope', false)).toThrow(/unknown module nope/);
    expect(() => moduleState(r, 'nope')).toThrow(/unknown module nope/);
  });

  it('registers a module disabled on request', () => {
    const r = createModuleRegistry();
    registerModule(r, a, { enabled: false });
    expect(moduleState(r, 'a')).toEqual({ state: 'disabled' });
  });

  it('keeps always-on modules on and their dependencies always-on', () => {
    const r = createModuleRegistry();
    registerModule(r, a, { alwaysOn: true });
    expect(() => setModuleEnabled(r, 'a', false)).toThrow(/always on/);
    expect(() =>
      registerModule(r, defineModule({ name: 'p' }), { alwaysOn: true, enabled: false }),
    ).toThrow(/always on/);
    registerModule(r, defineModule({ name: 'plugin' }));
    expect(() =>
      registerModule(r, defineModule({ name: 'core2', dependencies: ['plugin'] }), {
        alwaysOn: true,
      }),
    ).toThrow(/plugin/);
  });

  it('reserves render-riff names for built-in modules', () => {
    const r = createModuleRegistry();
    expect(() => registerModule(r, defineModule({ name: 'render-riff/midi' }))).toThrow(/reserved/);
    registerModule(r, defineModule({ name: 'render-riff/midi' }), { builtin: true });
    expect(isModuleActive(r, 'render-riff/midi')).toBe(true);
  });

  it('refuses a component type id already defined by another module', () => {
    const r = createModuleRegistry();
    const C = defineComponent({ id: 'spin' });
    registerModule(r, defineModule({ name: 'm1', components: [C] }));
    expect(() => registerModule(r, defineModule({ name: 'm2', components: [C] }))).toThrow(
      /spin.*m1/,
    );
  });

  it('lists the components and systems of active modules only, in module order', () => {
    const r = createModuleRegistry();
    const S1 = defineComponent({ id: 's1' });
    const S2 = defineComponent({ id: 's2' });
    const run1 = (): void => {};
    const run2 = (): void => {};
    const run3 = (): void => {};
    registerModules(r, [
      defineModule({
        name: 'phys',
        components: [S1],
        systems: [
          { stage: 'fixedUpdate', order: 'after', run: run1 },
          { stage: 'update', order: 'before', run: run3 },
        ],
      }),
      defineModule({
        name: 'game',
        dependencies: ['phys'],
        components: [S2],
        systems: [{ stage: 'fixedUpdate', order: 'after', run: run2 }],
      }),
    ]);
    expect(activeComponentDefinitions(r)).toEqual([S1, S2]);
    expect(moduleSystems(r, 'fixedUpdate', 'after').map((s) => s.run)).toEqual([run1, run2]);
    expect(moduleSystems(r, 'update', 'before').map((s) => s.run)).toEqual([run3]);
    expect(moduleSystems(r, 'lateUpdate', 'after')).toEqual([]);
    setModuleEnabled(r, 'phys', false);
    expect(activeComponentDefinitions(r)).toEqual([]);
    expect(moduleSystems(r, 'fixedUpdate', 'after')).toEqual([]);
  });
});

describe('built-in modules', () => {
  it('render-riff and render-riff/vfx are registered and always on', () => {
    for (const r of [moduleRegistry, createBuiltinModuleRegistry()]) {
      expect(CORE_MODULE).toBe('render-riff');
      expect(VFX_MODULE).toBe('render-riff/vfx');
      // the plugins that ship with the app (SC02 midi, ...) follow, and can be disabled
      expect(
        activeModules(r)
          .map((m: ModuleDefinition) => m.name)
          .filter((n) => r.modules.get(n)!.alwaysOn),
      ).toEqual(['render-riff', 'render-riff/vfx']);
      expect(r.modules.get(CORE_MODULE)!.alwaysOn).toBe(true);
      expect(r.modules.get(VFX_MODULE)!.alwaysOn).toBe(true);
      expect(r.modules.get(VFX_MODULE)!.module.dependencies).toEqual([CORE_MODULE]);
      expect(() => setModuleEnabled(r, VFX_MODULE, false)).toThrow(/always on/);
    }
  });

  it('F5-7: render-riff/remote is a plugin over the iPhone link (off with it), no script API', () => {
    const r = createBuiltinModuleRegistry();
    expect(REMOTE_MODULE).toBe('render-riff/remote');
    const e = r.modules.get(REMOTE_MODULE)!;
    expect(e.alwaysOn).toBe(false);
    expect(e.module.dependencies).toEqual([CORE_MODULE, IPHONE_MODULE]);
    expect(Object.keys(e.module.exports)).toEqual([]);
    expect(isModuleActive(r, REMOTE_MODULE)).toBe(true);
    setModuleEnabled(r, IPHONE_MODULE, false);
    expect(isModuleActive(r, REMOTE_MODULE)).toBe(false);
  });
});
