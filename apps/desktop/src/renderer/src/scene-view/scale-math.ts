/**
 * EDITOR window, Scene view tab (SV02g): the Scale tool's math, pure (no DOM). Same coordinates as
 * gizmo-math.ts (screen = CSS px of the picture, the camera of the shown frame).
 *
 * - Handles: three axis handles (`sx`, `sy`, `sz`: a shaft with a cube tip, `SCALE.axisPx` long on
 *   screen) along the entity's OWN axes (a scale is always local, as in Unity / UE: the World /
 *   Local toggle does not apply), and the centre cube (`su`) = uniform scale.
 * - Hit: the centre cube first (within `SCALE.centerHitPx` of the origin), then the nearest axis
 *   within `SCALE.hitPx` of its shaft or `SCALE.tipHitPx` of its tip. An axis seen end-on
 *   (shorter than `GIZMO.minAxisPx` on screen) is hidden and not hit.
 * - Drag: the pointer travel since the press along the handle's screen direction (an axis: from
 *   the origin towards its tip; the centre: right / up), over the handle's screen length (the
 *   centre: `SCALE.axisPx`), is the change of the scale factor (1 + travel / length). Cmd snaps the
 *   factor to `SCALE.snap`. A scale component never reaches 0 or changes sign: its magnitude stays
 *   >= `SCALE.min` (`clampScale`).
 *
 * Plain data + functions.
 */
import {
  add,
  distanceToSegment,
  GIZMO,
  projectPoint,
  scale,
  worldPerPixel,
  type Basis,
  type V2,
  type V3,
  type ViewCamera,
} from './gizmo-math';

export type ScaleHandle = 'sx' | 'sy' | 'sz' | 'su';
export type ScaleAxisHandle = Exclude<ScaleHandle, 'su'>;
export const SCALE_HANDLES: readonly ScaleHandle[] = ['sx', 'sy', 'sz', 'su'];
export const isScaleHandle = (h: string): h is ScaleHandle =>
  (SCALE_HANDLES as readonly string[]).includes(h);

/** Screen sizes (CSS px) and limits of the Scale tool. */
export const SCALE = {
  /** Axis handle length (origin to the tip cube's centre); also the centre drag's px per x1. */
  axisPx: GIZMO.axisPx,
  /** Half edge of a tip cube. */
  cubePx: 5,
  /** Half edge of the centre (uniform) cube. */
  centerPx: 6,
  /** Pointer distance to the origin that hits the centre cube (covers its silhouette). */
  centerHitPx: 11,
  /** Pointer distance to a shaft that still hits it. */
  hitPx: GIZMO.hitPx,
  /**
   * Pointer distance to a tip cube's centre that hits it: covers its silhouette (half diagonal
   * 5 x sqrt 3 = 8.7 px) plus the perspective growth of a tip nearer the camera than the origin.
   */
  tipHitPx: 11,
  /** The smallest scale magnitude a drag gives (never 0, never flipped). */
  min: 0.001,
  /** Cmd snap step of the scale factor. */
  snap: 0.1,
} as const;

const AXIS_OF: Record<ScaleAxisHandle, 0 | 1 | 2> = { sx: 0, sy: 1, sz: 2 };

export type ScaleAxisLayout = { handle: ScaleAxisHandle; dir: V3; end: V2; visible: boolean };
export type ScaleLayout = {
  origin: V2;
  /** World length of an axis handle (constant screen size). */
  worldLength: number;
  basis: Basis;
  axes: ScaleAxisLayout[];
};

/** Screen geometry of the Scale tool at `origin` (null when the origin is behind the camera). */
export function scaleLayout(vc: ViewCamera, origin: V3, basis: Basis): ScaleLayout | null {
  const o = projectPoint(vc, origin);
  const wpp = worldPerPixel(vc, origin);
  if (!o || wpp === null) return null;
  const L = SCALE.axisPx * wpp;
  const axes: ScaleAxisLayout[] = (['sx', 'sy', 'sz'] as const).map((handle) => {
    const dir = basis[AXIS_OF[handle]];
    const e = projectPoint(vc, add(origin, scale(dir, L)));
    const end = e ? { x: e.x, y: e.y } : { x: o.x, y: o.y };
    const visible = !!e && Math.hypot(end.x - o.x, end.y - o.y) >= GIZMO.minAxisPx;
    return { handle, dir, end, visible };
  });
  return { origin: { x: o.x, y: o.y }, worldLength: L, basis, axes };
}

