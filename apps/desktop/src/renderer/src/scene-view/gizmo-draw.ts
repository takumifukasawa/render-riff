/**
 * EDITOR window, Scene view tab (SC04): draws the move gizmo and the selection's bounds box on
 * the tab's 2D overlay canvas (over the streamed picture, same CSS box; no output round trip).
 * G401: + the light / camera helpers (under everything), the actor icons (the hierarchy's icon
 * set on a dark disc, constant size, far to near) and the rotate gizmo's rings.
 * Every stroke has a dark outline under it, so the colours stand out on light objects as well as
 * on the dark background (gizmo-draw.test.ts checks >= 3:1 both ways, decision 0013 non-text).
 */
import { actorIconShapes } from '../hierarchy/actor-icon-shapes';
import {
  BOX_EDGES,
  GIZMO,
  projectPoint,
  type GizmoLayout,
  type V2,
  type V3,
  type ViewCamera,
} from './gizmo-math';
import type { ToolHandle } from './gizmo-view';
import { projectSegment, type HelperLine, type HelperStyle } from './helper-gizmos';
import type { RotateLayout } from './rotate-math';
import { SCENE_ICON, type IconLayout } from './scene-icons';

/** Axis colours (Unity / UE5 convention), hover / drag colour, selection box, outline. */
export const GIZMO_COLORS = {
  x: '#ff5a5f',
  y: '#7be05a',
  z: '#5a9bff',
  active: '#ffd84a',
  box: '#ffa23a',
  outline: '#000000',
  /** G401: the view ring of the rotate gizmo. */
  view: '#e6e6e6',
  /** G401: helpers (lights, cameras) and icons. */
  light: '#ffe9a8',
  lightSelected: '#ffc94a',
  camera: '#d8dde6',
  cameraLive: '#5ad1ff',
  /** G402: the Main Camera's frustum. */
  cameraMain: '#ff6bd6',
  icon: '#f2f2f2',
  iconBg: '#1e1e1e',
  /** C402: a locked (greyed, not draggable) gizmo and its note. */
  locked: '#8c8c8c',
  /** C403: the ghost of a behaviour-driven actor's authored pose (icon ring, dashed frustum). */
  ghost: '#e6dcff',
} as const;
/** C403: the ghost is drawn at this opacity (it reads as "not where it renders from"). */
export const GHOST_ALPHA = 0.6;

const HELPER_COLOR: Record<HelperStyle, string> = {
  light: GIZMO_COLORS.light,
  lightSelected: GIZMO_COLORS.lightSelected,
  camera: GIZMO_COLORS.camera,
  cameraLive: GIZMO_COLORS.cameraLive,
  cameraMain: GIZMO_COLORS.cameraMain,
  ghost: GIZMO_COLORS.ghost,
};
const RING_COLOR = { rx: 'x', ry: 'y', rz: 'z', rv: 'view' } as const;

/** Plane handles take the colour of the axis they are normal to (Unity). */
const PLANE_COLOR: Record<'xy' | 'yz' | 'xz', 'x' | 'y' | 'z'> = { xy: 'z', yz: 'x', xz: 'y' };

export type OverlayScene = {
  /** The selected entity's bounds corners (world), or null. */
  box: V3[] | null;
  gizmo: GizmoLayout | null;
  /** G401: the rotate gizmo (instead of `gizmo` with the Rotate tool). */
  rotate?: RotateLayout | null;
  /** G401: light / camera helper lines (world). */
  helpers?: readonly HelperLine[];
  /** G401: actor icons (far to near) and the selected one. */
  icons?: readonly IconLayout[];
  selected?: string | null;
  hover: ToolHandle | null;
  /** The handle being dragged (drawn in the active colour; the others dimmed). */
  active: ToolHandle | null;
  /**
   * C402: the gizmo is locked (the Main Camera while a Live shot drives it): drawn grey, no hover,
   * with this note under its origin.
   */
  locked?: string | null;
};

