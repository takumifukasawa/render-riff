/**
 * SB03 (decision 0022 C / E): the project's component types reach a scene registry from their
 * props schema (`propsMeta`, what the output sends as `scripts.state`), so the editor knows them
 * (not Missing), validates their data, lists them in Add Component and edits their props.
 */
import { describe, expect, it } from 'vitest';
import {
  applySceneOp,
  componentList,
  componentTypeDefOfMeta,
  createCoreRegistry,
  defineComponent,
  Entity,
  keptOps,
  missingComponents,
  prop,
  PROJECT_COMPONENT_OWNER,
  projectComponentTypes,
  projectPropFixes,
  repairProjectProps,
  fixedComponents,
  propsMeta,
  syncProjectComponentTypes,
  unregisterComponentType,
  SCENE_VERSION,
  validateScene,
  type JsonObject,
  type Scene,
} from './index';
import { rot, testEntity } from './test-builders';

const Spin = defineComponent({
  id: 'spin',
  props: {
    speed: prop.number({ default: 1, min: 0, max: 10 }),
    axis: prop.vec3({ default: [0, 1, 0] }),
    tint: prop.color({ default: [1, 0.5, 0] }),
    mode: prop.enum(['loop', 'once']),
    on: prop.boolean({ default: true }),
    tag: prop.string(),
    target: prop.ref(Entity),
  },
});
const Pulse = defineComponent({ id: 'pulse', props: { of: prop.ref(Spin) } });

const schema = (def: typeof Spin | typeof Pulse, label = def.id) => ({
  id: def.id,
  label,
  props: propsMeta(def),
});

const scene = (data: JsonObject = { speed: 2 }): Scene => ({
  version: SCENE_VERSION,
  entities: [
    testEntity({
      id: 'e1',
      name: 'Cube',
      parent: null,
      transform: { t: [0, 0, 0], r: rot(), s: [1, 1, 1] },
      role: 'mesh',
      sub: 'cube',
      data: { color: [1, 1, 1] },
      components: componentList(['spin', data]),
    }),
  ],
});

describe('componentTypeDefOfMeta', () => {
  it('gives the defaults and checks data against the schema', () => {
    const t = componentTypeDefOfMeta('spin', propsMeta(Spin), { owner: 'project', label: 'Spin' });
    expect(t.label).toBe('Spin');
    expect(t.addable).toBe(true);
    expect(t.defaultData()).toEqual({
      speed: 1,
      axis: [0, 1, 0],
      tint: [1, 0.5, 0],
      mode: 'loop',
      on: true,
      tag: '',
      target: null,
    });
    // fresh copies
    expect(t.defaultData()['axis']).not.toBe(t.defaultData()['axis']);
    expect(t.props?.map((p) => p.key)).toEqual(Object.keys(Spin.props));
    expect(t.validate?.({ speed: 11 })).toMatch(/speed must be within \[0, 10\]/);
    expect(t.validate?.({ mode: 'x' })).toMatch(/mode must be one of loop, once/);
    expect(t.validate?.({ target: 3 })).toMatch(/target/);
    expect(t.validate?.({ speed: { param: 'a' }, target: 'e2', extra: 1 })).toBeNull();
  });
});

