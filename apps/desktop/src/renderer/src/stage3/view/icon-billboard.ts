/**
 * Engine-drawn actor icons (SV02c, decision 0018 addendum "SV02 look and rollout", SV02-Q2.3):
 * camera-facing quads of a constant screen size, drawn by the Scene view's helper pass
 * (helper-pass.ts, development flag RENDER_RIFF_ENGINE_GIZMOS) over the picture, always on top
 * (the G401 pick rule: an occluded icon is still drawn and pickable).
 *
 * - **Atlas**: one cell per icon id of the shared set (hierarchy/actor-icon-shapes.ts, the SAME
 *   data the hierarchy's SVG and the editor's 2D overlay draw) + the fallback box, in four looks
 *   (plain, selected, ghost, selected ghost). Each cell is the whole icon as the 2D overlay draws it
 *   (scene-view/gizmo-draw.ts `icon`): dark disc, ring, the 16 x 16 drawing scaled to 14 px; the
 *   selected look in the selection colour (ring 2 px), the ghost look translucent with a dashed
 *   ring. Rasterised on a 2D canvas at the picture's render px per CSS px, so a cell maps 1:1 to
 *   the pixels it covers.
 * - **Quads**: placed at the icon layouts the editor hit-tests (scene-view/scene-icons.ts
 *   `iconLayouts`, CSS px of the picture, far to near), mapped to clip space over the same
 *   viewport. A quad is screen-aligned (faces the camera) and its size is constant in CSS px.
 *
 * Vertex layout (ICON_VERTEX_FLOATS): clip x, clip y, atlas u, atlas v.
 * New code, not a port. Plain data + functions.
 */
import {
  ACTOR_ICON_SHAPES,
  actorIconShapes,
  FALLBACK_ICON_SHAPES,
  type IconShape,
} from '../../hierarchy/actor-icon-shapes';
import { SCENE_ICON, type IconLayout } from '../../scene-view/scene-icons';
import { GHOST_ALPHA } from '../../scene-view/scene-view-parts';
import { EDITOR_PALETTE } from './editor-palette';

/** A cell's side in CSS px: the disc + its ring stroke + an anti-aliasing margin. */
export const ICON_CELL_CSS = SCENE_ICON.sizePx + 4;
/** The atlas key of the generic box (an icon id the set has no drawing for). */
export const ICON_FALLBACK_KEY = '#fallback';
export const ICON_VERTEX_FLOATS = 4;
export const ICON_QUAD_VERTICES = 6;

/** The four looks of a cell, by index `(selected ? 1 : 0) + (ghost ? 2 : 0)`. */
export type IconLook = { selected: boolean; ghost: boolean };
export const ICON_LOOKS: readonly IconLook[] = [
  { selected: false, ghost: false },
  { selected: true, ghost: false },
  { selected: false, ghost: true },
  { selected: true, ghost: true },
];
const lookIndex = (selected: boolean, ghost: boolean) => (selected ? 1 : 0) + (ghost ? 2 : 0);

/** One cell of the atlas: its pixel rect and texture coordinates. */
export type IconAtlasCell = {
  x: number;
  y: number;
  u0: number;
  v0: number;
  u1: number;
  v1: number;
};

/** Where every icon / look sits in the atlas (one row per icon id, one column per look). */
export type IconAtlasLayout = {
  /** Render px per CSS px it was laid out for. */
  scale: number;
  /** A cell's side in px. */
  cellPx: number;
  width: number;
  height: number;
  /** Icon ids in row order (the set's ids, then ICON_FALLBACK_KEY). */
  ids: readonly string[];
  /** Per id: the cells of the four looks (ICON_LOOKS order). */
  cells: ReadonlyMap<string, readonly IconAtlasCell[]>;
};

/** The atlas rows: every id of the shared icon set, then the fallback box. */
export function iconAtlasIds(): string[] {
  return [...Object.keys(ACTOR_ICON_SHAPES), ICON_FALLBACK_KEY];
}

/** The drawing of an atlas row (the fallback row = the set's fallback box). */
export function iconAtlasShapes(id: string): readonly IconShape[] {
  return id === ICON_FALLBACK_KEY ? FALLBACK_ICON_SHAPES : actorIconShapes(id);
}

