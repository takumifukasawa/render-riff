import { describe, expect, it } from 'vitest';
import type { EngineCommand } from '../host/protocol';
import {
  applyEditorScene,
  beginPlayEditorScene,
  createEditorScene,
  endPlayEditorScene,
  loadEditorScene,
} from './scene-store';
import {
  SCENE_SYNC_POSE_RING,
  createSceneSync,
  docAtSeqSceneSync,
  linkSceneSync,
  onResyncSceneSync,
} from './scene-sync';
import { rot, testEntity } from '@render-riff/scene/src/test-builders';

const cube = (id: string) =>
  testEntity({
    id,
    name: id,
    parent: null,
    transform: { t: [0, 0, 0], r: rot(), s: [1, 1, 1] },
    role: 'mesh',
    sub: 'cube',
    data: { color: [1, 1, 1] },
    components: [],
  });

function synced() {
  const sent: EngineCommand[] = [];
  const store = createEditorScene('main', { version: 7, entities: [] });
  const sync = createSceneSync(store, {
    send: (c) => {
      sent.push(c);
      return true;
    },
  });
  const snapshots = () => sent.filter((c) => c.type === 'sceneDoc.snapshot').length;
  return { store, sync, sent, snapshots };
}

describe('scene sync resync requests (R413, review 4b F5)', () => {
  it('answers a resync with a snapshot', () => {
    const { store, sync, snapshots } = synced();
    linkSceneSync(sync);
    applyEditorScene(store, { op: 'add', entities: [cube('a')] as never });
    expect(snapshots()).toBe(1);
    onResyncSceneSync(sync, 0); // the output lost batch 1
    expect(snapshots()).toBe(2);
  });

  it('ignores a resync that predates the last snapshot sent (that snapshot answers it)', () => {
    const { store, sync, snapshots } = synced();
    linkSceneSync(sync); // snapshot at seq 0
    applyEditorScene(store, { op: 'add', entities: [cube('a')] as never }); // seq 1
    applyEditorScene(store, { op: 'add', entities: [cube('b')] as never }); // seq 2
    onResyncSceneSync(sync, 0); // answered: snapshot at seq 2
    expect(snapshots()).toBe(2);
    // the output asked again before it saw that snapshot (an older request in flight)
    onResyncSceneSync(sync, 0);
    onResyncSceneSync(sync, 1);
    onResyncSceneSync(sync, null);
    expect(snapshots()).toBe(2);
    // a scene reload sends a snapshot too (a new revision, R703 C5): requests from before it are
    // answered by it
    loadEditorScene(store, 'other', { version: 7, entities: [] }); // seq 3
    expect(snapshots()).toBe(3);
    onResyncSceneSync(sync, 1);
    expect(snapshots()).toBe(3);
    // the output applied the snapshot (seq 3) and then lost a later batch: answered
    applyEditorScene(store, { op: 'add', entities: [cube('c')] as never }); // seq 4
    onResyncSceneSync(sync, 3);
    expect(snapshots()).toBe(4);
  });
});

describe('document per batch (RF03)', () => {
  it('keeps the document after each batch, replaced by a snapshot', () => {
    const { store, sync } = synced();
    linkSceneSync(sync); // snapshot at seq 0
    const d0 = store.doc.scene;
    expect(docAtSeqSceneSync(sync, 0)?.scene).toBe(d0);
    applyEditorScene(store, { op: 'add', entities: [cube('a')] as never }); // 1
    const d1 = store.doc.scene;
    applyEditorScene(store, { op: 'add', entities: [cube('b')] as never }); // 2
    expect(docAtSeqSceneSync(sync, 1)?.scene).toBe(d1);
    expect(docAtSeqSceneSync(sync, 1)?.scene.entities.map((e) => e.id)).toEqual(['a']);
    expect(docAtSeqSceneSync(sync, 2)?.scene).toBe(store.doc.scene);
    expect(docAtSeqSceneSync(sync, 3)).toBeNull();
    expect(docAtSeqSceneSync(sync, null)).toBeNull();
    expect(docAtSeqSceneSync(sync, undefined)).toBeNull();
    // a snapshot (scene load) drops the older poses
    loadEditorScene(store, 'other', { version: 7, entities: [] });
    expect(docAtSeqSceneSync(sync, 1)).toBeNull();
    expect(docAtSeqSceneSync(sync, 3)?.scene).toBe(store.doc.scene);
  });

  it('forgets batches older than the ring', () => {
    const { store, sync } = synced();
    linkSceneSync(sync);
    for (let i = 0; i < SCENE_SYNC_POSE_RING + 5; i++)
      applyEditorScene(store, { op: 'add', entities: [cube(`e${i}`)] as never });
    expect(sync.recent.length).toBe(SCENE_SYNC_POSE_RING);
    expect(docAtSeqSceneSync(sync, 1)).toBeNull();
    expect(docAtSeqSceneSync(sync, sync.seq)).not.toBeNull();
  });
});

describe('scene revision (AI03: scene.apply hands `seq` to the caller)', () => {
  it('counts every change of the document, linked or not; the next snapshot carries it', () => {
    const { store, sync, sent } = synced();
    applyEditorScene(store, { op: 'add', entities: [cube('a')] as never });
    applyEditorScene(store, { op: 'add', entities: [cube('b')] as never });
    expect(sync.seq).toBe(2);
    expect(sent).toEqual([]); // not linked: nothing sent
    linkSceneSync(sync);
    expect(sent[0]).toMatchObject({ type: 'sceneDoc.snapshot', seq: 2 });
    applyEditorScene(store, { op: 'add', entities: [cube('c')] as never });
    expect(sent[1]).toMatchObject({ type: 'sceneDoc.ops', seq: 3 });
  });
});

describe('seq of Play / Stop / reset and the epoch (R703)', () => {
  it('Play, Stop and a scene reset are revisions: afterSeq can wait for them', () => {
    const { store, sync, sent } = synced();
    linkSceneSync(sync);
    applyEditorScene(store, { op: 'add', entities: [cube('a')] as never }); // 1
    expect(sync.seq).toBe(1);
    loadEditorScene(store, 'other', { version: 7, entities: [] });
    expect(sync.seq).toBe(2);
    const last = sent.filter((c) => c.type === 'sceneDoc.snapshot').at(-1);
    expect(last).toMatchObject({ seq: 2 });
  });

  it('Play and Stop each advance seq and send a snapshot with it', () => {
    const { store, sync, sent } = synced();
    linkSceneSync(sync);
    const snaps = () =>
      sent.filter((c) => c.type === 'sceneDoc.snapshot').map((c) => (c as { seq: number }).seq);
    beginPlayEditorScene(store);
    endPlayEditorScene(store);
    expect(snaps()).toEqual([0, 1, 2]);
    expect(sync.seq).toBe(2);
  });

  it('counts while unlinked too (the next snapshot carries it)', () => {
    const { store, sync } = synced();
    loadEditorScene(store, 'other', { version: 7, entities: [] });
    expect(sync.seq).toBe(1);
  });

  it('starts at the page base (an editor reload starts a higher epoch)', () => {
    const store = createEditorScene('main', { version: 7, entities: [] });
    const sync = createSceneSync(store, { send: () => true }, 5 * 16_777_216);
    applyEditorScene(store, { op: 'add', entities: [cube('a')] as never });
    expect(sync.seq).toBe(5 * 16_777_216 + 1);
  });
});
