import { describe, expect, it } from 'vitest';
import { DEFAULT_SCENE_V1, legacyDefaultScene, MIXED_SCENE_V1 } from './fixtures-v1';
import {
  applySceneOp,
  applySceneOps,
  createCoreRegistry,
  defaultScene,
  findPreset,
  componentDefaultData,
  componentKindDef,
  IPHONE_SOURCE_ACTOR,
  isMissingRole,
  migrateScene,
  missingComponents,
  parseSceneFile,
  presetEntity,
  presetGroups,
  readScene,
  registerAddPreset,
  registerComponentKind,
  registerComponentType,
  sceneRegistry,
  roleIcon,
  roleLabel,
  serializeSceneFile,
  switchedKindData,
  validateScene,
  type Entity,
  type Scene,
} from './index';
import {
  roleDataOf,
  rolePathOf,
  roleSpec,
  roleSpecOf,
  roleSubOf,
  roleTypeOf,
  rot,
  testEntity,
  type RoleSpec,
  withRole,
} from './test-builders';

const ent = (id: string, actor: RoleSpec, parent: string | null = null): Entity =>
  testEntity({
    id,
    name: id,
    parent,
    transform: { t: [0, 0, 0], r: rot(), s: [1, 1, 1] },
    role: actor,
    components: [],
  });
const scene = (...entities: Entity[]): Scene => ({ version: 8, entities });

