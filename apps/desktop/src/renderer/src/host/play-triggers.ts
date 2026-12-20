/**
 * P404 Play / Stop as MIDI targets (decision 0015 Q110): bool params `play.toggle`,
 * `play.standalone`, `play.stop`, TRIGGERS like C403's `scene.restart`: each off -> on edge fires
 * once (holding it on does nothing more; a knob crossing 0.5 upwards fires once). MIDI is read on
 * the output side, but the EDITOR owns the Play state (it owns the scene), so the engine service
 * turns a fired trigger into the `play.request` event; `scene.restart` (Restart = Stop + Play)
 * goes the same way while an editor is linked. Plain data + functions.
 */
import { createParamSet, defineParams, getParam, type ParamSet } from '@render-riff/params';
import type { PlayAction } from '../play/play-mode';

const trigger = (id: 'toggle' | 'standalone' | 'stop', what: string) => ({
  id,
  label: id,
  group: 'play',
  type: 'bool' as const,
  default: false,
  midi: true,
  description: `Trigger: each off -> on ${what}.`,
});

export const PLAY_TRIGGER_PARAMS = defineParams('play', [
  trigger('toggle', 'plays (in the Game view tab) or stops'),
  trigger('standalone', 'plays in the output window (Play Standalone)'),
  trigger('stop', 'stops (back to Edit: the Play-time scene changes are discarded)'),
]);

type TriggerId = 'toggle' | 'standalone' | 'stop';
const IDS: readonly TriggerId[] = ['toggle', 'standalone', 'stop'];

export type PlayTriggers = {
  /** Where MIDI bindings resolve (`play.*`). */
  readonly set: ParamSet<typeof PLAY_TRIGGER_PARAMS.params>;
  /** The values at the last poll (edge detection). */
  last: Record<TriggerId, boolean>;
};

export function createPlayTriggers(): PlayTriggers {
  const set = createParamSet(PLAY_TRIGGER_PARAMS);
  return {
    set,
    last: {
      toggle: getParam(set, 'toggle'),
      standalone: getParam(set, 'standalone'),
      stop: getParam(set, 'stop'),
    },
  };
}

/** The actions whose trigger went off -> on since the previous poll (in a fixed order). */
export function pollPlayTriggers(t: PlayTriggers): PlayAction[] {
  const out: PlayAction[] = [];
  for (const id of IDS) {
    const now = getParam(t.set, id);
    if (now && !t.last[id]) out.push(id);
    t.last[id] = now;
  }
  return out;
}
