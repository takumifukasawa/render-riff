/**
 * SA04 (decision 0022 C): the output-local override patch. `effective(authored, patch)` is the
 * scene the renderer draws; ownership per (instance, field); owners / entities dropped clear
 * their fields.
 */
import { describe, expect, it } from 'vitest';
import {
  clearOverrides,
  createOverrides,
  dropOwnerOverrides,
  effective,
  effectiveEntity,
  overrideFieldOfPath,
  overrideFields,
  overridePathOfField,
  POST_PROCESS_ACTOR,
  postProcessData,
  patchFields,
  pruneOverrides,
  readOverridePatch,
  writeOverride,
  type Entity,
  type OverridePatch,
  type Scene,
} from './index';
import {
  roleDataOf,
  rolePathOf,
  roleSpec,
  rolePatchOf,
  roleSpecOf,
  registerTestComponentTypes,
  rot,
  testEntity,
  withRole,
} from './test-builders';

// the component types these tests write through the authored-shape check (not Missing ones)
registerTestComponentTypes('spin', 'unknownThing');

const mesh = (id: string, t: [number, number, number] = [0, 0, 0]): Entity =>
  testEntity({
    id,
    name: id,
    parent: null,
    transform: { t, r: rot(), s: [1, 1, 1] },
    role: 'mesh',
    sub: 'cube',
    data: { color: [1, 1, 1] },
    components: [],
  });
const light = (id: string): Entity =>
  testEntity({
    id,
    name: id,
    parent: null,
    transform: { t: [0, 0, 0], r: rot(), s: [1, 1, 1] },
    role: 'light',
    sub: 'point',
    data: { color: [1, 1, 1], intensity: { param: 'x.y' } },
    components: [],
  });
const scene = (...entities: Entity[]): Scene => ({ version: 8, entities });

describe('effective(authored, patch)', () => {
  it('an empty patch returns the authored scene itself', () => {
    const s = scene(mesh('a'));
    expect(effective(s, {})).toBe(s);
  });

  it('merges transform fields and primary data keys over the authored entity', () => {
    const s = scene(mesh('a', [1, 2, 3]), mesh('b'));
    const patch: OverridePatch = {
      a: { transform: { t: [9, 9, 9] }, ...rolePatchOf('mesh', { color: [0, 1, 0] }) },
    };
    const e = effective(s, patch);
    expect(e).not.toBe(s);
    expect(e.entities[0]!.transform).toEqual({ t: [9, 9, 9], r: rot(), s: [1, 1, 1] });
    expect(roleSpecOf(e.entities[0]!)).toEqual(roleSpec('mesh', 'cube', { color: [0, 1, 0] }));
    // untouched entities are shared; the authored scene is not mutated
    expect(e.entities[1]).toBe(s.entities[1]);
    expect(s.entities[0]!.transform.t).toEqual([1, 2, 3]);
    expect(roleDataOf(s.entities[0]!)['color']).toEqual([1, 1, 1]);
  });

  it('ignores entries for entities the scene does not have', () => {
    const s = scene(mesh('a'));
    expect(effective(s, { gone: { transform: { t: [1, 1, 1] } } })).toBe(s);
  });

  it('a transform-only entry keeps the components; a component-only entry keeps the transform', () => {
    const s = scene(mesh('a'));
    const e1 = effective(s, { a: { transform: { s: [2, 2, 2] } } });
    expect(e1.entities[0]!.components).toBe(s.entities[0]!.components);
    const e2 = effective(s, { a: rolePatchOf('mesh', { color: [0, 0, 0] }) });
    expect(e2.entities[0]!.transform).toBe(s.entities[0]!.transform);
  });
});

