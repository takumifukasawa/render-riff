// @vitest-environment jsdom
// PF03 (review authz F3, completeness F7): only a drag that started on a Project panel item of
// this window is accepted (a foreign drag with the same MIME type is refused, its data never
// read); "Place in Scene" is the Hierarchy-root drop (one undo step, the new actor selected).
import { describe, expect, it } from 'vitest';
import { defaultScene } from '@render-riff/scene';
import { canUndoEditorScene, createEditorScene, undoEditorScene } from '../scene/scene-store';
import { getAppSelection, getSelection } from '../selection/selection';
import { selectedEntityIds } from '../hierarchy/hierarchy-state';
import {
  FOREIGN_DRAG_REASON,
  dropProject,
  endProjectDrag,
  overProjectDrop,
  placeProjectItem,
  startProjectDrag,
  type DragLike,
} from './project-dnd';
import { PROJECT_ITEM_MIME, encodeDragPayload } from './project-drop';
import { roleTypeOf } from '@render-riff/scene/src/test-builders';

function fakeDrag(data: Record<string, string> = {}): DragLike & { dataTransfer: DataTransfer } {
  const store = new Map(Object.entries(data));
  const dt = {
    get types() {
      return [...store.keys()];
    },
    setData: (t: string, v: string) => void store.set(t, v),
    getData: (t: string) => store.get(t) ?? '',
    dropEffect: 'none',
    effectAllowed: 'all',
  } as unknown as DataTransfer;
  return {
    dataTransfer: dt,
    currentTarget: document.createElement('div'),
    preventDefault: () => {},
  };
}

describe('PF03 authz F3: in-window drags only', () => {
  it('a drag with the MIME type that did not start here is refused, whatever its data says', () => {
    endProjectDrag();
    const store = createEditorScene('main', defaultScene());
    const before = store.doc.scene.entities.length;
    const e = fakeDrag({
      [PROJECT_ITEM_MIME]: encodeDragPayload({ kind: 'lut', path: 'luts/warm.cube' }),
    });
    expect(overProjectDrop(e, { kind: 'hierarchy', parent: null }, store)).toEqual({
      ok: false,
      reason: FOREIGN_DRAG_REASON,
    });
    expect((e.currentTarget as HTMLElement).dataset['projectDrop']).toBe('refused');
    expect(dropProject(e, { kind: 'hierarchy', parent: null }, store)?.ok).toBe(false);
    expect(store.doc.scene.entities.length).toBe(before);
  });

  it('a drag started on an item of this window is accepted and adds one actor', () => {
    const store = createEditorScene('main', defaultScene());
    const before = store.doc.scene.entities.length;
    const e = fakeDrag();
    startProjectDrag(e, { kind: 'sdf', path: 'sdf/blob.glsl' });
    expect(overProjectDrop(e, { kind: 'hierarchy', parent: null }, store)?.ok).toBe(true);
    expect(dropProject(e, { kind: 'hierarchy', parent: null }, store)?.ok).toBe(true);
    expect(store.doc.scene.entities.length).toBe(before + 1);
    // the drag is over: a later foreign drop is refused again
    expect(overProjectDrop(e, { kind: 'hierarchy', parent: null }, store)?.ok).toBe(false);
  });

  it('a non-Project drag is left to others', () => {
    const store = createEditorScene('main', defaultScene());
    expect(
      overProjectDrop(fakeDrag({ 'text/plain': 'x' }), { kind: 'hierarchy', parent: null }, store),
    ).toBeNull();
  });
});

describe('PF03 completeness F7: Place in Scene', () => {
  it('an SDF map / LUT: one undo step, the new actor selected, at the root', () => {
    const store = createEditorScene('main', defaultScene());
    const before = store.doc.scene.entities.length;
    expect(placeProjectItem({ kind: 'lut', path: 'luts/warm.cube' }, store).ok).toBe(true);
    const added = store.doc.scene.entities.at(-1)!;
    expect(store.doc.scene.entities.length).toBe(before + 1);
    expect(added.parent).toBeNull();
    expect(roleTypeOf(added)).toBe('postProcess');
    expect(selectedEntityIds(getSelection(getAppSelection()))).toEqual([added.id]);
    expect(canUndoEditorScene(store)).toBe(true);
    undoEditorScene(store);
    expect(store.doc.scene.entities.length).toBe(before);
  });
  it('anything else, or no scene yet: the reason, nothing added', () => {
    const store = createEditorScene('main', defaultScene());
    const before = store.doc.scene.entities.length;
    expect(placeProjectItem({ kind: 'shader', path: 'default/a.glsl' }, store).ok).toBe(false);
    expect(placeProjectItem({ kind: 'lut', path: '../x.cube' }, store).ok).toBe(false);
    expect(placeProjectItem({ kind: 'sdf', path: 'sdf/a.glsl' }, null)).toEqual({
      ok: false,
      reason: 'the scene is still loading',
    });
    expect(store.doc.scene.entities.length).toBe(before);
  });
});
