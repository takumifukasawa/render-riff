import { useCommand } from '../commands/window-commands';
import { getEngineClient } from '../host/engine-client';

/** C403: command id of Restart (header button, palette, Mod+Alt+R; MIDI target `scene.restart`). */
export const SCENE_RESTART_COMMAND = 'scene.restart';
/** The header button's label (decision 0015 Q97). */
export const SCENE_RESTART_LABEL = '⟲ Restart';
/** What it does, for the title / palette. */
export const SCENE_RESTART_DESCRIPTION =
  'restart the output from the app-start state: time 0, particles re-seeded, live values back to the scene, runtime layer cleared; edits and settings stay';

export const restartScene = (): void => {
  getEngineClient().send({ type: 'scene.restart' });
};

/**
 * `scene.restart` (C403, decision 0015 Q97): the output window is the always-playing Standalone;
 * Restart is its explicit "Play from the start" (decision 0014 Q31 still has no Play / Stop). A
 * trigger (each run restarts once); no undo step (it changes no authored data). Registered in both
 * windows (the key works wherever the focus is); the engine service does the work and answers
 * `scene.restarted`, on which the editor clears its runtime layer (scene/scene-boot.ts).
 */
export function useRestartCommand(): void {
  useCommand('scene.restart', `Restart (${SCENE_RESTART_DESCRIPTION})`, restartScene);
}
