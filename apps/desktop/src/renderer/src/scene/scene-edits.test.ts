// SC03: every hierarchy / inspector edit is one transaction (one undo step) through the store;
// refused edits change nothing and record nothing; a drag-scrub is one coalesced step and Escape
// (cancel) puts the value back. The editor hook re-renders on changes (subscribeEditorSceneView).
import { legacyDefaultScene } from '@render-riff/scene/src/fixtures-v1';
import { describe, expect, it, vi } from 'vitest';
import {
  componentList,
  DEFAULT_ENTITY_IDS,
  defaultScene,
  validateScene,
  type Entity,
  type Scene,
} from '@render-riff/scene';
import {
  addComponent,
  addCube,
  addEntity,
  beginValueDrag,
  deleteEntities,
  duplicateEntities,
  moveEntity,
  renameFileRefs,
  renameFileRefsProblem,
  removeComponent,
  renameEntity,
  setActorEnabled,
  setActorSubType,
  setComponentEnabled,
  setEntityValue,
  stepCameraLive,
} from './scene-edits';
import { cubeEntity } from './scene-tree';
import {
  applyEditorScene,
  beginPlayEditorScene,
  canUndoEditorScene,
  createEditorScene,
  editorSceneBusy,
  endPlayEditorScene,
  loadEditorScene,
  redoEditorScene,
  subscribeEditorScene,
  undoEditorScene,
  type SceneChange,
} from './scene-store';
import { editorSceneKey, subscribeEditorSceneView } from './use-editor-scene';
import {
  roleDataOf,
  rolePathOf,
  roleSpec,
  roleSpecOf,
  roleSubOf,
  roleTypeOf,
  rot,
  testEntity,
} from '@render-riff/scene/src/test-builders';

const scene = (...entities: Entity[]): Scene => ({ version: 8, entities });
const make = (s: Scene = scene()) => {
  const store = createEditorScene('main', s);
  const changes: SceneChange[] = [];
  subscribeEditorScene(store, (c) => changes.push(c));
  return { store, changes };
};
const ids = (s: Scene) => s.entities.map((e) => e.id);
const byId = (s: Scene, id: string) => s.entities.find((e) => e.id === id)!;
const warn = () => vi.spyOn(console, 'warn').mockImplementation(() => {});

