/**
 * Engine-drawn transform gizmo (SV02d, decision 0018 addendum "SV02 look and rollout", SV02-Q2.1):
 * the Move tool's arrows (cylinder + cone), plane squares and screen-plane circle, and the Rotate
 * tool's tori + view ring, as solid unlit meshes of a constant screen size, built from the SAME
 * layouts the editor hit-tests (scene-view/gizmo-math.ts `gizmoLayout`, scene-view/rotate-math.ts
 * `rotateLayout`, both computed by `sceneViewPartsOf` from the frame camera), so a click on a drawn
 * handle hits that handle (gizmo-mesh.test.ts projects every triangle and checks it).
 *
 * - Sizes are CSS px of the picture, turned into world units at the gizmo origin (the layout's
 *   world length / radius per px), so the meshes keep the hit-test's perspective too.
 * - Colours: the shared editor palette (X red, Y green, Z blue, hovered / dragged yellow, the
 *   screen circle / view ring light grey, a Live lock grey), drawn as they are (unlit, sRGB).
 * - While a handle is dragged, the others are hidden (as the 2D overlay: an axis stays with its
 *   plane square).
 * - The thin parts (plane square edges, screen circle, view ring) are anti-aliased lines
 *   (line-renderer.ts) over a dark outline; the solids are triangles (world space) the helper pass
 *   draws on top of everything, depth-tested only among themselves.
 *
 * SV02g: + the Scale tool's cube-tipped axis handles (`AxisTip` `cube`, `addBox`) and its centre
 * cube, from scene-view/scale-math.ts `scaleLayout` (the entity's own axes).
 *
 * New code, not a port. Plain data + functions.
 */
import {
  add,
  cross,
  GIZMO,
  normalize,
  scale,
  sub,
  type GizmoLayout,
  type V3,
} from '../../scene-view/gizmo-math';
import type { ToolHandle } from '../../scene-view/gizmo-view';
import { FREE_ROTATE } from '../../scene-view/free-rotate-math';
import { ROTATE, type RotateLayout } from '../../scene-view/rotate-math';
import { SCALE, type ScaleLayout } from '../../scene-view/scale-math';
import type { SceneViewGizmo } from '../../scene-view/scene-view-parts';
import { rgbaOf, type PaletteKey } from './editor-palette';
import type { LineSegment } from './line-renderer';

/** Screen sizes of the solid gizmo (CSS px). */
export const GIZMO_MESH = {
  /** Arrow shaft radius. */
  shaftPx: 1.5,
  /** Arrow cone: length and base radius (the 2D head's, inside `GIZMO.hitPx` of the axis). */
  conePx: GIZMO.headPx,
  coneRadiusPx: GIZMO.headHalfPx,
  /** Rotate ring tube radius (well inside `ROTATE.hitPx`). */
  tubePx: 2,
  /** The white origin ball. */
  originPx: 2.5,
  /** Sides of a cylinder / cone / tube cross-section. */
  sides: 16,
  /** Plane square fill opacity (normal / hovered or dragged). */
  fill: 0.2,
  fillHot: 0.45,
  /** Line widths (CSS px) and the dark outline under them (extra px). */
  planeEdgePx: 2,
  screenPx: 1.75,
  viewRingPx: 2,
  outlinePx: 2.5,
  /** Segments of the screen-plane circle. */
  circleSegments: 48,
} as const;

export type GizmoRgba = [number, number, number, number];
/** `solid`: opaque, depth-tested among the gizmo's own solids; `fill`: translucent over them. */
export type GizmoLayer = 'solid' | 'fill';

/** Triangles (3 world points each) of one handle in one colour. */
export type GizmoPart = {
  handle: ToolHandle | null;
  layer: GizmoLayer;
  color: GizmoRgba;
  tris: V3[];
};

/** A thin polyline of one handle (always on top, anti-aliased, over a dark outline). */
export type GizmoLine = {
  handle: ToolHandle | null;
  points: V3[];
  color: GizmoRgba;
  widthPx: number;
};

export type GizmoMesh = { parts: GizmoPart[]; lines: GizmoLine[] };

export type GizmoMeshInput = {
  gizmo: SceneViewGizmo | null;
  layout: GizmoLayout | null;
  rotate: RotateLayout | null;
  /** SV02g: the Scale tool's layout (default none). */
  scale?: ScaleLayout | null;
};