describe('registry (A401, V604: one registry kind)', () => {
  it('core registers the primary types Mesh (Cube), SDF Object, Light, Grid, Particles, cameras, Post Process', () => {
    const r = createCoreRegistry();
    const primaries = [...r.components.values()].filter((c) => c.primary).map((c) => c.id);
    expect(primaries).toEqual([
      'mesh',
      'sdf',
      'light',
      'grid',
      'particles',
      'camera',
      'virtualCamera',
      'postProcess', // P401
    ]);
    expect(r.components.get('light')!.kinds.map((s) => s.id)).toEqual([
      'directional',
      'point',
      'spot',
    ]);
    expect(r.components.get('mesh')!.kinds.map((s) => s.id)).toEqual(['cube', 'sphere', 'plane']);
    for (const a of r.components.values()) expect(a.owner).toBe('core');
    // the Empty is no type; the iPhone extension is not core
    expect(r.components.has('empty')).toBe(false);
    expect(r.components.has(IPHONE_SOURCE_ACTOR)).toBe(false);
    // C401: Orbit / Follow (TL05: Timeline Director) are addable; the legacy v1 output stays registered, not offered
    expect(
      [...r.components.values()].filter((c) => !c.primary).map((c) => [c.id, c.addable]),
    ).toEqual([
      ['orbit', true],
      ['follow', true],
      ['timelineDirector', true],
      ['output', false],
    ]);
  });

  it('every core default validates; presets build valid entities with their required components', () => {
    const r = createCoreRegistry();
    for (const p of r.presets) {
      const e = presetEntity(r, p, `e-${p.id}`, p.label, null);
      expect(validateScene(scene(e), r).ok, p.id).toBe(true);
      expect(roleTypeOf(e)).toBe(p.component ?? 'empty');
      // V604: the preset puts the primary first, its kind in the data
      if (p.component !== undefined) expect(e.components[0]!.type).toBe(p.component);
      if (p.kind !== undefined) expect(e.components[0]!.data['kind']).toBe(p.kind);
    }
    expect(presetGroups(r).map((g) => g.group)).toEqual([
      'Basic',
      'Mesh',
      'Light',
      'Effects',
      'Camera',
    ]);
  });

  it('the kind list is extendable (A402 registers Spot this way) and ids are one space', () => {
    const r = createCoreRegistry();
    registerComponentKind(r, 'light', {
      id: 'tube',
      label: 'Tube',
      icon: 'light-spot',
      defaultData: () => ({ color: [1, 1, 1], intensity: 4 }),
    });
    const tube = ent('s', roleSpec('light', 'tube', { color: [1, 1, 1], intensity: 4 }));
    expect(validateScene(scene(tube), r).ok).toBe(true);
    expect(validateScene(scene(tube)).ok).toBe(false); // the app registry has no tube
    expect(roleLabel(r, tube)).toBe('Tube Light');
    expect(roleIcon(r, tube)).toBe('light-spot');
    expect(() => registerComponentKind(r, 'light', { id: 'tube', label: 'x' })).toThrow();
    expect(() =>
      registerComponentType(r, {
        id: 'mesh',
        label: 'x',
        owner: 'x',
        addable: true,
        defaultData: () => ({}),
      }),
    ).toThrow(/already a component type/);
    expect(() =>
      registerAddPreset(r, { id: 'cube', label: 'x', group: 'x', owner: 'x', component: 'mesh' }),
    ).toThrow(/preset/);
    // the Empty and the role labels / icons
    const empty = ent('e', roleSpec('empty'));
    expect([roleLabel(r, empty), roleIcon(r, empty)]).toEqual(['Empty', 'empty']);
  });

  it('allows an extension type with a required component', () => {
    const r = createCoreRegistry();
    registerComponentType(r, {
      id: 'arm',
      label: 'Orbit',
      owner: 'core',
      addable: true,
      defaultData: () => ({ distance: 3 }),
      validate: (d) => (typeof d['distance'] === 'number' ? null : 'distance must be a number'),
    });
    registerComponentType(r, {
      id: 'rigCamera',
      label: 'Rig Camera',
      icon: 'camera',
      owner: 'core',
      addable: true,
      primary: true,
      requires: ['arm'],
      defaultData: () => ({ fov: 1 }),
    });
    registerAddPreset(r, {
      id: 'vcam',
      label: 'Rig Camera',
      group: 'Camera',
      owner: 'core',
      component: 'rigCamera',
    });
    const e = presetEntity(r, findPreset(r, 'vcam')!, 'v', 'V', null);
    expect(e.components).toEqual([
      { id: 'c-rigCamera', type: 'rigCamera', data: { fov: 1 } },
      { id: 'c-arm', type: 'arm', data: { distance: 3 } },
    ]);
    const s = scene(e);
    expect(validateScene(s, r).ok).toBe(true);
    // removing a required component is refused; a bad component field too
    expect(() =>
      applySceneOp(s, { op: 'set', id: 'v', path: ['components', 'c-arm'] }, { registry: r }),
    ).toThrow(/requires component arm/);
    expect(() =>
      applySceneOp(
        s,
        { op: 'set', id: 'v', path: ['components', 'c-arm', 'data', 'distance'], value: 'far' },
        { registry: r },
      ),
    ).toThrow(/arm\.distance/);
    // and adding without it
    expect(() =>
      applySceneOp(
        scene(),
        { op: 'add', entities: [{ ...e, components: [e.components[0]!] }] },
        { registry: r },
      ),
    ).toThrow(expect.objectContaining({ name: 'SceneOpError' }));
  });

  it('switching a light kind keeps shared values and resets the rest (one set of the data)', () => {
    const r = sceneRegistry;
    const sun = defaultScene().entities.find((e) => e.id === 'sun')!;
    const tuned = withRole(
      sun,
      roleSpec(roleTypeOf(sun), roleSubOf(sun), {
        ...roleDataOf(sun),
        intensity: 7,
        color: [1, 0, 0],
      }),
    );
    const point = switchedKindData(r, tuned, 'point');
    expect(point).toEqual({ kind: 'point', color: [1, 0, 0], intensity: 7, range: 10 });
    const back = switchedKindData(
      r,
      withRole(tuned, roleSpec('light', undefined, point)),
      'directional',
    );
    expect(back).toEqual({
      kind: 'directional',
      color: [1, 0, 0],
      intensity: 7,
      castShadows: true,
    });
    const s = scene(tuned);
    const res = applySceneOp(s, { op: 'set', id: 'sun', path: rolePathOf(tuned), value: point });
    expect(res.scene.entities[0]!.transform).toEqual(tuned.transform);
    expect(roleSubOf(res.scene.entities[0])).toBe('point');
    expect(applySceneOps(res.scene, res.inverse).scene).toEqual(s);
    // the switch keeps the enabled flag
    const off = withRole(
      tuned,
      roleSpec('light', 'directional', { ...roleDataOf(tuned), enabled: false }),
    );
    expect(switchedKindData(r, off, 'point')['enabled']).toBe(false);
  });

  it('M1a: switching a mesh shape keeps its colour, enabled and every optional key', () => {
    const r = sceneRegistry;
    const data = {
      color: [1, 0, 0],
      enabled: false,
      material: 'stripes', // no kind has a default for it: it belongs to the mesh
      params: { roughness: 0.2 },
    };
    const e = ent('m', roleSpec('mesh', 'cube', data));
    const sphere = switchedKindData(r, e, 'sphere');
    expect(sphere).toEqual({ kind: 'sphere', ...data });
    expect(sphere['params']).not.toBe(roleDataOf(e)['params']); // a copy
    expect(switchedKindData(r, withRole(e, roleSpec('mesh', undefined, sphere)), 'plane')).toEqual({
      kind: 'plane',
      ...data,
    });
    const res = applySceneOp(scene(e), { op: 'set', id: 'm', path: rolePathOf(e), value: sphere });
    expect(validateScene(res.scene).ok).toBe(true);
    // a light's key another kind has a default for is still dropped
    const sun = defaultScene().entities.find((x) => x.id === 'sun')!;
    const odd = withRole(
      sun,
      roleSpec('light', 'directional', { ...roleDataOf(sun), innerAngle: 0.1 }),
    );
    expect(switchedKindData(r, odd, 'point')).not.toHaveProperty('innerAngle');
    expect(switchedKindData(r, odd, 'point')).not.toHaveProperty('castShadows');
  });

  it('V604: a write of the kind alone is refused (op); the whole data or item is the switch', () => {
    const sun = defaultScene().entities.find((e) => e.id === 'sun')!;
    const s = scene(sun);
    expect(() =>
      applySceneOp(s, { op: 'set', id: 'sun', path: rolePathOf(sun, 'kind'), value: 'point' }),
    ).toThrow(/kind cannot be written alone/);
    // a kind that is not the type's is refused by validation
    expect(() =>
      applySceneOp(s, {
        op: 'set',
        id: 'sun',
        path: rolePathOf(sun),
        value: { ...roleDataOf(sun), kind: 'tube' },
      }),
    ).toThrow(/light\.kind must be one of/);
  });
});

