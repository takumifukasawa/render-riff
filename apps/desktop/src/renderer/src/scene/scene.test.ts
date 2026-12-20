import { describe, expect, it } from 'vitest';
import type { Entity, Scene, SceneOp } from '@render-riff/scene';
import { createInProcessTransport } from '../host/transport';
import { createSceneAutosave, flushSceneAutosave } from './scene-autosave';
import { autosavesScene, resavesOnBoot, sceneLoadEntry } from './scene-boot';
import type { SceneLoadOrigin } from '../../../shared/preload-api';
import {
  createSceneMirror,
  opsSceneMirror,
  restoreSceneMirror,
  snapshotSceneMirror,
} from './scene-mirror';
import {
  applyEditorScene,
  beginEditorScene,
  cancelEditorScene,
  canUndoEditorScene,
  clearRuntimeEditorScene,
  commitEditorScene,
  createEditorScene,
  loadEditorScene,
  redoEditorScene,
  undoEditorScene,
} from './scene-store';
import { createSceneSync, linkSceneSync, onResyncSceneSync, unlinkSceneSync } from './scene-sync';
import { roleSpec, rot, testEntity, withRole } from '@render-riff/scene/src/test-builders';

const quiet = { warn: () => {}, error: () => {} };
const tick = () => new Promise((r) => setTimeout(r, 0));
const ent = (id: string, parent: string | null = null): Entity =>
  testEntity({
    id,
    name: id,
    parent,
    transform: { t: [0, 0, 0], r: rot(), s: [1, 1, 1] },
    role: 'empty',
    data: {},
    components: [],
  });
const scene = (...entities: Entity[]): Scene => ({ version: 7, entities });
const cube = (id: string): Entity =>
  withRole({ ...ent(id), components: [] }, roleSpec('mesh', 'cube', { color: [1, 1, 1] }));
const setX = (id: string, x: number): SceneOp => ({
  op: 'set',
  id,
  path: ['transform', 't', 0],
  value: x,
});

/** Editor store + sync wired to an output mirror through the in-process transport (cloning). */
function linked(start: Scene = scene()) {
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
  return { store, sync, mirror, endpoint };
}

describe('editor -> output scene sync', () => {
  it('snapshot on link, then op batches; the mirror follows edits, undo and redo', async () => {
    const { store, sync, mirror } = linked(scene(ent('a')));
    applyEditorScene(store, { op: 'add', entities: [cube('c1')] }); // before the link: not sent
    linkSceneSync(sync);
    await tick();
    expect(mirror.source).toBe('editor');
    expect(mirror.scene).toEqual(store.doc.scene);
    beginEditorScene(store, 'drag', { coalesce: true });
    for (let i = 1; i <= 10; i++) applyEditorScene(store, setX('c1', i));
    await tick();
    expect(mirror.scene.entities[1]!.transform.t[0]).toBe(10); // live during the drag
    commitEditorScene(store);
    applyEditorScene(store, { op: 'reparent', id: 'c1', parent: 'a' });
    applyEditorScene(store, { op: 'add', entities: [ent('spark')] }, 'runtime');
    await tick();
    expect(mirror.scene).toEqual(store.doc.scene);
    expect(mirror.runtime).toEqual(store.doc.runtime);
    undoEditorScene(store);
    undoEditorScene(store);
    await tick();
    expect(mirror.scene).toEqual(store.doc.scene);
    expect(mirror.scene.entities[1]!.transform.t[0]).toBe(0);
    redoEditorScene(store);
    await tick();
    expect(mirror.scene).toEqual(store.doc.scene);
    expect(mirror.seq).toBe(sync.seq);
  });

  it('a gap makes the output ask for a snapshot, which repairs it', async () => {
    const { store, sync, mirror } = linked(scene(ent('a')));
    linkSceneSync(sync);
    await tick();
    unlinkSceneSync(sync); // e.g. edits while the output reloads ...
    applyEditorScene(store, setX('a', 3));
    sync.seq += 5; // ... and a batch that went missing
    sync.linked = true;
    applyEditorScene(store, setX('a', 4));
    await tick(); // mirror: resync -> editor sends a snapshot
    await tick();
    expect(mirror.scene).toEqual(store.doc.scene);
    expect(mirror.seq).toBe(sync.seq);
  });

  it('a scene reload sends a snapshot (runtime layer cleared)', async () => {
    const { store, sync, mirror } = linked(scene(ent('a')));
    linkSceneSync(sync);
    applyEditorScene(store, { op: 'add', entities: [ent('r')] }, 'runtime');
    loadEditorScene(store, 'other', scene(ent('z')));
    await tick();
    expect(mirror.name).toBe('other');
    expect(mirror.scene).toEqual(scene(ent('z')));
    expect(mirror.runtime.entities).toEqual([]);
  });
});

