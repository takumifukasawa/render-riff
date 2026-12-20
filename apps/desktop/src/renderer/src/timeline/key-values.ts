/**
 * RB2 (decision 0029 D2): where `+ Key` / K and `+ Track`'s first key take their value from, read
 * at the press (never the last fetch):
 *
 * - Edit: the curve at the playhead (edit-tracks.ts), else the editor scene document's value of the
 *   entity (as the editor shows it now) or the param's current value from a fresh
 *   `params.declared`.
 * - Play: the output's live value: the entity as the output renders it (`scene.liveEntities`, the
 *   effective scene: scripts and the timeline layer included) and the param's current value
 *   (`params.declared`); when the output does not answer, as Edit.
 *
 * X1: the editor asks the output through the engine client; nothing here imports a render host.
 * Plain functions; the requests are injected (tests pass fakes).
 */
import type { Entity } from '@render-riff/scene';
import type { DeclaredParam } from '../host/protocol';

/** The values one key press reads. */
export type KeyValues = {
  /** Play: the output's live values win over the curve at the playhead. */
  live: boolean;
  /** Play: the entity as the output renders it (null: Edit, unknown, or no answer). */
  liveEntity(id: string): Entity | null;
  /** The params with their current values, read at the press (null: the output did not answer). */
  params: readonly DeclaredParam[] | null;
};

/** What a press needs: the entities its channels bind to, and whether any is a param channel. */
export type KeyValueNeed = { entities: readonly string[]; params: boolean };

export type KeyValueDeps = {
  /** The editor runs Play now. */
  playing(): boolean;
  /** `params.declared`. */
  declared(): Promise<readonly DeclaredParam[]>;
  /** `scene.liveEntities`. */
  liveEntities(ids: readonly string[]): Promise<readonly (Entity | null)[]>;
};

/** Read the values for one press (a request that fails gives null: the caller falls back). */
export async function readKeyValues(deps: KeyValueDeps, need: KeyValueNeed): Promise<KeyValues> {
  const live = deps.playing();
  const [params, entities] = await Promise.all([
    need.params ? deps.declared().catch(() => null) : Promise.resolve(null),
    live && need.entities.length > 0
      ? deps.liveEntities(need.entities).catch(() => null)
      : Promise.resolve(null),
  ]);
  const byId = new Map<string, Entity>();
  need.entities.forEach((id, i) => {
    const e = entities?.[i];
    if (e) byId.set(id, e);
  });
  return { live, liveEntity: (id) => byId.get(id) ?? null, params };
}
