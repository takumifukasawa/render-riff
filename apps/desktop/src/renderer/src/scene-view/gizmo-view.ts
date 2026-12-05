/**
 * EDITOR window, Scene view tab (SC04): what the tab's overlay last drew, per page (the panel
 * writes it on every redraw), so the input controller and the test hook read the same geometry
 * the user sees. G401: + the rotate gizmo, the actor icons and the piloted actor. Plain data.
 */
import {
  createViewCamera,
  projectPoint,
  screenRay,
  type GizmoLayout,
  type Handle,
  type Ray,
  type V2,
  type V3,
  type ViewCamera,
} from './gizmo-math';
import type { SceneFrameCamera } from '../host/scene-tab-stream';
import { ringGrabPoint, type RingHandle, type RotateLayout } from './rotate-math';
import { freeGrabPoint, type FreeHandle } from './free-rotate-math';
import { scaleGrabPoints, type ScaleHandle, type ScaleLayout } from './scale-math';
import type { IconLayout } from './scene-icons';
import type { HelperLine } from './helper-gizmos';

/** A handle of the move (axes / planes), the rotate (rings) or the scale gizmo (SV02g). */
export type ToolHandle = Handle | RingHandle | FreeHandle | ScaleHandle;

export type GizmoView = {
  /** The picture's box in client CSS px (null: not mounted). */
  rect: { left: number; top: number; width: number; height: number } | null;
  vc: ViewCamera | null;
  layout: GizmoLayout | null;
  /** G401: the rotate gizmo (the Rotate tool), else null. */
  rotate: RotateLayout | null;
  /** SV02g: the scale gizmo (the Scale tool), else null. */
  scale: ScaleLayout | null;
  /** G401: the actor icons drawn (far to near). */
  icons: IconLayout[];
  /** G401: the light / camera helper lines drawn. */
  helpers: HelperLine[];
  /** The entity the gizmo is on. */
  target: string | null;
  hover: ToolHandle | null;
  active: ToolHandle | null;
  /** C402: the gizmo is locked (greyed, not draggable) with this note, else null. */
  locked: string | null;
  /**
   * C403: the actors drawn as a ghost of their authored pose this frame (behaviour-driven: Orbit /
   * Follow / capture); the gizmo on such an actor sits on its ghost.
   */
  ghosts: string[];
};

export const gizmoView: GizmoView = {
  rect: null,
  vc: null,
  layout: null,
  rotate: null,
  scale: null,
  icons: [],
  helpers: [],
  target: null,
  hover: null,
  active: null,
  locked: null,
  ghosts: [],
};

/** The view camera for the shown frame over the picture box (null without either). */
export function viewCameraOf(
  cam: SceneFrameCamera | null,
  rect: GizmoView['rect'],
): ViewCamera | null {
  return cam && rect ? createViewCamera(cam, rect.width, rect.height) : null;
}

/** The ray under a point of the picture (CSS px inside it). */
export function rayAt(v: GizmoView, x: number, y: number): Ray | null {
  return v.vc ? screenRay(v.vc, x, y) : null;
}

/** EDITOR test hook: client coordinates of a world point / of each visible handle. */
export function clientPoint(v: GizmoView, world: V3): V2 | null {
  if (!v.vc || !v.rect) return null;
  const p = projectPoint(v.vc, world);
  return p ? { x: v.rect.left + p.x, y: v.rect.top + p.y } : null;
}

export function clientHandles(v: GizmoView): Partial<Record<ToolHandle, V2>> | null {
  const r = v.rect;
  if (r && v.rotate) {
    // G401: a point on each ring's drawn half (where a mouse grabs it)
    const out: Partial<Record<ToolHandle, V2>> = {};
    for (const ring of v.rotate.rings) {
      const p = ringGrabPoint(ring);
      if (p) out[ring.handle] = { x: r.left + p.x, y: r.top + p.y };
    }
    // SV02i: a point on the free-rotate sphere clear of the rings
    const f = freeGrabPoint(v.rotate);
    if (f) out.rf = { x: r.left + f.x, y: r.top + f.y };
    return out;
  }
  if (r && v.scale) {
    // SV02g: 75 % along each visible shaft, and the centre cube
    const out: Partial<Record<ToolHandle, V2>> = {};
    for (const [h, p] of Object.entries(scaleGrabPoints(v.scale)))
      out[h as ScaleHandle] = { x: r.left + p.x, y: r.top + p.y };
    return out;
  }
  const g = v.layout;
  if (!g || !r) return null;
  const out: Partial<Record<ToolHandle, V2>> = {};
  for (const ax of g.axes) {
    if (!ax.visible) continue;
    // 75 % along the shaft (before the head)
    out[ax.handle] = {
      x: r.left + g.origin.x + (ax.end.x - g.origin.x) * 0.75,
      y: r.top + g.origin.y + (ax.end.y - g.origin.y) * 0.75,
    };
  }
  // G403: the screen-plane circle sits on the origin
  out.screen = { x: r.left + g.origin.x, y: r.top + g.origin.y };
  for (const pl of g.planes) {
    if (!pl.visible) continue;
    out[pl.handle] = {
      x: r.left + pl.quad.reduce((s, p) => s + p.x, 0) / 4,
      y: r.top + pl.quad.reduce((s, p) => s + p.y, 0) / 4,
    };
  }
  return out;
}

/**
 * G401 test hook: each drawn icon's centre in client CSS px (C403: the live icon; `ghosts` =
 * the ghost icons of the authored poses instead).
 */
export function clientIcons(v: GizmoView, ghosts = false): Record<string, V2> {
  const r = v.rect;
  const out: Record<string, V2> = {};
  if (!r) return out;
  for (const i of v.icons)
    if ((i.ghost === true) === ghosts) out[i.id] = { x: r.left + i.x, y: r.top + i.y };
  return out;
}