describe('spot light (A402)', () => {
  const spotData = (over: Record<string, unknown> = {}) => ({
    color: [1, 1, 1],
    intensity: 5,
    range: 10,
    innerAngle: 0.3,
    outerAngle: 0.6,
    castShadows: false,
    ...over,
  });
  const spot = (over?: Record<string, unknown>) =>
    ent('sp', roleSpec('light', 'spot', spotData(over)));

  it('registers Spot with its defaults and an Add preset in the Light group', () => {
    const r = createCoreRegistry();
    expect(componentKindDef(r, 'light', 'spot')).toMatchObject({
      label: 'Spot',
      icon: 'light-spot',
    });
    const d = componentDefaultData(r, 'light', 'spot');
    expect(d['kind']).toBe('spot');
    expect(validateScene(scene(ent('d', roleSpec('light', undefined, d))), r).ok).toBe(true);
    expect(d['innerAngle'] as number).toBeLessThanOrEqual(d['outerAngle'] as number);
    expect(r.presets.find((p) => p.id === 'spot-light')).toMatchObject({
      group: 'Light',
      component: 'light',
      kind: 'spot',
    });
  });

  it('validates range and the cone (inner <= outer < PI/2)', () => {
    expect(validateScene(scene(spot())).ok).toBe(true);
    expect(validateScene(scene(spot({ innerAngle: 0.6, outerAngle: 0.6 }))).ok).toBe(true);
    for (const bad of [
      { innerAngle: 0.7 }, // inner > outer
      { outerAngle: Math.PI / 2 }, // outer must be < PI/2
      { outerAngle: 2 },
      { innerAngle: -0.1 },
      { outerAngle: 'x' },
      { outerAngle: NaN },
      { range: -1 },
      { range: 'far' },
      { range: undefined },
    ])
      expect(validateScene(scene(spot(bad))).ok, JSON.stringify(bad)).toBe(false);
  });

  it('directional / point do not need the cone fields', () => {
    const p = ent('p', roleSpec('light', 'point', { color: [1, 1, 1], intensity: 1 }));
    expect(validateScene(scene(p)).ok).toBe(true);
  });

  it('switching Directional <-> Point <-> Spot keeps shared values and resets the rest', () => {
    const r = sceneRegistry;
    const sun = defaultScene().entities.find((e) => e.id === 'sun')!;
    const tuned = withRole(
      sun,
      roleSpec(roleTypeOf(sun), roleSubOf(sun), {
        ...roleDataOf(sun),
        intensity: 7,
        color: [1, 0, 0],
      }),
    );
    const role = (data: Record<string, unknown>) => roleSpec('light', undefined, data);
    const sp = switchedKindData(r, tuned, 'spot');
    expect(sp['kind']).toBe('spot');
    expect(sp).toMatchObject({ color: [1, 0, 0], intensity: 7 });
    expect(sp['range']).toBe(componentDefaultData(r, 'light', 'spot')['range']);
    expect(sp['outerAngle']).toBe(componentDefaultData(r, 'light', 'spot')['outerAngle']);
    const tunedSpot = withRole(tuned, role({ ...sp, range: 3, outerAngle: 0.9 }));
    const pt = switchedKindData(r, tunedSpot, 'point');
    expect(pt).toEqual({ kind: 'point', color: [1, 0, 0], intensity: 7, range: 3 }); // range is shared (G402)
    const back = switchedKindData(r, withRole(tuned, role(pt)), 'spot');
    expect(back['range']).toBe(3);
    const res = applySceneOp(scene(tuned), {
      op: 'set',
      id: 'sun',
      path: rolePathOf(tuned),
      value: sp,
    });
    expect(validateScene(res.scene).ok).toBe(true);
  });
});

