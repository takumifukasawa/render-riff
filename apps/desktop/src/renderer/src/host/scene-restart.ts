/**
 * `scene.restart` as a MIDI target (C403, decision 0015 Q97 "Restart"): one bool param
 * `scene.restart`, a TRIGGER like R416's `particles.reset`: its off -> on edge restarts the output
 * from the app-start state (engine service `restart`). Holding it on does nothing more; a knob
 * crossing 0.5 upwards fires once. Keys / the palette / the header button run the `scene.restart`
 * command, which sends the protocol command of the same name. Plain data + functions.
 */
import { createParamSet, defineParams, getParam, type ParamSet } from '@render-riff/params';

export const SCENE_RESTART_PARAMS = defineParams('scene', [
  {
    id: 'restart',
    label: 'restart',
    group: 'scene',
    type: 'bool',
    default: false,
    midi: true,
    description:
      'Trigger: each off -> on restarts the output from the app-start state (time 0, particles re-seeded, live values back to the scene, runtime layer cleared).',
  },
]);

export type SceneRestartTrigger = {
  /** Where MIDI bindings resolve (`scene.restart`). */
  readonly set: ParamSet<typeof SCENE_RESTART_PARAMS.params>;
  /** The value at the last poll (edge detection). */
  last: boolean;
};

export function createSceneRestartTrigger(): SceneRestartTrigger {
  const set = createParamSet(SCENE_RESTART_PARAMS);
  return { set, last: getParam(set, 'restart') };
}

/** True once per off -> on edge of `scene.restart` since the previous poll. */
export function pollSceneRestartTrigger(t: SceneRestartTrigger): boolean {
  const now = getParam(t.set, 'restart');
  const fired = now && !t.last;
  t.last = now;
  return fired;
}
