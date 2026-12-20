/**
 * C403 Restart (decision 0015 Q97): command `scene.restart` (header button, palette, Mod+Alt+R;
 * MIDI target `scene.restart`). P404: Restart = Stop + Play, run by the editor's Play controller
 * (play/play-commands.ts registers it in both windows; the output window's sends `scene.restart`
 * to its engine service, which passes it on to the editor, or restarts the output itself when no
 * editor is linked).
 */
export const SCENE_RESTART_COMMAND = 'scene.restart';
/** The header button's label (decision 0015 Q97). */
export const SCENE_RESTART_LABEL = '⟲ Restart';
/** What it does, for the title / palette. */
export const SCENE_RESTART_DESCRIPTION =
  'play again from the app-start state: time 0, particles re-seeded, live values back to the scene, runtime layer cleared, the changes made while playing discarded; saved edits and settings stay';