describe('point light range (G402)', () => {
  const point = (data: Record<string, unknown>) =>
    ent('p', roleSpec('light', 'point', { color: [1, 1, 1], intensity: 1, ...data }));

  it('new point lights default to 10 m', () => {
    expect(componentDefaultData(sceneRegistry, 'light', 'point')['range']).toBe(10);
  });

  it('range is validated finite >= 0; absent stays valid (older files read as 0)', () => {
    for (const ok of [{}, { range: 0 }, { range: 12.5 }])
      expect(validateScene(scene(point(ok))).ok, JSON.stringify(ok)).toBe(true);
    for (const bad of [{ range: -1 }, { range: 'far' }, { range: Infinity }, { range: null }])
      expect(validateScene(scene(point(bad))).ok, JSON.stringify(bad)).toBe(false);
  });

  it('a Directional -> Point switch gets 10 m; Point <-> Spot keeps the range', () => {
    const r = sceneRegistry;
    const sun = defaultScene().entities.find((e) => e.id === 'sun')!;
    const pt = switchedKindData(r, sun, 'point');
    expect(pt['range']).toBe(10);
    const tuned = withRole(sun, roleSpec('light', undefined, { ...pt, range: 4 }));
    expect(switchedKindData(r, tuned, 'spot')['range']).toBe(4);
  });
});

