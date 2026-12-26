/**
 * SA07: "Keep after Stop": marks chosen during Play are written to the authored scene on Stop as
 * one undoable transaction; every other Play edit is dropped as before (P404).
 */
import { describe, expect, it } from 'vitest';
import type { Entity, Scene, SceneOp } from '@render-riff/scene';
import {
  applyEditorScene,
  beginPlayEditorScene,
  canUndoEditorScene,
  createEditorScene,
  endPlayEditorScene,
  loadEditorScene,
  setKeepEditorScene,
  subscribeEditorScene,
  undoEditorScene,
  type SceneChange,
} from './scene-store';
import { appSceneRegistry } from './app-registry';
import { keepFieldsOf, keepProblem, setKeepAfterStop } from './scene-keep';
import { roleDataOf, rolePathOf, rot, testEntity } from '@render-riff/scene/src/test-builders';

const ent = (id: string, x = 0): Entity =>
  testEntity({
    id,
    name: id,
    parent: null,
    transform: { t: [x, 0, 0], r: rot(), s: [1, 1, 1] },
    role: 'mesh',
    sub: 'cube',
    data: { color: [1, 1, 1] },
    components: [],
  });
const scene = (...entities: Entity[]): Scene => ({ version: 8, entities });
const setX = (id: string, x: number): SceneOp => ({
  op: 'set',
  id,
  path: ['transform', 't'],
  value: [x, 0, 0],
});
const color = (id: string, c: number[]): SceneOp => ({
  op: 'set',
  id,
  path: rolePathOf('mesh', 'color'),
  value: c,
});
const xOf = (s: Scene, id: string) => s.entities.find((e) => e.id === id)!.transform.t[0];

describe('Keep after Stop (SA07)', () => {
  it('Stop writes the marked Play edits, drops the others, as one undo step', () => {
    const store = createEditorScene('main', scene(ent('a'), ent('b')));
    beginPlayEditorScene(store);
    applyEditorScene(store, [setX('a', 4), setX('b', 7), color('a', [0, 1, 0])]);
    setKeepEditorScene(store, { id: 'a', path: ['transform', 't'] });
    expect(store.keeps).toHaveLength(1);
    const r = endPlayEditorScene(store);
    expect(r).toEqual({ kept: 1, skipped: [] });
    expect(xOf(store.doc.scene, 'a')).toBe(4); // kept
    expect(xOf(store.doc.scene, 'b')).toBe(0); // dropped
    expect(roleDataOf(store.doc.scene.entities[0]!)['color']).toEqual([1, 1, 1]); // dropped
    expect(store.keeps).toEqual([]);
    // one undoable step, labelled
    expect(store.doc.undo).toHaveLength(1);
    expect(store.doc.undo[0]!.label).toBe('Keep after Stop');
    expect(undoEditorScene(store)).toBe(true);
    expect(xOf(store.doc.scene, 'a')).toBe(0);
    expect(canUndoEditorScene(store)).toBe(false);
  });

  it('M2b-3: a mesh value the scene does not store is stored at Stop', () => {
    const bare = ent('a');
    delete roleDataOf(bare)['color'];
    const store = createEditorScene('main', scene(bare));
    const path = (...keys: string[]) => rolePathOf('mesh', ...keys);
    beginPlayEditorScene(store);
    for (const keys of [['color'], ['params', 'roughness'], ['material']])
      setKeepAfterStop(store, { id: 'a', path: path(...keys) });
    // a name neither the scene nor the material has
    expect(keepProblem(store, { id: 'a', path: path('params', 'nope') })).toMatch(/no value at/);
    // a Play edit, and what a script wrote last
    applyEditorScene(store, [{ op: 'set', id: 'a', path: path('material'), value: 'gold' }]);
    const id = store.doc.scene.entities[0]!.components[0]!.id;
    const patch = { a: { components: { [id]: { data: { params: { roughness: 0.7 } } } } } };
    expect(endPlayEditorScene(store, { patch: patch as never })).toEqual({ kept: 2, skipped: [] });
    expect(roleDataOf(store.doc.scene.entities[0]!)).toEqual({
      kind: 'cube',
      material: 'gold',
      params: { roughness: 0.7 },
    });
    expect(store.doc.undo).toHaveLength(1);
  });

  it('M4S: the same for an SDF object', () => {
    const data = { map: 'm.glsl', size: [1, 1, 1] };
    const ball = testEntity({ id: 's', name: 's', role: 'sdf', data });
    const store = createEditorScene('main', scene(ball));
    const id = ball.components[0]!.id;
    const path = (...keys: string[]) => ['components', id, 'data', ...keys];
    beginPlayEditorScene(store);
    for (const keys of [['material'], ['params', 'metallic']])
      setKeepAfterStop(store, { id: 's', path: path(...keys) });
    applyEditorScene(store, [{ op: 'set', id: 's', path: path('material'), value: 'gold' }]);
    const patch = { s: { components: { [id]: { data: { params: { metallic: 1 } } } } } };
    expect(endPlayEditorScene(store, { patch: patch as never })).toEqual({ kept: 2, skipped: [] });
    expect(store.doc.scene.entities[0]!.components[0]!.data).toEqual({
      ...data,
      material: 'gold',
      params: { metallic: 1 },
    });
  });

  it('a script-driven value is the effective one (the patch), not the Play copy', () => {
    const store = createEditorScene('main', scene(ent('a', 1)));
    beginPlayEditorScene(store);
    setKeepEditorScene(store, { id: 'a', path: ['transform', 't'] });
    endPlayEditorScene(store, { patch: { a: { transform: { t: [9, 8, 7] } } } });
    expect(store.doc.scene.entities[0]!.transform.t).toEqual([9, 8, 7]);
  });

  it('SA05c: a script-driven component prop (one key or the whole data) is kept with its effective value', () => {
    // a registered component type (the kept ops are validated against the registry)
    const orbit = appSceneRegistry.components.get('orbit')!.defaultData();
    const withSpin = (): Entity => ({
      ...ent('a'),
      components: [{ id: 'sp', type: 'orbit', data: orbit }],
    });
    const patch = { a: { components: { sp: { data: { distance: 7 } } } } };
    for (const path of [
      ['components', 'sp', 'data', 'distance'],
      ['components', 'sp', 'data'],
    ]) {
      const store = createEditorScene('main', scene(withSpin()));
      beginPlayEditorScene(store);
      setKeepEditorScene(store, { id: 'a', path });
      expect(endPlayEditorScene(store, { patch })).toEqual({ kept: 1, skipped: [] });
      expect(store.doc.scene.entities[0]!.components[0]!.data).toEqual({ ...orbit, distance: 7 });
    }
  });

  it('marks toggle, work in Play only and are emitted', () => {
    const store = createEditorScene('main', scene(ent('a')));
    const seen: SceneChange[] = [];
    subscribeEditorScene(store, (c) => seen.push(c));
    const m = { id: 'a', path: ['transform', 't'] };
    expect(setKeepEditorScene(store, m)).toEqual([]); // Edit: nothing to keep
    beginPlayEditorScene(store);
    expect(setKeepEditorScene(store, m)).toHaveLength(1);
    expect(setKeepEditorScene(store, m)).toEqual([]); // flipped off
    expect(seen.filter((c) => c.kind === 'keep')).toHaveLength(2);
    setKeepEditorScene(store, m, true);
    endPlayEditorScene(store); // nothing changed: nothing written, marks gone
    expect(store.doc.undo).toHaveLength(0);
    expect(store.keeps).toEqual([]);
  });

  it('a mark of an entity that is gone is skipped and reported', () => {
    const store = createEditorScene('main', scene(ent('a')));
    beginPlayEditorScene(store);
    applyEditorScene(store, { op: 'add', entities: [ent('n', 2)] });
    setKeepEditorScene(store, { id: 'n', path: ['transform', 't'] });
    const r = endPlayEditorScene(store);
    expect(r?.kept).toBe(0);
    expect(r?.skipped.map((m) => m.id)).toEqual(['n']);
    expect(store.doc.scene.entities.map((e) => e.id)).toEqual(['a']);
  });

  it('a scene load while playing drops the marks (another scene)', () => {
    const store = createEditorScene('main', scene(ent('a')));
    beginPlayEditorScene(store);
    applyEditorScene(store, setX('a', 5));
    setKeepEditorScene(store, { id: 'a', path: ['transform', 't'] });
    loadEditorScene(store, 'other', scene(ent('a')));
    expect(xOf(store.doc.scene, 'a')).toBe(0);
    expect(store.keeps).toEqual([]);
  });
});

