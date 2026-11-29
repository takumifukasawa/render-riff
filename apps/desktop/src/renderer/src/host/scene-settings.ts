/**
 * Scene view settings (T421): plain data shared by the engine side (stage3/view/scene-view.ts)
 * and the UI (operator panel, protocol `scene.settings` / `monitor.state`). No runtime deps.
 */
export interface SceneViewSettings {
  /** Run the `post` queue (same look as the game view). */
  post: boolean;
  /** Resolution scale (x the host's render resolution). */
  scale: number;
  /** Render on every n-th rendered host frame. */
  divisor: number;
  /**
   * V401: draw the editor-only helpers (helper grid, world axes, capture frustum) in the Scene
   * view. The editor's Scene view toolbar toggle (also hides its transform gizmo overlay).
   */
  gizmos: boolean;
}

export const DEFAULT_SCENE_SETTINGS: Readonly<SceneViewSettings> = {
  post: true,
  scale: 0.5,
  divisor: 2,
  gizmos: true,
};
export const SCENE_SCALES = [0.25, 0.5, 1] as const;
export const SCENE_DIVISORS = [1, 2, 3, 4] as const;

/** Merge a settings change; invalid values are ignored (the payload comes from a message). */
export function mergeSceneSettings(
  cur: SceneViewSettings,
  patch: Partial<SceneViewSettings>,
): SceneViewSettings {
  const out = { ...cur };
  if (typeof patch.post === 'boolean') out.post = patch.post;
  if (typeof patch.gizmos === 'boolean') out.gizmos = patch.gizmos;
  if (typeof patch.scale === 'number' && patch.scale > 0 && patch.scale <= 1)
    out.scale = patch.scale;
  if (Number.isInteger(patch.divisor) && patch.divisor! >= 1 && patch.divisor! <= 8)
    out.divisor = patch.divisor!;
  return out;
}
