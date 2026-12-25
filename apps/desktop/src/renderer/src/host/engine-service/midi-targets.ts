/**
 * VM1: the MIDI slot targets the engine service binds itself, so they work without the stage-3 view
 * (`panic.mode` and the triggers), and their change while the app runs. Plain functions.
 */
import {
  controlTargets,
  resolveParam,
  setControlTargets,
  setParamAny,
  setParamNormalized,
  type ControlBindings,
} from '@render-riff/params';

/**
 * CF1: the slots went back to 0 without a knob (the MIDI module was turned off): the params stay,
 * and only a later move of a slot drives them. The triggers are released, else the next press after
 * the module is on again would be no off -> on edge. The caller drops the edges this makes.
 */
export function resetServiceSlots(b: ControlBindings, slots: ArrayLike<number>): void {
  b.prev = Float32Array.from(b.targets, (_, i) => slots[i] ?? 0);
  for (const id of b.targets) {
    const r = id === null ? null : resolveParam(b.registry, id);
    if (r?.decl.type === 'bool') setParamAny(r.set, r.param, false);
  }
}

/**
 * The slot targets the stage-3 view follows: `source`, plus a change whenever `onReset` tells that
 * the slots went back to 0. The view binds again on a change, with the live slots as the baseline,
 * so no param moves (`resetServiceSlots` does the same for the service's own).
 */
export function targetsWithReset<T extends { subscribe: (cb: () => void) => () => void }>(
  source: T,
  onReset: (cb: () => void) => () => void,
): T {
  return {
    ...source,
    subscribe: (cb) => {
      const offs = [source.subscribe(cb), onReset(cb)];
      return () => offs.forEach((off) => off());
    },
  };
}

const SERVICE_PREFIXES = ['panic.', 'particles.', 'scene.', 'play.', 'camera.switch.'];

/** The slots' targets that are the service's own; the rest are the stage-3 view's (null here). */
export const serviceMidiTargets = (targets: readonly (string | null)[]): (string | null)[] =>
  targets.map((t) => (t !== null && SERVICE_PREFIXES.some((p) => t.startsWith(p)) ? t : null));

/**
 * Bind `next`: a param stays as it is until its slot moves. The triggers (bool params that fire on
 * off -> on) take the state of the slot they are on now, so a slot that is already high has to go
 * down and up again to fire, and one taken off its slot is released. The caller drops the edges
 * this makes (true: some target changed).
 */
export function retargetServiceSlots(
  b: ControlBindings,
  next: readonly (string | null)[],
  slots: ArrayLike<number>,
): boolean {
  const prev = controlTargets(b);
  const changed = new Set<string>();
  next.forEach((id, i) => {
    if (id === prev[i]) return;
    if (id !== null) changed.add(id);
    if (prev[i]) changed.add(prev[i]);
  });
  if (changed.size === 0) return false;
  setControlTargets(b, next);
  for (const id of changed) {
    const r = resolveParam(b.registry, id);
    if (r?.decl.type !== 'bool') continue;
    const at = next.indexOf(id);
    if (at < 0) setParamAny(r.set, r.param, false);
    else setParamNormalized(r.set, r.param, slots[at] ?? 0);
  }
  return true;
}
