/**
 * U11: what a VFX lane is called on screen: its entity's name (lane id = entity id, a random
 * `e-...` for a duplicated entity). Ids stay in the data: params, test ids, search.
 */
import type { Scene } from '@render-riff/scene';

/** Particles entity id -> its name, with the id behind a name two of them share. */
export function laneNames(scene: Scene | null | undefined): Map<string, string> {
  const named = (scene?.entities ?? []).filter(
    (e) => e.name !== '' && e.components.some((c) => c.type === 'particles'),
  );
  const count = new Map<string, number>();
  for (const e of named) count.set(e.name, (count.get(e.name) ?? 0) + 1);
  return new Map(named.map((e) => [e.id, count.get(e.name)! > 1 ? `${e.name} (${e.id})` : e.name]));
}