describe('override state (ownership per instance and field)', () => {
  it('writes fields, bumps the revision only on a change, lists the fields', () => {
    const s = scene(mesh('a'), light('l'));
    const o = createOverrides();
    writeOverride(o, 'i1', s.entities[0]!, ['transform', 't'], [1, 2, 3]);
    const r1 = o.revision;
    expect(r1).toBeGreaterThan(0);
    writeOverride(o, 'i1', s.entities[0]!, ['transform', 't'], [1, 2, 3]);
    expect(o.revision).toBe(r1);
    writeOverride(o, 'i1', s.entities[1]!, rolePathOf(s.entities[1]!, 'intensity'), 4);
    expect(o.patch).toEqual({
      a: { transform: { t: [1, 2, 3] } },
      l: rolePatchOf('light', { intensity: 4 }),
    });
    expect(overrideFields(o)).toEqual([
      { id: 'a', fields: ['transform.t'] },
      { id: 'l', fields: ['components.c-light.data.intensity'] },
    ]);
  });

  it('writing the whole transform owns t, r and s', () => {
    const s = scene(mesh('a'));
    const o = createOverrides();
    writeOverride(o, 'i1', s.entities[0]!, ['transform'], {
      t: [1, 0, 0],
      r: rot(),
      s: [2, 2, 2],
    });
    expect(overrideFields(o)).toEqual([
      { id: 'a', fields: ['transform.t', 'transform.r', 'transform.s'] },
    ]);
  });

  it('copies written values (a later mutation by the script does not leak in)', () => {
    const s = scene(mesh('a'));
    const o = createOverrides();
    const v: [number, number, number] = [1, 2, 3];
    writeOverride(o, 'i1', s.entities[0]!, ['transform', 't'], v);
    v[0] = 100;
    expect(o.patch['a']!.transform!.t).toEqual([1, 2, 3]);
  });

  it('the last writer of a field owns it; dropping an owner clears only its fields', () => {
    const s = scene(mesh('a'));
    const o = createOverrides();
    writeOverride(o, 'i1', s.entities[0]!, ['transform', 't'], [1, 0, 0]);
    writeOverride(o, 'i1', s.entities[0]!, ['transform', 's'], [2, 2, 2]);
    writeOverride(o, 'i2', s.entities[0]!, ['transform', 't'], [5, 0, 0]);
    dropOwnerOverrides(o, 'i1');
    expect(o.patch).toEqual({ a: { transform: { t: [5, 0, 0] } } });
    const r = o.revision;
    dropOwnerOverrides(o, 'nobody');
    expect(o.revision).toBe(r);
    dropOwnerOverrides(o, 'i2');
    expect(o.patch).toEqual({});
    expect(overrideFields(o)).toEqual([]);
  });

  it('pruning drops the entities that are gone; clear drops everything', () => {
    const s = scene(mesh('a'), mesh('b'));
    const o = createOverrides();
    writeOverride(o, 'i1', s.entities[0]!, ['transform', 't'], [1, 0, 0]);
    writeOverride(o, 'i1', s.entities[1]!, ['transform', 't'], [1, 0, 0]);
    pruneOverrides(o, (id) => id === 'b');
    expect(Object.keys(o.patch)).toEqual(['b']);
    expect(overrideFields(o)).toEqual([{ id: 'b', fields: ['transform.t'] }]);
    clearOverrides(o);
    expect(o.patch).toEqual({});
    expect(overrideFields(o)).toEqual([]);
    // the dropped owner entries are gone too: dropping i1 now changes nothing
    const r = o.revision;
    dropOwnerOverrides(o, 'i1');
    expect(o.revision).toBe(r);
  });

  it('refuses paths outside transform / actor data and values of the wrong shape', () => {
    const s = scene(mesh('a'), light('l'));
    const o = createOverrides();
    const a = s.entities[0]!;
    expect(() => writeOverride(o, 'i', a, ['name'] as never, 'x')).toThrow(/path/);
    expect(() => writeOverride(o, 'i', a, ['transform', 'q'] as never, [0, 0, 0])).toThrow(/path/);
    expect(() => writeOverride(o, 'i', a, ['transform', 't'], [0, 0])).toThrow(/3 finite/);
    expect(() => writeOverride(o, 'i', a, ['transform', 't'], [0, NaN, 0])).toThrow(/3 finite/);
    expect(() => writeOverride(o, 'i', a, ['transform', 'r'], [0, 0, 0, 1])).toThrow(
      'transform.r: rotation is Euler degrees (YXZ); convert a quaternion with fromQuat',
    );
    expect(() => writeOverride(o, 'i', a, ['transform', 'r'], [0, 0])).toThrow(/3 finite/);
    expect(() => writeOverride(o, 'i', a, ['transform', 'r'], [0, 1e7, 0])).toThrow(/1e6/);
    const o2 = createOverrides();
    writeOverride(o2, 'i', a, ['transform', 'r'], [0, 720, 0]); // degrees, kept as given
    expect(o2.patch['a']!.transform!.r).toEqual([0, 720, 0]);
    expect(() => writeOverride(o, 'i', a, rolePathOf(a, 'color'), 'red')).toThrow(/color/);
    expect(() => writeOverride(o, 'i', a, rolePathOf(a, 'color'), [1, 1])).toThrow(/color/);
    // a param ref authored: a number (or a param ref) may override it
    writeOverride(o, 'i', s.entities[1]!, rolePathOf(s.entities[1]!, 'intensity'), 3);
    expect(() =>
      writeOverride(o, 'i', s.entities[1]!, rolePathOf(s.entities[1]!, 'intensity'), 'bright'),
    ).toThrow(/intensity/);
    // a key the authored data lacks: plain values only
    writeOverride(o, 'i', a, rolePathOf(a, 'extra'), true);
    expect(() => writeOverride(o, 'i', a, rolePathOf(a, 'obj'), { a: 1 })).toThrow(/obj/);
    expect(o.patch['a']!.transform).toBeUndefined();
  });
});