/** Render px per CSS px, quantised so float noise does not rebuild the atlas. */
export function iconAtlasScale(pxPerCss: number): number {
  const s = Number.isFinite(pxPerCss) && pxPerCss > 0 ? pxPerCss : 1;
  return Math.min(8, Math.max(0.25, Math.round(s * 8) / 8));
}

export function createIconAtlasLayout(
  pxPerCss: number,
  ids: readonly string[] = iconAtlasIds(),
): IconAtlasLayout {
  const scale = iconAtlasScale(pxPerCss);
  const cellPx = Math.max(1, Math.ceil(ICON_CELL_CSS * scale));
  const width = cellPx * ICON_LOOKS.length;
  const height = cellPx * Math.max(1, ids.length);
  const cells = new Map<string, IconAtlasCell[]>();
  ids.forEach((id, row) => {
    cells.set(
      id,
      ICON_LOOKS.map((_, col) => {
        const x = col * cellPx;
        const y = row * cellPx;
        return {
          x,
          y,
          u0: x / width,
          v0: y / height,
          u1: (x + cellPx) / width,
          v1: (y + cellPx) / height,
        };
      }),
    );
  });
  return { scale, cellPx, width, height, ids: ids.slice(), cells };
}

/** The cell of an icon id in a look (an id without a drawing: the fallback box). */
export function iconAtlasCell(
  a: IconAtlasLayout,
  icon: string,
  selected: boolean,
  ghost: boolean,
): IconAtlasCell {
  const row = a.cells.get(icon) ?? a.cells.get(ICON_FALLBACK_KEY);
  if (!row) throw new Error('icon atlas without a fallback row');
  return row[lookIndex(selected, ghost)]!;
}

/** The 2D canvas calls the rasteriser makes (a CanvasRenderingContext2D / its offscreen twin). */
export type IconCanvas2D = Pick<
  CanvasRenderingContext2D,
  | 'save'
  | 'restore'
  | 'translate'
  | 'scale'
  | 'beginPath'
  | 'arc'
  | 'roundRect'
  | 'fill'
  | 'stroke'
  | 'setLineDash'
  | 'clearRect'
  | 'globalAlpha'
  | 'fillStyle'
  | 'strokeStyle'
  | 'lineWidth'
  | 'lineCap'
  | 'lineJoin'
>;

/**
 * One icon on a 2D canvas, centred at (0, 0) in CSS px, exactly as the 2D overlay draws it
 * (scene-view/gizmo-draw.ts `icon`): the disc, the ring, the drawing.
 */
