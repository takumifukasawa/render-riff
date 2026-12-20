/**
 * TB3 (decision 0029 §3): EDITOR window -> output window timeline documents, on the scene sync's
 * port and seq counter (one series; host/engine-service/timeline-mirror.ts is the other end). The
 * editor is the output's only source of timeline files (main no longer sends them there).
 *
 * - The files ride in the scene snapshot of every new link and resync (`sceneDoc.snapshot.timelines`,
 *   RB3: one message, so the output never shows that seq with the old files).
 * - `timelineDoc.snapshot {seq, files}` as a new batch when a file appeared or went away or the
 *   editor first learned the files (TB5: `loaded`, also with 0 files: the output leaves
 *   `files: null`) (one per task turn however many changed). `files` is null until the editor
 *   knows them (main's first snapshot).
 * - `timelineDoc.ops {seq, name, ops}` for every change of a document (edit, drag move = the
 *   previous move's inverse + the new ops, undo / redo, takeover), seq = previous + 1.
 *
 * Every change is a revision, linked or not (`timeline.apply` hands its seq to the caller); while
 * the link is down nothing is sent and the next link's snapshot carries the files.
 */
import type { TimelineAsset } from '@render-riff/timeline';
import type { TimelineFileEntry } from '../../../shared/timeline-files';
import type { EngineCommand } from '../host/protocol';
import { subscribeTimelineDocs, type TimelineDocs } from '../timeline/docs';
import { nextSeqSceneSync, type SceneSync } from './scene-sync';

export type TimelineSync = {
  readonly scene: SceneSync;
  readonly docs: TimelineDocs;
  /** A file was added / removed since the last snapshot batch (sent before the next ops). */
  dirty: boolean;
  unsubscribe: () => void;
};

/** The files as the output mirrors them (null: not known yet). */
export function timelineSyncFiles(docs: TimelineDocs): TimelineFileEntry[] | null {
  if (docs.seq === 0) return null;
  const out: TimelineFileEntry[] = [];
  for (const f of docs.files.values()) {
    // a file with a valid version is the editor's document, whatever is on disk now
    if (f.history)
      out.push({ name: f.name, status: 'ok', timeline: f.history.doc as TimelineAsset });
    else if (f.disk?.status === 'bad')
      out.push({ name: f.name, status: 'bad', problems: [...f.disk.problems], kept: true });
    else if (f.disk)
      out.push({ name: f.name, status: 'unreadable', problem: f.disk.problems[0] ?? '' });
  }
  return out.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

const send = (t: TimelineSync, cmd: EngineCommand): void => {
  if (!t.scene.deps.send(cmd)) t.scene.linked = false; // refused: the next link sends a snapshot
};

/** The files at the current seq (a new batch: `flushTimelineSync`). */
export function sendSnapshotTimelineSync(t: TimelineSync): void {
  if (!t.scene.linked) return;
  send(t, { type: 'timelineDoc.snapshot', seq: t.scene.seq, files: timelineSyncFiles(t.docs) });
}

/** A file appeared / went away: one snapshot batch (a new seq). */
export function flushTimelineSync(t: TimelineSync): void {
  if (!t.dirty) return;
  t.dirty = false;
  nextSeqSceneSync(t.scene);
  sendSnapshotTimelineSync(t);
}

export function createTimelineSync(
  scene: SceneSync,
  docs: TimelineDocs,
  defer: (cb: () => void) => void = queueMicrotask,
): TimelineSync {
  const t: TimelineSync = { scene, docs, dirty: false, unsubscribe: () => {} };
  const unsub = subscribeTimelineDocs(docs, (c) => {
    if (c.kind === 'added' || c.kind === 'removed' || c.kind === 'loaded') {
      if (!t.dirty) defer(() => flushTimelineSync(t));
      t.dirty = true;
      return;
    }
    if (c.kind !== 'ops' || c.ops.length === 0) return;
    flushTimelineSync(t); // the file must be on the output before its ops
    const seq = nextSeqSceneSync(scene);
    if (scene.linked) send(t, { type: 'timelineDoc.ops', seq, name: c.name, ops: c.ops });
  });
  const follower = () => {
    t.dirty = false; // the scene snapshot carried every file
  };
  scene.followers.push(follower);
  scene.timelineFiles = () => timelineSyncFiles(docs);
  t.unsubscribe = () => {
    unsub();
    scene.timelineFiles = null;
    const i = scene.followers.indexOf(follower);
    if (i >= 0) scene.followers.splice(i, 1);
  };
  return t;
}

/** The seq of the newest batch (scene or timeline): what `timeline.apply` hands back. */
export const timelineSyncSeq = (t: TimelineSync): number => t.scene.seq;