describe('scene edits (SC03)', () => {
  it('actor on / off (SC05, A401): one undo step, absent particles enabled written explicitly', () => {
    const s0 = legacyDefaultScene();
    delete roleDataOf(s0.entities[0]!)['enabled']; // absent = on
    const { store } = make(s0);
    const data = (id: string) => roleDataOf(byId(store.doc.scene, id));
    expect(setActorEnabled(store, 'grid', false)).toBe(true);
    expect(data('grid')).toEqual({ enabled: false });
    expect(store.doc.undo).toHaveLength(1);
    expect(setActorEnabled(store, 'particles', false)).toBe(true);
    expect(data('particles')).toEqual({ lane: 'free-particles', enabled: false });
    // the iPhone extension's actor (registered through extensions/): editable like a core one
    expect(setActorEnabled(store, 'capture-source', false)).toBe(true);
    expect(store.doc.undo).toHaveLength(3);
    undoEditorScene(store);
    undoEditorScene(store);
    // undo puts the key back to absent, not to true
    expect(data('particles')).toEqual({ lane: 'free-particles' });
    undoEditorScene(store);
    expect(data('grid')).toEqual({ enabled: true });
    redoEditorScene(store);
    expect(data('grid')).toEqual({ enabled: false });
    // no-ops and refusals record nothing
    const n = store.doc.undo.length;
    expect(setActorEnabled(store, 'grid', false)).toBe(false); // unchanged
    expect(setActorEnabled(store, 'nope', true)).toBe(false);
    expect(setComponentEnabled(store, 'grid', 'camera', true)).toBe(false); // no such component
    expect(store.doc.undo).toHaveLength(n);
  });

  it('A401: light sub-type switch = one step (id / transform kept); components add / remove', () => {
    const { store } = make(defaultScene());
    const sun = () => byId(store.doc.scene, 'sun');
    const before = structuredClone(sun());
    expect(setActorSubType(store, 'sun', 'point')).toBe(true);
    expect(roleSpecOf(sun())).toEqual(
      roleSpec('light', 'point', { color: [1, 1, 1], intensity: 3, range: 10 }),
    );
    expect(sun().transform).toEqual(before.transform);
    expect(store.doc.undo).toHaveLength(1);
    expect(setActorSubType(store, 'sun', 'point')).toBe(false); // unchanged
    expect(setActorSubType(store, 'sun', 'nope')).toBe(false);
    expect(setActorSubType(store, 'grid', 'x')).toBe(false); // no sub-types
    undoEditorScene(store);
    expect(sun()).toEqual(before);
    // C401: Orbit / Follow are addable components (any actor)
    expect(addComponent(store, 'grid', 'follow')).toBe(true);
    // V604: after the primary (the role, `grid`)
    expect(byId(store.doc.scene, 'grid').components.map((c) => c.type)).toEqual(['grid', 'follow']);
    // SA01: the new item has a fresh id; Enabled / Remove address it by that id
    const cid = byId(store.doc.scene, 'grid').components.at(-1)!.id;
    expect(cid).toMatch(/^c-[0-9a-z]{10}$/);
    expect(addComponent(store, 'grid', 'follow')).toBe(false); // one per type in the UI
    expect(setComponentEnabled(store, 'grid', cid, false)).toBe(true);
    expect(byId(store.doc.scene, 'grid').components.at(-1)!.data['enabled']).toBe(false);
    expect(removeComponent(store, 'grid', 'follow')).toBe(false); // a type, not an item id
    expect(removeComponent(store, 'grid', cid)).toBe(true);
    expect(byId(store.doc.scene, 'grid').components.map((c) => c.type)).toEqual(['grid']);
    expect(addComponent(store, 'grid', 'nope')).toBe(false);
    expect(store.doc.undo).toHaveLength(3);
    undoEditorScene(store); // the removal: the item comes back with its id and data
    expect(byId(store.doc.scene, 'grid').components.slice(1)).toEqual([
      {
        id: cid,
        type: 'follow',
        data: { target: null, positionLag: 0, rotationLag: 0, enabled: false },
      },
    ]);
  });

  it('V604: a Missing role: its data is not edited, the entity is (duplicate skips it)', () => {
    warn();
    const holo: Entity = testEntity({
      id: 'h',
      name: 'Holo',
      parent: null,
      transform: { t: [0, 0, 0], r: rot(), s: [1, 1, 1] },
      role: 'hologram',
      data: { beams: 3 },
      components: componentList(['wobble', { amount: 1 }]),
    });
    const { store } = make(scene(holo, cubeEntity('a', 'A', null)));
    // decision 0024: a Missing component locks only its own data (and a primary coming / going)
    expect(setEntityValue(store, 'h', ['transform', 't', 0], 1)).toBe(true);
    expect(setEntityValue(store, 'h', rolePathOf('hologram', 'beams'), 4)).toBe(false);
    expect(addComponent(store, 'h', 'light')).toBe(false); // a primary next to a Missing one
    expect(renameEntity(store, 'h', 'Hologram')).toBe(true);
    expect(moveEntity(store, 'h', { parent: 'a', before: null }).ok).toBe(true);
    expect(duplicateEntities(store, ['h'])).toBeNull();
    expect(deleteEntities(store, ['h'])).toBe(true);
    undoEditorScene(store);
    expect(roleSpecOf(byId(store.doc.scene, 'h'))).toEqual(roleSpecOf(holo));
    expect(byId(store.doc.scene, 'h').components).toEqual(holo.components);
  });

  it('V604: Empty -> Light by adding the primary; removing it gives an Empty again (one step each)', () => {
    const { store } = make(scene(cubeEntity('a', 'A', null)));
    const id = addEntity(store, 'empty', null)!;
    expect(roleTypeOf(byId(store.doc.scene, id))).toBe('empty');
    expect(addComponent(store, id, 'light')).toBe(true);
    const light = byId(store.doc.scene, id);
    expect(roleSpecOf(light).type).toBe('light');
    expect(roleSubOf(light)).toBe('directional'); // the first kind's data
    expect(addComponent(store, id, 'mesh')).toBe(false); // one primary per entity
    expect(validateScene(store.doc.scene).ok).toBe(true);
    const primaryId = light.components[0]!.id;
    expect(removeComponent(store, id, primaryId)).toBe(true);
    expect(roleTypeOf(byId(store.doc.scene, id))).toBe('empty');
    undoEditorScene(store);
    expect(byId(store.doc.scene, id)).toEqual(light);
  });

  it('new ids never take a default entity id (SC05)', () => {
    const { store } = make(defaultScene());
    const reserved = new Set<string>(Object.values(DEFAULT_ENTITY_IDS));
    deleteEntities(store, ['grid']); // a deleted default id stays reserved
    for (let i = 0; i < 20; i++) expect(reserved.has(addCube(store, null)!)).toBe(false);
    for (const id of duplicateEntities(store, ['particles'])!) expect(reserved.has(id)).toBe(false);
  });

  it('Add > Cube: unique names, under the parent or at the root, one undo step each', () => {
    const { store } = make();
    const a = addCube(store, null)!;
    const b = addCube(store, a)!;
    const c = addCube(store, 'not-there')!;
    expect(store.doc.scene.entities.map((e) => [e.name, e.parent])).toEqual([
      ['Cube', null],
      ['Cube 1', a],
      ['Cube 2', null],
    ]);
    expect(roleSpecOf(byId(store.doc.scene, b))).toEqual(roleSpec('mesh', 'cube', {}));
    expect(store.doc.undo).toHaveLength(3);
    undoEditorScene(store);
    expect(ids(store.doc.scene)).toEqual([a, b]);
    expect(c).toBeTruthy();
  });

  it('Add > Light / Grid / Particles / iPhone Source / cameras (R412): a deleted default comes back as it was', () => {
    const { store } = make(legacyDefaultScene());
    const def = (id: string) => structuredClone(byId(legacyDefaultScene(), id));
    const kinds = [
      ['directional-light', DEFAULT_ENTITY_IDS.sun, 'Directional Light'],
      ['grid', DEFAULT_ENTITY_IDS.grid, 'Grid'],
      ['particles', DEFAULT_ENTITY_IDS.particles, 'Particles'],
      ['iphone-source', DEFAULT_ENTITY_IDS.captureSource, 'iPhone Source'],
      ['iphone-camera', DEFAULT_ENTITY_IDS.iphoneCamera, 'iPhone Camera'],
      ['orbit-camera', DEFAULT_ENTITY_IDS.orbitCamera, 'Orbit Camera'],
      ['post-process-volume', DEFAULT_ENTITY_IDS.postProcess, 'Post Process Volume'], // P401
    ] as const;
    for (const [, id] of kinds) expect(deleteEntities(store, [id])).toBe(true);
    // C401: the Main Camera comes back with its id; its Live starts empty (first usable)
    expect(deleteEntities(store, [DEFAULT_ENTITY_IDS.mainCamera])).toBe(true);
    // G1d: the VFX lane entities of the default scene
    expect(deleteEntities(store, ['pointcloud', 'voxels', 'trails', 'pointcloudAvoid'])).toBe(true);
    expect(store.doc.scene.entities).toHaveLength(0);
    expect(addEntity(store, 'camera', null)).toBe(DEFAULT_ENTITY_IDS.mainCamera);
    expect(roleSpecOf(byId(store.doc.scene, DEFAULT_ENTITY_IDS.mainCamera))).toMatchObject(
      roleSpec('camera', undefined, { live: null }),
    );
    expect(deleteEntities(store, [DEFAULT_ENTITY_IDS.mainCamera])).toBe(true);
    for (const [kind, id, label] of kinds) {
      // the default's own id is free again: the entity is the default one (id, transform, actor)
      expect(addEntity(store, kind, null)).toBe(id);
      expect(byId(store.doc.scene, id)).toEqual({ ...def(id), name: label });
    }
    expect(store.doc.undo).toHaveLength(18); // one step each (G1d: + the lane entities delete)
    // a second one: a fresh (never reserved) id, a unique name, the same components
    const reserved = new Set<string>(Object.values(DEFAULT_ENTITY_IDS));
    for (const [kind, id, label] of kinds) {
      const n = addEntity(store, kind, null)!;
      expect(reserved.has(n)).toBe(false);
      const e = byId(store.doc.scene, n);
      expect(e.name).toBe(`${label} 1`);
      expect(roleSpecOf(e)).toEqual(roleSpecOf(def(id)));
      expect(e.components).toEqual(def(id).components);
    }
    undoEditorScene(store);
    expect(store.doc.scene.entities).toHaveLength(13);
  });

  it('S401: Add > Input > iPhone adds the Source and the Camera in one step, Live unchanged', () => {
    const { store } = make(defaultScene());
    const live = () => roleDataOf(byId(store.doc.scene, DEFAULT_ENTITY_IDS.mainCamera))['live'];
    const before = store.doc.scene.entities.length;
    expect(live()).toBeNull(); // C402: Live empty
    expect(addEntity(store, 'iphone', null)).toBe(DEFAULT_ENTITY_IDS.captureSource);
    expect(store.doc.undo).toHaveLength(1);
    expect(store.doc.scene.entities).toHaveLength(before + 2);
    expect(byId(store.doc.scene, DEFAULT_ENTITY_IDS.captureSource)).toMatchObject({
      name: 'iPhone Source',
      parent: null,
    });
    expect(roleSpecOf(byId(store.doc.scene, DEFAULT_ENTITY_IDS.captureSource))).toEqual(
      roleSpec('iphoneSource', undefined, { enabled: true }),
    );
    expect(byId(store.doc.scene, DEFAULT_ENTITY_IDS.iphoneCamera)).toMatchObject({
      name: 'iPhone Camera',
      parent: null,
    });
    expect(roleTypeOf(byId(store.doc.scene, DEFAULT_ENTITY_IDS.iphoneCamera))).toBe('iphoneCamera');
    expect(live()).toBeNull(); // C402: Live empty
    // a second add: fresh ids, unique names; one undo step removes just that pair
    const second = addEntity(store, 'iphone', null)!;
    expect(second).not.toBe(DEFAULT_ENTITY_IDS.captureSource);
    expect(byId(store.doc.scene, second).name).toBe('iPhone Source 1');
    expect(store.doc.scene.entities).toHaveLength(before + 4);
    undoEditorScene(store);
    expect(store.doc.scene.entities).toHaveLength(before + 2);
    undoEditorScene(store);
    expect(store.doc.scene.entities).toHaveLength(before);
    expect(live()).toBeNull(); // C402: Live empty
  });

  it('C402: camera.next / previous cycle none + shots, live <name> / none (one step each)', () => {
    const { store } = make(legacyDefaultScene());
    const live = () => roleDataOf(byId(store.doc.scene, DEFAULT_ENTITY_IDS.mainCamera))['live'];
    expect(live()).toBe(DEFAULT_ENTITY_IDS.iphoneCamera);
    expect(stepCameraLive(store, { step: 1 })).toBe(true);
    expect(live()).toBe(DEFAULT_ENTITY_IDS.orbitCamera);
    expect(stepCameraLive(store, { step: 1 })).toBe(true); // wraps to none
    expect(live()).toBeNull();
    expect(stepCameraLive(store, { step: 1 })).toBe(true);
    expect(live()).toBe(DEFAULT_ENTITY_IDS.iphoneCamera);
    expect(stepCameraLive(store, { step: -1 })).toBe(true);
    expect(live()).toBeNull();
    expect(stepCameraLive(store, { name: 'iPhone Camera' })).toBe(true);
    expect(live()).toBe(DEFAULT_ENTITY_IDS.iphoneCamera);
    expect(stepCameraLive(store, { name: 'iPhone Camera' })).toBe(false); // already live
    expect(stepCameraLive(store, { name: 'nope' })).toBe(false);
    expect(stepCameraLive(store, { name: 'none' })).toBe(true);
    expect(live()).toBeNull();
    expect(store.doc.undo.at(-1)?.label).toBe('Live: none');
    expect(store.doc.undo).toHaveLength(6);
    undoEditorScene(store);
    expect(live()).toBe(DEFAULT_ENTITY_IDS.iphoneCamera);
  });

  it('A402: Directional <-> Spot switch is one undo step; id / transform / components stay', () => {
    const { store } = make(defaultScene());
    const sun = () => byId(store.doc.scene, 'sun');
    const before = structuredClone(sun());
    expect(setActorSubType(store, 'sun', 'spot')).toBe(true);
    expect(roleSpecOf(sun())).toMatchObject(
      roleSpec('light', 'spot', {
        color: [1, 1, 1],
        intensity: 3,
        innerAngle: 0.35,
        outerAngle: 0.6,
      }),
    );
    expect(sun().transform).toEqual(before.transform);
    expect(store.doc.undo).toHaveLength(1);
    expect(validateScene(store.doc.scene).ok).toBe(true);
    expect(setActorSubType(store, 'sun', 'point')).toBe(true);
    expect(roleSpecOf(sun())).toEqual(
      roleSpec('light', 'point', { color: [1, 1, 1], intensity: 3, range: 10 }),
    );
    undoEditorScene(store);
    undoEditorScene(store);
    expect(sun()).toEqual(before);
  });

  it('Add > Spot Light: above the origin, aimed down (shines along local -Z)', () => {
    const { store } = make(scene(cubeEntity('a', 'A', null)));
    const id = addEntity(store, 'spot-light', null)!;
    const e = byId(store.doc.scene, id);
    expect(e.name).toBe('Spot Light');
    expect(roleSpecOf(e)).toMatchObject({ type: 'light', sub: 'spot' });
    expect(e.transform.t[1]).toBeGreaterThan(0);
    expect(validateScene(store.doc.scene).ok).toBe(true);
  });

  it('PB04: a Project panel drop adds a preset with data values and a position in ONE undo step', () => {
    const { store } = make(scene(cubeEntity('a', 'A', null)));
    const id = addEntity(store, 'sdf', null, {
      position: [1, 0, -2],
      data: [{ path: ['map'], value: 'blob.glsl' }],
    })!;
    const e = byId(store.doc.scene, id);
    expect(roleSpecOf(e)).toMatchObject(roleSpec('sdf', undefined, { map: 'blob.glsl' }));
    expect(e.transform.t).toEqual([1, 0, -2]);
    expect(store.doc.undo).toHaveLength(1);
    const v = addEntity(store, 'post-process-volume', 'a', {
      data: [{ path: ['grade', 'lut', 'path'], value: 'luts/warm.cube' }],
    })!;
    const vol = byId(store.doc.scene, v);
    expect(vol.parent).toBe('a');
    expect((roleDataOf(vol)['grade'] as { lut: { path: string } }).lut.path).toBe('luts/warm.cube');
    expect(store.doc.undo).toHaveLength(2);
    undoEditorScene(store);
    undoEditorScene(store);
    expect(ids(store.doc.scene)).toEqual(['a']);
    // a value the actor refuses: nothing is added, nothing recorded
    warn();
    expect(
      addEntity(store, 'sdf', null, { data: [{ path: ['map'], value: 'no/slash' }] }),
    ).toBeNull();
    expect(ids(store.doc.scene)).toEqual(['a']);
  });

  it('PB04: a drop while playing goes into the Play override; Stop discards it (P404)', () => {
    const { store } = make(scene(cubeEntity('a', 'A', null)));
    beginPlayEditorScene(store);
    const id = addEntity(store, 'sdf', null, { data: [{ path: ['map'], value: 'blob.glsl' }] })!;
    expect(ids(store.doc.scene)).toContain(id);
    endPlayEditorScene(store);
    expect(ids(store.doc.scene)).toEqual(['a']);
  });

  it('Add > Point Light: a point light above the origin; under a parent when given', () => {
    const { store } = make(scene(cubeEntity('a', 'A', null)));
    const id = addEntity(store, 'point-light', 'a')!;
    const e = byId(store.doc.scene, id);
    expect(e.name).toBe('Point Light');
    expect(e.parent).toBe('a');
    expect(roleSpecOf(e)).toMatchObject(roleSpec('light', 'point', { color: [1, 1, 1] }));
    expect(e.transform.t[1]).toBeGreaterThan(0);
    expect(validateScene(store.doc.scene).ok).toBe(true);
    expect(addEntity(store, 'cube', null)).toBeTruthy();
    expect(addEntity(store, 'sdf', null)).toBeTruthy();
    expect(store.doc.scene.entities.map((x) => x.name)).toEqual([
      'A',
      'Point Light',
      'Cube',
      'SDF Object',
    ]);
  });

  it('delete removes the subtree in one step; undo restores it in place', () => {
    const { store } = make(
      scene(cubeEntity('a', 'A', null), cubeEntity('a1', 'A1', 'a'), cubeEntity('b', 'B', null)),
    );
    expect(deleteEntities(store, ['a1', 'a'])).toBe(true);
    expect(ids(store.doc.scene)).toEqual(['b']);
    expect(store.doc.undo).toHaveLength(1);
    undoEditorScene(store);
    expect(ids(store.doc.scene)).toEqual(['a', 'a1', 'b']);
    expect(deleteEntities(store, ['zz'])).toBe(false);
    expect(store.doc.undo).toHaveLength(0);
  });

  it('duplicate: subtree with new ids in one step', () => {
    const { store } = make(scene(cubeEntity('a', 'Cube', null), cubeEntity('a1', 'Kid', 'a')));
    const roots = duplicateEntities(store, ['a'])!;
    expect(roots).toHaveLength(1);
    const copy = byId(store.doc.scene, roots[0]!);
    expect(copy).toMatchObject({ name: 'Cube 1', parent: null });
    const kid = store.doc.scene.entities.find((e) => e.parent === copy.id)!;
    expect(kid.name).toBe('Kid');
    expect(kid.id).not.toBe('a1');
    expect(store.doc.scene.entities).toHaveLength(4);
    expect(store.doc.undo).toHaveLength(1);
    undoEditorScene(store);
    expect(ids(store.doc.scene)).toEqual(['a', 'a1']);
  });

  it('rename: trimmed, empty / same name ignored', () => {
    const { store } = make(scene(cubeEntity('a', 'Cube', null)));
    expect(renameEntity(store, 'a', '  Box  ')).toBe(true);
    expect(byId(store.doc.scene, 'a').name).toBe('Box');
    expect(renameEntity(store, 'a', '   ')).toBe(false);
    expect(renameEntity(store, 'a', 'Box')).toBe(false);
    expect(store.doc.undo).toHaveLength(1);
  });

  it('move: one step; a cycle is refused without a history entry', () => {
    const { store } = make(scene(cubeEntity('a', 'A', null), cubeEntity('b', 'B', null)));
    expect(moveEntity(store, 'b', { parent: 'a', before: null }).ok).toBe(true);
    expect(byId(store.doc.scene, 'b').parent).toBe('a');
    expect(moveEntity(store, 'a', { parent: 'b', before: null })).toEqual({
      ok: false,
      reason: 'cycle',
    });
    expect(store.doc.undo).toHaveLength(1);
    undoEditorScene(store);
    expect(byId(store.doc.scene, 'b').parent).toBeNull();
  });

  it('typed value: one step; runtime entities are not edited', () => {
    const { store } = make(scene(cubeEntity('a', 'A', null)));
    applyEditorScene(store, { op: 'add', entities: [cubeEntity('rt', 'RT', null)] }, 'runtime');
    expect(setEntityValue(store, 'a', ['transform', 't', 1], 2.5)).toBe(true);
    expect(byId(store.doc.scene, 'a').transform.t).toEqual([0, 2.5, 0]);
    expect(setEntityValue(store, 'rt', ['transform', 't', 1], 1)).toBe(false);
    expect(beginValueDrag(store, 'rt', ['transform', 't', 0])).toBeNull();
    expect(store.doc.undo).toHaveLength(1);
  });

  it('a refused value changes nothing and records nothing', () => {
    const w = warn();
    const { store } = make(scene(cubeEntity('a', 'A', null)));
    expect(setEntityValue(store, 'a', ['transform', 't', 1], 'x')).toBe(false);
    expect(byId(store.doc.scene, 'a').transform.t).toEqual([0, 0, 0]);
    expect(store.doc.undo).toHaveLength(0);
    expect(store.doc.open).toBeNull();
    w.mockRestore();
  });

  it('drag-scrub: live updates, ONE undo step back to the value before; cancel rolls back', () => {
    const { store, changes } = make(scene(cubeEntity('a', 'A', null)));
    const d = beginValueDrag(store, 'a', ['transform', 't', 0])!;
    for (let i = 1; i <= 20; i++) d.update(i / 10);
    expect(byId(store.doc.scene, 'a').transform.t[0]).toBe(2);
    expect(changes.filter((c) => c.kind === 'ops')).toHaveLength(20); // live in the output
    d.end();
    d.update(9); // after the end: ignored
    expect(store.doc.undo).toHaveLength(1);
    expect(store.doc.undo[0]!.entries).toHaveLength(1);
    undoEditorScene(store);
    expect(byId(store.doc.scene, 'a').transform.t[0]).toBe(0);
    redoEditorScene(store);
    expect(byId(store.doc.scene, 'a').transform.t[0]).toBe(2);

    const c = beginValueDrag(store, 'a', ['transform', 't', 0])!;
    c.update(5);
    c.update(6);
    c.cancel();
    c.end();
    expect(byId(store.doc.scene, 'a').transform.t[0]).toBe(2);
    expect(store.doc.undo).toHaveLength(1);
    expect(store.doc.open).toBeNull();
  });
});