describe('SA04b: the patch off the port (the editor reads the effective values)', () => {
  it('effectiveEntity applies the patch to one entity (itself when it has nothing)', () => {
    const a = mesh('a');
    const p: OverridePatch = { a: { transform: { t: [1, 2, 3] } } };
    expect(effectiveEntity(a, p).transform.t).toEqual([1, 2, 3]);
    expect(effectiveEntity(a, p)).toEqual(effective(scene(a), p).entities[0]);
    expect(effectiveEntity(a, {})).toBe(a);
  });

  it('patchFields lists the fields of a bare patch like overrideFields', () => {
    const s = scene(mesh('a'), light('l'));
    const o = createOverrides();
    writeOverride(o, 'i', s.entities[0]!, ['transform', 't'], [1, 2, 3]);
    writeOverride(o, 'i', s.entities[1]!, rolePathOf(s.entities[1]!, 'intensity'), 2);
    expect(patchFields(o.patch)).toEqual(overrideFields(o));
    expect(patchFields(o.patch)).toEqual([
      { id: 'a', fields: ['transform.t'] },
      { id: 'l', fields: ['components.c-light.data.intensity'] },
    ]);
  });

  it('readOverridePatch keeps a well-formed patch (a copy) and refuses anything else', () => {
    const p: OverridePatch = {
      a: { transform: { t: [1, 2, 3], r: rot() } },
      l: rolePatchOf('light', { intensity: 2, color: [1, 0, 0], on: true, name: 'x' }),
    };
    const got = readOverridePatch(JSON.parse(JSON.stringify(p)));
    expect(got).toEqual(p);
    expect(readOverridePatch({})).toEqual({});
    for (const bad of [
      null,
      [],
      'x',
      { a: null },
      { a: { transform: { t: [1, 2] } } },
      { a: { transform: { r: [0, 0, 0, 1] } } }, // V605: a quaternion
      { a: { transform: { r: [0, 0, 2e6] } } },
      { a: { transform: { t: [0, NaN, 0] } } },
      { a: { transform: { q: [0, 0, 0] } } },
      { a: { components: { c: { data: { f: () => 1 } } } } },
      { a: { components: { c: { data: [] } } } },
      // V604: the v5 actor entry
      { a: { actor: { data: { intensity: 1 } } } },
      { a: { name: 'x' } },
      { ['x'.repeat(200)]: { transform: { t: [0, 0, 0] } } },
    ])
      expect(readOverridePatch(bad)).toBeNull();
  });
});

