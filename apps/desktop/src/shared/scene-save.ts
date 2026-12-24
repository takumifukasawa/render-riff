/** SV1: what the editor asks of a scene save (`scene:save`) and what main answers. */

/**
 * - `save`: write the scene; nothing is written when the file was changed outside the app.
 * - `overwrite`: "Keep mine": write over the outside version the last `conflict` was about (a newer
 *   one is a conflict again). An outside file that is not a valid scene is kept as `<file>.bad`.
 * - `leave`: the page lets go of the scene (quit, another scene or project): like `save`, but on a
 *   conflict the editor's scene is kept next to the file as `<file>.mine<n>`.
 */
export const SCENE_SAVE_MODES = ['save', 'overwrite', 'leave'] as const;
export type SceneSaveMode = (typeof SCENE_SAVE_MODES)[number];

/** The file on disk is neither what the editor loaded nor what the app wrote last. */
export type SceneConflict = {
  /** Project-relative, `scenes/<name>.scene.json`. */
  file: string;
  /** Why the outside text is no scene this build can open (null: it can be reloaded). */
  problem: string | null;
};

export type SceneSaveAnswer = {
  /** Set: the file was not written. */
  conflict?: SceneConflict;
  /** The copy that was made (project-relative). */
  kept?: string;
};
