import { describe, expect, it } from 'vitest';
import { applyEditorScene, createEditorScene } from '../scene/scene-store';
import { createSceneSync, linkSceneSync } from '../scene/scene-sync';
import { shownDocOf } from './shown-doc';

const cube = (id: string, x: number) => ({
  id,
  name: id,
  parent: null,
  transform: { t: [x, 0, 0], r: [0, 0, 0, 1], s: [1, 1, 1] },
  actor: { type: 'mesh', sub: 'cube', data: { color: [1, 1, 1] } },
  components: [],
});

function setup() {
  const store = createEditorScene('main', { version: 5, entities: [] });
  const sync = createSceneSync(store, { send: () => true });
  linkSceneSync(sync);
  applyEditorScene(store, { op: 'add', entities: [cube('a', 0)] as never }); // 1
  applyEditorScene(store, {
    op: 'set',
    id: 'a',
    path: ['transform', 't'],
    value: [1, 0, 0],
  } as never); // 2
  applyEditorScene(store, {
    op: 'set',
    id: 'a',
    path: ['transform', 't'],
    value: [2, 0, 0],
  } as never); // 3
  return { store, sync };
}

describe('shownDocOf (RF03)', () => {
  it('uses the document of the frame on screen', () => {
    const { store, sync } = setup();
    const x = (seq: number) =>
      shownDocOf(store.doc, sync, seq, 'a').scene.entities.find((e) => e.id === 'a')!.transform
        .t[0];
    expect(x(1)).toBe(0);
    expect(x(2)).toBe(1);
    expect(x(3)).toBe(2);
  });

  it('falls back to the current document', () => {
    const { store, sync } = setup();
    expect(shownDocOf(store.doc, sync, null, 'a')).toBe(store.doc);
    expect(shownDocOf(store.doc, sync, 999, 'a')).toBe(store.doc);
    expect(shownDocOf(store.doc, null, 2, 'a')).toBe(store.doc);
    // the selected entity is not in the shown document yet (just added)
    expect(shownDocOf(store.doc, sync, 0, 'a')).toBe(store.doc);
  });
});
