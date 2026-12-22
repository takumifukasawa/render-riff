/**
 * U5: why a particles entity has no live values: the reason to fix first, for the Inspector's
 * Particles section ("Not running: <text>") and the VFX panel's Throttle.
 */

/** The Stage 3 view is closed (its lanes do not run). */
export const STAGE3_CLOSED_WHY = 'Stage 3 camera view is closed (View menu)';
export const ENTITY_OFF_WHY = 'This entity is off';

/** The entity's effect in `vfx.list` (`unknown`: the list has not come). */
export type EffectState = 'ok' | 'bad' | 'missing' | 'unknown';

export type NotRunning = { text: string; tip: string };

export function notRunningReason(p: {
  /** An output window is linked. */
  linked: boolean;
  /** The particles component's `enabled`. */
  enabled: boolean;
  effect: EffectState;
  /** The effect's id (its file's name). */
  name: string;
  stage3Open: boolean;
}): NotRunning {
  const file = `vfx/${p.name}.vfx.json`;
  if (!p.linked)
    return { text: 'no output window', tip: 'Live values come from the output window: start it' };
  if (p.effect === 'missing')
    return { text: 'no effect file', tip: `There is no ${file} in this project` };
  if (p.effect === 'bad')
    return {
      text: 'bad effect file',
      tip: `${file} does not validate: the VFX panel lists the problems`,
    };
  if (!p.enabled)
    return { text: 'entity is off', tip: 'Switch the entity on to see and edit its values' };
  if (!p.stage3Open)
    return {
      text: 'Stage 3 is closed',
      tip: 'Effects run while the Stage 3 camera view is open: open it in the View menu',
    };
  return { text: 'still loading', tip: `Waiting for the output to run ${file}` };
}
