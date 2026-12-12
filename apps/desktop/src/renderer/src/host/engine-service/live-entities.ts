/**
 * RB2 (decision 0029 D2, X1): the output's answer to `scene.liveEntities`: the entities as the
 * output renders them now (the effective scene: authored + the scripts' patch + the timeline
 * layer), for the Timeline panel's `+ Key` in Play ("Play: the output's live value"). The scene
 * comes from the caller (engine-service/timeline.ts wires `scripts.view(mirror)`), so this module
 * imports no render host. Plain functions.
 */
import type { Entity, Scene } from '@render-riff/scene';
import type { EngineEndpoint } from '../transport';

/** The entities of `scene` with these ids, in order (null: not in the scene / no scene). */
export function liveEntities(scene: Scene | null, ids: readonly string[]): (Entity | null)[] {
  if (!scene) return ids.map(() => null);
  const byId = new Map(scene.entities.map((e) => [e.id, e]));
  return ids.map((id) => byId.get(id) ?? null);
}

/** Serve `scene.liveEntities` from `read` (the effective scene now; null: none yet). */
export function handleLiveEntities(endpoint: EngineEndpoint, read: () => Scene | null): void {
  endpoint.handle('scene.liveEntities', (req) => ({
    entities: liveEntities(read(), Array.isArray(req?.ids) ? req.ids : []),
  }));
}
