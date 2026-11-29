import { describe, expect, it } from 'vitest';
import type { Entity, Scene, SceneOp } from '@render-riff/scene';
import { createInProcessTransport } from '../host/transport';
import { createSceneAutosave, flushSceneAutosave } from './scene-autosave';
import { createSceneMirror, opsSceneMirror, snapshotSceneMirror } from './scene-mirror';
import {
  applyEditorScene,
  authoredEditorScene,
  beginEditorScene,
  beginPlayEditorScene,
  canUndoEditorScene,
  createEditorScene,
  endPlayEditorScene,
  loadEditorScene,
  playingEditorScene,
  subscribeEditorScene,
  undoEditorScene,
  type SceneChange,
} from './scene-store';
import { createSceneSync, linkSceneSync, onResyncSceneSync } from './scene-sync';

const quiet = { warn: () => {}, error: () => {} };
const tick = () => new Promise((r) => setTimeout(r, 0));
const ent = (id: string): Entity => ({
  id,
  name: id,
  parent: null,
  transform: { t: [0, 0, 0], r: [0, 0, 0, 1], s: [1, 1, 1] },
  actor: { type: 'empty', data: {} },
  components: {},
});
const scene = (...entities: Entity[]): Scene => ({ version: 4, entities });
const setX = (id: string, x: number): SceneOp => ({
  op: 'set',
  id,
  path: ['transform', 't', 0],
  value: x,
});
const xOf = (s: Scene, id: string) => s.entities.find((e) => e.id === id)!.transform.t[0];

function linked(start: Scene) {
  const { client, endpoint } = createInProcessTransport({ log: quiet });
  const mirror = createSceneMirror();
  endpoint.onCommand('sceneDoc.snapshot', (s) => void snapshotSceneMirror(mirror, s));
  endpoint.onCommand('sceneDoc.ops', (m) => {
    if (opsSceneMirror(mirror, m) === 'resync')
      endpoint.emit({ type: 'sceneDoc.resync', seq: mirror.seq });
  });
  const store = createEditorScene('main', start);
  const sync = createSceneSync(store, { send: (c) => client.send(c) });
  client.on('sceneDoc.resync', (e) => onResyncSceneSync(sync, e.seq));
  return { store, sync, mirror };
}

describe('Play override in the editor store (P404)', () => {
  it('Play edits reach the output, Stop restores the authored scene there; undo covers only Play', async () => {
    const { store, sync, mirror } = linked(scene(ent('a')));
    linkSceneSync(sync);
    applyEditorScene(store, setX('a', 1), 'scene', 'Move'); // an Edit-time edit
    const changes: SceneChange['kind'][] = [];
    subscribeEditorScene(store, (c) => changes.push(c.kind));
    expect(playingEditorScene(store)).toBe(false);
    beginPlayEditorScene(store);
    expect(playingEditorScene(store)).toBe(true);
    expect(canUndoEditorScene(store)).toBe(false); // the Edit history is not undoable in Play
    applyEditorScene(store, setX('a', 9), 'scene', 'Move');
    applyEditorScene(store, { op: 'add', entities: [ent('r')] }, 'runtime');
    await tick();
    expect(xOf(mirror.scene, 'a')).toBe(9);
    expect(xOf(authoredEditorScene(store), 'a')).toBe(1);
    endPlayEditorScene(store);
    await tick();
    expect(playingEditorScene(store)).toBe(false);
    expect(xOf(store.doc.scene, 'a')).toBe(1);
    expect(xOf(mirror.scene, 'a')).toBe(1); // a snapshot of the authored scene
    expect(mirror.runtime.entities).toEqual([]);
    expect(changes).toContain('play');
    // the Edit history is back
    expect(undoEditorScene(store)).toBe(true);
    expect(xOf(store.doc.scene, 'a')).toBe(0);
  });

  it('Play-time edits are never autosaved; an Edit-time edit pending at Play is saved as authored', async () => {
    const timers = new Map<number, () => void>();
    let id = 0;
    const saved: Scene[] = [];
    const store = createEditorScene('main', scene(ent('a')));
    const a = createSceneAutosave(store, {
      save: async (_n, s) => void saved.push(s),
      setTimer: (cb) => (timers.set(++id, cb), id),
      clearTimer: (t) => void timers.delete(t as number),
    });
    applyEditorScene(store, setX('a', 2)); // pending
    beginPlayEditorScene(store);
    applyEditorScene(store, setX('a', 7));
    beginEditorScene(store, 'drag', { coalesce: true });
    applyEditorScene(store, setX('a', 8));
    await flushSceneAutosave(a);
    expect(saved).toHaveLength(1);
    expect(xOf(saved[0]!, 'a')).toBe(2); // the authored value, not the Play override
    await flushSceneAutosave(a);
    expect(saved).toHaveLength(1); // Play edits leave nothing pending
    endPlayEditorScene(store);
    await flushSceneAutosave(a);
    expect(saved).toHaveLength(1); // Stop changes nothing on disk
  });

  it('loading a scene while playing leaves Play (the loaded scene is authored)', () => {
    const store = createEditorScene('main', scene(ent('a')));
    const kinds: string[] = [];
    subscribeEditorScene(store, (c) =>
      kinds.push(c.kind === 'play' ? `play:${c.playing}` : c.kind),
    );
    beginPlayEditorScene(store);
    loadEditorScene(store, 'other', scene(ent('z')));
    expect(playingEditorScene(store)).toBe(false);
    expect(store.doc.scene.entities[0]!.id).toBe('z');
    expect(kinds).toEqual(['play:true', 'play:false', 'reset']);
  });

  it('begin / end are idempotent', () => {
    const store = createEditorScene('main', scene(ent('a')));
    endPlayEditorScene(store);
    beginPlayEditorScene(store);
    const authored = authoredEditorScene(store);
    beginPlayEditorScene(store);
    expect(authoredEditorScene(store)).toBe(authored);
    endPlayEditorScene(store);
    expect(playingEditorScene(store)).toBe(false);
  });
});
