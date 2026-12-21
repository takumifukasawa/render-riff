import { describe, expect, it } from 'vitest';
import { createModuleRegistry, createScriptRunner } from '@render-riff/scene';
import { rot, testEntity } from '@render-riff/scene/src/test-builders';
import { createTimelineAsset, type DocOp, type TimelineAsset } from '@render-riff/timeline';
import type { TimelineFileEntry, TimelineSnapshot } from '../../../shared/timeline-files';
import type { EngineCommand } from '../host/protocol';
import { createTimelineCore } from '../host/engine-service/timeline-core';
import {
  opsTimelineMirror,
  sceneSnapshotTimelineMirror,
  snapshotTimelineMirror,
} from '../host/engine-service/timeline-mirror';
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
import {
  applyEditorScene,
  beginPlayEditorScene,
  createEditorScene,
  endPlayEditorScene,
} from './scene-store';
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
function linked(
  opts: {
    drop?: (c: EngineCommand) => boolean;
    after?: (c: EngineCommand) => void;
    save?: (name: string, text: string) => void;
  } = {},
) {
  const sent: EngineCommand[] = [];
  const store = createEditorScene('main', { version: 8, entities: [] });
  const timers: Array<() => void> = [];
  const docs = createTimelineDocs({
    save: async (name, text) => {
      opts.save?.(name, text);
      return { rev: 0 };
    },
    log: () => {},
    setTimer: (cb) => timers.push(cb),
    clearTimer: () => {},
  });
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
    if (c.type === 'sceneDoc.snapshot') {
      snapshotSceneMirror(mirror, c);
      r = sceneSnapshotTimelineMirror(core, mirror, c);
    } else if (c.type === 'sceneDoc.ops') r = opsSceneMirror(mirror, c);
    else if (c.type === 'timelineDoc.snapshot') r = snapshotTimelineMirror(core, mirror, c);
    else if (c.type === 'timelineDoc.ops') r = opsTimelineMirror(core, mirror, c);
    // each message is its own task on the output: a frame may run between two of them
    opts.after?.(c);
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
  const runTimers = () => {
    for (const cb of timers.splice(0)) cb();
  };
  return {
    store,
    docs,
    runTimers,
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
  it('a link sends the scene snapshot carrying the timeline files (one message)', () => {
    const t = linked();
    applyTimelineSnapshot(t.docs, snap(1, ok('a', 1, createTimelineAsset(600))));
    t.runDeferred();
    linkSceneSync(t.scene);
    const types = t.sent.map((c) => c.type);
    expect(types).toEqual(['sceneDoc.snapshot']);
    expect(t.sent[0]).toMatchObject({ timelines: [{ name: 'a', status: 'ok' }] });
    expect(t.outAsset('a')?.duration).toBe(600);
  });

  it('files are null until main told the editor (no false "missing file" on the output)', () => {
    const t = linked();
    linkSceneSync(t.scene);
    expect(t.sent.at(-1)).toMatchObject({ type: 'sceneDoc.snapshot', timelines: null });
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
    const after = t.sent.slice(1).map((c) => [c.type, (c as { seq: number }).seq]);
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

  it('a lost batch: the output asks for a resync and gets the files back in the snapshot', () => {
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
    expect(t.sent.at(-1)).toMatchObject({ type: 'sceneDoc.snapshot', timelines: [{ name: 'a' }] });
  });

  it('RB3: a resync never lets the output reach the seq with the old timeline files', () => {
    // a frame between two messages reports the mirror's seq: `afterSeq` waits resolve at it
    let dropNext = false;
    const seen: Array<{ seq: number | null; duration: number | undefined }> = [];
    const t: ReturnType<typeof linked> = linked({
      drop: (c) => c.type === 'timelineDoc.ops' && dropNext && !(dropNext = false),
      after: () => seen.push({ seq: t.mirror.seq, duration: t.outAsset('a')?.duration }),
    });
    applyTimelineSnapshot(t.docs, snap(1, ok('a', 1, createTimelineAsset(600))));
    linkSceneSync(t.scene);
    dropNext = true;
    editTimelineDoc(t.docs, 'a', setDuration(700)); // lost
    editTimelineDoc(t.docs, 'a', setDuration(800)); // a gap: resync
    const s = t.scene.seq;
    expect(t.resyncs()).toBe(1);
    const atS = seen.filter((x) => x.seq !== null && x.seq >= s);
    expect(atS.length).toBeGreaterThan(0);
    expect(atS.map((x) => x.duration)).toEqual(atS.map(() => 800));
  });

  it('RB3 (B1-2): a timeline edit made in Play stays after Stop (document, output, file)', () => {
    const saved: string[] = [];
    const t = linked({ save: (_n, text) => saved.push(text) });
    applyTimelineSnapshot(t.docs, snap(1, ok('a', 1, createTimelineAsset(600))));
    linkSceneSync(t.scene);
    t.runDeferred();
    beginPlayEditorScene(t.store);
    editTimelineDoc(t.docs, 'a', setDuration(900));
    expect(t.outAsset('a')?.duration).toBe(900);
    endPlayEditorScene(t.store);
    t.runDeferred();
    expect(timelineDoc(t.docs, 'a')?.duration).toBe(900);
    expect(t.outAsset('a')?.duration).toBe(900);
    expect(t.mirror.seq).toBe(t.scene.seq);
    expect(t.resyncs()).toBe(0);
    t.runTimers(); // the autosave
    expect(saved.map((x) => (JSON.parse(x) as { duration: number }).duration)).toEqual([900]);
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