describe('Restart: the runtime layer (C403)', () => {
  it('clearRuntimeEditorScene empties the runtime layer through runtime ops: the mirror follows, the authored scene, the history and the autosave stay', async () => {
    const { store, sync, mirror } = linked(scene(ent('a')));
    const saves: Scene[] = [];
    const autosave = createSceneAutosave(store, {
      save: async (_n, sc) => void saves.push(sc),
      setTimer: () => 0,
      clearTimer: () => {},
    });
    linkSceneSync(sync);
    applyEditorScene(store, setX('a', 2)); // an authored edit, not saved yet
    applyEditorScene(
      store,
      { op: 'add', entities: [ent('r'), ent('r2', 'r'), ent('s')] },
      'runtime',
    );
    await tick();
    expect(mirror.runtime.entities.map((e) => e.id)).toEqual(['r', 'r2', 's']);
    const snapSeq = sync.snapshotSeq;
    clearRuntimeEditorScene(store);
    await tick();
    expect(store.doc.runtime.entities).toEqual([]);
    expect(mirror.runtime.entities).toEqual([]);
    expect(sync.snapshotSeq).toBe(snapSeq); // ops, not a snapshot
    expect(mirror.scene).toEqual(store.doc.scene); // the edit in memory is still there
    expect(store.doc.scene.entities[0]!.transform.t[0]).toBe(2);
    expect(canUndoEditorScene(store)).toBe(true); // the history is untouched (no undo step)
    expect(store.doc.undo).toHaveLength(1);
    expect(autosave.pending).toBe(true); // the unsaved edit is still saved later
    clearRuntimeEditorScene(store); // empty: nothing to send
    await tick();
    expect(mirror.seq).toBe(sync.seq);
    await flushSceneAutosave(autosave);
    expect(saves.at(-1)!.entities[0]!.transform.t[0]).toBe(2);
  });
});

describe('output scene mirror', () => {
  it('refuses an invalid snapshot and batches before any snapshot', () => {
    const m = createSceneMirror();
    expect(opsSceneMirror(m, { seq: 1, layer: 'scene', ops: [] })).toBe('resync');
    expect(
      snapshotSceneMirror(m, {
        name: 'main',
        seq: 0,
        scene: scene(ent('a', 'missing')),
        runtime: scene(),
      }),
    ).toBe(false);
    expect(
      snapshotSceneMirror(m, {
        name: 'main',
        seq: 0,
        scene: scene(ent('a')),
        runtime: scene(ent('a')),
      }),
    ).toBe(false); // ids unique across layers
    // R411 (review 4b A4): a name last-good could not keep is refused here already
    expect(
      snapshotSceneMirror(m, { name: '../x', seq: 0, scene: scene(ent('a')), runtime: scene() }),
    ).toBe(false);
    expect(m.source).toBe('none');
  });
  it('an op that does not apply asks for a resync and changes nothing', () => {
    const m = createSceneMirror();
    snapshotSceneMirror(m, { name: 'main', seq: 0, scene: scene(ent('a')), runtime: scene() });
    expect(opsSceneMirror(m, { seq: 1, layer: 'scene', ops: [{ op: 'remove', id: 'x' }] })).toBe(
      'resync',
    );
    expect(m.seq).toBe(0);
    expect(opsSceneMirror(m, { seq: 1, layer: 'scene', ops: [{ op: 'remove', id: 'a' }] })).toBe(
      'applied',
    );
    expect(m.scene.entities).toEqual([]);
  });
  it('starts from last-good only until the editor speaks', () => {
    const m = createSceneMirror();
    expect(restoreSceneMirror(m, { name: 'main', scene: scene(ent('lg')) })).toBe(true);
    expect(m.source).toBe('last-good');
    expect(opsSceneMirror(m, { seq: 1, layer: 'scene', ops: [] })).toBe('resync');
    snapshotSceneMirror(m, { name: 'main', seq: 0, scene: scene(ent('ed')), runtime: scene() });
    expect(restoreSceneMirror(m, { name: 'main', scene: scene(ent('lg')) })).toBe(false);
    expect(m.scene.entities[0]!.id).toBe('ed');
  });
});

