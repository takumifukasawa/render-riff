/**
 * TB3 (decision 0029 §3): the OUTPUT window's copy of the editor's timeline documents. The editor
 * is the only source (main no longer sends timeline files to the output). Plain functions over the
 * timeline core's files and the scene mirror's seq; no window / endpoint / render host in reach
 * (X1: the wiring is host/engine-service.ts).
 *
 * One seq series: the editor numbers `timelineDoc.*` batches on the counter of its scene sync, so
 * the scene mirror's `seq` is the last batch of either kind applied, and `afterSeq` /
 * `timelineCoreSettled` wait on timeline edits unchanged.
 *
 * - `timelineDoc.snapshot {seq, files}`: every file (null: the editor does not know them yet), as a
 *   new batch (previous + 1) when a file appeared or went away. RB3: a link / resync carries the
 *   files inside its `sceneDoc.snapshot` (`sceneSnapshotTimelineMirror`, the same seq). The channel is ordered, so a
 *   snapshot always holds the newest files; only the seq bookkeeping depends on it following.
 * - `timelineDoc.ops {seq, name, ops}`: an edit of one file (edit, drag move, undo / redo,
 *   takeover), applied to that file's asset without reading files. Not validated here (the editor
 *   did); a batch that does not follow or does not apply asks for a resync. It keeps the warnings
 *   given so far (`core.warned`).
 *
 * A director rebinds when its asset object changed (`syncDirectorRun`); its clock (the playhead,
 * Play and Edit Preview) is kept.
 */
import {
  applyDocOps,
  validateTimeline,
  type DocOp,
  type TimelineAsset,
} from '@render-riff/timeline';
import type { TimelineFileEntry } from '../../../../shared/timeline-files';
import { replaceTimelineFiles, setTimelineCoreScene, type TimelineCore } from './timeline-core';

/** The part of the scene mirror the timeline batches share (the one seq series). */
export type TimelineMirrorSeq = {
  seq: number | null;
  source: 'none' | 'last-good' | 'editor';
  /** The scene's name (TF1: another one forgets the timeline's mutes). */
  name?: string | null;
};

export type TimelineDocSnapshotMessage = {
  seq: number;
  files: TimelineFileEntry[] | null;
};

export type TimelineDocOpsMessage = { seq: number; name: string; ops: DocOp[] };

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * RB3 (authz L2): the message's shape (not the documents: the editor validated them). A file entry
 * is an object with a string name and a known status; an `ok` one carries an object.
 */
function filesShapeOk(files: unknown): files is TimelineFileEntry[] | null {
  if (files === null) return true;
  if (!Array.isArray(files)) return false;
  return files.every(
    (f: unknown) =>
      isObject(f) &&
      typeof f['name'] === 'string' &&
      (f['status'] === 'ok'
        ? isObject(f['timeline'])
        : f['status'] === 'bad' || f['status'] === 'unreadable'),
  );
}

/**
 * Take the editor's files. A snapshot that is the next batch moves the seq on; one at the mirror's
 * seq (after a link / resync scene snapshot) leaves it; one past a gap asks for a resync (the
 * files are taken anyway: they are the newest). RB3: `files: null` (a reloaded editor that does not
 * know the files yet) keeps files already known, so a director in Play does not drop until the
 * editor's `loaded` batch (one app session: a project switch relaunches the app). A message of
 * the wrong shape changes nothing and asks for a resync.
 */
export function snapshotTimelineMirror(
  core: TimelineCore,
  m: TimelineMirrorSeq,
  msg: TimelineDocSnapshotMessage,
): 'applied' | 'resync' {
  if (!filesShapeOk(msg.files)) return 'resync';
  if (msg.files !== null || !core.filesKnown) replaceTimelineFiles(core, msg.files);
  if (m.source !== 'editor' || m.seq === null || !Number.isInteger(msg.seq)) return 'applied';
  if (msg.seq === m.seq + 1) m.seq = msg.seq;
  else if (msg.seq > m.seq + 1) return 'resync';
  return 'applied';
}

/**
 * RB3: the timeline files a link / resync scene snapshot carries (applied right after the scene
 * part, in the same task: no frame sees its seq with the old files). Absent: the files stay. Every
 * scene snapshot comes through here, so the core learns the open scene from it (TF1).
 */
export function sceneSnapshotTimelineMirror(
  core: TimelineCore,
  m: TimelineMirrorSeq,
  snap: { seq: number; timelines?: TimelineFileEntry[] | null },
): 'applied' | 'resync' {
  if (m.source === 'editor' && m.name) setTimelineCoreScene(core, m.name);
  if (snap.timelines === undefined) return 'applied';
  return snapshotTimelineMirror(core, m, { seq: snap.seq, files: snap.timelines });
}

/** Apply one file's edit (the next batch only); `resync` leaves everything as it was. */
export function opsTimelineMirror(
  core: TimelineCore,
  m: TimelineMirrorSeq,
  msg: TimelineDocOpsMessage,
): 'applied' | 'resync' {
  if (m.source !== 'editor' || m.seq === null || msg.seq !== m.seq + 1) return 'resync';
  const e = core.files.get(msg.name);
  if (e?.status !== 'ok' || !Array.isArray(msg.ops)) return 'resync';
  // the ops arrived as a structured clone: owned by this window, used as they are
  const r = applyDocOps(e.timeline, msg.ops, { trusted: true });
  if (!r.ok || !isObject(r.doc)) return 'resync';
  // RB3: a root set (takeover) installs a whole value: it must be a timeline
  if (msg.ops.some((o) => isObject(o) && Array.isArray(o.path) && o.path.length === 0))
    if (!validateTimeline(r.doc).ok) return 'resync';
  if (r.doc !== e.timeline) core.files.set(msg.name, { ...e, timeline: r.doc as TimelineAsset });
  m.seq = msg.seq;
  return 'applied';
}