describe('SA05c: component props in the patch (components[id].data[key])', () => {
  const holder = (id = 'h'): Entity => ({
    ...mesh(id),
    components: [
      { id: 'sp', type: 'spin', data: { speed: 1, mode: 'loop', gain: { param: 'p.g' } } },
      { id: 'o', type: 'orbit', data: { target: null, distance: 3, yaw: 0, pitch: 0, lag: 0 } },
      ...mesh(id).components,
    ],
  });

  it('effective merges component data keys; other items and the authored scene are untouched', () => {
    const s = scene(holder(), mesh('b'));
    const e = effective(s, { h: { components: { sp: { data: { speed: 4 } } } } });
    const h = e.entities[0]!;
    expect(h.components[0]).toEqual({
      id: 'sp',
      type: 'spin',
      data: { speed: 4, mode: 'loop', gain: { param: 'p.g' } },
    });
    expect(h.components[1]).toBe(s.entities[0]!.components[1]);
    expect(h.transform).toBe(s.entities[0]!.transform);
    expect(h.components[2]).toBe(s.entities[0]!.components[2]); // the primary
    expect(roleSpecOf(h)).toEqual(roleSpecOf(s.entities[0]!));
    expect(e.entities[1]).toBe(s.entities[1]);
    expect(s.entities[0]!.components[0]!.data['speed']).toBe(1);
    // an entry for a component the entity does not have changes nothing
    const g = effective(s, { h: { components: { gone: { data: { x: 1 } } } } });
    expect(g.entities[0]!.components).toEqual(s.entities[0]!.components);
  });

  it('writes a component data key (shape of the authored value), owned per field, listed', () => {
    const s = scene(holder());
    const o = createOverrides();
    const h = s.entities[0]!;
    writeOverride(o, 'i1', h, ['components', 'sp', 'data', 'speed'], 2);
    const r = o.revision;
    writeOverride(o, 'i1', h, ['components', 'sp', 'data', 'speed'], 2);
    expect(o.revision).toBe(r);
    // a param-bound prop: a number overrides it
    writeOverride(o, 'i2', h, ['components', 'sp', 'data', 'gain'], 0.5);
    writeOverride(o, 'i2', h, ['components', 'o', 'data', 'distance'], 9);
    expect(o.patch).toEqual({
      h: {
        components: { sp: { data: { speed: 2, gain: 0.5 } }, o: { data: { distance: 9 } } },
      },
    });
    expect(overrideFields(o)).toEqual([
      {
        id: 'h',
        fields: [
          'components.o.data.distance',
          'components.sp.data.gain',
          'components.sp.data.speed',
        ],
      },
    ]);
    expect(patchFields(o.patch)).toEqual(overrideFields(o));
    // dropping an owner clears only its fields (as for transforms)
    dropOwnerOverrides(o, 'i2');
    expect(o.patch).toEqual({ h: { components: { sp: { data: { speed: 2 } } } } });
    dropOwnerOverrides(o, 'i1');
    expect(o.patch).toEqual({});
  });

  it('refuses a missing component, a value of the wrong shape; a check callback replaces the shape check', () => {
    const s = scene(holder());
    const o = createOverrides();
    const h = s.entities[0]!;
    expect(() => writeOverride(o, 'i', h, ['components', 'nope', 'data', 'x'], 1)).toThrow(
      /no component nope/,
    );
    expect(() => writeOverride(o, 'i', h, ['components', 'sp', 'data', 'speed'], 'x')).toThrow(
      /components\.sp\.data\.speed/,
    );
    expect(() => writeOverride(o, 'i', h, ['components', 'sp', 'data'] as never, {})).toThrow(
      /path/,
    );
    const seen: unknown[] = [];
    writeOverride(o, 'i', h, ['components', 'sp', 'data', 'mode'], 'ONCE', (key, v) => {
      seen.push(key, v);
      return String(v).toLowerCase();
    });
    expect(seen).toEqual(['mode', 'ONCE']);
    expect(o.patch['h']!.components!['sp']!.data['mode']).toBe('once');
    expect(() =>
      writeOverride(o, 'i', h, ['components', 'sp', 'data', 'mode'], 1, () => {
        throw new Error('refused by the check');
      }),
    ).toThrow(/refused by the check/);
  });

  it('pruning drops the fields of a component that is gone (and of a gone entity); clear drops all', () => {
    const s = scene(holder(), holder('k'));
    const o = createOverrides();
    writeOverride(o, 'i', s.entities[0]!, ['components', 'sp', 'data', 'speed'], 2);
    writeOverride(o, 'i', s.entities[0]!, ['components', 'o', 'data', 'distance'], 2);
    writeOverride(o, 'i', s.entities[1]!, ['components', 'sp', 'data', 'speed'], 2);
    const r = o.revision;
    pruneOverrides(
      o,
      (id) => id === 'h',
      (id, cid) => cid !== 'o',
    );
    expect(o.revision).toBeGreaterThan(r);
    expect(o.patch).toEqual({ h: { components: { sp: { data: { speed: 2 } } } } });
    expect(overrideFields(o)).toEqual([{ id: 'h', fields: ['components.sp.data.speed'] }]);
    expect([...o.owners.keys()]).toEqual(['h\u0000components.sp.data.speed']);
    clearOverrides(o);
    expect(o.patch).toEqual({});
  });

  it('readOverridePatch keeps component data and refuses a bad components entry', () => {
    const p: OverridePatch = {
      h: { components: { sp: { data: { speed: 2, axis: [0, 1, 0], ref: null } } } },
    };
    expect(readOverridePatch(JSON.parse(JSON.stringify(p)))).toEqual(p);
    for (const bad of [
      { h: { components: [] } },
      { h: { components: { sp: null } } },
      { h: { components: { sp: { data: [] } } } },
      { h: { components: { sp: { data: {}, x: 1 } } } },
      { h: { components: { '': { data: {} } } } },
    ])
      expect(readOverridePatch(bad)).toBeNull();
  });
});

