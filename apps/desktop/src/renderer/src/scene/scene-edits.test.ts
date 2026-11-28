// SC03: every hierarchy / inspector edit is one transaction (one undo step) through the store;
// refused edits change nothing and record nothing; a drag-scrub is one coalesced step and Escape
// (cancel) puts the value back. The editor hook re-renders on changes (subscribeEditorSceneView).
import { describe, expect, it, vi } from 'vitest';
import type { Entity, Scene } from '@render-riff/scene';
import {
  addCube,
  beginValueDrag,
  deleteEntities,
  duplicateEntities,
  moveEntity,
  renameEntity,
  setEntityValue,
} from './scene-edits';
import { cubeEntity } from './scene-tree';
import {
  applyEditorScene,
  createEditorScene,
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
