/**
 * P401 (decision 0015 addendum Q68): the output side of the Post Process Volume. The winning
 * volume of the scene mirror authors the host post params (`bloom.*`, `tonemap.*`, `grade.*`) and
 * the grade LUT; the params stay the live values MIDI / the palette / the test hooks move.
 * `syncPostVolume` runs right after every mirror change (snapshot, op batch, last-good restore)
 * and pushes only what the authored side changed (`stepPostVolumeSync`, packages/scene
 * post-process.ts: the param-ref rule), so a live move stays until the user edits that field and
 * the saved scene is never written from here.
 */
import {
  createPostVolumeSync,
  stepPostVolumeSync,
  type PostValue,
  type PostVolumeSync,
  type SceneRegistry,
} from '@render-riff/scene';
import type { SceneMirror } from '../scene/scene-mirror';
import { appSceneRegistry } from '../scene/app-registry';

export type PostVolumeOutput = { sync: PostVolumeSync; revision: number };

export function createPostVolumeOutput(): PostVolumeOutput {
  return { sync: createPostVolumeSync(), revision: -1 };
}

export type PostVolumeSink = {
  /** Set a live post param (the host post params; a stale value may throw). */
  set: (id: string, value: PostValue) => void;
  /** Load the grade LUT file ('' clears). */
  lut: (path: string) => void;
};

/** Push the mirror's authored post values that changed since the last call (no scene yet: none). */
export function syncPostVolume(
  o: PostVolumeOutput,
  mirror: Pick<SceneMirror, 'scene' | 'revision' | 'source'>,
  sink: PostVolumeSink,
  registry: SceneRegistry = appSceneRegistry,
): void {
  if (mirror.source === 'none' || mirror.revision === o.revision) return;
  o.revision = mirror.revision;
  const push = stepPostVolumeSync(o.sync, mirror.scene, registry);
  for (const [id, v] of push.set) {
    try {
      sink.set(id, v);
    } catch (e) {
      console.warn(`[post] volume ${id}: ${String(e)}`);
    }
  }
  if (push.lut !== null) sink.lut(push.lut);
}
