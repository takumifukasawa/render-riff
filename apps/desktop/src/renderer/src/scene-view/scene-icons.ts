/**
 * EDITOR window, Scene view tab (G401, decision 0015 "Lights in the Scene view"): one icon per
 * non-mesh actor (lights, cameras, iPhone Source, Grid, Particles, Empty, ...: every actor type
 * except Mesh and SDF Object, which are seen and picked by their own surface), laid out here at a
 * constant screen size from the camera of the frame on screen (like the move gizmo) and drawn by
 * the engine (SV02c: stage3/view/icon-billboard.ts) with the hierarchy's icon set
 * (hierarchy/actor-icon-shapes.ts).
 *
 * Picking rule (documented in decision 0015 "Implemented (G401)"): icons are drawn over the
 * picture without a depth test, so an icon behind a mesh is still drawn and still pickable. A
 * press is hit-tested: gizmo handles first, then icons, then the meshes / SDF boxes. Among
 * overlapping icons the one nearest to the camera wins (it is also drawn on top).
 *
 * Plain data + functions.
 */
import { actorIcon, type Mat4, type Scene, type SceneRegistry } from '@render-riff/scene';
import { roleTypeId } from '../scene/role-def';
import { projectPoint, translationOf, type V2, type V3, type ViewCamera } from './gizmo-math';

export const SCENE_ICON = {
  /** Disc diameter (CSS px). */
  sizePx: 22,
  /** Pointer distance from the icon's centre that still hits it. */
  hitPx: 12,
} as const;

/** Actor types that are not given an icon (their geometry is drawn and picked). */
export const ICONLESS_ACTORS: ReadonlySet<string> = new Set(['mesh', 'sdf']);

/** `ghost` (C403): the authored pose of a behaviour-driven actor (drawn translucent, pickable). */
export type SceneIcon = { id: string; icon: string; world: V3; ghost?: true };
export type IconLayout = {
  id: string;
  icon: string;
  x: number;
  y: number;
  w: number;
  ghost?: true;
};

/**
 * The icons of both layers (a runtime entity can be selected too). `at`: a position that overrides
 * the authored one (the cameras' runtime poses sent with the frame: an Orbit camera is drawn
 * where it renders from). `skip`: an id without an icon (the piloted actor: its icon would sit on
 * the eye).
 */
export function sceneIconsOf(
  scene: Scene,
  runtime: Scene,
  worlds: Map<string, Mat4>,
  registry: SceneRegistry,
  at: ReadonlyMap<string, V3> = new Map(),
  skip: string | null = null,
): SceneIcon[] {
  const out: SceneIcon[] = [];
  for (const e of [...scene.entities, ...runtime.entities]) {
    if (ICONLESS_ACTORS.has(roleTypeId(e)) || e.id === skip) continue;
    const w = worlds.get(e.id);
    const world = at.get(e.id) ?? (w ? translationOf(w) : null);
    if (world) out.push({ id: e.id, icon: actorIcon(registry, e), world });
  }
  return out;
}

/** Screen positions (CSS px) of the icons in front of the camera, far to near (draw order). */
export function iconLayouts(vc: ViewCamera, icons: readonly SceneIcon[]): IconLayout[] {
  const out: IconLayout[] = [];
  for (const i of icons) {
    const p = projectPoint(vc, i.world);
    if (p)
      out.push({
        id: i.id,
        icon: i.icon,
        x: p.x,
        y: p.y,
        w: p.w,
        ...(i.ghost ? { ghost: true as const } : {}),
      });
  }
  return out.sort((a, b) => b.w - a.w);
}

/** The icon under the point: within `SCENE_ICON.hitPx` of its centre, the nearest to the camera. */
export function hitIcon(layouts: readonly IconLayout[], p: V2): string | null {
  let best: IconLayout | null = null;
  for (const l of layouts) {
    if (Math.hypot(p.x - l.x, p.y - l.y) > SCENE_ICON.hitPx) continue;
    if (!best || l.w < best.w) best = l;
  }
  return best?.id ?? null;
}