describe('RV01: robustness of script writes', () => {
  const orbitItem = (data: Record<string, unknown> = {}) => ({
    id: 'o',
    type: 'orbit',
    data: { target: null, distance: 3, yaw: 0, pitch: 0, lag: 0, ...data },
  });
  const holder = (id = 'h'): Entity => ({
    ...mesh(id),
    components: [...mesh(id).components, orbitItem()],
  });

  it('reserved ids cannot pollute Object.prototype through the patch', () => {
    for (const bad of ['__proto__', 'constructor', 'prototype']) {
      const o = createOverrides();
      const e = { ...holder(), id: bad };
      expect(() => writeOverride(o, 'i', e, ['transform', 't'], [1, 2, 3])).toThrow(/cannot/);
      const h = holder();
      expect(() => writeOverride(o, 'i', h, rolePathOf(h, bad), 1)).toThrow(/cannot/);
      expect(() => writeOverride(o, 'i', h, ['components', bad, 'data', 'x'], 1)).toThrow(/cannot/);
      expect(() => writeOverride(o, 'i', h, ['components', 'o', 'data', bad], 1)).toThrow(/cannot/);
      expect(readOverridePatch(JSON.parse(`{"${bad}": {}}`))).toBeNull();
    }
    expect(({} as Record<string, unknown>)['t']).toBeUndefined();
    expect(Object.keys(Object.prototype)).toEqual([]);
    expect(Object.keys(o0())).toEqual([]);
    function o0() {
      return createOverrides().patch;
    }
  });

  it('primary data writes pass the registry validation of the primary type', () => {
    const o = createOverrides();
    const h = holder();
    expect(() => writeOverride(o, 'i', h, rolePathOf(h, 'color'), [1, 'x', 1])).toThrow();
    const l = light('l');
    expect(() => writeOverride(o, 'i', l, rolePathOf(l, 'color'), [1, 1, 'a'])).toThrow();
    expect(Object.keys(o.patch)).toEqual([]);
  });

  it('component data writes pass the registry validation (the field is named)', () => {
    const o = createOverrides();
    const h = holder();
    expect(() => writeOverride(o, 'i', h, ['components', 'o', 'data', 'lag'], -1)).toThrow(
      /components\.o\.data\.lag: .*lag/,
    );
    expect(() => writeOverride(o, 'i', h, ['components', 'o', 'data', 'target'], 5)).toThrow();
    writeOverride(o, 'i', h, ['components', 'o', 'data', 'lag'], 0.5);
    expect(o.patch['h']!.components!['o']!.data).toEqual({ lag: 0.5 });
  });

  it('V604: a script may switch a non-script component off (patch only); not a script component', () => {
    const o = createOverrides();
    const h = holder();
    writeOverride(o, 'i', h, ['components', 'o', 'data', 'enabled'], false);
    writeOverride(o, 'i', h, rolePathOf(h, 'enabled'), false);
    expect(o.patch).toEqual({
      h: {
        components: { o: { data: { enabled: false } }, 'c-mesh': { data: { enabled: false } } },
      },
    });
    expect(() => writeOverride(o, 'i', h, rolePathOf(h, 'enabled'), 0)).toThrow(
      /must be a boolean/,
    );
    // a script component (a check callback, or a type with props) and a Missing one: refused
    const spin = { ...h, components: [...h.components, { id: 'sp', type: 'lost', data: {} }] };
    expect(() =>
      writeOverride(o, 'i', spin, ['components', 'sp', 'data', 'enabled'], false, (_k, v) => v),
    ).toThrow(/cannot enable \/ disable a script component/);
    expect(() =>
      writeOverride(o, 'i', spin, ['components', 'sp', 'data', 'enabled'], false),
    ).toThrow(/cannot enable \/ disable a script component/);
  });

  it('V6R01: a Missing component data is not written by a script (no def to check it against)', () => {
    const o = createOverrides();
    const h = holder();
    const lost = {
      ...h,
      components: [...h.components, { id: 'w', type: 'wobble', data: { a: 1 } }],
    };
    expect(() => writeOverride(o, 'i', lost, ['components', 'w', 'data', 'a'], 2)).toThrow(
      /component wobble is Missing \(type not loaded\)/,
    );
    expect(() => writeOverride(o, 'i', lost, ['components', 'w', 'data', 'b', 'c'], 2)).toThrow(
      /is Missing/,
    );
    expect(o.patch).toEqual({});
  });

  it('V604: a script cannot write the kind (it replaces the whole data)', () => {
    const o = createOverrides();
    const l = light('l');
    expect(() => writeOverride(o, 'i', l, rolePathOf(l, 'kind'), 'spot')).toThrow(
      /cannot switch the kind/,
    );
    expect(o.patch).toEqual({});
  });

  it('V604: an actor path is refused, naming the new form', () => {
    const o = createOverrides();
    expect(() =>
      writeOverride(o, 'i', light('l'), ['actor', 'data', 'intensity'] as never, 1),
    ).toThrow(/use components\.<id>\.data\.\.\.; the role is the primary component/);
  });
});

