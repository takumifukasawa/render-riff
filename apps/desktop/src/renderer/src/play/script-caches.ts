/**
 * EDITOR window (RV02, decision 0023): the editor's caches of the output's `script.overrides` /
 * `script.values` belong to one Play. They are cleared when Play ends (after the Stop has baked
 * the kept values from the last patch) and when the output link goes down (an output gone during
 * Play sends no empty patch), so Edit never shows "Driven by script" rows and a later Play cannot
 * bake a previous patch.
 *
 * Plain data + functions.
 */
import { isPlaying } from './play-mode';
import { subscribePlayController, type PlayController } from './play-controller';

/** Wire `clear` to the end of Play and to a lost output link; returns the unsubscribe. */
export function clearScriptCachesOnPlayEnd(
  c: PlayController,
  onLink: (cb: (up: boolean) => void) => () => void,
  /** `linkDown`: the output is gone (nothing of it is kept); else Play ended. */
  clear: (linkDown: boolean) => void,
): () => void {
  let playing = isPlaying(c.state);
  const offPlay = subscribePlayController(c, () => {
    const now = isPlaying(c.state);
    if (playing && !now) clear(false);
    playing = now;
  });
  const offLink = onLink((up) => {
    if (!up) clear(true);
  });
  return () => {
    offPlay();
    offLink();
  };
}
