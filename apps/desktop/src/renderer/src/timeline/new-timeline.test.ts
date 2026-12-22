import { describe, expect, it, vi } from 'vitest';
import {
  TIMELINE_DIRECTOR_COMPONENT,
  defaultTimelineDirectorData,
  type Entity,
  type Scene,
} from '@render-riff/scene';
import { createTimelineAsset } from '@render-riff/timeline';
import type { TimelineSnapshot } from '../../../shared/timeline-files';
import { beginPlayEditorScene, createEditorScene, undoEditorScene } from '../scene/scene-store';
import { entityOfPreset } from '../scene/scene-tree';
import { applyTimelineSnapshot, createTimelineDocs } from './docs';
import { createNewTimeline, newTimelineName, newTimelinePlan } from './new-timeline';
import { mainDirector } from './panel-model';

/** TB7c (decision 0029 §7, U9): New timeline = the file + (Edit) a director, one scene step. */

const withDirector = (id: string, timeline: string): Entity => {
  const e = entityOfPreset('empty', id, id.toUpperCase(), null);
  e.components = [
    ...e.components,
    {
      id: `c-${id}`,
      type: TIMELINE_DIRECTOR_COMPONENT,
      data: { ...defaultTimelineDirectorData(), timeline },
    },
  ];
  return e;
};
const plain = (id: string): Entity => entityOfPreset('empty', id, id.toUpperCase(), null);
const sceneOf = (...entities: Entity[]): Scene => ({ version: 8, entities });

function setup(scene: Scene, existing: string[] = []) {
  const files = new Set(existing);
  const snap = (): TimelineSnapshot => ({
    seq: files.size + 1,
    timelines: [...files].map((name, i) => ({
      name,
      status: 'ok' as const,
      timeline: createTimelineAsset(24000 * 10),
      rev: i + 1,
    })),
  });
  const docs = createTimelineDocs({
    save: () => Promise.resolve({ rev: 1 }),
    get: () => Promise.resolve(snap()),
    log: () => {},
  });
  applyTimelineSnapshot(docs, snap());
  const create = vi.fn((name: string) => {
    files.add(name);
    return Promise.resolve({ rev: 1 });
  });
  const store = createEditorScene('main', scene);
  return { docs, store, create, editing: { seq: () => 7, create } };
}

describe('newTimelineName / newTimelinePlan', () => {
  it('takes the first free name', () => {
    expect(newTimelineName([])).toBe('timeline');
    expect(newTimelineName(['timeline', 'timeline-2'])).toBe('timeline-3');
  });

  it('an empty director of the selected entity, else of the panel, else a new entity', () => {
    const scene = sceneOf(withDirector('d1', 'intro'), withDirector('d2', ''), plain('a'));
    expect(newTimelinePlan(scene, 'd2', null)).toEqual({
      kind: 'assign',
      entity: 'd2',
      component: 'c-d2',
    });
    expect(newTimelinePlan(scene, 'd1', null)).toEqual({ kind: 'entity' });
    const empty = { entity: 'd2', component: 'c-d2', timeline: '', data: {} };
    expect(newTimelinePlan(scene, 'a', empty).kind).toBe('assign');
    expect(newTimelinePlan(scene, 'a', null)).toEqual({ kind: 'entity' });
  });
});

describe('createNewTimeline', () => {
  it('Edit, no empty director: the file and a new "Timeline" entity in ONE undo step', async () => {
    const t = setup(sceneOf(withDirector('d1', 'intro')), ['intro', 'timeline']);
    const r = await createNewTimeline({
      docs: t.docs,
      editing: t.editing,
      store: t.store,
      names: ['intro', 'timeline'],
      selected: null,
      panelDirector: mainDirector(t.store.doc.scene),
    });
    expect(r.name).toBe('timeline-2');
    expect(r.note).toBeNull();
    expect(t.create).toHaveBeenCalledWith('timeline-2', {});
    expect(t.docs.files.has('timeline-2')).toBe(true);
    const added = t.store.doc.scene.entities.at(-1)!;
    expect(added.name).toBe('Timeline');
    const dir = added.components.find((c) => c.type === TIMELINE_DIRECTOR_COMPONENT)!;
    expect((dir.data as { timeline: string }).timeline).toBe('timeline-2');
    expect(r.choice).toEqual({ kind: 'director', entity: added.id, component: dir.id });
    expect(t.store.doc.undo).toHaveLength(1);
    undoEditorScene(t.store);
    expect(t.store.doc.scene.entities).toHaveLength(1);
    expect(t.docs.files.has('timeline-2')).toBe(true); // the file stays (not undoable)
  });

  it('Edit, the selected entity has an empty director: the file goes there', async () => {
    const t = setup(sceneOf(withDirector('d2', '')));
    const r = await createNewTimeline({
      docs: t.docs,
      editing: t.editing,
      store: t.store,
      names: [],
      selected: 'd2',
      panelDirector: null,
    });
    expect(r.choice).toEqual({ kind: 'director', entity: 'd2', component: 'c-d2' });
    expect(mainDirector(t.store.doc.scene)?.timeline).toBe('timeline');
    expect(t.store.doc.undo).toHaveLength(1);
  });

  it('Play: only the file, and the note says why', async () => {
    const t = setup(sceneOf(plain('a')));
    beginPlayEditorScene(t.store);
    const before = t.store.doc.scene;
    const r = await createNewTimeline({
      docs: t.docs,
      editing: t.editing,
      store: t.store,
      names: [],
      selected: 'a',
      panelDirector: null,
    });
    expect(r.choice).toEqual({ kind: 'file', name: 'timeline' });
    expect(r.note).toMatch(/Play/);
    expect(t.store.doc.scene).toBe(before);
    expect(t.create).toHaveBeenCalledTimes(1);
  });

  it('a refused file creation rejects and changes no scene', async () => {
    const t = setup(sceneOf(plain('a')));
    t.create.mockImplementationOnce(() => Promise.reject(new Error('disk full')));
    await expect(
      createNewTimeline({
        docs: t.docs,
        editing: t.editing,
        store: t.store,
        names: [],
        selected: null,
        panelDirector: null,
      }),
    ).rejects.toThrow(/disk full/);
    expect(t.store.doc.undo).toHaveLength(0);
  });
});
