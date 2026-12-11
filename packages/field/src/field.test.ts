import { existsSync } from 'node:fs';
import { loadShaderCompiler, wasmEntryPath } from '@render-riff/shader-compiler-wasm';
import {
  createSharedResourceRegistry,
  listSharedResources,
  acquireSharedResource,
} from '@render-riff/gpu-pass';
import { FIELD_DENSITY_USE, FIELD_GRID_USE } from '@render-riff/vfx';
import { describe, expect, it } from 'vitest';
import { createFieldDebugPass } from './debug-pass';
import { createFieldPass, recenterFromPoseFieldPass, gridFieldPass } from './field-pass';
import {
  decodeDensity,
  encodeAdd,
  encodeDensity,
  FIELD_FIXED_SCALE,
  FIELD_MAX_ADD,
  FIELD_MAX_DENSITY,
  FIELD_MAX_FIXED,
  FIELD_SAFE_ADDS_PER_FRAME,
  guardedAdd,
} from './fixed-point';
import {
  cellCenter,
  cellCoord,
  cellIndex,
  centerInFront,
  makeGrid,
  worldToCell,
  worldToIndex,
} from './grid';
import {
  FIELD_DENSITY_CONTRACT,
  FIELD_GRID_BYTES,
  FIELD_GRID_CONTRACT,
  FIELD_GRID_WGSL,
  FIELD_UPDATE_LAYOUT,
  FIELD_UPDATE_PARAMS_BYTES,
  writeFieldGrid,
  writeFieldUpdateParams,
} from './layout';
import { createFieldParams, nextFieldDebugView } from './params';
import { DEFAULT_FIELD_UPDATE } from './shaders';
import { fieldStepCpu, totalDensity } from './step-cpu';
import { getParam } from '@render-riff/params';

describe('fixed point', () => {
  it('round-trips at 1/256 resolution', () => {
    for (const d of [0, 1 / 256, 0.5, 1, 3.14159, 1000.25]) {
      expect(Math.abs(decodeDensity(encodeDensity(d)) - d)).toBeLessThanOrEqual(0.5 / 256);
    }
    expect(encodeDensity(1)).toBe(256);
    expect(decodeDensity(384)).toBe(1.5);
  });

  it('clamps to [0, max] and maps NaN / negatives to 0', () => {
    expect(encodeDensity(-3)).toBe(0);
    expect(encodeDensity(Number.NaN)).toBe(0);
    expect(encodeDensity(1e30)).toBe(FIELD_MAX_FIXED);
    expect(FIELD_MAX_DENSITY * FIELD_FIXED_SCALE).toBe(2 ** 31);
  });

  it('one add is clamped to density 16; 524288 adds per frame cannot wrap', () => {
    expect(encodeAdd(1)).toBe(256);
    expect(encodeAdd(100)).toBe(FIELD_MAX_ADD);
    expect(encodeAdd(-1)).toBe(0);
    expect(FIELD_SAFE_ADDS_PER_FRAME).toBe(524288);
    expect(FIELD_MAX_FIXED + FIELD_SAFE_ADDS_PER_FRAME * FIELD_MAX_ADD).toBe(2 ** 32);
  });

  it('the guard skips cells above 2^31', () => {
    expect(guardedAdd(10, 5)).toBe(15);
    expect(guardedAdd(FIELD_MAX_FIXED, 5)).toBe(FIELD_MAX_FIXED + 5);
    expect(guardedAdd(FIELD_MAX_FIXED + 1, 5)).toBe(FIELD_MAX_FIXED + 1);
  });
});