function helperLines(g: CanvasRenderingContext2D, vc: ViewCamera, lines: readonly HelperLine[]) {
  for (const l of lines) {
    const s = projectSegment(vc, l.a, l.b);
    if (!s) continue;
    g.setLineDash(l.dashed ? [5, 4] : []);
    g.globalAlpha = l.style === 'ghost' ? GHOST_ALPHA : 1;
    const c = HELPER_COLOR[l.style];
    const w =
      l.style === 'cameraLive' || l.style === 'cameraMain' || l.style === 'lightSelected'
        ? 1.75
        : 1.25;
    line(g, s[0], s[1], c, w);
    g.setLineDash([]);
    if (l.arrow) arrowHead(g, s[0], s[1], c);
  }
  g.globalAlpha = 1;
}

function icon(g: CanvasRenderingContext2D, l: IconLayout, selected: boolean) {
  const r = SCENE_ICON.sizePx / 2;
  // C403: a ghost (the authored pose of a behaviour-driven actor) is translucent, dashed ring
  const ghost = l.ghost === true;
  g.save();
  if (ghost) g.globalAlpha = GHOST_ALPHA;
  g.beginPath();
  g.arc(l.x, l.y, r, 0, Math.PI * 2);
  g.fillStyle = GIZMO_COLORS.iconBg;
  if (!ghost) g.globalAlpha = 0.85;
  g.fill();
  g.globalAlpha = ghost ? GHOST_ALPHA : 1;
  g.lineWidth = selected ? 2 : 1;
  g.strokeStyle = selected ? GIZMO_COLORS.active : ghost ? GIZMO_COLORS.ghost : GIZMO_COLORS.icon;
  g.setLineDash(ghost ? [3, 3] : []);
  g.stroke();
  g.setLineDash([]);
  // the 16 x 16 icon drawing scaled to 14 px, centred
  const k = 14 / 16;
  g.save();
  g.translate(l.x - 7, l.y - 7);
  g.scale(k, k);
  g.lineWidth = 1.5;
  g.lineCap = 'round';
  g.lineJoin = 'round';
  g.strokeStyle = selected ? GIZMO_COLORS.active : GIZMO_COLORS.icon;
  for (const s of actorIconShapes(l.icon)) {
    if ('path' in s) {
      g.setLineDash([]);
      g.stroke(new Path2D(s.path));
      continue;
    }
    g.beginPath();
    if ('circle' in s) {
      g.setLineDash([]);
      g.arc(s.circle[0], s.circle[1], s.circle[2], 0, Math.PI * 2);
    } else {
      const [x, y, w, h, rx] = s.rect;
      g.setLineDash(s.dash ? [...s.dash] : []);
      g.roundRect(x, y, w, h, rx);
    }
    g.stroke();
  }
  g.setLineDash([]);
  g.restore();
  g.restore();
}

function rings(g: CanvasRenderingContext2D, rot: RotateLayout, o: OverlayScene) {
  for (const r of rot.rings) {
    if (o.active && o.active !== r.handle) continue;
    const hot = o.active === r.handle || (o.active === null && o.hover === r.handle);
    const c = o.locked
      ? GIZMO_COLORS.locked
      : hot
        ? GIZMO_COLORS.active
        : GIZMO_COLORS[RING_COLOR[r.handle]];
    const w = r.handle === 'rv' ? 1.75 : 2.5;
    for (let i = 0; i < r.front.length; i++)
      if (r.front[i]) line(g, r.points[i]!, r.points[i + 1]!, c, w);
  }
  g.beginPath();
  g.arc(rot.origin.x, rot.origin.y, 3, 0, Math.PI * 2);
  g.fillStyle = '#ffffff';
  g.strokeStyle = GIZMO_COLORS.outline;
  g.lineWidth = 2;
  g.stroke();
  g.fill();
}

function line(g: CanvasRenderingContext2D, a: V2, b: V2, color: string, width: number) {
  g.beginPath();
  g.moveTo(a.x, a.y);
  g.lineTo(b.x, b.y);
  g.lineCap = 'round';
  g.strokeStyle = GIZMO_COLORS.outline;
  g.lineWidth = width + 2.5;
  g.stroke();
  g.strokeStyle = color;
  g.lineWidth = width;
  g.stroke();
}