// SB07: nested data fields (the Post Process Volume's `data.bloom.intensity`, a component's
// `data.<key>.<sub>`): one generic rule for every component's data.
describe('nested data fields (SB07)', () => {
  const volume = (id = 'v'): Entity =>
    testEntity({
      id,
      name: id,
      parent: null,
      transform: { t: [0, 0, 0], r: rot(), s: [1, 1, 1] },
      role: POST_PROCESS_ACTOR,
      data: postProcessData({ 'bloom.intensity': 2 }),
      components: [],
    });
  const withComp = (): Entity => ({
    ...mesh('m'),
    components: [
      {
        id: 'c1',
        type: 'unknownThing',
        data: { look: { gain: 1, tint: [1, 1, 1], deep: { a: 0 } } },
      },
      ...mesh('m').components,
    ],
  });
  const VF = 'components.c-postProcess.data';
  const bloom = (e: Entity) => roleDataOf(e)['bloom'] as Record<string, unknown>;

  it('a leaf write deep inside actor data: effective sets it, siblings stay authored', () => {
    const s = scene(volume());
    const o = createOverrides();
    writeOverride(o, 'i1', s.entities[0]!, rolePathOf(s.entities[0]!, 'bloom', 'intensity'), 5);
    expect(o.patch).toEqual({ v: rolePatchOf(POST_PROCESS_ACTOR, { bloom: { intensity: 5 } }) });
    expect(overrideFields(o)).toEqual([{ id: 'v', fields: [`${VF}.bloom.intensity`] }]);
    const e = effective(s, o.patch).entities[0]!;
    expect(bloom(e)['intensity']).toBe(5);
    expect(bloom(e)['threshold']).toBe(1);
    expect((roleDataOf(e)['tonemap'] as Record<string, unknown>)['mode']).toBe('aces');
    // the authored scene is untouched
    expect(bloom(s.entities[0]!)['intensity']).toBe(2);
    // three levels deep
    writeOverride(
      o,
      'i1',
      s.entities[0]!,
      rolePathOf(s.entities[0]!, 'grade', 'recolor', 'amount'),
      0.25,
    );
    const g = roleDataOf(effective(s, o.patch).entities[0]!)['grade'] as Record<
      string,
      Record<string, unknown>
    >;
    expect(g['recolor']!['amount']).toBe(0.25);
    expect(g['recolor']!['dark']).toEqual([0.02, 0.02, 0.08]);
    expect(g['blackout']).toBe(0);
  });

  it('a component data path deeper than one key works the same way', () => {
    const s = scene(withComp());
    const o = createOverrides();
    writeOverride(o, 'i1', s.entities[0]!, ['components', 'c1', 'data', 'look', 'deep', 'a'], 3);
    expect(overrideFields(o)).toEqual([{ id: 'm', fields: ['components.c1.data.look.deep.a'] }]);
    const d = effective(s, o.patch).entities[0]!.components[0]!.data;
    expect(d['look']).toEqual({ gain: 1, tint: [1, 1, 1], deep: { a: 3 } });
  });

  it('values are checked against the authored leaf shape; a path through a leaf is refused', () => {
    const v = volume();
    const o = createOverrides();
    const w = (path: string[], value: unknown) =>
      writeOverride(o, 'i1', v, rolePathOf(v, ...path) as never, value);
    expect(() => w(['bloom', 'intensity'], 'x')).toThrow(
      /bloom\.intensity: must be a finite number/,
    );
    expect(() => w(['bloom', 'tint'], [1, 2])).toThrow(/3 finite numbers/);
    expect(() => w(['bloom', 'intensity', 'x'], 1)).toThrow(/bloom\.intensity is not an object/);
    expect(() => w(['nothing', 'x'], 1)).toThrow(/nothing is not an object/);
    expect(() => w(['bloom'], 3)).toThrow(/bloom: must be an object/);
    expect(() => w(['bloom.intensity'], 3)).toThrow(/dot/);
    // the actor's validate runs on the merged (nested) data: a binding to another param is refused
    expect(() => w(['bloom', 'intensity'], { param: 'tonemap.exposure' })).toThrow(/bloom/);
    expect(o.patch).toEqual({});
    expect(o.revision).toBe(0);
  });

  it('a parent write holds every leaf it gives; leaves it leaves out keep their value', () => {
    const s = scene(volume());
    const v = s.entities[0]!;
    const o = createOverrides();
    writeOverride(o, 'child', v, rolePathOf(v, 'bloom', 'intensity'), 5);
    writeOverride(o, 'child', v, rolePathOf(v, 'bloom', 'knee'), 0.1);
    writeOverride(o, 'parent', v, rolePathOf(v, 'bloom'), { intensity: 7, threshold: 2 });
    expect(overrideFields(o)[0]!.fields).toEqual([
      `${VF}.bloom.intensity`,
      `${VF}.bloom.knee`,
      `${VF}.bloom.threshold`,
    ]);
    let b = bloom(effective(s, o.patch).entities[0]!);
    expect([b['intensity'], b['threshold'], b['knee'], b['spread']]).toEqual([7, 2, 0.1, 0.7]);
    // the parent writer took over intensity: when the child writer goes, intensity stays 7
    dropOwnerOverrides(o, 'child');
    b = bloom(effective(s, o.patch).entities[0]!);
    expect([b['intensity'], b['threshold'], b['knee']]).toEqual([7, 2, 0.5]);
    // when the parent writer goes, the whole group is authored again
    dropOwnerOverrides(o, 'parent');
    expect(o.patch).toEqual({});
    // a whole object (the usual `data.bloom = {...data.bloom, intensity}`) = the whole group
    writeOverride(o, 'parent', v, rolePathOf(v, 'bloom'), { ...bloom(v), intensity: 9 });
    expect(overrideFields(o)[0]!.fields).toHaveLength(Object.keys(bloom(v)).length);
    // a child written after the parent: that leaf changes owner, the rest stays the parent's
    writeOverride(o, 'child', v, rolePathOf(v, 'bloom', 'intensity'), 4);
    dropOwnerOverrides(o, 'child');
    b = bloom(effective(s, o.patch).entities[0]!);
    expect(b['intensity']).toBe(2); // authored again (the parent no longer owns it)
    expect(b['threshold']).toBe(1); // still the parent's (same value as authored)
    expect(overrideFields(o)[0]!.fields).not.toContain(`${VF}.bloom.intensity`);
    expect(overrideFields(o)[0]!.fields).toContain(`${VF}.bloom.threshold`);
  });

  it('a nested {param} binding: a number wins while written, the binding is back when the writer goes', () => {
    const v: Entity = withRole(
      volume(),
      roleSpec(POST_PROCESS_ACTOR, undefined, postProcessData()),
    );
    (roleDataOf(v)['bloom'] as Record<string, unknown>)['intensity'] = { param: 'bloom.intensity' };
    const s = scene(v);
    const o = createOverrides();
    writeOverride(o, 'i1', v, rolePathOf(v, 'bloom', 'intensity'), 3);
    expect(bloom(effective(s, o.patch).entities[0]!)['intensity']).toBe(3);
    dropOwnerOverrides(o, 'i1');
    expect(bloom(effective(s, o.patch).entities[0]!)['intensity']).toEqual({
      param: 'bloom.intensity',
    });
  });

  it('entity / component gone and Stop drop nested fields as before', () => {
    const s = scene(volume(), withComp());
    const o = createOverrides();
    writeOverride(o, 'i1', s.entities[0]!, rolePathOf(s.entities[0]!, 'bloom', 'intensity'), 5);
    writeOverride(o, 'i1', s.entities[1]!, ['components', 'c1', 'data', 'look', 'gain'], 2);
    pruneOverrides(
      o,
      () => true,
      (_id, cid) => cid === 'c-postProcess',
    );
    expect(overrideFields(o)).toEqual([{ id: 'v', fields: [`${VF}.bloom.intensity`] }]);
    expect(o.owners.size).toBe(1);
    pruneOverrides(o, (id) => id !== 'v');
    expect(o.patch).toEqual({});
    expect(o.owners.size).toBe(0);
    writeOverride(o, 'i1', s.entities[0]!, rolePathOf(s.entities[0]!, 'bloom', 'intensity'), 5);
    clearOverrides(o);
    expect(o.patch).toEqual({});
  });

  it('field names and paths convert both ways', () => {
    expect(overrideFieldOfPath(['actor', 'data', 'bloom', 'intensity'])).toBeNull(); // V604
    expect(overrideFieldOfPath(['components', 'c1', 'data', 'a', 'b'])).toBe(
      'components.c1.data.a.b',
    );
    expect(overrideFieldOfPath(['transform', 't'])).toBe('transform.t');
    expect(overrideFieldOfPath(['transform', 't', 0])).toBeNull();
    expect(overrideFieldOfPath(['actor', 'data'])).toBeNull();
    expect(overrideFieldOfPath(['components', 0, 'data', 'x'])).toBeNull();
    expect(overridePathOfField('actor.data.bloom.intensity')).toBeNull(); // V604
    expect(overridePathOfField('components.c1.data.a.b')).toEqual([
      'components',
      'c1',
      'data',
      'a',
      'b',
    ]);
    expect(overridePathOfField('transform.r')).toEqual(['transform', 'r']);
    expect(overridePathOfField('nope.x')).toBeNull();
  });

  it('a patch read off the port with nested data applies (prototype keys are ignored)', () => {
    const s = scene(volume());
    const p = readOverridePatch(
      JSON.parse(
        '{"v":{"components":{"c-postProcess":{"data":{"bloom":{"intensity":4,"__proto__":{"x":1}}}}}}}',
      ),
    )!;
    const e = effective(s, p).entities[0]!;
    expect(bloom(e)['intensity']).toBe(4);
    expect(bloom(e)['threshold']).toBe(1);
    expect(Object.getPrototypeOf(bloom(e))).toBe(Object.prototype);
    expect(patchFields(p)).toEqual([{ id: 'v', fields: [`${VF}.bloom.intensity`] }]);
  });
});

