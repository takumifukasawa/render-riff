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