function arrowHead(g: CanvasRenderingContext2D, from: V2, tip: V2, color: string) {
  const dx = tip.x - from.x;
  const dy = tip.y - from.y;
  const len = Math.hypot(dx, dy) || 1;
  const ux = dx / len;
  const uy = dy / len;
  const head = Math.min(GIZMO.headPx, len * 0.35);
  const half = GIZMO.headHalfPx;
  const bx = tip.x - ux * head;
  const by = tip.y - uy * head;
  g.beginPath();
  g.moveTo(tip.x, tip.y);
  g.lineTo(bx - uy * half, by + ux * half);
  g.lineTo(bx + uy * half, by - ux * half);
  g.closePath();
  g.lineJoin = 'round';
  g.strokeStyle = GIZMO_COLORS.outline;
  g.lineWidth = 2.5;
  g.stroke();
  g.fillStyle = color;
  g.fill();
}

/** C402: the locked gizmo's note, centred under its origin, on a dark plate. */
function lockedNote(g: CanvasRenderingContext2D, at: V2, text: string) {
  g.save();
  g.font = '12px system-ui, sans-serif';
  g.textAlign = 'center';
  g.textBaseline = 'top';
  const w = g.measureText(text).width + 12;
  const y = at.y + 14;
  g.globalAlpha = 0.85;
  g.fillStyle = GIZMO_COLORS.iconBg;
  g.fillRect(at.x - w / 2, y - 3, w, 20);
  g.globalAlpha = 1;
  g.fillStyle = GIZMO_COLORS.icon;
  g.fillText(text, at.x, y);
  g.restore();
}

/** Clears and draws the overlay (CSS px; the caller has set the dpr transform). */
export function drawOverlay(
  g: CanvasRenderingContext2D,
  vc: ViewCamera | null,
  o: OverlayScene,
): void {
  g.clearRect(0, 0, vc?.width ?? g.canvas.width, vc?.height ?? g.canvas.height);
  if (!vc) return;
  if (o.helpers?.length) helperLines(g, vc, o.helpers);
  if (o.box) {
    const p = o.box.map((c) => projectPoint(vc, c));
    for (const [a, b] of BOX_EDGES) {
      const pa = p[a];
      const pb = p[b];
      if (pa && pb) line(g, pa, pb, GIZMO_COLORS.box, 1.5);
    }
  }
  for (const l of o.icons ?? []) icon(g, l, l.id === o.selected);
  if (o.rotate) rings(g, o.rotate, o);
  const origin = o.rotate?.origin ?? o.gizmo?.origin;
  if (o.locked && origin) lockedNote(g, origin, o.locked);
  const gz = o.gizmo;
  if (!gz) return;
  const colorOf = (h: ToolHandle, base: string) =>
    o.locked
      ? GIZMO_COLORS.locked
      : o.active === h || (o.active === null && o.hover === h)
        ? GIZMO_COLORS.active
        : base;
  g.save();
  for (const pl of gz.planes) {
    if (!pl.visible) continue;
    if (o.active && o.active !== pl.handle) continue;
    const c = colorOf(pl.handle, GIZMO_COLORS[PLANE_COLOR[pl.handle]]);
    g.beginPath();
    g.moveTo(pl.quad[0].x, pl.quad[0].y);
    for (const p of pl.quad.slice(1)) g.lineTo(p.x, p.y);
    g.closePath();
    g.globalAlpha = 0.35;
    g.fillStyle = c;
    g.fill();
    g.globalAlpha = 1;
    g.lineJoin = 'round';
    g.strokeStyle = GIZMO_COLORS.outline;
    g.lineWidth = 3;
    g.stroke();
    g.strokeStyle = c;
    g.lineWidth = 1.5;
    g.stroke();
  }
  for (const ax of gz.axes) {
    if (!ax.visible) continue;
    if (o.active && o.active !== ax.handle && !o.active.includes(ax.handle)) continue;
    const c = colorOf(ax.handle, GIZMO_COLORS[ax.handle]);
    line(g, gz.origin, ax.end, c, 2.5);
    arrowHead(g, gz.origin, ax.end, c);
  }
  // the origin
  g.beginPath();
  g.arc(gz.origin.x, gz.origin.y, 3, 0, Math.PI * 2);
  g.fillStyle = '#ffffff';
  g.strokeStyle = GIZMO_COLORS.outline;
  g.lineWidth = 2;
  g.stroke();
  g.fill();
  g.restore();
}