describe('M1c: material values a mesh does not store', () => {
  const bare = (data: Entity['components'][number]['data'] = {}): Entity =>
    testEntity({
      id: 'b',
      name: 'b',
      parent: null,
      transform: { t: [0, 0, 0], r: rot(), s: [1, 1, 1] },
      role: 'mesh',
      sub: 'cube',
      data,
      components: [],
    });
  const w = (o: ReturnType<typeof createOverrides>, e: Entity, keys: string[], value: unknown) =>
    writeOverride(o, 'i1', e, rolePathOf(e, ...keys) as never, value);

  it('a param is written on a mesh without params; the authored scene stays, the owner gone = back', () => {
    const e = bare();
    const s = scene(e);
    const o = createOverrides();
    w(o, e, ['params', 'roughness'], 0.2);
    w(o, e, ['params', 'emissive'], [1, 2, 3]);
    w(o, e, ['color'], [1, 0, 0]);
    expect(roleDataOf(effective(s, o.patch).entities[0]!)).toMatchObject({
      color: [1, 0, 0],
      params: { roughness: 0.2, emissive: [1, 2, 3] },
    });
    expect(roleDataOf(e)).not.toHaveProperty('params');
    dropOwnerOverrides(o, 'i1');
    expect(o.patch).toEqual({});
    expect(effective(s, o.patch)).toBe(s);
    // Stop
    w(o, e, ['params', 'metallic'], 1);
    clearOverrides(o);
    expect(effective(s, o.patch)).toBe(s);
  });

  it('an object at params writes each key it gives', () => {
    const e = bare();
    const o = createOverrides();
    w(o, e, ['params'], { roughness: 0.1, metallic: 1 });
    expect(overrideFields(o)).toEqual([
      {
        id: 'b',
        fields: [
          'components.c-mesh.data.params.metallic',
          'components.c-mesh.data.params.roughness',
        ],
      },
    ]);
  });

  it('a value of the wrong shape is refused against the material value; nothing changes', () => {
    const o = createOverrides();
    for (const e of [bare(), bare({ params: { metallic: 1 } })]) {
      expect(() => w(o, e, ['params', 'roughness'], [1, 2, 3])).toThrow(
        /data\.params\.roughness: must be a finite number/,
      );
      expect(() => w(o, e, ['params', 'emissive'], 1)).toThrow(
        /data\.params\.emissive: must be 3 finite numbers/,
      );
      expect(() => w(o, e, ['color'], [1, 2])).toThrow(/data\.color: must be 3 finite numbers/);
      expect(() => w(o, e, ['params'], 3)).toThrow(/data\.params: must be an object/);
      expect(() => w(o, e, ['params', 'roughness', 'x'], 1)).toThrow(/roughness is not an object/);
    }
    expect(o.patch).toEqual({});
  });

  it('a param name the built-in material does not have is accepted by shape (M2b declares more)', () => {
    const e = bare();
    const o = createOverrides();
    w(o, e, ['params', 'tint'], [1, 2]);
    expect(roleDataOf(effective(scene(e), o.patch).entities[0]!)['params']).toEqual({
      tint: [1, 2],
    });
    expect(() => w(o, e, ['params', 'name'], 'x')).toThrow(/params\.name/);
  });

  it('another component type keeps its rule: an absent group is no object', () => {
    const e = light('l');
    expect(() => w(createOverrides(), e, ['params', 'roughness'], 1)).toThrow(
      /params is not an object/,
    );
  });
});
