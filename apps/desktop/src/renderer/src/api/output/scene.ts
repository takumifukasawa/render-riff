/**
 * The output window's `scene.get {layer: 'runtime'}` (AI03, decision 0021 C): the runtime layer
 * (entities behaviours created) of the scene mirror this window renders. `seq` is the last
 * editor revision the mirror applied.
 */
import type { SceneGetResult } from '../../../../shared/api/methods-document';
import { createApiError } from '../../../../shared/api/protocol';
import type { SceneMirror } from '../../scene/scene-mirror';

export function sceneGetRuntime(mirror: SceneMirror | null, playing: boolean): SceneGetResult {
  if (!mirror) throw createApiError('noOutput', 'the output has no scene mirror yet');
  return {
    layer: 'runtime',
    seq: mirror.seq,
    name: mirror.name,
    scene: mirror.runtime,
    playing,
  };
}

/** The scene revision the mirror applied last (null: no editor snapshot yet). */
export const appliedSceneSeq = (mirror: SceneMirror | null): number | null => mirror?.seq ?? null;
