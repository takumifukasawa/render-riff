import { describe, expect, it } from 'vitest';
import { DEFAULT_SCENE_V1, legacyDefaultScene, MIXED_SCENE_V1 } from './fixtures-v1';
import {
  actorDefaultData,
  actorIcon,
  actorLabel,
  actorSubTypeDef,
  applySceneOp,
  applySceneOps,
  createCoreRegistry,
  defaultScene,
  findPreset,
  IPHONE_SOURCE_ACTOR,
  isMissingActor,
  migrateScene,
  missingComponents,
  parseSceneFile,
  presetEntity,
  presetGroups,
  readScene,
  registerActorSubType,
  registerActorType,
  registerAddPreset,
  registerComponentType,
  sceneRegistry,
  SceneOpError,
  serializeSceneFile,
  switchedSubActor,
  validateScene,
  type Entity,
  type Scene,
} from './index';
import {
  roleDataOf,
  rolePathOf,
  roleSpec,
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
const scene = (...entities: Entity[]): Scene => ({ version: 5, entities });

describe('registry (A401)', () => {
  it('core registers Empty, Mesh (Cube), SDF Object, Light (Directional / Point), Grid, Particles, cameras', () => {
    const r = createCoreRegistry();
    expect([...r.actors.keys()]).toEqual([
      'empty',
      'mesh',
      'sdf',
      'light',
      'grid',
      'particles',
      'camera',
      'virtualCamera',
      'postProcess', // P401
    ]);
    expect(r.actors.get('light')!.subTypes.map((s) => s.id)).toEqual([
      'directional',
      'point',
      'spot',
    ]);
    expect(r.actors.get('mesh')!.subTypes.map((s) => s.id)).toEqual(['cube']);
    for (const a of r.actors.values()) expect(a.owner).toBe('core');
    // the iPhone extension is not core
    expect(r.actors.has(IPHONE_SOURCE_ACTOR)).toBe(false);
    // C401: Orbit / Follow are addable; the legacy v1 output stays registered, not offered
    expect([...r.components.values()].map((c) => [c.id, c.addable])).toEqual([
      ['orbit', true],
      ['follow', true],
      ['output', false],
    ]);
  });

  it('every core default validates; presets build valid entities with their required components', () => {
    const r = createCoreRegistry();
    for (const p of r.presets) {
      const e = presetEntity(r, p, `e-${p.id}`, p.label, null);
      expect(validateScene(scene(e), r).ok, p.id).toBe(true);
      expect(roleTypeOf(e)).toBe(p.actor);
    }
    expect(presetGroups(r).map((g) => g.group)).toEqual([
      'Basic',
      'Mesh',
      'Light',
      'Effects',
      'Camera',
    ]);
  });

  it('the sub-type list is extendable (A402 registers Spot this way) and ids are one space', () => {
    const r = createCoreRegistry();
    registerActorSubType(r, 'light', {
      id: 'tube',
      label: 'Tube',
      icon: 'light-spot',
      defaultData: () => ({ color: [1, 1, 1], intensity: 4 }),
    });
    const tube = ent('s', roleSpec('light', 'tube', { color: [1, 1, 1], intensity: 4 }));
    expect(validateScene(scene(tube), r).ok).toBe(true);
    expect(validateScene(scene(tube)).ok).toBe(false); // the app registry has no tube
    expect(actorLabel(r, tube)).toBe('Tube Light');
    expect(actorIcon(r, tube)).toBe('light-spot');
    expect(() => registerActorSubType(r, 'light', { id: 'tube', label: 'x' })).toThrow();
    expect(() =>
      registerComponentType(r, {
        id: 'mesh',
        label: 'x',
        owner: 'x',
        addable: true,
        defaultData: () => ({}),
      }),
    ).toThrow(/actor type/);
    expect(() =>
      registerAddPreset(r, { id: 'cube', label: 'x', group: 'x', owner: 'x', actor: 'mesh' }),
    ).toThrow(/preset/);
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
    registerActorType(r, {
      id: 'rigCamera',
      label: 'Rig Camera',
      icon: 'camera',
      owner: 'core',
      requiredComponents: ['arm'],
      defaultData: () => ({ fov: 1 }),
    });
    registerAddPreset(r, {
      id: 'vcam',
      label: 'Rig Camera',
      group: 'Camera',
      owner: 'core',
      actor: 'rigCamera',
    });
    const e = presetEntity(r, findPreset(r, 'vcam')!, 'v', 'V', null);
    expect(e.components).toEqual([{ id: 'c-arm', type: 'arm', data: { distance: 3 } }]);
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
      applySceneOp(scene(), { op: 'add', entities: [{ ...e, components: [] }] }, { registry: r }),
    ).toThrow(SceneOpError);
  });

  it('switching a light sub-type keeps shared values and resets the rest (one set)', () => {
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
    const point = switchedSubActor(r, tuned, 'point');
    expect(point).toEqual(
      roleSpec('light', 'point', { color: [1, 0, 0], intensity: 7, range: 10 }),
    );
    const back = switchedSubActor(r, withRole(tuned, point), 'directional');
    expect(back.data).toEqual({ color: [1, 0, 0], intensity: 7, castShadows: true });
    const s = scene(tuned);
    const res = applySceneOp(s, { op: 'set', id: 'sun', path: ['actor'], value: point });
    expect(res.scene.entities[0]!.transform).toEqual(tuned.transform);
    expect(applySceneOps(res.scene, res.inverse).scene).toEqual(s);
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
    expect(actorSubTypeDef(r, 'light', 'spot')).toMatchObject({
      label: 'Spot',
      icon: 'light-spot',
    });
    const d = actorDefaultData(r, 'light', 'spot');
    expect(validateScene(scene(ent('d', roleSpec('light', 'spot', d))), r).ok).toBe(true);
    expect(d['innerAngle'] as number).toBeLessThanOrEqual(d['outerAngle'] as number);
    expect(r.presets.find((p) => p.id === 'spot-light')).toMatchObject({
      group: 'Light',
      actor: 'light',
      sub: 'spot',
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
    const sp = switchedSubActor(r, tuned, 'spot');
    expect(sp.sub).toBe('spot');
    expect(sp.data).toMatchObject({ color: [1, 0, 0], intensity: 7 });
    expect(sp.data['range']).toBe(actorDefaultData(r, 'light', 'spot')['range']);
    expect(sp.data['outerAngle']).toBe(actorDefaultData(r, 'light', 'spot')['outerAngle']);
    const tunedSpot = withRole(tuned, { ...sp, data: { ...sp.data, range: 3, outerAngle: 0.9 } });
    const pt = switchedSubActor(r, tunedSpot, 'point');
    expect(pt.data).toEqual({ color: [1, 0, 0], intensity: 7, range: 3 }); // range is shared (G402)
    const back = switchedSubActor(r, withRole(tuned, pt), 'spot');
    expect(back.data['range']).toBe(3);
    const res = applySceneOp(scene(tuned), { op: 'set', id: 'sun', path: ['actor'], value: sp });
    expect(validateScene(res.scene).ok).toBe(true);
  });
});

describe('point light range (G402)', () => {
  const point = (data: Record<string, unknown>) =>
    ent('p', roleSpec('light', 'point', { color: [1, 1, 1], intensity: 1, ...data }));

  it('new point lights default to 10 m', () => {
    expect(actorDefaultData(sceneRegistry, 'light', 'point')['range']).toBe(10);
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
    const pt = switchedSubActor(r, sun, 'point');
    expect(pt.data['range']).toBe(10);
    const tuned = withRole(sun, { ...pt, data: { ...pt.data, range: 4 } });
    expect(switchedSubActor(r, tuned, 'spot').data['range']).toBe(4);
  });
});

describe('migration v1 -> v2 (A401)', () => {
  it('the v1 default scene becomes exactly the pre-S401 default (iPhone kept, S401)', () => {
    const before = JSON.stringify(DEFAULT_SCENE_V1);
    const r = readScene(DEFAULT_SCENE_V1);
    expect(JSON.stringify(DEFAULT_SCENE_V1)).toBe(before); // pure
    expect(r).toEqual({ ok: true, scene: legacyDefaultScene(), migratedFrom: 1 });
  });

  it('maps each v1 shape to its actor; camera / output stay components; extra actors split', () => {
    const r = readScene(MIXED_SCENE_V1);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const by = new Map(r.scene.entities.map((e) => [e.id, e]));
    expect(by.get('group')!.actor).toEqual({ type: 'empty', data: {} });
    expect(by.get('group')!.source).toBe('prefab:x');
    expect(by.get('cube')!).toMatchObject({
      parent: 'group',
      transform: { s: [2, 2, 2] },
      actor: { type: 'mesh', sub: 'cube', data: { color: [1, 0, 0] } },
      components: [],
    });
    expect(by.get('lamp')!.actor).toEqual({
      type: 'light',
      sub: 'point',
      data: { color: [1, 0.5, 0], intensity: { param: 'a.b' } },
    });
    expect(by.get('blob')!.actor.type).toBe('sdf');
    expect(by.get('blob')!.actor.data['enabled']).toBe(false);
    // C401 (v2 -> v3): the legacy game camera became the Camera actor; output stays
    expect(by.get('cam')!.actor.type).toBe('camera');
    expect(by.get('cam')!.components.map((c) => c.type)).toEqual(['output']);
    // two actor-like components: the cube stays, the light is a child at the same place
    expect(by.get('lit-cube')!.actor.type).toBe('mesh');
    expect(by.get('lit-cube-light')!).toMatchObject({
      parent: 'lit-cube',
      transform: { t: [0, 0, 0], r: rot(), s: [1, 1, 1] },
      actor: { type: 'light', sub: 'point', data: { color: [1, 1, 1], intensity: 2 } },
    });
    const ids = r.scene.entities.map((e) => e.id);
    expect(ids.indexOf('lit-cube-light')).toBe(ids.indexOf('lit-cube') + 1);
  });

  it('a v1 scene file reads (migratedFrom 1) and saves back as the current version', () => {
    const v1 = JSON.stringify({ kind: 'render-riff.scene', version: 1, scene: MIXED_SCENE_V1 });
    const r = parseSceneFile(v1);
    expect(r.ok && r.migratedFrom).toBe(1);
    if (!r.ok) return;
    const text = serializeSceneFile(r.scene);
    expect(JSON.parse(text)).toMatchObject({ version: 3, scene: { version: 5 } });
    expect(parseSceneFile(text)).toEqual({ ok: true, scene: r.scene });
  });

  it('a current scene passes through unchanged (same object); others are refused', () => {
    const s = defaultScene();
    expect(migrateScene(s)).toEqual({ ok: true, scene: s, from: 5 });
    expect(migrateScene({ version: 9, entities: [] }).ok).toBe(false);
    expect(migrateScene({ version: 0, entities: [] }).ok).toBe(false);
    expect(readScene({ version: 1, entities: [{ id: 'x' }] }).ok).toBe(false);
  });
});

describe('Missing actors / components (A401, decision 0015 "Unknown types")', () => {
  const future = ent('f', {
    type: 'hologram',
    sub: 'v3',
    data: { beams: [1, 2], mode: { a: null } },
  });
  future.components.push({ id: 'c-wobble', type: 'wobble', data: { amount: 0.5 } });
  const cube = ent('c', roleSpec('mesh', 'cube', { color: [1, 1, 1] }));
  cube.components.push({ id: 'c-sparkle', type: 'sparkle', data: { rate: 3 } });
  const s = scene(future, cube, ent('g', roleSpec('empty', undefined, {})));

  it('validates, is reported Missing and round-trips through the file byte for byte', () => {
    expect(validateScene(s).ok).toBe(true);
    expect(isMissingActor(sceneRegistry, future)).toBe(true);
    expect(actorLabel(sceneRegistry, future)).toBe('Missing: hologram (type not loaded)');
    expect(actorIcon(sceneRegistry, future)).toBe('missing');
    expect(missingComponents(sceneRegistry, cube)).toEqual(['sparkle']);
    const text = serializeSceneFile(s);
    const back = parseSceneFile(text);
    expect(back.ok).toBe(true);
    if (back.ok) expect(serializeSceneFile(back.scene)).toBe(text);
  });

  it('only rename, reparent and delete a Missing actor', () => {
    expect(
      applySceneOp(s, { op: 'set', id: 'f', path: ['name'], value: 'Holo' }).scene.entities[0]!
        .name,
    ).toBe('Holo');
    expect(
      applySceneOp(s, { op: 'reparent', id: 'f', parent: 'g' }).scene.entities[0]!.parent,
    ).toBe('g');
    const removed = applySceneOp(s, { op: 'remove', id: 'f' });
    expect(applySceneOps(removed.scene, removed.inverse).scene).toEqual(s);
    for (const path of [
      ['transform', 't', 0],
      rolePathOf(future, 'mode'),
      ['actor', 'sub'],
      ['components', 'c-wobble', 'data', 'amount'],
    ])
      expect(() => applySceneOp(s, { op: 'set', id: 'f', path, value: 1 }), path.join('.')).toThrow(
        /Missing actor/,
      );
  });

  it('a Missing component on a known actor can be removed (and undone) but not edited', () => {
    expect(() =>
      applySceneOp(s, {
        op: 'set',
        id: 'c',
        path: ['components', 'c-sparkle', 'data', 'rate'],
        value: 1,
      }),
    ).toThrow(/Missing/);
    const r = applySceneOp(s, { op: 'set', id: 'c', path: ['components', 'c-sparkle'] });
    expect(r.scene.entities[1]!.components).toEqual([]);
    expect(applySceneOps(r.scene, r.inverse).scene).toEqual(s);
    // the known actor stays editable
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
