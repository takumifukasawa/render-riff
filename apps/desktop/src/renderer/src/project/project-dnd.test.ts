// @vitest-environment jsdom
// PF03 (review authz F3, completeness F7): only a drag that started on a Project panel item of
// this window is accepted (a foreign drag with the same MIME type is refused, its data never
// read); "Place in Scene" is the Hierarchy-root drop (one undo step, the new actor selected).
import { describe, expect, it, vi } from 'vitest';
import { defaultScene } from '@render-riff/scene';
import { canUndoEditorScene, createEditorScene, undoEditorScene } from '../scene/scene-store';
import { getAppSelection, getSelection } from '../selection/selection';
import { selectedEntityIds } from '../hierarchy/hierarchy-state';
import {
  FOREIGN_DRAG_REASON,
  dropOsFiles,
  dropProject,
  endProjectDrag,
  overProjectDrop,
  placeProjectItem,
  startProjectDrag,
  textureDropProps,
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

describe('M4U: images', () => {
  it('files of the OS: images go to textures/, audio to audio/, the rest is named', async () => {
    const importer = (dir: string) =>
      vi.fn(async (paths: readonly string[]) => ({
        ok: true as const,
        imported: paths.map((from) => ({ from, file: `${dir}${from}` })),
        skipped: [],
      }));
    const [textures, audio] = [importer('textures'), importer('audio')];
    const paths = ['/a.PNG', '/b.wav', '/c.txt'];
    window.api = {
      audioFiles: { pathsOf: () => paths, importFiles: audio },
      textures: { importFiles: textures },
    } as never;
    try {
      const e = fakeDrag({ Files: '' });
      Object.assign(e.dataTransfer, { files: [] });
      expect(await dropOsFiles(e)).toMatchObject({
        imported: [{ file: 'textures/a.PNG' }, { file: 'audio/b.wav' }],
        skipped: [{ from: '/c.txt', reason: expect.stringContaining('not an image') }],
      });
      audio.mockResolvedValueOnce({ ok: false, reason: 'no' } as never);
      expect(await dropOsFiles(e)).toMatchObject({
        imported: [{ file: 'textures/a.PNG' }],
        skipped: [{ from: '/c.txt' }, { from: '/b.wav', reason: 'no' }],
      });
    } finally {
      delete (window as { api?: unknown }).api;
    }
  });

  it('a texture row takes a texture of the panel and nothing else', () => {
    const take = vi.fn();
    const drop = (kind: 'texture' | 'lut', path: string, to: typeof take | null = take) => {
      const e = fakeDrag();
      startProjectDrag(e, { kind, path });
      const props = textureDropProps(to);
      props.onDragOver(e);
      const mark = (e.currentTarget as HTMLElement).dataset['projectDrop'];
      props.onDrop(e);
      endProjectDrag();
      return mark;
    };
    expect(drop('lut', 'luts/a.cube')).toBe('refused');
    expect(drop('texture', 'textures/a.png', null)).toBe('refused');
    expect(take).not.toHaveBeenCalled();
    expect(drop('texture', 'textures/a.png')).toBe('ok');
    expect(take.mock.calls).toEqual([['a.png']]);
  });
});