describe('edits while a drag is open (R412: the drag owns the document until it ends)', () => {
  it('undo / redo mid-drag are ignored: the drag stays ONE step, Escape still restores', () => {
    const { store } = make(scene(cubeEntity('a', 'A', null), cubeEntity('b', 'B', null)));
    expect(renameEntity(store, 'b', 'Bee')).toBe(true); // one real prior step
    const d = beginValueDrag(store, 'a', ['transform', 't', 0], 'Move')!;
    d.update(1);
    d.update(2);
    expect(undoEditorScene(store)).toBe(false); // Cmd+Z while the mouse is held
    expect(redoEditorScene(store)).toBe(false);
    expect(canUndoEditorScene(store)).toBe(false);
    for (let i = 3; i < 10; i++) d.update(i); // the pointer keeps moving
    expect(store.doc.undo).toHaveLength(1);
    expect(byId(store.doc.scene, 'b').name).toBe('Bee');
    d.cancel(); // Escape
    expect(byId(store.doc.scene, 'a').transform.t[0]).toBe(0);
    expect(store.doc.undo).toHaveLength(1);

    const e = beginValueDrag(store, 'a', ['transform', 't', 0], 'Move')!;
    e.update(1);
    undoEditorScene(store);
    e.update(4);
    e.end();
    expect(store.doc.undo).toHaveLength(2); // the rename + exactly one drag step
    expect(store.doc.undo[1]!.label).toBe('Move');
    undoEditorScene(store);
    expect(byId(store.doc.scene, 'a').transform.t[0]).toBe(0);
    expect(byId(store.doc.scene, 'b').name).toBe('Bee');
  });

  it('other edits mid-drag are ignored (not folded into the drag, a refusal never cancels it)', () => {
    const w = warn();
    const { store } = make(scene(cubeEntity('a', 'A', null), cubeEntity('b', 'B', null)));
    const d = beginValueDrag(store, 'a', ['transform', 't', 0], 'Move')!;
    d.update(1);
    expect(editorSceneBusy(store)).toBe(true);
    expect(deleteEntities(store, ['b'])).toBe(false);
    expect(addCube(store, null)).toBeNull();
    expect(duplicateEntities(store, ['b'])).toBeNull();
    expect(renameEntity(store, 'b', 'X')).toBe(false);
    expect(setEntityValue(store, 'b', ['transform', 't', 0], 3)).toBe(false);
    expect(moveEntity(store, 'b', { parent: 'a', before: null }).ok).toBe(false);
    // a second drag (another field / the gizmo) cannot start inside this one
    expect(beginValueDrag(store, 'b', ['transform', 't', 0])).toBeNull();
    expect(ids(store.doc.scene)).toEqual(['a', 'b']);
    d.update(2);
    expect(byId(store.doc.scene, 'a').transform.t[0]).toBe(2); // the drag keeps going
    d.cancel();
    expect(byId(store.doc.scene, 'a').transform.t[0]).toBe(0);
    expect(store.doc.undo).toHaveLength(0);
    expect(editorSceneBusy(store)).toBe(false);
    w.mockRestore();
  });

  it('a drag whose transaction was closed under it (scene reload) stops editing', () => {
    const { store } = make(scene(cubeEntity('a', 'A', null)));
    const d = beginValueDrag(store, 'a', ['transform', 't', 0])!;
    d.update(1);
    loadEditorScene(store, 'main', scene(cubeEntity('a', 'A', null)));
    d.update(2);
    d.update(3);
    d.end();
    d.cancel();
    expect(byId(store.doc.scene, 'a').transform.t[0]).toBe(0);
    expect(store.doc.undo).toHaveLength(0);
    expect(store.doc.open).toBeNull();
  });
});

