/**
 * EDITOR window, Scene view tab (SC04): draws the move gizmo and the selection's bounds box on
 * the tab's 2D overlay canvas (over the streamed picture, same CSS box; no output round trip).
 * Every stroke has a dark outline under it, so the colours stand out on light objects as well as
 * on the dark background (gizmo-draw.test.ts checks >= 3:1 both ways, decision 0013 non-text).
 */
import {
  BOX_EDGES,
  GIZMO,
  projectPoint,
  type GizmoLayout,
  type Handle,
  type V2,
  type V3,
  type ViewCamera,
} from './gizmo-math';

/** Axis colours (Unity / UE5 convention), hover / drag colour, selection box, outline. */
export const GIZMO_COLORS = {
  x: '#ff5a5f',
  y: '#7be05a',
  z: '#5a9bff',
  active: '#ffd84a',
  box: '#ffa23a',
  outline: '#000000',
} as const;

/** Plane handles take the colour of the axis they are normal to (Unity). */
const PLANE_COLOR: Record<'xy' | 'yz' | 'xz', 'x' | 'y' | 'z'> = { xy: 'z', yz: 'x', xz: 'y' };

export type OverlayScene = {
  /** The selected entity's bounds corners (world), or null. */
  box: V3[] | null;
  gizmo: GizmoLayout | null;
  hover: Handle | null;
  /** The handle being dragged (drawn in the active colour; the others dimmed). */
  active: Handle | null;
};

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

/** Clears and draws the overlay (CSS px; the caller has set the dpr transform). */
export function drawOverlay(
  g: CanvasRenderingContext2D,
  vc: ViewCamera | null,
  o: OverlayScene,
): void {
  g.clearRect(0, 0, vc?.width ?? g.canvas.width, vc?.height ?? g.canvas.height);
  if (!vc) return;
  if (o.box) {
    const p = o.box.map((c) => projectPoint(vc, c));
    for (const [a, b] of BOX_EDGES) {
      const pa = p[a];
      const pb = p[b];
      if (pa && pb) line(g, pa, pb, GIZMO_COLORS.box, 1.5);
    }
  }
  const gz = o.gizmo;
  if (!gz) return;
  const colorOf = (h: Handle, base: string) =>
    o.active === h || (o.active === null && o.hover === h) ? GIZMO_COLORS.active : base;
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