describe('scene autosave', () => {
  const fakeTimers = () => {
    const timers = new Map<number, () => void>();
    let id = 0;
    return {
      timers,
      setTimer: (cb: () => void) => (timers.set(++id, cb), id),
      clearTimer: (t: unknown) => void timers.delete(t as number),
      fire: () => {
        const cbs = [...timers.values()];
        timers.clear();
        for (const cb of cbs) cb();
      },
    };
  };

  it('debounces scene changes, waits for a transaction to commit, never saves the runtime layer', async () => {
    const t = fakeTimers();
    const saved: Scene[] = [];
    const store = createEditorScene('main', scene(ent('a')));
    const a = createSceneAutosave(store, {
      save: async (_n, s) => void saved.push(s),
      setTimer: t.setTimer,
      clearTimer: t.clearTimer,
    });
    applyEditorScene(store, { op: 'add', entities: [ent('r')] }, 'runtime');
    expect(t.timers.size).toBe(0);
    applyEditorScene(store, setX('a', 1));
    applyEditorScene(store, setX('a', 2));
    expect(t.timers.size).toBe(1); // one debounce for both
    beginEditorScene(store, 'drag', { coalesce: true });
    applyEditorScene(store, setX('a', 3));
    expect(t.timers.size).toBe(0); // the drag holds the save back
    commitEditorScene(store);
    expect(t.timers.size).toBe(1);
    t.fire();
    await a.chain;
    expect(saved).toHaveLength(1);
    expect(saved[0]!.entities[0]!.transform.t[0]).toBe(3);
    expect(saved[0]!.entities.map((e) => e.id)).toEqual(['a']); // no runtime entity
  });

  it('flush saves at once (pagehide), also mid-drag; nothing pending = no save', async () => {
    const saved: Scene[] = [];
    const store = createEditorScene('main', scene(ent('a')));
    const a = createSceneAutosave(store, { save: async (_n, s) => void saved.push(s) });
    await flushSceneAutosave(a);
    expect(saved).toHaveLength(0);
    beginEditorScene(store, 'drag', { coalesce: true });
    applyEditorScene(store, setX('a', 7));
    await flushSceneAutosave(a);
    expect(saved).toHaveLength(1);
    cancelEditorScene(store);
    await flushSceneAutosave(a);
    expect(saved).toHaveLength(2);
    expect(saved[1]!.entities[0]!.transform.t[0]).toBe(0);
  });

  it('a failed save stays pending and is retried by the next flush', async () => {
    let fail = true;
    const saved: Scene[] = [];
    const store = createEditorScene('main', scene(ent('a')));
    const a = createSceneAutosave(store, {
      save: async (_n, s) => {
        if (fail) throw new Error('disk full');
        saved.push(s);
      },
      onError: () => {},
    });
    applyEditorScene(store, setX('a', 1));
    await flushSceneAutosave(a);
    expect(a.pending).toBe(true);
    fail = false;
    await flushSceneAutosave(a);
    expect(saved).toHaveLength(1);
  });

  it('a flush sends the latest save at once while an earlier save is still in flight (R412)', async () => {
    // pagehide during a debounced save's round trip: the page may die before that save answers,
    // so the flush must not wait for it (main serialises the writes per file, in send order)
    const sent: number[] = [];
    let answerFirst!: () => void;
    const store = createEditorScene('main', scene(ent('a')));
    const a = createSceneAutosave(store, {
      save: (_n, s) => {
        sent.push(s.entities[0]!.transform.t[0]);
        return sent.length === 1 ? new Promise<void>((r) => (answerFirst = r)) : Promise.resolve();
      },
    });
    applyEditorScene(store, setX('a', 1));
    const first = flushSceneAutosave(a); // the debounce fired; main has not answered yet
    applyEditorScene(store, setX('a', 2));
    const last = flushSceneAutosave(a); // pagehide
    expect(sent).toEqual([1, 2]); // both IPC messages left synchronously
    let done = false;
    void last.then(() => (done = true));
    await Promise.resolve();
    await Promise.resolve();
    expect(done).toBe(false); // the chain still covers the first save
    answerFirst();
    await first;
    await last;
    expect(done).toBe(true);
    expect(a.saves).toBe(2);
  });

  it('a save that throws synchronously is reported and stays pending', async () => {
    const errors: unknown[] = [];
    const store = createEditorScene('main', scene(ent('a')));
    const a = createSceneAutosave(store, {
      save: () => {
        throw new Error('no api');
      },
      onError: (e) => void errors.push(e),
    });
    applyEditorScene(store, setX('a', 1));
    await flushSceneAutosave(a);
    expect(errors).toHaveLength(1);
    expect(a.pending).toBe(true);
  });

  it('a load is not saved back', async () => {
    const saved: Scene[] = [];
    const store = createEditorScene('main', scene(ent('a')));
    const a = createSceneAutosave(store, { save: async (_n, s) => void saved.push(s) });
    applyEditorScene(store, setX('a', 1));
    loadEditorScene(store, 'main', scene(ent('b')));
    await flushSceneAutosave(a);
    expect(saved).toHaveLength(0);
  });
});