describe('grid index math', () => {
  const g = makeGrid({ size: [4, 2.5, 4], cell: 0.125, center: [0, 1.25, -2] });

  it('defaults to 32 x 20 x 32 cells centred on the box', () => {
    expect(g.dims).toEqual([32, 20, 32]);
    expect(g.cells).toBe(20480);
    expect(g.origin).toEqual([-2, 0, -4]);
  });

  it('index <-> coord round-trips, x fastest', () => {
    expect(cellIndex(g, 1, 0, 0)).toBe(1);
    expect(cellIndex(g, 0, 1, 0)).toBe(32);
    expect(cellIndex(g, 0, 0, 1)).toBe(640);
    for (const i of [0, 1, 31, 32, 639, 640, 12345, 20479]) {
      const [x, y, z] = cellCoord(g, i);
      expect(cellIndex(g, x, y, z)).toBe(i);
    }
  });

  it('world -> cell: min face inclusive, max face exclusive, outside = null / -1', () => {
    expect(worldToCell(g, [-2, 0, -4])).toEqual([0, 0, 0]);
    expect(worldToCell(g, [1.99, 2.49, -0.01])).toEqual([31, 19, 31]);
    expect(worldToCell(g, [2, 1, -2])).toBeNull();
    expect(worldToIndex(g, [0, -0.01, -2])).toBe(-1);
    const c = cellCenter(g, 3, 4, 5);
    expect(worldToIndex(g, c)).toBe(cellIndex(g, 3, 4, 5));
  });

  it('rounds the size up to whole cells and rejects bad configs', () => {
    expect(makeGrid({ size: [0.3, 0.3, 0.3], cell: 0.1, center: [0, 0, 0] }).dims).toEqual([
      3, 3, 3,
    ]);
    expect(makeGrid({ size: [1, 1, 1], cell: 0.3, center: [0, 0, 0] }).dims).toEqual([4, 4, 4]);
    expect(() => makeGrid({ size: [1, 1, 1], cell: 0, center: [0, 0, 0] })).toThrow();
    expect(() => makeGrid({ size: [100, 100, 100], cell: 0.01, center: [0, 0, 0] })).toThrow(
      /at most/,
    );
  });

  it('recentres ahead of the phone on the horizontal forward', () => {
    // identity rotation at (1, 1.4, 0): forward = -Z
    const pose = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 1, 1.4, 0, 1];
    expect(centerInFront(pose, 2)).toEqual([1, 1.4, -2]);
    // pitched down 45 deg: still level, still 2 m
    const s = Math.SQRT1_2;
    const pitched = [1, 0, 0, 0, 0, s, -s, 0, 0, s, s, 0, 0, 1, 0, 1];
    const c = centerInFront(pitched, 2);
    expect(c[0]).toBeCloseTo(0);
    expect(c[1]).toBe(1);
    expect(c[2]).toBeCloseTo(-2);
  });
});

describe('diffusion kernel (CPU mirror)', () => {
  const dims = [9, 9, 9] as const;
  const n = 9 * 9 * 9;
  const centre = 4 + 9 * (4 + 9 * 4);

  it('spreads a spike symmetrically to the 6 neighbours and conserves the interior total', () => {
    const src = new Uint32Array(n);
    src[centre] = encodeDensity(60);
    const out = fieldStepCpu(src, dims, { dt: 1 / 60, decay: 0, diffusion: 6 });
    const t = 1 - Math.exp(-6 / 60);
    expect(decodeDensity(out[centre]!)).toBeCloseTo(60 * (1 - t), 2);
    const nb = [centre - 1, centre + 1, centre - 9, centre + 9, centre - 81, centre + 81];
    const vals = nb.map((i) => out[i]!);
    expect(new Set(vals).size).toBe(1);
    expect(decodeDensity(vals[0]!)).toBeCloseTo((60 * t) / 6, 2);
    expect(totalDensity(out)).toBeCloseTo(60, 1);
  });

  it('keeps a uniform field uniform (box faces included) and decays it by exp(-decay dt)', () => {
    const src = new Uint32Array(n).fill(encodeDensity(2));
    const out = fieldStepCpu(src, dims, { dt: 0.1, decay: 3, diffusion: 50 });
    const want = encodeDensity(2 * Math.exp(-0.3));
    expect(out.every((v) => v === want)).toBe(true);
  });

  it('is stable for any diffusion rate (never exceeds the max, never negative)', () => {
    let f: Uint32Array = new Uint32Array(n);
    f[0] = encodeDensity(FIELD_MAX_DENSITY);
    for (let k = 0; k < 20; k++) f = fieldStepCpu(f, dims, { dt: 1, decay: 0, diffusion: 1e6 });
    expect(Math.max(...f)).toBeLessThanOrEqual(FIELD_MAX_FIXED);
    expect(totalDensity(f)).toBeGreaterThan(0);
  });

  it('a custom update function is called with (density, neighbour mean)', () => {
    const src = new Uint32Array(n);
    src[centre] = encodeDensity(6);
    const out = fieldStepCpu(src, dims, { dt: 0, decay: 0, diffusion: 0 }, (_c, mean) => mean);
    expect(decodeDensity(out[centre + 1]!)).toBe(1);
    expect(out[centre]).toBe(0);
  });
});