export function drawIconLook(
  g: IconCanvas2D,
  shapes: readonly IconShape[],
  look: IconLook,
  path: (d: string) => Path2D,
): void {
  const r = SCENE_ICON.sizePx / 2;
  const { selected, ghost } = look;
  g.save();
  if (ghost) g.globalAlpha = GHOST_ALPHA;
  g.beginPath();
  g.arc(0, 0, r, 0, Math.PI * 2);
  g.fillStyle = EDITOR_PALETTE.iconBg;
  if (!ghost) g.globalAlpha = 0.85;
  g.fill();
  g.globalAlpha = ghost ? GHOST_ALPHA : 1;
  g.lineWidth = selected ? 2 : 1;
  g.strokeStyle = selected
    ? EDITOR_PALETTE.selection
    : ghost
      ? EDITOR_PALETTE.ghost
      : EDITOR_PALETTE.icon;
  g.setLineDash(ghost ? [3, 3] : []);
  g.stroke();
  g.setLineDash([]);
  // the 16 x 16 drawing scaled to 14 px, centred
  const k = 14 / 16;
  g.save();
  g.translate(-7, -7);
  g.scale(k, k);
  g.lineWidth = 1.5;
  g.lineCap = 'round';
  g.lineJoin = 'round';
  g.strokeStyle = selected ? EDITOR_PALETTE.selection : EDITOR_PALETTE.icon;
  for (const s of shapes) {
    if ('path' in s) {
      g.setLineDash([]);
      g.stroke(path(s.path));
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

/** Every cell of the atlas on a canvas of `a.width` x `a.height` px. */
export function drawIconAtlas(
  a: IconAtlasLayout,
  g: IconCanvas2D,
  path: (d: string) => Path2D,
): void {
  g.clearRect(0, 0, a.width, a.height);
  const k = a.cellPx / ICON_CELL_CSS;
  for (const id of a.ids) {
    const shapes = iconAtlasShapes(id);
    const row = a.cells.get(id)!;
    ICON_LOOKS.forEach((look, col) => {
      const c = row[col]!;
      g.save();
      g.translate(c.x + a.cellPx / 2, c.y + a.cellPx / 2);
      g.scale(k, k);
      drawIconLook(g, shapes, look, path);
      g.restore();
    });
  }
}

/** The atlas rasterised on an OffscreenCanvas (the output page; premultiplied on upload). */
export function rasterizeIconAtlas(a: IconAtlasLayout): OffscreenCanvas {
  const canvas = new OffscreenCanvas(a.width, a.height);
  const g = canvas.getContext('2d');
  if (!g) throw new Error('icon atlas: no 2D context');
  drawIconAtlas(a, g as unknown as IconCanvas2D, (d) => new Path2D(d));
  return canvas;
}

/** One icon to draw: the editor's layout (CSS px of the picture) and its look. */
export type IconBillboard = {
  id: string;
  icon: string;
  /** Centre, CSS px of the picture (the editor hit-tests the same point). */
  x: number;
  y: number;
  selected: boolean;
  ghost: boolean;
};

/**
 * The icons of a frame from its parts: the editor's layouts (far to near: the draw order), the
 * selected one (the first selected id, as the 2D overlay) tinted.
 */
export function iconBillboardsOf(
  layouts: readonly IconLayout[],
  selected: string | null,
): IconBillboard[] {
  return layouts.map((l) => ({
    id: l.id,
    icon: l.icon,
    x: l.x,
    y: l.y,
    selected: l.id === selected,
    ghost: l.ghost === true,
  }));
}

/** CSS px of the picture -> clip x / y (the inverse of gizmo-math `projectPoint`). */
export function clipOfCss(
  x: number,
  y: number,
  viewport: { width: number; height: number },
): [number, number] {
  return [(x / viewport.width) * 2 - 1, 1 - (y / viewport.height) * 2];
}

export type ExpandedIcons = { data: Float32Array<ArrayBuffer>; vertices: number };

/**
 * Every icon as a quad of ICON_CELL_CSS CSS px centred on its layout, in order (far to near).
 * `into` is reused when large enough.
 */
export function expandIcons(
  icons: readonly IconBillboard[],
  viewport: { width: number; height: number },
  atlas: IconAtlasLayout,
  into?: Float32Array<ArrayBuffer>,
): ExpandedIcons {
  if (!(viewport.width > 0) || !(viewport.height > 0) || icons.length === 0)
    return { data: into ?? new Float32Array(0), vertices: 0 };
  const need = icons.length * ICON_QUAD_VERTICES * ICON_VERTEX_FLOATS;
  const data = into && into.length >= need ? into : new Float32Array(need);
  const hx = ICON_CELL_CSS / viewport.width;
  const hy = ICON_CELL_CSS / viewport.height;
  let at = 0;
  const put = (x: number, y: number, u: number, v: number) => {
    data[at++] = x;
    data[at++] = y;
    data[at++] = u;
    data[at++] = v;
  };
  for (const i of icons) {
    const [cx, cy] = clipOfCss(i.x, i.y, viewport);
    const c = iconAtlasCell(atlas, i.icon, i.selected, i.ghost);
    const l = cx - hx;
    const r = cx + hx;
    const t = cy + hy;
    const b = cy - hy;
    // two triangles: top-left, bottom-left, top-right / top-right, bottom-left, bottom-right
    put(l, t, c.u0, c.v0);
    put(l, b, c.u0, c.v1);
    put(r, t, c.u1, c.v0);
    put(r, t, c.u1, c.v0);
    put(l, b, c.u0, c.v1);
    put(r, b, c.u1, c.v1);
  }
  return { data, vertices: icons.length * ICON_QUAD_VERTICES };
}
