// SC03: every hierarchy / inspector edit is one transaction (one undo step) through the store;
// refused edits change nothing and record nothing; a drag-scrub is one coalesced step and Escape
// (cancel) puts the value back. The editor hook re-renders on changes (subscribeEditorSceneView).
import { describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_ENTITY_IDS,
  defaultScene,
  validateScene,
  type Entity,
  type Scene,
} from '@render-riff/scene';
import {
  addCube,
  addEntity,
  beginValueDrag,
  deleteEntities,
  duplicateEntities,
  moveEntity,
  renameEntity,
  setComponentEnabled,
  setEntityValue,
} from './scene-edits';
import { cubeEntity } from './scene-tree';
import {
  applyEditorScene,
  canUndoEditorScene,
  createEditorScene,
  editorSceneBusy,
  loadEditorScene,
  redoEditorScene,
  subscribeEditorScene,
  undoEditorScene,
  type SceneChange,
} from './scene-store';
import { editorSceneKey, subscribeEditorSceneView } from './use-editor-scene';

const scene = (...entities: Entity[]): Scene => ({ version: 1, entities });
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
  it('component on / off (SC05): one undo step, absent vfxLane.enabled written explicitly', () => {
    const s0 = defaultScene();
    delete s0.entities[0]!.components.vfxLane!.enabled; // absent = on
    const { store } = make(s0);
    expect(setComponentEnabled(store, 'grid', 'grid', false)).toBe(true);
    expect(byId(store.doc.scene, 'grid').components.grid).toEqual({ enabled: false });
    expect(store.doc.undo).toHaveLength(1);
    expect(setComponentEnabled(store, 'particles', 'vfxLane', false)).toBe(true);
    expect(byId(store.doc.scene, 'particles').components.vfxLane).toEqual({
      lane: 'free-particles',
      enabled: false,
    });
    expect(setComponentEnabled(store, 'capture-source', 'captureSource', false)).toBe(true);
    expect(store.doc.undo).toHaveLength(3);
    undoEditorScene(store);
    undoEditorScene(store);
    // undo puts the key back to absent, not to true
    expect(byId(store.doc.scene, 'particles').components.vfxLane).toEqual({
      lane: 'free-particles',
    });
    undoEditorScene(store);
    expect(byId(store.doc.scene, 'grid').components.grid).toEqual({ enabled: true });
    redoEditorScene(store);
    expect(byId(store.doc.scene, 'grid').components.grid).toEqual({ enabled: false });
    // no-ops and refusals record nothing
    const n = store.doc.undo.length;
    expect(setComponentEnabled(store, 'grid', 'grid', false)).toBe(false); // unchanged
    expect(setComponentEnabled(store, 'grid', 'mesh', true)).toBe(false); // no such component
    expect(setComponentEnabled(store, 'nope', 'grid', true)).toBe(false);
    expect(store.doc.undo).toHaveLength(n);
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
    expect(byId(store.doc.scene, b).components.mesh).toEqual({
      primitive: 'cube',
      color: [0.8, 0.8, 0.8],
    });
    expect(store.doc.undo).toHaveLength(3);
    undoEditorScene(store);
    expect(ids(store.doc.scene)).toEqual([a, b]);
    expect(c).toBeTruthy();
  });

  it('Add > Light / Grid / Particles / Capture Source (R412): a deleted default comes back as it was', () => {
    const { store } = make(defaultScene());
    const def = (id: string) => structuredClone(byId(defaultScene(), id));
    const kinds = [
      ['directionalLight', DEFAULT_ENTITY_IDS.sun],
      ['grid', DEFAULT_ENTITY_IDS.grid],
      ['particles', DEFAULT_ENTITY_IDS.particles],
      ['captureSource', DEFAULT_ENTITY_IDS.captureSource],
    ] as const;
    for (const [, id] of kinds) expect(deleteEntities(store, [id])).toBe(true);
    expect(store.doc.scene.entities).toHaveLength(0);
    for (const [kind, id] of kinds) {
      // the default's own id is free again: the entity is the default one (id, name, transform)
      expect(addEntity(store, kind, null)).toBe(id);
      expect(byId(store.doc.scene, id)).toEqual(def(id));
    }
    expect(store.doc.undo).toHaveLength(8); // one step each
    // a second one: a fresh (never reserved) id, a unique name, the same components
    const reserved = new Set<string>(Object.values(DEFAULT_ENTITY_IDS));
    for (const [kind, id] of kinds) {
      const n = addEntity(store, kind, null)!;
      expect(reserved.has(n)).toBe(false);
      const e = byId(store.doc.scene, n);
      expect(e.name).toBe(`${def(id).name} 1`);
      expect(e.components).toEqual(def(id).components);
    }
    undoEditorScene(store);
    expect(store.doc.scene.entities).toHaveLength(7);
  });

  it('Add > Point Light: a point light above the origin; under a parent when given', () => {
    const { store } = make(scene(cubeEntity('a', 'A', null)));
    const id = addEntity(store, 'pointLight', 'a')!;
    const e = byId(store.doc.scene, id);
    expect(e.name).toBe('Point Light');
    expect(e.parent).toBe('a');
    expect(e.components.light).toMatchObject({ kind: 'point', color: [1, 1, 1] });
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