describe('scene boot (SC05)', () => {
  const scene: Scene = { version: 7, entities: [] };
  it("saves main's substitute for a bad file once, never the renderer's empty fallback", () => {
    const r = (origin: SceneLoadOrigin, problem?: string) =>
      resavesOnBoot({ name: 'main', scene, origin, ...(problem ? { problem } : {}) });
    expect(r('last-good', 'bad')).toBe(true);
    expect(r('default', 'bad')).toBe(true);
    expect(r('empty', 'load failed')).toBe(false);
    expect(r('empty')).toBe(false);
    expect(r('file')).toBe(false);
    expect(r('created')).toBe(false);
    // R411 (review 4b A2): a file main could not read (or back up) is never saved over
    expect(r('unreadable', 'could not be read (EACCES)')).toBe(false);
  });
  it('a scene that must not be saved gets no autosave (R411)', () => {
    expect(autosavesScene({ name: 'main', scene, origin: 'unreadable', problem: 'x' })).toBe(false);
    expect(autosavesScene({ name: 'main', scene, origin: 'empty', problem: 'ipc' })).toBe(false);
    expect(autosavesScene({ name: 'main', scene, origin: 'file' })).toBe(true);
    expect(autosavesScene({ name: 'main', scene, origin: 'default', problem: 'bad' })).toBe(true);
  });
  it('tells the Console why the file was not used: an error when edits are not saved (R411)', () => {
    expect(sceneLoadEntry({ name: 'main', scene, origin: 'file' })).toBeNull();
    expect(
      sceneLoadEntry({ name: 'main', scene, origin: 'unreadable', problem: 'could not be read' }),
    ).toMatchObject({
      level: 'error',
      source: 'file',
      message: expect.stringMatching(/NOT saved/),
    });
    expect(
      sceneLoadEntry({ name: 'main', scene, origin: 'last-good', problem: 'is unusable' }),
    ).toMatchObject({ level: 'warn', source: 'file' });
  });
});
