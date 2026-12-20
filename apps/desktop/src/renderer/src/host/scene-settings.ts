/**
 * Scene view settings (T421): plain data shared by the engine side (stage3/view/scene-view.ts)
 * and the UI (operator panel, protocol `scene.settings` / `monitor.state`). No runtime deps.
 */
/** V402: what the Scene view shows: Lit (default), Unlit, Wireframe or one G-buffer channel. */
export const VIEW_MODES = [
  'lit',
  'unlit',
  'wireframe',
  'baseColor',
  'normal',
  'roughness',
  'metallic',
  'depth',
  'velocity',
] as const;
export type ViewMode = (typeof VIEW_MODES)[number];
/** The Buffer Visualization submenu: the G-buffer channels shown as data (no tonemap, no post). */
export const BUFFER_VIEW_MODES: readonly ViewMode[] = [
  'baseColor',
  'normal',
  'roughness',
  'metallic',
  'depth',
  'velocity',
];

/** V402: Show Flags (Scene view only; all on by default). */
export const SHOW_FLAG_NAMES = ['bloom', 'shadows', 'lighting', 'sdf', 'particles'] as const;
export type ShowFlagName = (typeof SHOW_FLAG_NAMES)[number];
export type ShowFlags = Record<ShowFlagName, boolean>;
export const DEFAULT_SHOW_FLAGS: Readonly<ShowFlags> = {
  bloom: true,
  shadows: true,
  lighting: true,
  sdf: true,
  particles: true,
};

export const VIEW_MODE_LABELS: Readonly<Record<ViewMode, string>> = {
  lit: 'Lit',
  unlit: 'Unlit',
  wireframe: 'Wireframe',
  baseColor: 'Base Color',
  normal: 'Normal',
  roughness: 'Roughness',
  metallic: 'Metallic',
  depth: 'Depth',
  velocity: 'Velocity',
};
export const SHOW_FLAG_LABELS: Readonly<Record<ShowFlagName, string>> = {
  bloom: 'Bloom',
  shadows: 'Shadows',
  lighting: 'Lighting',
  sdf: 'SDF',
  particles: 'Particles',
};

export function isViewMode(v: unknown): v is ViewMode {
  return typeof v === 'string' && (VIEW_MODES as readonly string[]).includes(v);
}

/** A flags object from untrusted data: unknown / non-boolean entries keep `base`'s value. */
export function mergeShowFlags(base: Readonly<ShowFlags>, patch: unknown): ShowFlags {
  const out = { ...base };
  if (patch && typeof patch === 'object')
    for (const k of SHOW_FLAG_NAMES) {
      const v = (patch as Record<string, unknown>)[k];
      if (typeof v === 'boolean') out[k] = v;
    }
  return out;
}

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
  /** V402: the View Mode menu (Scene view only; the game view / output are never touched). */
  viewMode: ViewMode;
  /** V402: the Show Flags menu (Scene view only). */
  flags: ShowFlags;
}

export const DEFAULT_SCENE_SETTINGS: Readonly<SceneViewSettings> = {
  post: true,
  scale: 0.5,
  divisor: 2,
  gizmos: true,
  viewMode: 'lit',
  flags: DEFAULT_SHOW_FLAGS,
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
  if (isViewMode(patch.viewMode)) out.viewMode = patch.viewMode;
  if (patch.flags !== undefined) out.flags = mergeShowFlags(cur.flags, patch.flags);
  if (typeof patch.scale === 'number' && patch.scale > 0 && patch.scale <= 1)
    out.scale = patch.scale;
  if (Number.isInteger(patch.divisor) && patch.divisor! >= 1 && patch.divisor! <= 8)
    out.divisor = patch.divisor!;
  return out;
}