describe('syncProjectComponentTypes', () => {
  it('registers, replaces and removes the project types only', () => {
    const r = createCoreRegistry();
    expect(syncProjectComponentTypes(r, [schema(Spin, 'Spin'), schema(Pulse)])).toEqual({
      changed: true,
      skipped: [],
    });
    expect(r.components.get('spin')?.owner).toBe(PROJECT_COMPONENT_OWNER);
    expect(projectComponentTypes(r).map((t) => t.id)).toEqual(['spin', 'pulse']);
    // the same schema again: nothing changes
    expect(syncProjectComponentTypes(r, [schema(Spin, 'Spin'), schema(Pulse)]).changed).toBe(false);
    // Pulse's file is gone: its type goes (its components become Missing), core types stay
    expect(syncProjectComponentTypes(r, [schema(Spin, 'Spin')]).changed).toBe(true);
    expect(r.components.has('pulse')).toBe(false);
    expect(r.components.has('orbit')).toBe(true);
  });

  it('skips an id another owner holds (core actor / component types)', () => {
    const r = createCoreRegistry();
    const res = syncProjectComponentTypes(r, [
      { id: 'orbit', props: [] },
      { id: 'mesh', props: [] },
      schema(Spin),
    ]);
    expect(res.skipped).toEqual(['orbit', 'mesh']);
    expect(r.components.get('orbit')?.owner).toBe('core');
    expect(r.components.has('spin')).toBe(true);
  });

  it('makes a project component known, then Missing again when its type goes', () => {
    const r = createCoreRegistry();
    const e = scene().entities[0]!;
    expect(missingComponents(r, e)).toEqual(['spin']);
    syncProjectComponentTypes(r, [schema(Spin)]);
    expect(missingComponents(r, e)).toEqual([]);
    syncProjectComponentTypes(r, []);
    expect(missingComponents(r, e)).toEqual(['spin']);
    // its data stays in the scene (Missing: kept as-is)
    expect(validateScene(scene({ speed: 'x' }), r).ok).toBe(true);
  });

  it('edits a known project component through the op applier with schema checks', () => {
    const r = createCoreRegistry();
    const s = scene();
    const path = ['components', 'c-spin', 'data', 'speed'];
    // Missing: data cannot be set
    expect(() => applySceneOp(s, { op: 'set', id: 'e1', path, value: 3 }, { registry: r })).toThrow(
      expect.objectContaining({ name: 'SceneOpError' }),
    );
    syncProjectComponentTypes(r, [schema(Spin)]);
    const next = applySceneOp(s, { op: 'set', id: 'e1', path, value: 3 }, { registry: r }).scene;
    expect(next.entities[0]!.components.find((c) => c.id === 'c-spin')!.data['speed']).toBe(3);
    expect(() =>
      applySceneOp(s, { op: 'set', id: 'e1', path, value: 30 }, { registry: r }),
    ).toThrow(/speed must be within/);
  });

  it('Keep after Stop writes a project prop once the type is known (SA05c skipped it)', () => {
    const r = createCoreRegistry();
    const authored = scene({ speed: 2 });
    const played = scene({ speed: 5 });
    const marks = [{ id: 'e1', path: ['components', 'c-spin', 'data', 'speed'] }];
    expect(keptOps(authored, played, marks, { registry: r }).skipped).toHaveLength(1);
    syncProjectComponentTypes(r, [schema(Spin)]);
    const k = keptOps(authored, played, marks, { registry: r });
    expect(k.skipped).toEqual([]);
    expect(k.ops).toHaveLength(1);
  });
});

describe('unregisterComponentType', () => {
  it('removes a component type (false when it is not one)', () => {
    const r = createCoreRegistry();
    expect(unregisterComponentType(r, 'follow')).toBe(true);
    expect(r.components.has('follow')).toBe(false);
    expect(unregisterComponentType(r, 'follow')).toBe(false);
    expect(unregisterComponentType(r, 'nope')).toBe(false);
  });
});

describe('projectPropFixes / repairProjectProps (SB03b)', () => {
  const reg = () => {
    const r = createCoreRegistry();
    syncProjectComponentTypes(r, [schema(Spin, 'Spin')]);
    return r;
  };

  it('finds values that no longer fit (range, enum, type) with the default', () => {
    const fixes = projectPropFixes(
      scene({ speed: 50, mode: 'gone', tag: 3, axis: [0, 1, 0] }),
      reg(),
    );
    expect(fixes.map((f) => [f.key, f.from, f.to])).toEqual([
      ['speed', 50, 1],
      ['mode', 'gone', 'loop'],
      ['tag', 3, ''],
    ]);
    expect(fixes[0]).toMatchObject({ entityName: 'Cube', label: 'Spin', type: 'spin' });
  });

  it('leaves a fitting scene, absent keys, unknown keys and a Missing type alone', () => {
    expect(projectPropFixes(scene({ speed: 2, other: 'x' }), reg())).toEqual([]);
    expect(projectPropFixes(scene({ speed: 99 }), createCoreRegistry())).toEqual([]);
    const s = scene({ speed: 2 });
    expect(repairProjectProps(s, reg()).scene).toBe(s);
  });

  it('repairs a scene so it validates, and one set op per entity applies with two misfits (not undoable)', () => {
    const r = reg();
    const bad = scene({ speed: 50, mode: 'gone' });
    expect(validateScene(bad, r).ok).toBe(false);
    const { scene: fixed, fixes } = repairProjectProps(bad, r);
    expect(fixes).toHaveLength(2);
    expect(validateScene(fixed, r).ok).toBe(true);
    expect(fixed.entities[0]!.components.find((c) => c.id === 'c-spin')!.data).toMatchObject({
      speed: 1,
      mode: 'loop',
    });
    // the op the editor applies: validated after the one op, with another misfit in it
    const comps = fixedComponents(bad, 'e1', fixes)!;
    const res = applySceneOp(
      bad,
      { op: 'set', id: 'e1', path: ['components'], value: comps },
      {
        registry: r,
      },
    );
    expect(validateScene(res.scene, r).ok).toBe(true);
    // its inverse would restore the misfit, which the applier refuses: the editor applies the repair
    // outside the undo history
    expect(() => applySceneOp(res.scene, res.inverse[0]!, { registry: r })).toThrow(
      expect.objectContaining({ name: 'SceneOpError' }),
    );
  });
});
