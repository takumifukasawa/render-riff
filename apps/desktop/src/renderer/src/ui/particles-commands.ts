import { useCommand } from '../commands/window-commands';
import { getEngineClient } from '../host/engine-client';

/** R416: command id of the particle reset (palette; MIDI target `particles.reset`). */
export const PARTICLES_RESET_COMMAND = 'particles.reset';

export const resetParticles = (): void => {
  getEngineClient().send({ type: 'particles.reset' });
};

/**
 * `particles.reset` (R416, decision 0015 Q86): a trigger, not latching: each run re-seeds every
 * particle system once (the free particles back to their spawn, every VFX lane respawned). No
 * argument (all systems) and no key: a stray chord in a show would wipe the picture, and the
 * Mod+Shift+R family is the browser / Electron reload. MIDI: `particles.reset` in
 * midi/targets.config.json `bindable` (host/particles-reset.ts).
 */
export function useParticlesCommands(): void {
  useCommand(
    PARTICLES_RESET_COMMAND,
    'Particles: reset (re-seed every particle system)',
    resetParticles,
  );
}