export const EMPTY_GIZMO_MESH: Readonly<GizmoMesh> = Object.freeze({ parts: [], lines: [] });

/** How an axis handle ends: `cone` (Move), `cube` (Scale, SV02g). */
export type AxisTip = 'cone' | 'cube';

// --- primitives (world space) ---------------------------------------------------------------------

/** Two unit vectors perpendicular to `d` and to each other. */
function frameOf(d: V3): [V3, V3] {
  const ref: V3 = Math.abs(d[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
  const u = normalize(cross(ref, d)) ?? [1, 0, 0];
  const v = normalize(cross(d, u)) ?? [0, 0, 1];
  return [u, v];
}

function circleAt(c: V3, u: V3, v: V3, r: number, k: number, n: number): V3 {
  const a = (k / n) * Math.PI * 2;
  return add(c, add(scale(u, r * Math.cos(a)), scale(v, r * Math.sin(a))));
}

/** A closed cylinder from `a` to `b`. */
export function addCylinder(tris: V3[], a: V3, b: V3, r: number, n: number = GIZMO_MESH.sides) {
  const d = normalize(sub(b, a));
  if (!d) return;
  const [u, v] = frameOf(d);
  for (let k = 0; k < n; k++) {
    const a0 = circleAt(a, u, v, r, k, n);
    const a1 = circleAt(a, u, v, r, k + 1, n);
    const b0 = circleAt(b, u, v, r, k, n);
    const b1 = circleAt(b, u, v, r, k + 1, n);
    tris.push(a0, b0, b1, a0, b1, a1, a, a1, a0, b, b0, b1);
  }
}

/** A cone with its base disc at `base` and its point at `tip`. */
export function addCone(tris: V3[], base: V3, tip: V3, r: number, n: number = GIZMO_MESH.sides) {
  const d = normalize(sub(tip, base));
  if (!d) return;
  const [u, v] = frameOf(d);
  for (let k = 0; k < n; k++) {
    const p0 = circleAt(base, u, v, r, k, n);
    const p1 = circleAt(base, u, v, r, k + 1, n);
    tris.push(p0, tip, p1, base, p1, p0);
  }
}

/**
 * SV02g: a box centred at `c` with half extents `half` along the unit axes `axes` (12 triangles,
 * outward winding for a right-handed basis).
 */
export function addBox(tris: V3[], c: V3, axes: readonly [V3, V3, V3], half: number) {
  const [ex, ey, ez] = axes.map((a) => scale(a, half)) as [V3, V3, V3];
  const p = (sx: number, sy: number, sz: number): V3 =>
    add(c, add(scale(ex, sx), add(scale(ey, sy), scale(ez, sz))));
  // each face: its corners counter-clockwise seen from outside
  const faces: [V3, V3, V3, V3][] = [
    [p(1, -1, -1), p(1, 1, -1), p(1, 1, 1), p(1, -1, 1)],
    [p(-1, -1, 1), p(-1, 1, 1), p(-1, 1, -1), p(-1, -1, -1)],
    [p(-1, 1, -1), p(-1, 1, 1), p(1, 1, 1), p(1, 1, -1)],
    [p(-1, -1, 1), p(-1, -1, -1), p(1, -1, -1), p(1, -1, 1)],
    [p(-1, -1, 1), p(1, -1, 1), p(1, 1, 1), p(-1, 1, 1)],
    [p(1, -1, -1), p(-1, -1, -1), p(-1, 1, -1), p(1, 1, -1)],
  ];
  for (const [a, b, cc, d] of faces) tris.push(a, b, cc, a, cc, d);
}

/** A small ball (latitude / longitude). */
export function addSphere(tris: V3[], c: V3, r: number, n = 10) {
  const at = (i: number, j: number): V3 => {
    const th = (i / n) * Math.PI;
    const ph = (j / n) * Math.PI * 2;
    return add(c, [
      r * Math.sin(th) * Math.cos(ph),
      r * Math.cos(th),
      r * Math.sin(th) * Math.sin(ph),
    ]);
  };
  for (let i = 0; i < n; i++)
    for (let j = 0; j < n; j++) {
      const p00 = at(i, j);
      const p01 = at(i, j + 1);
      const p10 = at(i + 1, j);
      const p11 = at(i + 1, j + 1);
      tris.push(p00, p10, p11, p00, p11, p01);
    }
}

/**
 * A tube of radius `r` along the ring's points where `front[i]` (segment i = points i..i+1), the
 * cross-section in the plane of the ring's radial direction and `axis` (a torus piece).
 */
export function addRingTube(
  tris: V3[],
  center: V3,
  axis: V3,
  points: readonly V3[],
  front: readonly boolean[],
  r: number,
  n: number = GIZMO_MESH.sides,
) {
  const section = (p: V3): V3[] => {
    const radial = normalize(sub(p, center)) ?? frameOf(axis)[0];
    const out: V3[] = [];
    for (let k = 0; k <= n; k++) out.push(circleAt(p, radial, axis, r, k, n));
    return out;
  };
  let prev: V3[] | null = null;
  let prevI = -2;
  for (let i = 0; i < front.length; i++) {
    if (!front[i]) continue;
    const s0 = prev && prevI === i - 1 ? prev : section(points[i]!);
    const s1 = section(points[i + 1]!);
    for (let k = 0; k < n; k++)
      tris.push(s0[k]!, s1[k]!, s1[k + 1]!, s0[k]!, s1[k + 1]!, s0[k + 1]!);
    prev = s1;
    prevI = i;
  }
}

// --- the gizmo --------------------------------------------------------------------------------------

const AXIS_KEY = { x: 'x', y: 'y', z: 'z' } as const;
const RING_KEY: Record<'rx' | 'ry' | 'rz' | 'rv', PaletteKey> = {
  rx: 'x',
  ry: 'y',
  rz: 'z',
  rv: 'screen',
};
const PLANE_KEYS: Record<'xy' | 'yz' | 'xz', [PaletteKey, PaletteKey]> = {
  xy: ['x', 'y'],
  yz: ['y', 'z'],
  xz: ['x', 'z'],
};

/** The colour of a handle: grey under a Live lock, yellow when hovered / dragged, else `base`. */
export function gizmoHandleColor(g: SceneViewGizmo, h: ToolHandle, base: PaletteKey): GizmoRgba {
  if (g.locked) return rgbaOf('locked');
  const hot = g.active === h || (g.active === null && g.hover === h);
  return rgbaOf(hot ? 'active' : base);
}

const isHot = (g: SceneViewGizmo, h: ToolHandle) =>
  !g.locked && (g.active === h || (g.active === null && g.hover === h));

/** One axis handle: a shaft from the origin and its tip, `L` long (world), `wpp` world per px. */
function addAxisHandle(
  out: GizmoPart[],
  handle: ToolHandle,
  origin: V3,
  dir: V3,
  L: number,
  wpp: number,
  tip: AxisTip,
  color: GizmoRgba,
) {
  const tris: V3[] = [];
  const end = add(origin, scale(dir, L));
  switch (tip) {
    case 'cone': {
      const base = add(origin, scale(dir, L - GIZMO_MESH.conePx * wpp));
      addCylinder(tris, origin, base, GIZMO_MESH.shaftPx * wpp);
      addCone(tris, base, end, GIZMO_MESH.coneRadiusPx * wpp);
      break;
    }
    case 'cube': {
      // SV02g: the shaft stops at the cube, centred on the hit-tested axis end
      const half = SCALE.cubePx * wpp;
      addCylinder(tris, origin, add(origin, scale(dir, L - half)), GIZMO_MESH.shaftPx * wpp);
      addBox(tris, end, cubeAxes(dir), half);
      break;
    }
  }
  out.push({ handle, layer: 'solid', color, tris });
}

/** A right-handed frame whose first axis is `d` (a tip cube faces along its axis). */
function cubeAxes(d: V3): [V3, V3, V3] {
  const [u, v] = frameOf(d);
  return [d, u, v];
}

const SCALE_AXIS_KEY = { sx: 'x', sy: 'y', sz: 'z' } as const;

/**
 * SV02g: the Scale tool: a shaft + cube per visible axis (the entity's own axes), the centre cube
 * (uniform, screen-circle grey). An axis being dragged hides the others; the centre being dragged
 * keeps every handle (all three scale).
 */
function scaleMesh(g: SceneViewGizmo, l: ScaleLayout): GizmoMesh {
  const parts: GizmoPart[] = [];
  const wpp = l.worldLength / SCALE.axisPx;
  const a = g.active;
  for (const ax of l.axes) {
    if (!ax.visible || (a && a !== 'su' && a !== ax.handle)) continue;
    const color = gizmoHandleColor(g, ax.handle, SCALE_AXIS_KEY[ax.handle]);
    addAxisHandle(parts, ax.handle, g.origin, ax.dir, l.worldLength, wpp, 'cube', color);
  }
  const centre: V3[] = [];
  addBox(centre, g.origin, l.basis, SCALE.centerPx * wpp);
  parts.push({
    handle: 'su',
    layer: 'solid',
    color: gizmoHandleColor(g, 'su', 'screen'),
    tris: centre,
  });
  return { parts, lines: [] };
}

function moveMesh(g: SceneViewGizmo, l: GizmoLayout): GizmoMesh {
  const parts: GizmoPart[] = [];
  const lines: GizmoLine[] = [];
  const origin = g.origin;
  const wpp = l.worldLength / GIZMO.axisPx;
  const a = g.active;
  for (const pl of l.planes) {
    if (!pl.visible || (a && a !== pl.handle)) continue;
    const [ka, kb] = PLANE_KEYS[pl.handle];
    const hot = isHot(g, pl.handle);
    const colA = gizmoHandleColor(g, pl.handle, ka);
    const colB = gizmoHandleColor(g, pl.handle, kb);
    const fill: GizmoRgba = [
      ...colA.slice(0, 3),
      hot ? GIZMO_MESH.fillHot : GIZMO_MESH.fill,
    ] as GizmoRgba;
    const [q0, q1, q2, q3] = pl.world;
    parts.push({ handle: pl.handle, layer: 'fill', color: fill, tris: [q0, q1, q2, q0, q2, q3] });
    // quad = (f,f) (t,f) (t,t) (f,t): (f,t)-(t,t) runs along the first axis, (t,f)-(t,t) the second
    lines.push({
      handle: pl.handle,
      points: [q3, q2],
      color: colA,
      widthPx: GIZMO_MESH.planeEdgePx,
    });
    lines.push({
      handle: pl.handle,
      points: [q1, q2],
      color: colB,
      widthPx: GIZMO_MESH.planeEdgePx,
    });
  }
  for (const ax of l.axes) {
    if (!ax.visible || (a && a !== ax.handle && !a.includes(ax.handle))) continue;
    const color = gizmoHandleColor(g, ax.handle, AXIS_KEY[ax.handle]);
    addAxisHandle(parts, ax.handle, origin, ax.dir, l.worldLength, wpp, 'cone', color);
  }
  // the screen-plane circle (UE: light grey) on the origin, facing the camera
  if ((!a || a === 'screen') && l.toEye) {
    const [u, v] = frameOf(l.toEye);
    const r = GIZMO.screenPx * wpp;
    const n = GIZMO_MESH.circleSegments;
    const points: V3[] = [];
    for (let k = 0; k <= n; k++) points.push(circleAt(origin, u, v, r, k, n));
    lines.push({
      handle: 'screen',
      points,
      color: gizmoHandleColor(g, 'screen', 'screen'),
      widthPx: GIZMO_MESH.screenPx,
    });
  }
  const ball: V3[] = [];
  addSphere(ball, origin, GIZMO_MESH.originPx * wpp);
  parts.push({ handle: null, layer: 'solid', color: [1, 1, 1, 1], tris: ball });
  return { parts, lines };
}

function rotateMesh(g: SceneViewGizmo, r: RotateLayout): GizmoMesh {
  const parts: GizmoPart[] = [];
  const lines: GizmoLine[] = [];
  const wpp = r.worldRadius / ROTATE.radiusPx;
  // SV02i: the faint free-rotate disc: a fan from the centre to the sphere's outline (the same
  // world points the editor hit-tests), translucent over the solids; hidden while a ring drags
  const s = r.sphere;
  if (s && (!g.active || g.active === 'rf')) {
    const hot = isHot(g, 'rf');
    const key: PaletteKey = g.locked ? 'locked' : hot ? 'active' : 'screen';
    const tris: V3[] = [];
    const n = s.world.length;
    for (let k = 0; k < n; k++) tris.push(s.center, s.world[k]!, s.world[(k + 1) % n]!);
    const color = rgbaOf(key, hot ? FREE_ROTATE.fillHot : FREE_ROTATE.fill);
    parts.push({ handle: 'rf', layer: 'fill', color, tris });
  }
  for (const ring of r.rings) {
    if (g.active && g.active !== ring.handle) continue;
    const color = gizmoHandleColor(g, ring.handle, RING_KEY[ring.handle]);
    if (ring.handle === 'rv') {
      lines.push({
        handle: 'rv',
        points: ring.world.slice(),
        color,
        widthPx: GIZMO_MESH.viewRingPx,
      });
      continue;
    }
    const tris: V3[] = [];
    addRingTube(tris, g.origin, ring.axis, ring.world, ring.front, GIZMO_MESH.tubePx * wpp);
    parts.push({ handle: ring.handle, layer: 'solid', color, tris });
  }
  const ball: V3[] = [];
  addSphere(ball, g.origin, 3 * wpp);
  parts.push({ handle: null, layer: 'solid', color: [1, 1, 1, 1], tris: ball });
  return { parts, lines };
}

/** The gizmo of one Scene view frame (empty without a target or a layout for its tool). */
export function gizmoMeshOf(i: GizmoMeshInput): GizmoMesh {
  const g = i.gizmo;
  if (!g) return EMPTY_GIZMO_MESH;
  if (g.tool === 'rotate') return i.rotate ? rotateMesh(g, i.rotate) : EMPTY_GIZMO_MESH;
  if (g.tool === 'scale') return i.scale ? scaleMesh(g, i.scale) : EMPTY_GIZMO_MESH;
  return i.layout ? moveMesh(g, i.layout) : EMPTY_GIZMO_MESH;
}

// --- GPU data ---------------------------------------------------------------------------------------

/** Floats per vertex: clip position (x y z w), colour (sRGB r g b, opacity). */
export const GIZMO_VERTEX_FLOATS = 8;

export type ExpandedGizmo = {
  data: Float32Array<ArrayBuffer>;
  /** Vertices of the opaque solids (from 0), then of the translucent fills. */
  solid: number;
  fill: number;
};

/** The mesh's triangles in clip space (solids first, then fills); grows `out` when needed. */
export function expandGizmoMesh(
  mesh: GizmoMesh,
  viewProj: ArrayLike<number>,
  out: Float32Array<ArrayBuffer> = new Float32Array(0),
): ExpandedGizmo {
  let total = 0;
  for (const p of mesh.parts) total += p.tris.length;
  let data = out;
  if (data.length < total * GIZMO_VERTEX_FLOATS) {
    data = new Float32Array(Math.max(total * GIZMO_VERTEX_FLOATS, data.length * 2));
  }
  const m = viewProj;
  let o = 0;
  const put = (p: GizmoPart) => {
    const [r, g, b, a] = p.color;
    for (const [x, y, z] of p.tris) {
      data[o++] = m[0]! * x + m[4]! * y + m[8]! * z + m[12]!;
      data[o++] = m[1]! * x + m[5]! * y + m[9]! * z + m[13]!;
      data[o++] = m[2]! * x + m[6]! * y + m[10]! * z + m[14]!;
      data[o++] = m[3]! * x + m[7]! * y + m[11]! * z + m[15]!;
      data[o++] = r;
      data[o++] = g;
      data[o++] = b;
      data[o++] = a;
    }
  };
  let solid = 0;
  let fill = 0;
  for (const p of mesh.parts)
    if (p.layer === 'solid') {
      put(p);
      solid += p.tris.length;
    }
  for (const p of mesh.parts)
    if (p.layer === 'fill') {
      put(p);
      fill += p.tris.length;
    }
  return { data, solid, fill };
}

/** The mesh's thin lines as always-on-top segments: every dark outline first, then the colours. */
export function gizmoLineSegments(mesh: GizmoMesh): LineSegment[] {
  const out: LineSegment[] = [];
  const outline = rgbaOf('outline');
  for (const pass of ['outline', 'color'] as const)
    for (const l of mesh.lines)
      for (let k = 0; k + 1 < l.points.length; k++)
        out.push({
          a: l.points[k]!,
          b: l.points[k + 1]!,
          color: pass === 'outline' ? outline : l.color,
          widthPx: pass === 'outline' ? l.widthPx + GIZMO_MESH.outlinePx : l.widthPx,
          depthTest: false,
        });
  return out;
}
