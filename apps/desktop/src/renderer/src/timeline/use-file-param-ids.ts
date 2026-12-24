/**
 * The live params the output has of the project's files (`material.<id>.*`, `post.<id>.*`), by id.
 * They come and go while the app runs (a material used for the first time, a renamed file, a shader
 * with another param). No event names them, but every `hud.tick` carries their values, so the ids of
 * the newest tick are the list; the string changes only when one comes or goes.
 */
import { useSyncExternalStore } from 'react';
import { latestEvent, subscribeLatest } from '../host/engine-client';
import { isFileParam } from '../midi/lane-targets';

let seen: { tick: unknown; ids: string | null } = { tick: null, ids: null };

/** The ids, one per line (null: no tick yet). */
function newestIds(): string | null {
  const tick = latestEvent('hud.tick');
  if (tick === seen.tick) return seen.ids;
  const post = tick?.engine?.post;
  const ids = post ? Object.keys(post).filter(isFileParam).join('\n') : null;
  seen = { tick, ids };
  return ids;
}

export const useFileParamIds = (): string | null =>
  useSyncExternalStore((cb) => subscribeLatest('hud.tick', cb), newestIds);
