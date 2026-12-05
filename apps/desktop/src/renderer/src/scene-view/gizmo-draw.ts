/**
 * EDITOR window, Scene view tab (SC04): draws the move gizmo and the selection's bounds box on
 * the tab's 2D overlay canvas (over the streamed picture, same CSS box; no output round trip).
 * G401: + the light / camera helpers (under everything), the actor icons (the hierarchy's icon
 * set on a dark disc, constant size, far to near) and the rotate gizmo's rings. SV02g: + the
 * Scale tool's cube-tipped handles and centre cube.
 * Every stroke has a dark outline under it, so the colours stand out on light objects as well as
 * on the dark background (gizmo-draw.test.ts checks >= 3:1 both ways, decision 0013 non-text).
 */
import { actorIconShapes } from '../hierarchy/actor-icon-shapes';
import { EDITOR_PALETTE } from '../stage3/view/editor-palette';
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
import {
  HELPER_FILL_ALPHA,
  projectPolygon,
  projectSegment,
  type HelperFill,
  type HelperLine,
  type HelperStyle,
} from './helper-gizmos';
import type { RotateLayout } from './rotate-math';
import { FREE_ROTATE } from './free-rotate-math';
import { SCALE, type ScaleLayout } from './scale-math';
import { SCENE_ICON, type IconLayout } from './scene-icons';
import { GHOST_ALPHA } from './scene-view-parts';

/**
 * The overlay's colours, from the shared editor palette (`stage3/view/editor-palette.ts`, UE5
 * editor convention: X red, Y green, Z blue by axis name; hovered / dragged handle yellow;
 * selection orange; light-grey screen-space circle).
 */
export const GIZMO_COLORS = {
  x: EDITOR_PALETTE.x,
  y: EDITOR_PALETTE.y,
  z: EDITOR_PALETTE.z,
  active: EDITOR_PALETTE.active,
  /** The selection: the bounds box, a selected icon / light helper (G403: UE's orange). */
  box: EDITOR_PALETTE.selection,
  outline: EDITOR_PALETTE.outline,
  /** G401 / G403: the screen-space circle (view ring of the rotate gizmo, screen-plane move). */
  view: EDITOR_PALETTE.screen,
  /** G401: helpers (lights, cameras) and icons. */
  light: EDITOR_PALETTE.light,
  /** A selected light's helper: the selection colour. */
  lightSelected: EDITOR_PALETTE.selection,
  camera: EDITOR_PALETTE.camera,
  cameraLive: EDITOR_PALETTE.cameraLive,
  /** G402: the Main Camera's frustum. */
  cameraMain: EDITOR_PALETTE.cameraMain,
  icon: EDITOR_PALETTE.icon,
  iconBg: EDITOR_PALETTE.iconBg,
  /** C402: a locked (greyed, not draggable) gizmo and its note. */
  locked: EDITOR_PALETTE.locked,
  /** C403: the ghost of a behaviour-driven actor's authored pose (icon ring, dashed frustum). */
  ghost: EDITOR_PALETTE.ghost,
} as const;
/** C403: the ghost opacity (shared with the engine-drawn parts, scene-view-parts.ts). */
export { GHOST_ALPHA };

const HELPER_COLOR: Record<HelperStyle, string> = {
  light: GIZMO_COLORS.light,
  lightSelected: GIZMO_COLORS.lightSelected,
  camera: GIZMO_COLORS.camera,
  cameraLive: GIZMO_COLORS.cameraLive,
  cameraMain: GIZMO_COLORS.cameraMain,
  ghost: GIZMO_COLORS.ghost,
};
const RING_COLOR = { rx: 'x', ry: 'y', rz: 'z', rv: 'view' } as const;

/** G403 (UE): a plane handle is drawn in the colours of its TWO axes (one edge each). */
const PLANE_AXES_COLORS: Record<'xy' | 'yz' | 'xz', ['x' | 'y' | 'z', 'x' | 'y' | 'z']> = {
  xy: ['x', 'y'],
  yz: ['y', 'z'],
  xz: ['x', 'z'],
};

