import { describe, expect, it } from 'vitest';
import { createModuleRegistry, createScriptRunner } from '@render-riff/scene';
import { rot, testEntity } from '@render-riff/scene/src/test-builders';
import { createTimelineAsset, type DocOp, type TimelineAsset } from '@render-riff/timeline';
import type { TimelineFileEntry, TimelineSnapshot } from '../../../shared/timeline-files';
import type { EngineCommand } from '../host/protocol';
import { createTimelineCore } from '../host/engine-service/timeline-core';
import { opsTimelineMirror, snapshotTimelineMirror } from '../host/engine-service/timeline-mirror';
import {
  applyTimelineSnapshot,
  beginTimelineDocTx,
  commitTimelineDocTx,
  createTimelineDocs,
  editTimelineDoc,
  replaceTimelineDocTx,
  timelineDoc,
  undoTimelineDoc,
} from '../timeline/docs';
import { createSceneMirror, opsSceneMirror, snapshotSceneMirror } from './scene-mirror';
import { applyEditorScene, createEditorScene } from './scene-store';
import {
  createSceneSync,
  docAtSeqSceneSync,
  linkSceneSync,
  onResyncSceneSync,
  unlinkSceneSync,
} from './scene-sync';
import { createTimelineSync, flushTimelineSync, timelineSyncFiles } from './timeline-sync';

const ok = (name: string, rev: number, timeline: TimelineAsset): TimelineFileEntry => ({
  name,
  status: 'ok',
  timeline,
  rev,
});
const snap = (seq: number, ...timelines: TimelineFileEntry[]): TimelineSnapshot => ({
  seq,
  timelines,
});
const setDuration = (d: number): DocOp[] => [{ op: 'set', path: ['duration'], value: d }];
const cube = (id: string) =>
  testEntity({
    id,
    name: id,
    transform: { t: [0, 0, 0], r: rot(), s: [1, 1, 1] },
    role: 'mesh',
    sub: 'cube',
    data: { color: [1, 1, 1] },
  });

/** The editor's scene + timeline syncs wired to an output mirror (as engine-service.ts does). */
function linked(opts: { drop?: (c: EngineCommand) => boolean } = {}) {
  const sent: EngineCommand[] = [];
  const store = createEditorScene('main', { version: 7, entities: [] });
  const docs = createTimelineDocs({ save: async () => ({ rev: 0 }), log: () => {} });
  const deferred: Array<() => void> = [];
  const mirror = createSceneMirror();
  const core = createTimelineCore(
    createScriptRunner({ registry: createModuleRegistry() }).timelineStack,
    () => {},
  );
  let resyncs = 0;
  // eslint-disable-next-line prefer-const
  let scene: ReturnType<typeof createSceneSync>;
  const output = (c: EngineCommand) => {
    if (opts.drop?.(c)) return;
    let r: 'applied' | 'resync' = 'applied';
    if (c.type === 'sceneDoc.snapshot') snapshotSceneMirror(mirror, c);
    else if (c.type === 'sceneDoc.ops') r = opsSceneMirror(mirror, c);
    else if (c.type === 'timelineDoc.snapshot') r = snapshotTimelineMirror(core, mirror, c);
    else if (c.type === 'timelineDoc.ops') r = opsTimelineMirror(core, mirror, c);
    if (r === 'resync') {
      resyncs++;
      onResyncSceneSync(scene, mirror.seq);
    }
  };
  scene = createSceneSync(store, {
    send: (c) => {
      sent.push(structuredClone(c));
      output(structuredClone(c));
      return true;
    },
  });
  const sync = createTimelineSync(scene, docs, (cb) => void deferred.push(cb));
  const runDeferred = () => {
    for (const cb of deferred.splice(0)) cb();
  };
  const outAsset = (name: string) => {
    const e = core.files.get(name);
    return e?.status === 'ok' ? e.timeline : null;
  };
  return {
    store,
    docs,
    scene,
    sync,
    sent,
    mirror,
    core,
    runDeferred,
    outAsset,
    resyncs: () => resyncs,
  };
}