describe('migration v1 -> v2 (A401)', () => {
  it('the v1 default scene becomes exactly the pre-S401 default (iPhone kept, S401)', () => {
    const before = JSON.stringify(DEFAULT_SCENE_V1);
    const r = readScene(DEFAULT_SCENE_V1);
    expect(JSON.stringify(DEFAULT_SCENE_V1)).toBe(before); // pure
    expect(r).toEqual({ ok: true, scene: legacyDefaultScene(), migratedFrom: 1 });
  });

  it('maps each v1 shape to its role; camera / output stay components; extra roles split', () => {
    const r = readScene(MIXED_SCENE_V1);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const by = new Map(r.scene.entities.map((e) => [e.id, e]));
    expect(by.get('group')!.components).toEqual([]); // an Empty: no primary component
    expect(by.get('group')!.source).toBe('prefab:x');
    expect(by.get('cube')!).toMatchObject({
      parent: 'group',
      transform: { s: [2, 2, 2] },
      components: [{ id: 'c-mesh', type: 'mesh', data: { kind: 'cube', color: [1, 0, 0] } }],
    });
    expect(roleSpecOf(by.get('lamp'))).toEqual(
      roleSpec('light', 'point', { color: [1, 0.5, 0], intensity: { param: 'a.b' } }),
    );
    expect(roleTypeOf(by.get('blob'))).toBe('sdf');
    expect(roleDataOf(by.get('blob'))['enabled']).toBe(false);
    // C401 (v2 -> v3): the legacy game camera became the Camera; output stays
    expect(roleTypeOf(by.get('cam'))).toBe('camera');
    expect(by.get('cam')!.components.map((c) => c.type)).toEqual(['camera', 'output']);
    // two role-like components: the cube stays, the light is a child at the same place
    expect(roleTypeOf(by.get('lit-cube'))).toBe('mesh');
    expect(by.get('lit-cube-light')!).toMatchObject({
      parent: 'lit-cube',
      transform: { t: [0, 0, 0], r: rot(), s: [1, 1, 1] },
    });
    expect(roleSpecOf(by.get('lit-cube-light'))).toEqual(
      roleSpec('light', 'point', { color: [1, 1, 1], intensity: 2 }),
    );
    const ids = r.scene.entities.map((e) => e.id);
    expect(ids.indexOf('lit-cube-light')).toBe(ids.indexOf('lit-cube') + 1);
  });

  it('a v1 scene file reads (migratedFrom 1) and saves back as the current version', () => {
    const v1 = JSON.stringify({ kind: 'render-riff.scene', version: 1, scene: MIXED_SCENE_V1 });
    const r = parseSceneFile(v1);
    expect(r.ok && r.migratedFrom).toBe(1);
    if (!r.ok) return;
    const text = serializeSceneFile(r.scene);
    expect(JSON.parse(text)).toMatchObject({ version: 3, scene: { version: 8 } });
    expect(parseSceneFile(text)).toEqual({ ok: true, scene: r.scene });
  });

  it('a current scene passes through unchanged (same object); others are refused', () => {
    const s = defaultScene();
    expect(migrateScene(s)).toEqual({ ok: true, scene: s, from: 8 });
    expect(migrateScene({ version: 9, entities: [] }).ok).toBe(false);
    expect(migrateScene({ version: 0, entities: [] }).ok).toBe(false);
    expect(readScene({ version: 1, entities: [{ id: 'x' }] }).ok).toBe(false);
  });
});