export type OverlayScene = {
  /** The selected entity's bounds corners (world), or null. */
  box: V3[] | null;
  gizmo: GizmoLayout | null;
  /** G401: the rotate gizmo (instead of `gizmo` with the Rotate tool). */
  rotate?: RotateLayout | null;
  /** SV02g: the Scale tool's handles (instead of `gizmo`). */
  scale?: ScaleLayout | null;
  /** G401: light / camera helper lines (world). */
  helpers?: readonly HelperLine[];
  /** SV02h: the frustums' near / far plane fills (world), under the helper lines. */
  fills?: readonly HelperFill[];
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

/** SV02h: faint translucent polygons (frustum planes) in their helper colour, no outline. */
function helperFills(g: CanvasRenderingContext2D, vc: ViewCamera, fills: readonly HelperFill[]) {
  for (const f of fills) {
    const s = projectPolygon(vc, f.points);
    if (!s) continue;
    g.beginPath();
    g.moveTo(s[0]!.x, s[0]!.y);
    for (const p of s.slice(1)) g.lineTo(p.x, p.y);
    g.closePath();
    g.globalAlpha = HELPER_FILL_ALPHA * (f.style === 'ghost' ? GHOST_ALPHA : 1);
    g.fillStyle = HELPER_COLOR[f.style];
    g.fill();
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
  g.strokeStyle = selected ? GIZMO_COLORS.box : ghost ? GIZMO_COLORS.ghost : GIZMO_COLORS.icon;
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
  g.strokeStyle = selected ? GIZMO_COLORS.box : GIZMO_COLORS.icon;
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

/** SV02i: the faint free-rotate disc (the sphere's outline, as hit-tested), brighter when hot. */
function freeSphereHint(g: CanvasRenderingContext2D, rot: RotateLayout, o: OverlayScene) {
  const s = rot.sphere;
  if (!s || (o.active && o.active !== 'rf')) return;
  const hot = !o.locked && (o.active === 'rf' || (o.active === null && o.hover === 'rf'));
  g.save();
  g.globalAlpha = hot ? FREE_ROTATE.fillHot : FREE_ROTATE.fill;
  g.fillStyle = o.locked ? GIZMO_COLORS.locked : hot ? GIZMO_COLORS.active : GIZMO_COLORS.view;
  g.beginPath();
  s.outline.forEach((p, i) => (i === 0 ? g.moveTo(p.x, p.y) : g.lineTo(p.x, p.y)));
  g.closePath();
  g.fill();
  g.restore();
}

function rings(g: CanvasRenderingContext2D, rot: RotateLayout, o: OverlayScene) {
  freeSphereHint(g, rot, o);
  for (const r of rot.rings) {
    if (o.active && o.active !== r.handle) continue;
    const hot = o.active === r.handle || (o.active === null && o.hover === r.handle);
    const c = o.locked
      ? GIZMO_COLORS.locked
      : hot
        ? GIZMO_COLORS.active
        : GIZMO_COLORS[RING_COLOR[r.handle]];
    const w = r.handle === 'rv' ? 2 : 3.25;
    for (let i = 0; i < r.front.length; i++)
      if (r.front[i]) line(g, r.points[i]!, r.points[i + 1]!, c, w);
  }
  g.beginPath();
  g.arc(rot.origin.x, rot.origin.y, 3, 0, Math.PI * 2);
  // token-exempt: gizmo handle colour on a canvas (GIZMO_COLORS family; drawn, not CSS)
  g.fillStyle = '#ffffff';
  g.strokeStyle = GIZMO_COLORS.outline;
  g.lineWidth = 2;
  g.stroke();
  g.fill();
}

const SCALE_AXIS_COLOR = { sx: 'x', sy: 'y', sz: 'z' } as const;

/** A screen-aligned filled square of half edge `half` over a dark outline (a cube handle). */
function square(g: CanvasRenderingContext2D, c: V2, half: number, color: string) {
  g.beginPath();
  g.rect(c.x - half, c.y - half, half * 2, half * 2);
  g.lineJoin = 'round';
  g.strokeStyle = GIZMO_COLORS.outline;
  g.lineWidth = 2.5;
  g.stroke();
  g.fillStyle = color;
  g.fill();
}

/**
 * SV02g: the Scale tool: a shaft per axis ending in a cube (a square here), the centre cube
 * (uniform) in the screen-circle grey. While an axis is dragged the others are hidden; while the
 * centre is dragged every handle shows (all three axes scale).
 */
function scaleHandles(g: CanvasRenderingContext2D, l: ScaleLayout, o: OverlayScene) {
  const colorOf = (h: ToolHandle, base: string) =>
    o.locked
      ? GIZMO_COLORS.locked
      : o.active === h || (o.active === null && o.hover === h)
        ? GIZMO_COLORS.active
        : base;
  for (const ax of l.axes) {
    if (!ax.visible) continue;
    if (o.active && o.active !== 'su' && o.active !== ax.handle) continue;
    const c = colorOf(ax.handle, GIZMO_COLORS[SCALE_AXIS_COLOR[ax.handle]]);
    line(g, l.origin, ax.end, c, 2.5);
    square(g, ax.end, SCALE.cubePx, c);
  }
  square(g, l.origin, SCALE.centerPx, colorOf('su', GIZMO_COLORS.view));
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
  // token-exempt: a canvas 2D font string (cannot read CSS tokens), same stack as --vj-font-ui
  g.font = "12px RenderRiffSans, RenderRiffSansJP, 'Hiragino Sans', 'Yu Gothic UI', sans-serif";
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
  if (o.fills?.length) helperFills(g, vc, o.fills);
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
  if (o.scale) scaleHandles(g, o.scale, o);
  const origin = o.rotate?.origin ?? o.scale?.origin ?? o.gizmo?.origin;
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
    const hot = o.active === pl.handle || (o.active === null && o.hover === pl.handle);
    const [ca, cb] = PLANE_AXES_COLORS[pl.handle];
    const colA = colorOf(pl.handle, GIZMO_COLORS[ca]);
    const colB = colorOf(pl.handle, GIZMO_COLORS[cb]);
    // UE: a small square between the two axes; faint fill, the two outer edges in the axes' colours
    const q = pl.quad;
    g.beginPath();
    g.moveTo(q[0].x, q[0].y);
    for (const p of q.slice(1)) g.lineTo(p.x, p.y);
    g.closePath();
    g.globalAlpha = hot ? 0.45 : 0.2;
    g.fillStyle = hot ? GIZMO_COLORS.active : colA;
    g.fill();
    g.globalAlpha = 1;
    // quad = (f,f) (t,f) (t,t) (f,t): the edge (f,t)-(t,t) runs along the first axis (its colour),
    // the edge (t,f)-(t,t) along the second
    line(g, q[3], q[2], colA, 2);
    line(g, q[1], q[2], colB, 2);
  }
  for (const ax of gz.axes) {
    if (!ax.visible) continue;
    if (o.active && o.active !== ax.handle && !o.active.includes(ax.handle)) continue;
    const c = colorOf(ax.handle, GIZMO_COLORS[ax.handle]);
    line(g, gz.origin, ax.end, c, 2.5);
    arrowHead(g, gz.origin, ax.end, c);
  }
  // G403: the screen-plane move circle (UE: light grey) on the origin
  if (!o.active || o.active === 'screen') {
    const c = colorOf('screen', GIZMO_COLORS.view);
    g.beginPath();
    g.arc(gz.origin.x, gz.origin.y, GIZMO.screenPx, 0, Math.PI * 2);
    g.lineWidth = 4;
    g.strokeStyle = GIZMO_COLORS.outline;
    g.stroke();
    g.lineWidth = 1.75;
    g.strokeStyle = c;
    g.stroke();
  }
  // the origin
  g.beginPath();
  g.arc(gz.origin.x, gz.origin.y, 2.5, 0, Math.PI * 2);
  // token-exempt: gizmo handle colour on a canvas (GIZMO_COLORS family; drawn, not CSS)
  g.fillStyle = '#ffffff';
  g.strokeStyle = GIZMO_COLORS.outline;
  g.lineWidth = 2;
  g.stroke();
  g.fill();
  g.restore();
}
