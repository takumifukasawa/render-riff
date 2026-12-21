import { describe, expect, it } from 'vitest';
import type { Scene } from '@render-riff/scene';
import { applyEditorScene, createEditorScene } from '../scene/scene-store';
import { createSceneSync, linkSceneSync } from '../scene/scene-sync';
import { playDocOf, shownDocOf, shownEntityOf } from './shown-doc';
import { rot, testEntity } from '@render-riff/scene/src/test-builders';

const cube = (id: string, x: number) =>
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

function setup() {
  const store = createEditorScene('main', { version: 8, entities: [] });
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

describe('playDocOf (SA04b)', () => {
  it('RR3 L4: the same inputs give the same document (a redraw copies nothing)', () => {
    const doc = {
      scene: { version: 8, entities: [cube('a', 0)] } as unknown as Scene,
      runtime: { version: 8, entities: [] } as unknown as Scene,
    };
    const held = { a: { transform: { t: [1, 2, 3] as [number, number, number] } } };
    const first = playDocOf(doc, false, undefined, held);
    expect(first).not.toBe(doc);
    expect(playDocOf(doc, false, undefined, held)).toBe(first);
    const next = { a: { transform: { t: [4, 2, 3] as [number, number, number] } } };
    expect(playDocOf(doc, false, undefined, next)).not.toBe(first);
  });

  const doc = {
    scene: { version: 8, entities: [cube('a', 0), cube('b', 3)] } as unknown as Scene,
    runtime: { version: 8, entities: [] } as unknown as Scene,
  };
  it("applies the frame's override patch in Play (the effective pose the picture shows)", () => {
    const out = playDocOf(doc, true, { a: { transform: { t: [0, 1.5, 0] } } });
    expect(out.scene.entities[0]!.transform.t).toEqual([0, 1.5, 0]);
    expect(out.scene.entities[1]).toBe(doc.scene.entities[1]);
    expect(out.runtime).toBe(doc.runtime);
    // the document itself is untouched
    expect(doc.scene.entities[0]!.transform.t).toEqual([0, 0, 0]);
  });
  it('is the document itself in Edit, without a patch, or with an empty one', () => {
    const p = { a: { transform: { t: [0, 1.5, 0] as [number, number, number] } } };
    expect(playDocOf(doc, false, p)).toBe(doc);
    expect(playDocOf(doc, true, undefined)).toBe(doc);
    expect(playDocOf(doc, true, {})).toBe(doc);
  });
});

describe('TBR2: the timeline-held values of the frame (0031 D16)', () => {
  const doc = {
    scene: { version: 8, entities: [cube('a', 0), cube('b', 3)] } as unknown as Scene,
    runtime: { version: 8, entities: [] } as unknown as Scene,
  };
  const held = { a: { transform: { t: [0, 0, 7] as [number, number, number] } } };
  it('Edit Preview (not playing): the gizmo is laid out on the held pose the picture shows', () => {
    const out = playDocOf(doc, false, undefined, held);
    expect(out.scene.entities[0]!.transform.t).toEqual([0, 0, 7]);
    expect(out.scene.entities[1]).toBe(doc.scene.entities[1]);
    expect(out.runtime).toBe(doc.runtime);
  });
  it('Play: script patch first, the held values on top (they are the composed values)', () => {
    const patch = {
      a: {
        transform: {
          t: [9, 9, 9] as [number, number, number],
          s: [2, 2, 2] as [number, number, number],
        },
      },
    };
    const out = playDocOf(doc, true, patch, held);
    expect(out.scene.entities[0]!.transform.t).toEqual([0, 0, 7]);
    expect(out.scene.entities[0]!.transform.s).toEqual([2, 2, 2]);
  });
  it('no held values: unchanged behaviour', () => {
    expect(playDocOf(doc, false, undefined, undefined)).toBe(doc);
    expect(playDocOf(doc, false, undefined, {})).toBe(doc);
  });
  it('shownEntityOf: the inspector reads the patch then the held values of `script.values`', () => {
    const a = doc.scene.entities[0]!;
    expect(shownEntityOf(a, null)).toBe(a);
    expect(shownEntityOf(a, { patch: {} })).toBe(a);
    const shown = shownEntityOf(a, {
      patch: { a: { transform: { s: [3, 3, 3] } } },
      effective: { held, stamp: { 'd\u0000c': 0 } },
    });
    expect(shown.transform.t).toEqual([0, 0, 7]);
    expect(shown.transform.s).toEqual([3, 3, 3]);
  });
});