describe('TB3: timeline sync (editor -> output, one seq series)', () => {
  it('a link sends the scene snapshot, then the timeline files at the same seq', () => {
    const t = linked();
    applyTimelineSnapshot(t.docs, snap(1, ok('a', 1, createTimelineAsset(600))));
    t.runDeferred();
    linkSceneSync(t.scene);
    const types = t.sent.map((c) => c.type);
    expect(types).toEqual(['sceneDoc.snapshot', 'timelineDoc.snapshot']);
    const [s, tl] = t.sent as unknown as [{ seq: number }, { seq: number }];
    expect(tl.seq).toBe(s.seq);
    expect(t.outAsset('a')?.duration).toBe(600);
  });

  it('files are null until main told the editor (no false "missing file" on the output)', () => {
    const t = linked();
    linkSceneSync(t.scene);
    expect(t.sent.at(-1)).toMatchObject({ type: 'timelineDoc.snapshot', files: null });
    expect(t.core.filesKnown).toBe(false);
  });

  it('TB5: a first snapshot with 0 files lets the output leave files: null', () => {
    const t = linked();
    linkSceneSync(t.scene);
    expect(t.core.filesKnown).toBe(false);
    applyTimelineSnapshot(t.docs, snap(1));
    t.runDeferred();
    expect(t.sent.at(-1)).toMatchObject({ type: 'timelineDoc.snapshot', files: [] });
    expect(t.core.filesKnown).toBe(true);
  });

  it('scene ops and timeline ops share one counter: each is previous + 1, mirrored in order', () => {
    const t = linked();
    applyTimelineSnapshot(t.docs, snap(1, ok('a', 1, createTimelineAsset(600))));
    linkSceneSync(t.scene);
    t.runDeferred(); // the added file was already in the link snapshot
    const base = t.scene.seq;
    applyEditorScene(t.store, { op: 'add', entities: [cube('c1')] as never });
    editTimelineDoc(t.docs, 'a', setDuration(700));
    applyEditorScene(t.store, { op: 'add', entities: [cube('c2')] as never });
    editTimelineDoc(t.docs, 'a', setDuration(800));
    const batches = t.sent.filter((c) => c.type === 'sceneDoc.ops' || c.type === 'timelineDoc.ops');
    expect(batches.map((c) => [c.type, (c as { seq: number }).seq])).toEqual([
      ['sceneDoc.ops', base + 1],
      ['timelineDoc.ops', base + 2],
      ['sceneDoc.ops', base + 3],
      ['timelineDoc.ops', base + 4],
    ]);
    expect(t.mirror.seq).toBe(base + 4);
    expect(t.mirror.scene.entities.map((e) => e.id)).toEqual(['c1', 'c2']);
    expect(t.outAsset('a')?.duration).toBe(800);
    expect(t.resyncs()).toBe(0);
    // a frame rendered at a timeline seq finds the scene pose of that seq (RF03)
    expect(docAtSeqSceneSync(t.scene, base + 2)?.scene.entities.map((e) => e.id)).toEqual(['c1']);
  });

  it('a drag: every move is one batch (previous inverse + new); undo reaches the output', () => {
    const t = linked();
    applyTimelineSnapshot(t.docs, snap(1, ok('a', 1, createTimelineAsset(600))));
    linkSceneSync(t.scene);
    beginTimelineDocTx(t.docs, 'a', 'replace');
    for (const d of [610, 620, 630]) replaceTimelineDocTx(t.docs, 'a', setDuration(d));
    commitTimelineDocTx(t.docs, 'a');
    expect(t.sent.filter((c) => c.type === 'timelineDoc.ops')).toHaveLength(3);
    expect(t.outAsset('a')?.duration).toBe(630);
    undoTimelineDoc(t.docs, 'a');
    expect(t.outAsset('a')?.duration).toBe(600);
    expect(t.outAsset('a')).toEqual(timelineDoc(t.docs, 'a'));
  });

  it('a file added / removed is one snapshot batch per turn (before any ops of it)', () => {
    const t = linked();
    applyTimelineSnapshot(t.docs, snap(1, ok('a', 1, createTimelineAsset(600))));
    linkSceneSync(t.scene);
    const before = t.scene.seq;
    applyTimelineSnapshot(
      t.docs,
      snap(
        2,
        ok('a', 1, createTimelineAsset(600)),
        ok('b', 3, createTimelineAsset(60)),
        ok('c', 4, createTimelineAsset(90)),
      ),
    );
    // an edit of the new file in the same turn: the snapshot goes first
    editTimelineDoc(t.docs, 'b', setDuration(61));
    t.runDeferred();
    const after = t.sent.slice(2).map((c) => [c.type, (c as { seq: number }).seq]);
    expect(after).toEqual([
      ['timelineDoc.snapshot', before + 1],
      ['timelineDoc.ops', before + 2],
    ]);
    expect(t.outAsset('b')?.duration).toBe(61);
    expect(t.outAsset('c')?.duration).toBe(90);
    // c goes away (b has unsaved edits: kept)
    applyTimelineSnapshot(t.docs, snap(3, ok('a', 1, createTimelineAsset(600))));
    t.runDeferred();
    expect(t.core.files.has('c')).toBe(false);
    expect(t.core.files.has('b')).toBe(true);
    expect(t.mirror.seq).toBe(t.scene.seq);
  });

  it('a lost batch: the output asks for a resync and gets both snapshots back', () => {
    let dropNext = false;
    const t = linked({
      drop: (c) => c.type === 'timelineDoc.ops' && dropNext && !(dropNext = false),
    });
    applyTimelineSnapshot(t.docs, snap(1, ok('a', 1, createTimelineAsset(600))));
    linkSceneSync(t.scene);
    dropNext = true;
    editTimelineDoc(t.docs, 'a', setDuration(700)); // lost
    editTimelineDoc(t.docs, 'a', setDuration(800)); // a gap: resync
    expect(t.resyncs()).toBe(1);
    expect(t.outAsset('a')?.duration).toBe(800);
    expect(t.mirror.seq).toBe(t.scene.seq);
    const tail = t.sent.slice(-2).map((c) => c.type);
    expect(tail).toEqual(['sceneDoc.snapshot', 'timelineDoc.snapshot']);
  });

  it('edits while unlinked are revisions; the next link carries them', () => {
    const t = linked();
    applyTimelineSnapshot(t.docs, snap(1, ok('a', 1, createTimelineAsset(600))));
    linkSceneSync(t.scene);
    unlinkSceneSync(t.scene);
    const seq = t.scene.seq;
    editTimelineDoc(t.docs, 'a', setDuration(900));
    expect(t.scene.seq).toBe(seq + 1);
    const n = t.sent.length;
    flushTimelineSync(t.sync);
    expect(t.sent.length).toBe(n);
    linkSceneSync(t.scene);
    expect(t.outAsset('a')?.duration).toBe(900);
    expect(t.mirror.seq).toBe(seq + 1);
  });

  it('a file that never was valid goes as bad / unreadable; a valid one as the editor document', () => {
    const t = linked();
    applyTimelineSnapshot(
      t.docs,
      snap(
        1,
        { name: 'x', status: 'bad', problems: ['not JSON'], kept: true, rev: 1 },
        { name: 'y', status: 'unreadable', problem: 'EACCES', rev: 2 },
        ok('z', 3, createTimelineAsset(30)),
      ),
    );
    expect(timelineSyncFiles(t.docs)).toEqual([
      { name: 'x', status: 'bad', problems: ['not JSON'], kept: true },
      { name: 'y', status: 'unreadable', problem: 'EACCES' },
      { name: 'z', status: 'ok', timeline: timelineDoc(t.docs, 'z') },
    ]);
  });
});
