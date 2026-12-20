/**
 * `particles.reset` as a MIDI target (R416, decision 0015 Q86): one bool param `particles.reset`,
 * a TRIGGER (not latching): its off -> on edge re-seeds every particle system (the free particles
 * back to their spawn, every VFX lane killed so it respawns). Holding it on does nothing more; a
 * knob crossing 0.5 upwards fires once. Keys / the palette run the `particles.reset` command,
 * which sends the protocol command of the same name; both end in the engine service.
 * Plain data + functions.
 */
import { createParamSet, defineParams, getParam, type ParamSet } from '@render-riff/params';

export const PARTICLES_PARAMS = defineParams('particles', [
  {
    id: 'reset',
    label: 'reset particles',
    group: 'particles',
    type: 'bool',
    default: false,
    midi: true,
    description:
      'Trigger: each off -> on (a button press, a knob crossing the middle) re-seeds every particle system (particles.reset).',
  },
]);

export type ParticlesResetTrigger = {
  /** Where MIDI bindings resolve (`particles.reset`). */
  readonly set: ParamSet<typeof PARTICLES_PARAMS.params>;
  /** The value at the last poll (edge detection). */
  last: boolean;
};

export function createParticlesResetTrigger(): ParticlesResetTrigger {
  const set = createParamSet(PARTICLES_PARAMS);
  return { set, last: getParam(set, 'reset') };
}

/** True once per off -> on edge of `particles.reset` since the previous poll. */
export function pollParticlesResetTrigger(t: ParticlesResetTrigger): boolean {
  const now = getParam(t.set, 'reset');
  const fired = now && !t.last;
  t.last = now;
  return fired;
}