/** The handle under the screen point: the centre cube first, then the nearest axis in reach. */
export function hitScale(l: ScaleLayout, p: V2): ScaleHandle | null {
  if (Math.hypot(p.x - l.origin.x, p.y - l.origin.y) <= SCALE.centerHitPx) return 'su';
  let best: ScaleHandle | null = null;
  let bestD = Infinity;
  for (const ax of l.axes) {
    if (!ax.visible) continue;
    const shaft = distanceToSegment(p, l.origin, ax.end);
    const tip = Math.hypot(p.x - ax.end.x, p.y - ax.end.y);
    const d = Math.min(shaft, tip);
    if ((shaft <= SCALE.hitPx || tip <= SCALE.tipHitPx) && d < bestD) {
      bestD = d;
      best = ax.handle;
    }
  }
  return best;
}

/** A point on each visible handle (where a mouse grabs it: 75 % along a shaft, the centre). */
export function scaleGrabPoints(l: ScaleLayout): Partial<Record<ScaleHandle, V2>> {
  const out: Partial<Record<ScaleHandle, V2>> = { su: { ...l.origin } };
  for (const ax of l.axes) {
    if (!ax.visible) continue;
    out[ax.handle] = {
      x: l.origin.x + (ax.end.x - l.origin.x) * 0.75,
      y: l.origin.y + (ax.end.y - l.origin.y) * 0.75,
    };
  }
  return out;
}

// --- drag -------------------------------------------------------------------------------------------

export type ScaleDrag = {
  handle: ScaleHandle;
  /** The entity's local scale (`transform.s`) at the press. */
  start: V3;
  /** The pointer at the press. */
  p0: V2;
  /** Unit screen direction of growth; px of travel for +1 of the factor. */
  dir: V2;
  px: number;
};

/** Start dragging `handle` from `at` (null: a hidden / degenerate handle). */
export function beginScaleDrag(
  l: ScaleLayout,
  handle: ScaleHandle,
  start: readonly number[],
  at: V2,
): ScaleDrag | null {
  const s: V3 = [start[0]!, start[1]!, start[2]!];
  if (!s.every(Number.isFinite)) return null;
  if (handle === 'su')
    return {
      handle,
      start: s,
      p0: at,
      dir: { x: Math.SQRT1_2, y: -Math.SQRT1_2 },
      px: SCALE.axisPx,
    };
  const ax = l.axes.find((a) => a.handle === handle);
  if (!ax || !ax.visible) return null;
  const dx = ax.end.x - l.origin.x;
  const dy = ax.end.y - l.origin.y;
  const len = Math.hypot(dx, dy);
  if (!(len > 1e-9)) return null;
  return { handle, start: s, p0: at, dir: { x: dx / len, y: dy / len }, px: len };
}

/** `s0` x `factor`, its magnitude kept >= `SCALE.min` and its sign kept (0 counts as +). */
export function clampScale(s0: number, factor: number): number {
  const sign = s0 < 0 ? -1 : 1;
  return sign * Math.max(SCALE.min, Math.abs(s0) * factor);
}

/** The scale factor for the pointer at `at` (`snap`: rounded to `SCALE.snap`). */
export function scaleFactor(d: ScaleDrag, at: V2, snap: boolean): number {
  const travel = (at.x - d.p0.x) * d.dir.x + (at.y - d.p0.y) * d.dir.y;
  const f = 1 + travel / d.px;
  return snap ? Math.round(f / SCALE.snap) * SCALE.snap : f;
}

/** The entity's new local scale for the pointer at `at`. */
export function dragScale(d: ScaleDrag, at: V2, snap: boolean): V3 {
  const f = scaleFactor(d, at, snap);
  if (d.handle === 'su') return d.start.map((v) => clampScale(v, f)) as V3;
  const k = AXIS_OF[d.handle];
  const out: V3 = [d.start[0], d.start[1], d.start[2]];
  out[k] = clampScale(d.start[k], f);
  return out;
}
