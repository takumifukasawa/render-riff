/**
 * EDITOR window -> output window scene patches (SC01, decision 0014 Q17), over the existing
 * editor <-> output port (host/protocol.ts):
 *
 * - `sceneDoc.snapshot {name, seq, scene, runtime}` on every new link (either window reloaded),
 *   on a scene (re)load, and when the output asks (`sceneDoc.resync`);
 * - `sceneDoc.ops {seq, layer, ops}` for every change after it, `seq` = previous + 1. Play / Stop
 *   / a scene reset are revisions too (the snapshot they send carries the new seq).
 *
 * While the link is down nothing is sent (the client would refuse it anyway); the snapshot at the
 * next link carries the current state. The output never edits the authored scene.
 *
 * TB3 (decision 0029 §3): one seq series. The timeline documents' batches (scene/timeline-sync.ts)
 * take their numbers from this counter (`nextSeqSceneSync`). RB3: the scene snapshot of every link
 * and resync carries the timeline files (`timelineFiles`) in the same message, so the output never
 * reaches that seq with the old files (a frame may run between two messages).
 */
import type { TimelineFileEntry } from '../../../shared/timeline-files';
import type { EngineCommand } from '../host/protocol';
import type { Scene } from '@render-riff/scene';
import { subscribeEditorScene, type EditorScene } from './scene-store';

/** RF03: how many batches' poses are kept (the frames in flight are a handful; 256 is ~2 s). */
export const SCENE_SYNC_POSE_RING = 256;

/** The document as it was after batch `seq` (documents are immutable: this is two references). */
export type SyncedDoc = { seq: number; scene: Scene; runtime: Scene };

export interface SceneSyncDeps {
  send(cmd: EngineCommand): boolean;
}

export type SceneSync = {
  readonly store: EditorScene;
  readonly deps: SceneSyncDeps;
  /** Last batch number sent (a snapshot carries it). */
  seq: number;
  /** `seq` carried by the last snapshot sent (null: none on this link yet). */
  snapshotSeq: number | null;
  linked: boolean;
  /** RF03: the document after each recent batch (oldest first), for `docAtSeqSceneSync`. */
  recent: SyncedDoc[];
  /**
   * TB3: called after the scene snapshot of a new link or a resync was sent (it carried every
   * timeline file). Not after Play / Stop / reset snapshots.
   */
  followers: Array<() => void>;
  /** RB3: the timeline files a link / resync snapshot carries (null: no timeline sync). */
  timelineFiles: (() => TimelineFileEntry[] | null) | null;
  unsubscribe: () => void;
};

/**
 * `base`: the page's seq base (`newSeqBase()` in the app: an editor reload starts a higher epoch,
 * R703 C2); 0 keeps small numbers (tests).
 */
export function createSceneSync(store: EditorScene, deps: SceneSyncDeps, base = 0): SceneSync {
  const s: SceneSync = {
    store,
    deps,
    seq: base,
    snapshotSeq: null,
    linked: false,
    recent: [],
    followers: [],
    timelineFiles: null,
    unsubscribe: () => {},
  };
  s.unsubscribe = subscribeEditorScene(store, (c) => {
    // AI03: every change of the document is a new revision, linked or not (`scene.apply` hands
    // `seq` to the caller, who waits for the output to report it); the snapshot of the next
    // link carries the latest one
    if (c.kind === 'ops') {
      nextSeqSceneSync(s);
      if (!s.linked) return;
      if (!deps.send({ type: 'sceneDoc.ops', seq: s.seq, layer: c.layer, ops: c.ops }))
        s.linked = false; // refused: the next link sends a snapshot
      return;
    }
    // P404: Play / Stop swap the whole scene (override in, authored back): a snapshot. R703 (C5):
    // a new revision too, so `afterSeq` can wait for the swap (the snapshot may carry any seq)
    if (c.kind === 'reset' || c.kind === 'play') {
      s.seq++;
      if (s.linked) sendSnapshotSceneSync(s);
    }
  });
  return s;
}

/**
 * The next batch number of the one series (a scene batch, or TB3 a timeline batch: the scene
 * document is unchanged at it, so a frame of that seq finds its pose).
 */
export function nextSeqSceneSync(s: SceneSync): number {
  s.seq++;
  if (s.linked) {
    s.recent.push({ seq: s.seq, scene: s.store.doc.scene, runtime: s.store.doc.runtime });
    if (s.recent.length > SCENE_SYNC_POSE_RING)
      s.recent.splice(0, s.recent.length - SCENE_SYNC_POSE_RING);
  }
  return s.seq;
}

const follow = (s: SceneSync): void => {
  if (!s.linked) return;
  for (const f of [...s.followers]) f();
};

/** `withTimelines` (a link / resync): the timeline files go in the same message (RB3). */
export function sendSnapshotSceneSync(s: SceneSync, withTimelines = false): void {
  const { doc, name } = s.store;
  // RF03: a snapshot replaces the state wholesale (load / Play / Stop): older poses are another scene
  s.recent = [{ seq: s.seq, scene: doc.scene, runtime: doc.runtime }];
  const ok = s.deps.send({
    type: 'sceneDoc.snapshot',
    name,
    seq: s.seq,
    scene: doc.scene,
    runtime: doc.runtime,
    ...(withTimelines && s.timelineFiles ? { timelines: s.timelineFiles() } : {}),
  });
  if (!ok) s.linked = false;
  else s.snapshotSeq = s.seq;
}

/**
 * RF03: the document the output had applied through batch `seq` (what a frame with that `docSeq`
 * was rendered from); null when that batch is not kept (older than the ring, or none).
 */
export function docAtSeqSceneSync(s: SceneSync, seq: number | null | undefined): SyncedDoc | null {
  if (typeof seq !== 'number') return null;
  const r = s.recent;
  // newest first: the shown frame is almost always among the last few
  for (let i = r.length - 1; i >= 0; i--) {
    const d = r[i]!;
    if (d.seq === seq) return d;
    if (d.seq < seq) return null;
  }
  return null;
}

/** A new link to the output window: start with a snapshot. */
export function linkSceneSync(s: SceneSync): void {
  s.linked = true;
  sendSnapshotSceneSync(s, true);
  follow(s);
}

export function unlinkSceneSync(s: SceneSync): void {
  s.linked = false;
  s.snapshotSeq = null;
}

/**
 * The output lost the sequence; `seq` = the last batch it applied (null: none). R413 (review 4b
 * F5): a request older than the last snapshot sent (`seq` below its seq, or null) is already
 * answered by that snapshot, which is still on its way: no second snapshot.
 */
export function onResyncSceneSync(s: SceneSync, seq: number | null): void {
  if (!s.linked) return;
  if (s.snapshotSeq !== null && (seq === null || seq < s.snapshotSeq)) return;
  sendSnapshotSceneSync(s, true);
  follow(s);
}

export function disposeSceneSync(s: SceneSync): void {
  s.unsubscribe();
  s.linked = false;
}