describe('useEditorScene subscription', () => {
  it('fires on edits and once the scene is ready; the key follows revision and history', () => {
    let current: ReturnType<typeof createEditorScene> | null = null;
    let ready: (() => void) | null = null;
    const cb = vi.fn();
    const off = subscribeEditorSceneView(
      () => current,
      (r) => {
        ready = r;
        return () => (ready = null);
      },
      cb,
    );
    expect(editorSceneKey(current)).toBe('none');
    current = createEditorScene('main', scene());
    ready!();
    expect(cb).toHaveBeenCalledTimes(1);
    const k0 = editorSceneKey(current);
    addCube(current, null);
    expect(cb.mock.calls.length).toBeGreaterThan(1);
    const k1 = editorSceneKey(current);
    expect(k1).not.toBe(k0);
    undoEditorScene(current);
    expect(editorSceneKey(current)).not.toBe(k1);
    loadEditorScene(current, 'main', scene());
    off();
    const n = cb.mock.calls.length;
    addCube(current, null);
    expect(cb.mock.calls.length).toBe(n);
    expect(ready).toBeNull();
  });
});

describe('renameFileRefs (PB06: the open scene follows a Project panel rename)', () => {
  const sdfEntity = (id: string, name: string, map: string): Entity =>
    testEntity({
      id,
      name,
      parent: null,
      transform: { t: [0, 0, 0], r: rot(), s: [1, 1, 1] },
      role: 'sdf',
      data: { map, size: [1, 1, 1], color: [1, 1, 1] },
      components: [],
    });
  const mapOf = (s: Scene, id: string) => (roleDataOf(byId(s, id)) as { map: string }).map;
  const item = { from: 'sdf/a.glsl', to: 'sdf/b.glsl' };

  it('PB07 (Q131): rewrites every reference OUTSIDE the undo history; Undo / Redo do not touch it', () => {
    const { store, changes } = make(
      scene(
        sdfEntity('x', 'X', 'a.glsl'),
        sdfEntity('y', 'Y', 'a.glsl'),
        sdfEntity('z', 'Z', 'c.glsl'),
      ),
    );
    expect(renameFileRefs(store, item)).toEqual({ ok: true, count: 2 });
    expect([
      mapOf(store.doc.scene, 'x'),
      mapOf(store.doc.scene, 'y'),
      mapOf(store.doc.scene, 'z'),
    ]).toEqual(['b.glsl', 'b.glsl', 'c.glsl']);
    // no undo step, no redo; the output and the autosave still hear about it
    expect(store.doc.undo).toHaveLength(0);
    expect(canUndoEditorScene(store)).toBe(false);
    expect(undoEditorScene(store)).toBe(false);
    expect(changes.map((c) => c.kind)).toEqual(['ops', 'commit']);
    expect(mapOf(store.doc.scene, 'x')).toBe('b.glsl');
  });

  it('PB07: earlier edits stay undoable and keep their history; undoing them leaves the reference alone', () => {
    const { store } = make(scene(sdfEntity('x', 'X', 'a.glsl')));
    expect(setEntityValue(store, 'x', ['transform', 't', 0], 5)).toBe(true);
    expect(renameFileRefs(store, item)).toEqual({ ok: true, count: 1 });
    expect(store.doc.undo).toHaveLength(1); // the position edit only
    expect(undoEditorScene(store)).toBe(true);
    expect(byId(store.doc.scene, 'x').transform.t[0]).toBe(0);
    expect(mapOf(store.doc.scene, 'x')).toBe('b.glsl');
    expect(redoEditorScene(store)).toBe(true);
    expect(mapOf(store.doc.scene, 'x')).toBe('b.glsl');
  });

  it('nothing refers to it: no edit, no undo step', () => {
    const { store } = make(scene(sdfEntity('z', 'Z', 'c.glsl')));
    expect(renameFileRefs(store, item)).toEqual({ ok: true, count: 0 });
    expect(canUndoEditorScene(store)).toBe(false);
  });

  it('refused while a drag is open or the scene is playing, and for a name the reference cannot take', () => {
    warn();
    const { store } = make(scene(sdfEntity('x', 'X', 'a.glsl')));
    expect(renameFileRefs(store, { from: 'sdf/a.glsl', to: 'sdf/a b.glsl' })).toMatchObject({
      ok: false,
    });
    const drag = beginValueDrag(store, 'x', ['transform', 't', 0]);
    expect(renameFileRefs(store, item)).toMatchObject({ ok: false });
    drag?.cancel();
    expect(mapOf(store.doc.scene, 'x')).toBe('a.glsl');
    beginPlayEditorScene(store);
    expect(renameFileRefs(store, item)).toMatchObject({
      ok: false,
      reason: expect.stringMatching(/playing/),
    });
    endPlayEditorScene(store);
    expect(renameFileRefs(store, item)).toEqual({ ok: true, count: 1 });
  });

  it('DA2: refused during Play also when only the authored scene, or only the Play copy, names the file', () => {
    const { store } = make(scene(sdfEntity('x', 'X', 'a.glsl'), sdfEntity('y', 'Y', 'c.glsl')));
    beginPlayEditorScene(store);
    expect(deleteEntities(store, ['x'])).toBe(true);
    expect(renameFileRefsProblem(store, item)).toBe('the scene is playing: stop Play first');
    expect(renameFileRefs(store, item)).toMatchObject({ ok: false });
    // a name the authored reference cannot take keeps its own reason
    expect(renameFileRefsProblem(store, { from: 'sdf/a.glsl', to: 'sdf/a b.glsl' })).toMatch(
      /SDF object "X"/,
    );
    // nothing refers to it in either: not refused
    expect(renameFileRefsProblem(store, { from: 'sdf/q.glsl', to: 'sdf/r.glsl' })).toBeNull();
    setEntityValue(store, 'y', rolePathOf(byId(store.doc.scene, 'y'), 'map'), 'q.glsl');
    expect(renameFileRefsProblem(store, { from: 'sdf/q.glsl', to: 'sdf/r.glsl' })).toMatch(
      /playing/,
    );
    endPlayEditorScene(store);
    expect(mapOf(store.doc.scene, 'x')).toBe('a.glsl');
    expect(renameFileRefs(store, item)).toEqual({ ok: true, count: 1 });
  });

  it('DA2: undo / redo of steps made before the rename use the new name', () => {
    const { store } = make(scene(sdfEntity('x', 'X', 'c.glsl')));
    const path = rolePathOf(byId(store.doc.scene, 'x'), 'map');
    setEntityValue(store, 'x', path, 'a.glsl'); // c -> a
    const copy = duplicateEntities(store, ['x'])![0]!;
    setEntityValue(store, 'x', path, 'd.glsl'); // a -> d
    deleteEntities(store, [copy]);
    undoEditorScene(store); // one step to redo
    expect(renameFileRefs(store, item)).toEqual({ ok: true, count: 1 });
    const seen: (string | null)[][] = [];
    const maps = () =>
      ['x', copy].map((id) =>
        store.doc.scene.entities.some((e) => e.id === id) ? mapOf(store.doc.scene, id) : null,
      );
    seen.push(maps());
    while (undoEditorScene(store)) seen.push(maps());
    expect(seen).toEqual([
      ['d.glsl', 'b.glsl'],
      ['b.glsl', 'b.glsl'],
      ['b.glsl', null],
      ['c.glsl', null],
    ]);
    const back: (string | null)[][] = [maps()];
    while (redoEditorScene(store)) back.push(maps());
    expect(back).toEqual([...seen].reverse().concat([['d.glsl', null]]));
  });

  it('DA2: the steps follow also when no object of the scene names the file now, and across Play', () => {
    const { store } = make(scene(sdfEntity('x', 'X', 'a.glsl')));
    deleteEntities(store, ['x']);
    beginPlayEditorScene(store);
    addCube(store, null);
    expect(renameFileRefs(store, item)).toEqual({ ok: true, count: 0 });
    endPlayEditorScene(store);
    undoEditorScene(store);
    expect(mapOf(store.doc.scene, 'x')).toBe('b.glsl');
  });
});