describe('Missing roles / components (A401, V604: decision 0024 A "Missing types")', () => {
  const future = ent('f', {
    type: 'hologram',
    sub: 'v3',
    data: { beams: [1, 2], mode: { a: null } },
  });
  future.components.push({ id: 'c-wobble', type: 'wobble', data: { amount: 0.5 } });
  const cube = ent('c', roleSpec('mesh', 'cube', { color: [1, 1, 1] }));
  cube.components.push({ id: 'c-sparkle', type: 'sparkle', data: { rate: 3 } });
  const s = scene(future, cube, ent('g', roleSpec('empty', undefined, {})));
  const lightItem = {
    id: 'c-light',
    type: 'light',
    data: componentDefaultData(sceneRegistry, 'light', 'point'),
  };

  it('validates, is reported Missing and round-trips through the file byte for byte', () => {
    expect(validateScene(s).ok).toBe(true);
    expect(isMissingRole(sceneRegistry, future)).toBe(true);
    expect(isMissingRole(sceneRegistry, cube)).toBe(false); // a registered primary wins
    expect(roleLabel(sceneRegistry, future)).toBe('Missing: hologram (type not loaded)');
    expect(roleIcon(sceneRegistry, future)).toBe('missing');
    expect(missingComponents(sceneRegistry, cube)).toEqual(['sparkle']);
    const text = serializeSceneFile(s);
    const back = parseSceneFile(text);
    expect(back.ok).toBe(true);
    if (back.ok) expect(serializeSceneFile(back.scene)).toBe(text);
  });

  it('a Missing role is not locked: rename, reparent, delete and the transform edit', () => {
    expect(
      applySceneOp(s, { op: 'set', id: 'f', path: ['name'], value: 'Holo' }).scene.entities[0]!
        .name,
    ).toBe('Holo');
    expect(
      applySceneOp(s, { op: 'reparent', id: 'f', parent: 'g' }).scene.entities[0]!.parent,
    ).toBe('g');
    expect(() =>
      applySceneOp(s, { op: 'set', id: 'f', path: ['transform', 't', 0], value: 1 }),
    ).not.toThrow();
    const removed = applySceneOp(s, { op: 'remove', id: 'f' });
    expect(applySceneOps(removed.scene, removed.inverse).scene).toEqual(s);
    // its Missing components are not edited inside
    for (const path of [rolePathOf(future, 'mode'), ['components', 'c-wobble', 'data', 'amount']])
      expect(() => applySceneOp(s, { op: 'set', id: 'f', path, value: 1 }), path.join('.')).toThrow(
        /Missing \(type not loaded\): it can only be removed/,
      );
  });

  it('adding a primary to an entity with a Missing component is refused (remove it first)', () => {
    expect(() =>
      applySceneOp(s, { op: 'set', id: 'f', path: ['components', 'c-light'], value: lightItem }),
    ).toThrow(
      /f has a Missing component hologram \(type not loaded\): remove it before adding a primary component/,
    );
    // a non-primary component may be added; once the Missing ones are gone, the primary too
    expect(() =>
      applySceneOp(s, {
        op: 'set',
        id: 'f',
        path: ['components', 'c-follow'],
        value: {
          id: 'c-follow',
          type: 'follow',
          data: { target: null, positionLag: 0, rotationLag: 0 },
        },
      }),
    ).not.toThrow();
    const bare = applySceneOps(s, [
      { op: 'set', id: 'f', path: ['components', 'c-hologram'] },
      { op: 'set', id: 'f', path: ['components', 'c-wobble'] },
    ]).scene;
    const lit = applySceneOp(bare, {
      op: 'set',
      id: 'f',
      path: ['components', 'c-light'],
      value: lightItem,
    });
    expect(roleTypeOf(lit.scene.entities[0])).toBe('light');
  });

  it('removing the primary of an entity with a Missing component is refused (its undo would add it)', () => {
    expect(() => applySceneOp(s, { op: 'set', id: 'c', path: ['components', 'c-mesh'] })).toThrow(
      /c has a Missing component sparkle \(type not loaded\): remove it before removing a primary component/,
    );
    // without a Missing component the primary goes (-> Empty) and comes back on undo
    const plain = scene(ent('p', roleSpec('mesh', 'cube', { color: [1, 1, 1] })));
    const r = applySceneOp(plain, { op: 'set', id: 'p', path: ['components', 'c-mesh'] });
    expect(roleTypeOf(r.scene.entities[0])).toBe('empty');
    expect(applySceneOps(r.scene, r.inverse).scene).toEqual(plain);
  });

  it('a set that turns a known component into a Missing one is refused (V6R01)', () => {
    const plain = scene(ent('p', roleSpec('mesh', 'cube', { color: [1, 1, 1] })));
    // the primary
    expect(() =>
      applySceneOp(plain, {
        op: 'set',
        id: 'p',
        path: ['components', 'c-mesh', 'type'],
        value: 'hologram',
      }),
    ).toThrow(/c-mesh would become Missing \(hologram is not a registered type\)/);
    // a non-primary known component
    const followed = applySceneOp(plain, {
      op: 'set',
      id: 'p',
      path: ['components', 'c-follow'],
      value: {
        id: 'c-follow',
        type: 'follow',
        data: { target: null, positionLag: 0, rotationLag: 0 },
      },
    }).scene;
    expect(() =>
      applySceneOp(followed, {
        op: 'set',
        id: 'p',
        path: ['components', 'c-follow', 'type'],
        value: 'wobble',
      }),
    ).toThrow(/c-follow would become Missing/);
    // a whole-item set that swaps the type for an unregistered one
    expect(() =>
      applySceneOp(followed, {
        op: 'set',
        id: 'p',
        path: ['components', 'c-follow'],
        value: { id: 'c-follow', type: 'wobble', data: {} },
      }),
    ).toThrow(/c-follow would become Missing/);
  });

  it('an Empty gets a primary with one set (Empty -> Light); a second primary is refused', () => {
    const empty = scene(ent('e', roleSpec('empty')));
    const r = applySceneOp(empty, {
      op: 'set',
      id: 'e',
      path: ['components', 'c-light'],
      value: lightItem,
    });
    expect(roleSubOf(r.scene.entities[0])).toBe('point');
    expect(() =>
      applySceneOp(r.scene, {
        op: 'set',
        id: 'e',
        path: ['components', 'c-grid'],
        value: { id: 'c-grid', type: 'grid', data: { enabled: true } },
      }),
    ).toThrow(/two primary components c-light \(light\) and c-grid \(grid\)/);
  });

  it('a Missing component on a known role can be removed (and undone) but not edited', () => {
    expect(() =>
      applySceneOp(s, {
        op: 'set',
        id: 'c',
        path: ['components', 'c-sparkle', 'data', 'rate'],
        value: 1,
      }),
    ).toThrow(/Missing/);
    const r = applySceneOp(s, { op: 'set', id: 'c', path: ['components', 'c-sparkle'] });
    expect(r.scene.entities[1]!.components.map((c) => c.type)).toEqual(['mesh']);
    expect(applySceneOps(r.scene, r.inverse).scene).toEqual(s);
    // the known role stays editable
    expect(() =>
      applySceneOp(s, {
        op: 'set',
        id: 'c',
        path: rolePathOf('mesh', 'color', 0),
        value: 0,
      }),
    ).not.toThrow();
  });
});