describe('layout', () => {
  it('packs FieldGrid (48 bytes)', () => {
    const g = makeGrid({ size: [4, 2.5, 4], cell: 0.125, center: [0, 1.25, -2] });
    const b = new ArrayBuffer(FIELD_GRID_BYTES);
    writeFieldGrid(b, g, true);
    expect([...new Float32Array(b, 0, 4)]).toEqual([-2, 0, -4, 0.125]);
    expect([...new Uint32Array(b, 16, 4)]).toEqual([32, 20, 32, 20480]);
    expect([...new Float32Array(b, 32, 4)]).toEqual([1, 8, 256, 4096]);
  });

  it('TL09: update Params timelineTime / timelineDeltaTime: own time / dt, or the timeline clock', () => {
    const g = makeGrid({ size: [4, 2.5, 4], cell: 0.125, center: [0, 1.25, -2] });
    const b = new ArrayBuffer(FIELD_UPDATE_PARAMS_BYTES);
    expect(FIELD_UPDATE_PARAMS_BYTES).toBe(128);
    writeFieldUpdateParams(b, g, { time: 3, dt: 0.5, decay: 1, diffusion: 1 });
    expect([...new Float32Array(b, 112, 2)]).toEqual([3, 0.5]);
    writeFieldUpdateParams(b, g, {
      time: 3,
      dt: 0.5,
      decay: 1,
      diffusion: 1,
      timeline: { time: 20, dt: 1 },
      timelineStep: { index: 1, count: 2 },
    });
    expect([...new Float32Array(b, 32, 2)]).toEqual([3, 0.5]);
    expect([...new Float32Array(b, 112, 2)]).toEqual([20, 0.5]);
  });

  it('params: debug off by default; H cycles off -> slice -> boxes -> both', () => {
    const p = createFieldParams();
    expect(getParam(p, 'debug.view')).toBe('off');
    expect(nextFieldDebugView('off')).toBe('slice');
    expect(nextFieldDebugView('both')).toBe('off');
  });
});

describe.skipIf(!existsSync(wasmEntryPath))('fieldUpdate template (real WASM)', () => {
  const compiler = existsSync(wasmEntryPath) ? loadShaderCompiler(wasmEntryPath) : null;

  it('mirrors fieldTemplateLayout()', () => {
    expect(compiler!.fieldTemplateLayout()).toEqual(FIELD_UPDATE_LAYOUT);
  });

  it('compiles the default fragment', () => {
    const r = compiler!.compile(DEFAULT_FIELD_UPDATE, { template: 'fieldUpdate' });
    expect(r.diagnostics).toEqual([]);
    expect(r.ok).toBe(true);
  });
});

describe('shared-buffer contracts', () => {
  it('the VFX field blocks expect exactly what the field declares', () => {
    for (const [use, contract] of [
      [FIELD_DENSITY_USE, FIELD_DENSITY_CONTRACT],
      [FIELD_GRID_USE, FIELD_GRID_CONTRACT],
    ] as const) {
      const { name, elementBytes, layout, version, kind } = use;
      expect({ name, elementBytes, layout, version, kind }).toEqual(contract);
    }
    expect(FIELD_GRID_CONTRACT.elementBytes).toBe(FIELD_GRID_BYTES);
    expect(FIELD_GRID_WGSL).toContain(
      'struct FieldGrid { originCell: vec4f, dims: vec4u, info: vec4f }',
    );
  });

  it('FieldPass declares field.density / field.grid; readers register against it', () => {
    const shared = createSharedResourceRegistry();
    const field = createFieldPass({ shared });
    createFieldDebugPass(shared, field.params);
    expect(
      listSharedResources(shared).map((r) => [
        r.decl.name,
        r.decl.elements,
        r.users.map((u) => u.user),
      ]),
    ).toEqual([
      ['field.density', 20480, ['field-debug']],
      ['field.grid', 1, ['field-debug']],
    ]);
    expect(() => createFieldPass({ shared })).toThrow(
      expect.objectContaining({ name: 'SharedResourceMismatchError' }),
    );
  });

  it('a reader written against another element size fails at registration', () => {
    const shared = createSharedResourceRegistry();
    acquireSharedResource(shared, 'old-reader', {
      ...FIELD_DENSITY_CONTRACT,
      elementBytes: 8,
      access: 'read',
    });
    expect(() => createFieldPass({ shared })).toThrow(
      /elementBytes: field provides 4, old-reader expects 8/,
    );
  });

  it('recenter moves the box and keeps its dims', () => {
    const field = createFieldPass({
      shared: createSharedResourceRegistry(),
      pose: () => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 1.4, 0.3, 1],
    });
    expect(recenterFromPoseFieldPass(field)).toBe(true);
    expect(gridFieldPass(field).center).toEqual([0, 1.4, -1.7]);
    expect(gridFieldPass(field).dims).toEqual([32, 20, 32]);
  });
});
