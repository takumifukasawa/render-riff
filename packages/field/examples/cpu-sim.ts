/**
 * Standalone field example (no app, no GPU, no DOM): `npm run example -w @render-riff/field`.
 * Runs the CPU mirror of the field on the default grid: splat a blob of points (fixed-point
 * atomic add, as the depth / SplatDensity kernels do), step decay + diffusion, then push a
 * particle down the density gradient (the AvoidDensity idea) and print a horizontal slice.
 */
import { decodeDensity, encodeAdd, guardedAdd } from '../src/fixed-point';
import {
  cellIndex,
  DEFAULT_FIELD_CELL,
  DEFAULT_FIELD_CENTER,
  DEFAULT_FIELD_SIZE,
  makeGrid,
  worldToIndex,
  type Vec3,
} from '../src/grid';
import { fieldStepCpu, totalDensity } from '../src/step-cpu';

const RAMP = ' .:-=+*#%@';

/** One y-slice as text, density scaled to the slice maximum (one char per cell, z down, x across). */
export function sliceText(cells: Uint32Array, dims: Vec3, y: number): string {
  const rows: number[][] = [];
  let max = 0;
  for (let z = 0; z < dims[2]; z++) {
    const row: number[] = [];
    for (let x = 0; x < dims[0]; x++) {
      const d = decodeDensity(cells[cellIndex({ dims }, x, y, z)]!);
      row.push(d);
      if (d > max) max = d;
    }
    rows.push(row);
  }
  return rows
    .map((r) =>
      r
        .map(
          (d) => RAMP[max > 0 ? Math.min(RAMP.length - 1, Math.floor((d / max) * RAMP.length)) : 0],
        )
        .join(''),
    )
    .join('\n');
}

export interface ExampleResult {
  slice: string;
  totalAfterSplat: number;
  totalAfterDecay: number;
  avoidedZ: number;
  startZ: number;
}

export function runExample(log: (line: string) => void = console.log): ExampleResult {
  const grid = makeGrid({
    size: DEFAULT_FIELD_SIZE,
    cell: DEFAULT_FIELD_CELL,
    center: DEFAULT_FIELD_CENTER,
  });
  let cells: Uint32Array = new Uint32Array(grid.cells);

  // splat: a ring of points at the centre height, weight 1 each
  const [cx, cy, cz] = grid.center;
  for (let k = 0; k < 200; k++) {
    const a = (k / 200) * Math.PI * 2;
    const i = worldToIndex(grid, [cx + Math.cos(a) * 0.6, cy, cz + Math.sin(a) * 0.6]);
    if (i >= 0) cells[i] = guardedAdd(cells[i]!, encodeAdd(1));
  }
  const totalAfterSplat = totalDensity(cells);
  log(`splat: ${grid.dims.join('x')} cells, total density ${totalAfterSplat.toFixed(1)}`);

  // 60 steps at 60 fps: decay 0.5 /s, diffusion 4 /s
  for (let f = 0; f < 60; f++)
    cells = fieldStepCpu(cells, grid.dims, { dt: 1 / 60, decay: 0.5, diffusion: 4 });
  const totalAfterDecay = totalDensity(cells);
  log(`after 1 s: total density ${totalAfterDecay.toFixed(1)} (decay only removes mass)`);

  const yMid = Math.floor(grid.dims[1] / 2);
  const slice = sliceText(cells, grid.dims, yMid);
  log(`slice y=${yMid}:\n${slice}`);

  // avoid: a particle near the ring is pushed down the density gradient (away from the ring)
  const density = (p: Vec3): number => {
    const i = worldToIndex(grid, p);
    return i < 0 ? 0 : decodeDensity(cells[i]!);
  };
  let p: Vec3 = [cx, cy, cz + 0.45];
  const startZ = p[2];
  const h = grid.cell;
  for (let s = 0; s < 20; s++) {
    const gz = (density([p[0], p[1], p[2] + h]) - density([p[0], p[1], p[2] - h])) / (2 * h);
    p = [p[0], p[1], p[2] - gz * 0.05];
  }
  log(`avoid: z ${startZ.toFixed(3)} -> ${p[2].toFixed(3)} (ring radius 0.6 about z=${cz})`);
  return { slice, totalAfterSplat, totalAfterDecay, avoidedZ: p[2], startZ };
}

const isMain = typeof process !== 'undefined' && process.argv[1]?.endsWith('cpu-sim.ts');
if (isMain) runExample();