describe('keepFieldsOf (RV02: what the output unthrottles)', () => {
  it('names driven fields, structural prefixes (trailing dot) and resolves a component index', () => {
    const sc = {
      version: 8,
      entities: [{ ...ent('a'), components: [{ id: 'sp', type: 'spin', data: { speed: 1 } }] }],
    } as Scene;
    const f = (path: (string | number)[]) => keepFieldsOf([{ id: 'a', path }], sc);
    expect(f(['transform', 't'])).toEqual([{ id: 'a', field: 'transform.t' }]);
    expect(f(['transform', 't', 1])).toEqual([{ id: 'a', field: 'transform.t' }]);
    expect(f(['transform'])).toEqual([{ id: 'a', field: 'transform.' }]);
    expect(f(['actor'])).toEqual([]); // V604: no `actor` (the role is a component)
    expect(f(rolePathOf('mesh'))).toEqual([{ id: 'a', field: 'components.c-mesh.data.' }]);
    expect(f(['components'])).toEqual([{ id: 'a', field: 'components.' }]);
    expect(f(['components', 'sp'])).toEqual([{ id: 'a', field: 'components.sp.' }]);
    expect(f(['components', 'sp', 'data'])).toEqual([{ id: 'a', field: 'components.sp.data.' }]);
    expect(f(['components', 0, 'data', 'speed'])).toEqual([
      { id: 'a', field: 'components.sp.data.speed' },
    ]);
    expect(f(['components', 0])).toEqual([{ id: 'a', field: 'components.sp.' }]);
    expect(f(['name'])).toEqual([]);
    // SB07: nested data: a leaf or a group (the group's driven fields lie under it)
    expect(f(rolePathOf('postProcess', 'bloom', 'intensity'))).toEqual([
      { id: 'a', field: 'components.c-postProcess.data.bloom.intensity' },
    ]);
    expect(f(rolePathOf('postProcess', 'bloom'))).toEqual([
      { id: 'a', field: 'components.c-postProcess.data.bloom' },
    ]);
    expect(f(['components', 'sp', 'data', 'cfg', 'size'])).toEqual([
      { id: 'a', field: 'components.sp.data.cfg.size' },
    ]);
  });
});

describe('keepProblem (V6R01)', () => {
  it('an actor path names the new form, as ops do', () => {
    const store = createEditorScene('main', scene(ent('a')));
    beginPlayEditorScene(store);
    expect(keepProblem(store, { id: 'a', path: ['actor', 'data', 'color'] })).toBe(
      'actor.data.color: use components.<id>.data...; the role is the primary component',
    );
    expect(keepProblem(store, { id: 'a', path: ['nothing'] })).toBe('a has no value at nothing');
  });
});
