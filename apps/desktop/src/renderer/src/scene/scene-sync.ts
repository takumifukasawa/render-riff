/**
 * EDITOR window -> output window scene patches (SC01, decision 0014 Q17), over the existing
 * editor <-> output port (host/protocol.ts):
 *
 * - `sceneDoc.snapshot {name, seq, scene, runtime}` on every new link (either window reloaded),
 *   on a scene (re)load, and when the output asks (`sceneDoc.resync`);
 * - `sceneDoc.ops {seq, layer, ops}` for every change after it, `seq` = previous + 1.
 *
 * While the link is down nothing is sent (the client would refuse it anyway); the snapshot at the
 * next link carries the current state. The output never edits the authored scene.
 */
import type { EngineCommand } from '../host/protocol';
import { subscribeEditorScene, type EditorScene } from './scene-store';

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
  unsubscribe: () => void;
};

export function createSceneSync(store: EditorScene, deps: SceneSyncDeps): SceneSync {
  const s: SceneSync = {
    store,
    deps,
    seq: 0,
    snapshotSeq: null,
    linked: false,
    unsubscribe: () => {},
  };
  s.unsubscribe = subscribeEditorScene(store, (c) => {
    if (!s.linked) return;
    // P404: Play / Stop swap the whole scene (override in, authored back): a snapshot
    if (c.kind === 'reset' || c.kind === 'play') sendSnapshotSceneSync(s);
    else if (c.kind === 'ops') {
      s.seq++;
      if (!deps.send({ type: 'sceneDoc.ops', seq: s.seq, layer: c.layer, ops: c.ops }))
        s.linked = false; // refused: the next link sends a snapshot
    }
  });
  return s;
}

export function sendSnapshotSceneSync(s: SceneSync): void {
  const { doc, name } = s.store;
  const ok = s.deps.send({
    type: 'sceneDoc.snapshot',
    name,
    seq: s.seq,
    scene: doc.scene,
    runtime: doc.runtime,
  });
  if (!ok) s.linked = false;
  else s.snapshotSeq = s.seq;
}

/** A new link to the output window: start with a snapshot. */
export function linkSceneSync(s: SceneSync): void {
  s.linked = true;
  sendSnapshotSceneSync(s);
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
  sendSnapshotSceneSync(s);
}

export function disposeSceneSync(s: SceneSync): void {
  s.unsubscribe();
  s.linked = false;
}
