/**
 * World-anchored box grid (decision 0009): axis-aligned in world space, `size` metres
 * (default 4 x 2.5 x 4, LiMixer's 8 x 4 x 8 reduced for cost) of cubic cells `cell` metres
 * (default 0.125 -> 32 x 20 x 32 = 20480 cells). Size is rounded **up** to whole cells, so the box
 * is exactly `dims * cell` and centred on `center`. Recentring moves the box (and clears it).
 *
 * Cell index (every kernel and the template use it): i = x + dims.x * (y + dims.y * z), x fastest.
 */
export type Vec3 = readonly [number, number, number];

export interface FieldGridConfig {
  /** Box size in metres (x, y, z). */
  size: Vec3;
  /** Cell edge in metres. */
  cell: number;
  /** Box centre in world metres. */
  center: Vec3;
}

/** Defaults: the catalogue's (`@render-riff/features` field.ts). */
export { DEFAULT_FIELD_CELL, DEFAULT_FIELD_SIZE } from '@render-riff/features';
/** Before the first recentre: around the usual phone start (ARKit origin, y up, looking -Z). */
export const DEFAULT_FIELD_CENTER: Vec3 = [0, 1.25, -2];
/** Upper bound of cells (one 1-D dispatch of 64-wide workgroups; 4 bytes each = 16 MiB). */
export const FIELD_MAX_CELLS = 65_535 * 64;

export interface FieldGrid {
  dims: Vec3;
  cells: number;
  cell: number;
  /** Min corner (world m). */
  origin: Vec3;
  center: Vec3;
}

/** Resolve a config into dims / origin. Throws on a cell <= 0 or too many cells. */
export function makeGrid(c: FieldGridConfig): FieldGrid {
  if (!(c.cell > 0)) throw new Error(`field: cell must be > 0 (got ${c.cell})`);
  const dims = c.size.map((s) => {
    if (!(s > 0)) throw new Error(`field: size must be > 0 (got ${s})`);
    // tolerate float noise (2.5 / 0.125 = 20 exactly, but e.g. 0.3 / 0.1 = 2.9999999999999996)
    return Math.max(1, Math.ceil(s / c.cell - 1e-9));
  }) as unknown as Vec3;
  const cells = dims[0] * dims[1] * dims[2];
  if (cells > FIELD_MAX_CELLS)
    throw new Error(`field: ${dims.join('x')} = ${cells} cells, at most ${FIELD_MAX_CELLS}`);
  const origin = [0, 1, 2].map((k) => c.center[k]! - (dims[k]! * c.cell) / 2) as unknown as Vec3;
  return { dims, cells, cell: c.cell, origin, center: [...c.center] as unknown as Vec3 };
}

export interface FittedGrid {
  grid: FieldGrid;
  /** True when the requested cell was enlarged so the grid fits FIELD_MAX_CELLS. */
  clamped: boolean;
}

/**
 * Like makeGrid, but a request with too many cells gets a larger cell (the smallest 2 % step
 * that fits) instead of throwing, so any finite positive size / cell yields a usable grid.
 * Still throws on a non-finite or non-positive size / cell (the caller keeps its last grid).
 */
export function fitGrid(c: FieldGridConfig): FittedGrid {
  if (!Number.isFinite(c.cell)) throw new Error(`field: cell must be finite (got ${c.cell})`);
  for (const s of c.size) if (!Number.isFinite(s)) throw new Error(`field: size must be finite`);
  let cell = c.cell;
  for (let i = 0; i < 200; i++) {
    try {
      return { grid: makeGrid({ ...c, cell }), clamped: cell !== c.cell };
    } catch (e) {
      if (!(cell > 0) || !/cells, at most/.test((e as Error).message)) throw e;
      cell *= 1.02;
    }
  }
  throw new Error('field: cannot fit the box into FIELD_MAX_CELLS');
}

export function cellIndex(g: Pick<FieldGrid, 'dims'>, x: number, y: number, z: number): number {
  return x + g.dims[0] * (y + g.dims[1] * z);
}

export function cellCoord(g: Pick<FieldGrid, 'dims'>, i: number): [number, number, number] {
  const [dx, dy] = g.dims;
  return [i % dx, Math.floor(i / dx) % dy, Math.floor(i / (dx * dy))];
}

/** World point -> cell coordinate, or null outside the box (min face inclusive, max exclusive). */
export function worldToCell(g: FieldGrid, p: Vec3): [number, number, number] | null {
  const out: number[] = [];
  for (let k = 0; k < 3; k++) {
    const c = Math.floor((p[k]! - g.origin[k]!) / g.cell);
    if (!(c >= 0 && c < g.dims[k]!)) return null;
    out.push(c);
  }
  return out as [number, number, number];
}

/** World point -> cell index, or -1 outside (mirrors WGSL `fieldCellOf`). */
export function worldToIndex(g: FieldGrid, p: Vec3): number {
  const c = worldToCell(g, p);
  return c ? cellIndex(g, c[0], c[1], c[2]) : -1;
}

export function cellCenter(g: FieldGrid, x: number, y: number, z: number): Vec3 {
  return [
    g.origin[0] + (x + 0.5) * g.cell,
    g.origin[1] + (y + 0.5) * g.cell,
    g.origin[2] + (z + 0.5) * g.cell,
  ];
}

/**
 * Recentre target from a camera-to-world pose (column-major 4x4, renderer world = ARKit, the
 * camera looks down -Z): `distance` metres ahead along the **horizontal** forward, at the
 * camera's height, so the box stays level and covers what the phone looks at.
 */
export function centerInFront(cameraToWorld: ArrayLike<number>, distance: number): Vec3 {
  const px = cameraToWorld[12]!;
  const py = cameraToWorld[13]!;
  const pz = cameraToWorld[14]!;
  let fx = -cameraToWorld[8]!;
  let fz = -cameraToWorld[10]!;
  const len = Math.hypot(fx, fz);
  if (len > 1e-6) {
    fx /= len;
    fz /= len;
  } else {
    fx = 0;
    fz = -1;
  }
  return [px + fx * distance, py, pz + fz * distance];
}
