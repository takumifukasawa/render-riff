/**
 * `camera.switch.next` / `camera.switch.previous` as MIDI targets (RV04, decision 0015 C401 "Commands (keys,
 * buttons, MIDI)"): bool params, TRIGGERS like `scene.restart`: each off -> on edge fires once
 * (holding it on does nothing more; a knob crossing 0.5 upwards fires once). MIDI is read on the
 * output side, but the EDITOR owns the scene (the Main Camera's Live is a scene edit), so the
 * engine service turns a fired trigger into the `camera.request` event. `camera.live` takes a
 * shot's name, which a MIDI slot cannot carry: it stays a palette command. The namespace is `camera.switch` because `camera` is the output-fit set
 * of the stage-3 view (a registry holds one set per namespace; the longest prefix wins). Plain data + functions.
 */
import { createParamSet, defineParams, getParam, type ParamSet } from '@render-riff/params';

export type CameraStep = 'next' | 'previous';

const trigger = (id: CameraStep, what: string) => ({
  id,
  label: id,
  group: 'camera',
  type: 'bool' as const,
  default: false,
  midi: true,
  description: `Trigger: each off -> on switches the Live camera to the ${what} (none + the enabled shots, wrapping).`,
});

export const CAMERA_TRIGGER_PARAMS = defineParams('camera.switch', [
  trigger('next', 'next one'),
  trigger('previous', 'previous one'),
]);

const IDS: readonly CameraStep[] = ['next', 'previous'];

export type CameraTriggers = {
  /** Where MIDI bindings resolve (`camera.switch.next`, `camera.switch.previous`). */
  readonly set: ParamSet<typeof CAMERA_TRIGGER_PARAMS.params>;
  /** The values at the last poll (edge detection). */
  last: Record<CameraStep, boolean>;
};

export function createCameraTriggers(): CameraTriggers {
  const set = createParamSet(CAMERA_TRIGGER_PARAMS);
  return { set, last: { next: getParam(set, 'next'), previous: getParam(set, 'previous') } };
}

/** The steps whose trigger went off -> on since the previous poll (fixed order). */
export function pollCameraTriggers(t: CameraTriggers): CameraStep[] {
  const out: CameraStep[] = [];
  for (const id of IDS) {
    const now = getParam(t.set, id);
    if (now && !t.last[id]) out.push(id);
    t.last[id] = now;
  }
  return out;
}