describe('enabled on every component (V604, decision 0024 Open 3)', () => {
  it('any registered component may carry a boolean enabled; anything else is refused', () => {
    const cube = ent('c', roleSpec('mesh', 'cube', { color: [1, 1, 1] }));
    const s = scene(cube);
    const off = applySceneOp(s, {
      op: 'set',
      id: 'c',
      path: rolePathOf(cube, 'enabled'),
      value: false,
    });
    expect(roleDataOf(off.scene.entities[0])['enabled']).toBe(false);
    expect(() =>
      applySceneOp(s, { op: 'set', id: 'c', path: rolePathOf(cube, 'enabled'), value: 'no' }),
    ).toThrow(/mesh\.enabled must be a boolean/);
  });
});

describe('ComponentTypeDef.feature (X1, decision 0030 §2)', () => {
  it('core types that only a renderer feature gives meaning name it; the rest are core', () => {
    const r = createCoreRegistry();
    const feature = (id: string) => r.components.get(id)?.feature;
    expect(feature('sdf')).toBe('sdf');
    expect(feature('particles')).toBe('vfx.lane');
    expect(feature('postProcess')).toBe('post.tonemap');
    expect(feature('mesh')).toBeUndefined();
    expect(feature('light')).toBeUndefined();
  });

  it('a registered type keeps its feature', () => {
    const r = createCoreRegistry();
    registerComponentType(r, {
      id: 'fog',
      label: 'Fog',
      owner: 'core',
      addable: true,
      feature: 'post.fog',
      defaultData: () => ({}),
    });
    expect(r.components.get('fog')?.feature).toBe('post.fog');
  });
});
